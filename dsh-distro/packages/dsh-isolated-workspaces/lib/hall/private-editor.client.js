// Supplied by the workspace settings page. Never fetch source, persist drafts or
// re-use a confirmed payload across a resource switch.
export default function PrivateEditor(props) {
  return props.h(PrivateList, { ...props, key: props.kind })
}

function fields(kind, t) {
  switch (kind) {
    case 'skill': return {
      title: t('本空间专属技能', 'Workspace-only skills'), field: 'content', sample: 'review-notes',
      label: t('完整 SKILL.md', 'Full SKILL.md'),
      help: t('用小写字母、数字和短横线命名。文件头需包含同名 name、单行 description，下方填写技能正文。',
        'Use lowercase letters, digits and hyphens. Include a matching name and one-line description in the front matter, followed by the instructions.'),
      review: t('请核对技能指令。添加后，本空间的对话可以使用它。', 'Check the instructions before making this skill available to workspace chats.'),
      example: name => `---\nname: ${name}\ndescription: ${t('整理评审笔记', 'Organize review notes')}\n---\n\n${t('按问题、证据和下一步整理选中的笔记。', 'Group the selected notes by issue, evidence and next step.')}\n`,
    }
    case 'local_tool': return {
      title: t('本空间专属轻量工具', 'Workspace-only JavaScript tools'), field: 'code', sample: 'spacejs_hello',
      label: t('JavaScript 模块', 'JavaScript module'),
      help: t('名称以 spacejs_ 和小写字母开头。单文件最多 256 KiB，支持 node: 内置模块，不支持相对导入。加载后仍受空间与会话权限限制。',
        'Start with spacejs_ and a lowercase letter. Use one file up to 256 KiB. Node built-ins are supported, not relative imports. Workspace and session permissions still apply.'),
      review: t('模块会在空间宿主进程内运行。请核对代码，只添加可信工具。', 'The module runs in the workspace host process. Check the code and only add tools you trust.'),
      example: () => `export default {\n  description: '${t('显示当前空间编号', 'Show the current workspace ID')}',\n  parameters: {type: 'object', properties: {}},\n  async execute(args, env) { return 'Hello ' + env.spaceId }\n}\n`,
    }
    case 'plugin': return {
      title: t('本空间专属插件', 'Workspace-only plugins'), field: 'files', sample: 'dsh-space-demo',
      label: t('插件文件（JSON，文件名对应文本内容）', 'Plugin files (JSON mapping file names to text)'),
      help: t('使用小写、无作用域的包名。不自动安装依赖。添加或撤下后，请手动重载本空间。',
        'Use a lowercase, unscoped package name. Dependencies are not installed automatically. Reload this workspace after adding or removing a plugin.'),
      review: t('确认后，插件代码可能立即在空间宿主进程内运行。请先检查所有文件。', 'Check every file. Plugin code may run in the workspace host immediately.'),
      example: name => JSON.stringify({
        'package.json': JSON.stringify({ name, version: '1.0.0', type: 'module', main: 'lib/index.js', dsh: { bundle: { patch: './cordis.patch.yml' } } }),
        'cordis.patch.yml': `- insert:\n    - id: ${name}\n      name: ${name}\n`,
        'lib/index.js': `export function apply() {\n  console.info(${JSON.stringify(t('空间示例插件已加载', 'Workspace demo plugin loaded'))})\n}\n`,
      }, null, 2),
    }
    case 'mcp': return {
      title: t('本空间专属 MCP', 'Workspace-only MCP servers'), field: 'serverConfig', sample: 'my-mcp',
      label: t('直连配置（JSON）', 'Direct connection (JSON)'),
      help: t('填写 HTTP 地址或 stdio 启动命令，不要填写密钥。保存后需单独放行 mcp:<名称> 工具组并手动重载空间。',
        'Specify an HTTP URL or a stdio command. Omit credentials. Allow the mcp:<name> tool group separately and reload the workspace.'),
      review: t('确认后可能立即启动本地进程或连接远程服务。请核对命令和地址。', 'Confirmation may immediately start a local process or connect to a remote service. Check the command and address.'),
      example: (_, stdio) => JSON.stringify(stdio ? { command: 'node', args: ['C:/project/server.mjs'] } : { url: 'http://127.0.0.1:9876/mcp' }, null, 2),
    }
  }
}

function PrivateList({ React, h, lang, kind, api, onChanged, renderAccess, readOnly = false, online }) {
  const t = (zh, en) => lang === 'en' ? en : zh
  const spec = fields(kind, t)
  const [items, setItems] = React.useState(null)
  const [restricted, setRestricted] = React.useState(false)
  const [draft, setDraft] = React.useState(null)
  const [pending, setPending] = React.useState(null)
  const [busy, setBusy] = React.useState('list')
  const [notice, setNotice] = React.useState('')
  const [reload, setReload] = React.useState(false)
  const [error, setError] = React.useState(null)
  const active = React.useRef(null)
  const errorId = React.useId()
  const field = draft?.source || spec.field
  const locked = readOnly || restricted
  const removing = !locked && pending?.action === 'remove'
  const editing = !locked && !!draft
  const stateLabels = { loaded: t('已加载', 'Loaded'), saved: t('已保存', 'Saved'), disabled: t('已停用', 'Disabled'), error: t('加载失败', 'Failed to load') }
  const problems = {
    name: t('请填写名称。', 'Enter a name.'), duplicate: t('名称已存在，请换一个名称。', 'That name is in use. Choose another.'),
    missing: t('请填写内容或导入目录。', 'Enter the content or a folder to import.'),
    json: t('请填写非空 JSON 对象，不要使用数组。', 'Enter a nonempty JSON object, not an array.'),
    files: t('每个文件的内容必须是字符串。', 'Each file must contain text.'),
    request: t('操作未完成，请刷新列表后核对。', 'The operation did not finish. Refresh the list to check its status.'),
  }
  const message = error?.detail || problems[error?.code]
  const alert = message && h('p', { role: 'alert', id: errorId }, message)

  function edit(next) {
    setDraft(next); setPending(null); setError(null); setNotice('')
  }
  async function request(payload) {
    if (active.current) return
    const { action } = payload
    active.current = payload
    setBusy(action); setError(null); setNotice('')
    try {
      const result = await api({ kind, ...payload })
      if (active.current !== payload) return
      if (!result?.ok || !Array.isArray(result.items)) {
        setError({ code: 'request' }); setPending(null); return
      }
      setRestricted(result.readOnly === true)
      setItems(kind === 'mcp' ? result.items.filter(item => !(item.mirrored === true && item.state === 'disabled')) : result.items)
      if (typeof result.needsReload === 'boolean') setReload(result.needsReload)
      if (action !== 'list') {
        setDraft(null); setPending(null); setNotice(action)
      }
      onChanged?.(result)
    } catch (e) {
      if (active.current === payload) {
        setPending(null); setError({ code: 'request', detail: e?.message })
      }
    } finally {
      if (active.current === payload) { active.current = null; setBusy('') }
    }
  }
  const load = () => request({ action: 'list' })
  React.useEffect(() => {
    load()
    return () => { active.current = null }
  }, []) // keyed by kind; parent callbacks can change after every read

  function review() {
    const name = draft.name.trim(), text = draft[field] || ''
    const invalid = (code, target = field) => setError({ code, target })
    if (!name) return invalid('name', 'name')
    if (items.some(item => item.name === name)) return invalid('duplicate', 'name')
    if (!text.trim()) return invalid('missing')
    let value = field === 'dir' ? text.trim() : text
    if (field === 'files' || field === 'serverConfig') {
      try { value = JSON.parse(text) } catch { return invalid('json') }
      if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length) return invalid('json')
      if (field === 'files' && Object.values(value).some(v => typeof v !== 'string')) return invalid('files')
    }
    setError(null); setPending({ action: 'install', name, [field]: value })
  }
  // A double-click on Review or Remove is not a second, deliberate consent.
  const confirm = event => {
    if (event?.detail > 1 || !pending || locked) return
    return request({ ...pending, confirmed: true })
  }
  const button = (id, text, onClick, style = '', extra = {}) => h('button', {
    key: id, type: 'button', 'data-private-action': id, className: 'dshws-btn' + (style ? ` dshws-btn-${style}` : ''),
    disabled: !!busy, onClick, ...extra,
  }, text)
  const cancel = () => button('cancel', t('取消', 'Cancel'), () => edit(null))
  function input(name, label, multi = false) {
    const invalid = error?.target === name
    return h('label', null, label, ' *', h(multi ? 'textarea' : 'input', {
      name, className: multi ? 'dshws-textarea' : 'dshws-input', rows: multi ? 9 : undefined,
      autoFocus: name === 'name', autoComplete: 'off', spellCheck: false, required: true, disabled: !!busy,
      'aria-invalid': invalid, 'aria-describedby': invalid ? errorId : undefined,
      value: draft[name] || '', onChange: e => edit({ ...draft, [name]: e.target.value }),
    }))
  }
  function example(stdio) {
    const name = draft.name.trim() || spec.sample
    edit({ ...draft, name, [field]: spec.example(name, stdio) })
  }
  function form() {
    const directory = field === 'dir'
    return h('div', { className: 'wsa-form', role: 'group', 'aria-label': spec.title },
      input('name', kind === 'plugin' ? t('包名', 'Package name') : t('名称', 'Name')),
      kind === 'plugin' && h('label', null, t('来源', 'Source'), h('select', {
        className: 'dshws-select', name: 'source', disabled: !!busy, value: field,
        onChange: e => edit({ ...draft, source: e.target.value }),
      }, h('option', { value: 'files' }, t('填写文件', 'Enter files')), h('option', { value: 'dir' }, t('从项目目录导入', 'Import from project folder')))),
      directory ? h('p', null, t('仅限已授权项目下的纯文本插件目录，不能含链接、隐藏文件或 node_modules。',
        'Use a text-only plugin folder in an authorized project, without links, hidden files or node_modules.')) : null,
      !directory && !draft[field] && h('div', { className: 'wsa-row' },
        button('example', kind === 'mcp' ? t('填入 HTTP 示例', 'Use HTTP example') : t('填入示例', 'Use example'), () => example(false)),
        kind === 'mcp' && button('example-stdio', t('填入 stdio 示例', 'Use stdio example'), () => example(true))),
      input(field, directory ? t('插件目录', 'Plugin folder') : spec.label, !directory),
      alert,
      pending && h('p', { role: 'status' }, t(`仅添加到本空间：${pending.name}。`, `Add ${pending.name} to this workspace only. `), spec.review),
      h('div', { className: 'wsa-row' }, cancel(), pending
        ? button('confirm', busy ? t('正在添加…', 'Adding…') : t('确认添加', 'Confirm add'), confirm, 'primary')
        : button('review', t('核对内容', 'Review'), review, 'primary')))
  }
  function row(item) {
    const asking = removing && pending.name === item.name
    let description = item.description
    if (kind === 'mcp' && item.transport) {
      const source = item.mirrored ? t('主端镜像', 'Main mirror') : item.removable ? t('空间专属', 'Private') : t('已有直连', 'Existing direct')
      const transport = item.transport === 'streamable-http' ? 'HTTP' : item.transport
      description = [source, transport, `mcp:${item.name}`].filter(Boolean).join(' · ')
    } else if ((kind === 'plugin' || kind === 'mcp') && typeof description === 'string') {
      description = description.split(' · ').map(part => {
        const [zh, en] = part.split(' / ')
        return en ? t(zh, en) : zh
      }).join(' · ')
    } else if (kind === 'local_tool') {
      // The host locale may differ from the language selected on this page.
      for (const pair of [['本空间专属 JS 工具', 'Workspace-only JS tool'],
        ['专属工具存储不可用或文件有改动。', 'Private tool storage unavailable or file changed.']]) {
        if (pair.includes(description)) description = t(...pair)
      }
    }
    return h('div', { className: 'wsa-row', key: item.name, 'data-private-name': item.name },
      h('div', { className: 'wsa-body' }, h('strong', null, item.name),
        h('p', null, [item.version, stateLabels[item.state], description].filter(Boolean).join(' · ')),
        asking && h('p', { role: 'status' }, t(`从本空间撤下 ${item.name}？`, `Remove ${item.name} from this workspace?`))),
      !locked && (kind === 'mcp' || kind === 'local_tool') && renderAccess?.(item),
      asking ? h(React.Fragment, null, cancel(),
        button('confirm-remove', busy ? t('正在撤下…', 'Removing…') : t('确认撤下', 'Confirm removal'), confirm, 'danger'))
        : !locked && item.removable === true && button('remove', t('撤下', 'Remove'), () => {
          setPending({ action: 'remove', name: item.name }); setError(null); setNotice('')
        }, '', { disabled: !!busy || editing || removing, 'aria-label': t(`撤下 ${item.name}`, `Remove ${item.name}`) }))
  }
  return h('section', { className: 'wsa-block', 'data-private-kind': kind, 'aria-label': spec.title, 'aria-busy': !!busy },
    h('div', { className: 'wsa-head' },
      h('div', { className: 'wsa-body' }, h('h3', null, spec.title), h('p', null, online&&!editing?t('仅影响当前空间。可在线获取，也可在本地添加。','Available only in this workspace. Install online or add locally.'):spec.help)),
      !editing && !removing && button('refresh', error ? t('重试', 'Retry') : online?t('刷新本地项','Refresh local items'):t('刷新', 'Refresh'), load),
      !locked && !editing && !removing && items && button('add', online?t('本地添加','Add locally'):t('新增', 'Add'), () => edit({ name: '' }), online?'':'primary')),
    online && h('div',{hidden:editing||removing},online),
    locked && h('p', { role: 'status' }, t('当前仅可查看专属项。', 'Workspace-only items are read-only.')),
    busy === 'list' && h('p', { role: 'status' }, t('正在加载列表…', 'Loading list…')),
    !editing && alert,
    notice && h('p', { role: 'status' }, notice === 'install' ? t('已添加到本空间。', 'Added to this workspace.') : t('已从本空间撤下。', 'Removed from this workspace.')),
    reload && h('p', { role: 'status' }, t('有更改待生效。请等对话空闲后手动重载本空间。', 'Changes pending. Reload this workspace when chats are idle.')),
    editing && form(),
    !online && !busy && !error && !editing && items?.length === 0 && h('p', null, locked ? t('暂无专属项。', 'No workspace-only items yet.') : t('暂无专属项。选择“新增”开始。', 'No workspace-only items yet. Select Add to get started.')),
    online && !!items?.length && h('strong',null,t('本地添加与已有项目','Local and existing items')),
    items?.map(row))
}
