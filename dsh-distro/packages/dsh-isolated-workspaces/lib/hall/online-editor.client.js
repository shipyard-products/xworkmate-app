// The parent owns the workspace boundary, the surrounding section and access switches.
export default function OnlineEditor(props) {
  return props.h(OnlineList, { ...props, key: `${props.kind}:${!!props.readOnly}` })
}

// Keep npm registry/package URLs on the stdio path, as in online-assets.js.
const isRemote = source => /^https:\/\/(?!(?:github\.com|registry\.npmjs\.org|registry\.npmmirror\.com|(?:www\.)?npmjs\.com\/package)\/)/i.test(source || '')

function OnlineList({ React, h, kind, lang, api, readOnly, onChanged, renderAccess }) {
  const t = (zh, en) => lang === 'en' ? en : zh
  const localize = text => {
    const pair = String(text).split(' / ')
    return pair.length === 2 && /[\u3400-\u9fff]/.test(pair[0]) ? t(...pair) : text
  }
  const github = kind === 'skill' || kind === 'local_tool', mcp = kind === 'mcp'
  const canUpdate = item => !!item.version && !(mcp && (item.transport === 'streamable-http' || item.version === 'remote' || isRemote(item.source)))
  const catalog = github ? 'GitHub' : mcp ? 'MCP Registry' : t('插件社区', 'Plugin catalog')
  const [items, setItems] = React.useState(null)
  const [restricted, setRestricted] = React.useState(false)
  const [updates, setUpdates] = React.useState([])
  const [browse, setBrowse] = React.useState(false)
  const [filters, setFilters] = React.useState({})
  const [results, setResults] = React.useState(null)
  const [draft, setDraft] = React.useState(null)
  const [versions, setVersions] = React.useState(null)
  const [bins, setBins] = React.useState([])
  const [pending, setPending] = React.useState(null)
  const [busy, setBusy] = React.useState('list')
  const [notice, setNotice] = React.useState('')
  const [reload, setReload] = React.useState(false)
  const [error, setError] = React.useState(null)
  const active = React.useRef(null)
  const errorId = React.useId()
  const locked = !!readOnly || restricted
  const remote = mcp && isRemote(draft?.source?.trim())
  const state = { loaded: t('已加载', 'Loaded'), disabled: t('已停用', 'Disabled'), saved: t('已保存', 'Saved'), error: t('加载失败', 'Load failed') }
  const actionText = {
    install: t('安装', 'Install'), update: t('更新', 'Update'), rollback: t('回退', 'Roll back'),
    enable: t('启用', 'Enable'), disable: t('停用', 'Disable'), remove: t('卸载', 'Uninstall'),
  }
  const progress = {
    list: t('正在读取已安装项…', 'Loading installed items…'), search: t('正在搜索…', 'Searching…'),
    updates: t('正在检查更新…', 'Checking for updates…'), versions: t('正在查询版本…', 'Fetching versions…'),
    preview: t('正在核对来源与版本…', 'Checking source and version…'),
  }
  const problems = {
    source: t('请填写来源。', 'Enter a source.'), repository: t('请填写公开仓库。', 'Enter a public repository.'),
    args: t('参数应为 JSON 字符串数组。', 'Enter a JSON array of strings.'),
    request: t('未收到有效回执，请刷新后核对。', 'Invalid response. Refresh to check the current state.'),
  }
  const risk = remote
    ? t('启用后会连接远程服务，可能向其发送数据。请核对地址，不要填写密钥。', 'Enabling connects to a remote service that may receive data. Check the URL and omit secrets.')
    : t('第三方扩展可能执行代码或改变对话行为。请先核对来源和版本，只安装可信内容，不要填写密钥。',
      'Third-party extensions may run code or change chat behavior. Verify the source and version. Install only trusted content and omit secrets.')

  function clear() { setPending(null); setError(null); setNotice('') }
  function edit(next) {
    clear(); setDraft(next); setVersions(null); setBins([])
  }
  async function request(payload) {
    if (active.current || (locked && payload.action !== 'list')) return
    const { action } = payload
    active.current = payload
    setBusy(action); setError(null); setNotice('')
    try {
      const result = await api({ kind, ...payload })
      if (active.current !== payload) return
      const valid = action === 'preview' ? result?.preview?.name && result.preview.source
        : action === 'versions' ? Array.isArray(result?.versions) : Array.isArray(result?.items)
      if (!result?.ok || !valid) { setError({ code: 'request' }); setPending(null); return }
      if (action === 'search') setResults({ page: payload.page, rows: result.items, more: result.more })
      else if (action === 'versions') setVersions(result.versions)
      else if (action === 'updates') { setUpdates(result.items); setNotice(action) }
      else if (action === 'preview') {
        const { preview, token } = result
        setBins(preview.bins || [])
        setPending({ action: payload.update ? 'update' : 'install', preview, token })
      } else {
        setItems(result.items); setUpdates([]); setRestricted(result.readOnly === true)
        if (result.needsReload) setReload(true)
        edit(null); setBrowse(false); setResults(null)
        if (action !== 'list') setNotice(action)
        onChanged?.(result)
      }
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
  }, []) // Inline parent callbacks change on every read. Only the keyed mount loads.

  const invalid = code => setError({ code })
  function search(page) {
    const source = filters.repository?.trim()
    if (kind === 'local_tool' && !source) return invalid('repository')
    return request({ action: 'search', page, lang: lang === 'en' ? 'en' : 'zh', query: filters.query?.trim() || '', ...(source && { source }) })
  }
  function preview() {
    const source = draft.source?.trim(), version = draft.version?.trim()
    if (!source) return invalid('source')
    const payload = { action: 'preview' }
    if (version && !remote) payload.version = version
    if (draft.update) return request({ ...payload, name: draft.name, update: true })
    payload.source = source
    if (github && draft.path?.trim()) payload.path = draft.path.trim()
    if ((mcp || kind === 'local_tool') && draft.name?.trim()) payload.name = draft.name.trim()
    if (mcp && !remote) {
      if (draft.bin?.trim()) payload.bin = draft.bin.trim()
      if (draft.args?.trim()) {
        try { payload.args = JSON.parse(draft.args) } catch { return invalid('args') }
        if (!Array.isArray(payload.args) || payload.args.some(arg => typeof arg !== 'string')) return invalid('args')
      }
    }
    return request(payload)
  }
  function confirm(event) {
    if (event?.detail > 1 || !pending || locked || (pending.preview && !pending.token)) return
    const target = pending.preview ? { token: pending.token } : { name: pending.name, ...(pending.expected && {expected:pending.expected}) }
    return request({ action: pending.action, ...target, confirmed: true })
  }
  const button = (id, label, onClick, style = '', extra = {}) => h('button', {
    type: 'button', key: id, 'data-online-action': id, disabled: !!busy, onClick,
    className: 'dshws-btn' + (style ? ` dshws-btn-${style}` : ''), ...extra,
  }, label)
  const cancel = () => button('cancel', t('取消', 'Cancel'), () => edit(null))
  const submit = () => button('confirm', t(`确认${actionText[pending.action]}`, `Confirm: ${actionText[pending.action]}`), confirm,
    pending.action === 'remove' ? 'danger' : 'primary')
  function field(name, label, placeholder = '', options, required = false) {
    const searching = !draft, model = draft || filters
    const props = {
      name, placeholder, required, value: model[name] || '', autoComplete: 'off', spellCheck: false,
      disabled: !!busy || (!!draft?.update && name !== 'version'), autoFocus: name === (searching ? 'query' : draft.update ? 'version' : 'source'),
      'aria-invalid': error?.code === name, 'aria-describedby': error?.code === name ? errorId : undefined,
      onChange: e => {
        const next = { ...model, [name]: e.target.value }
        clear()
        if (searching) { setFilters(next); setResults(null) }
        else if (name === 'source') edit({ ...next, bin: '', args: '', version: '', catalogVersion:null, requiresConfig: false })
        else {
          if (name === 'version') { next.bin = ''; setBins([]) }
          setDraft(next)
        }
      },
    }
    return h('label', null, label, required && ' *', options?.length
      ? h('select', { ...props, className: 'dshws-select' }, h('option', { value: '' }, placeholder),
        options.map(value => h('option', { key: value, value }, value)))
      : h('input', { ...props, className: 'dshws-input', type: name === 'query' ? 'search' : 'text' }))
  }

  const versionText = item => mcp && item.version === 'remote' ? t('远程直连', 'Remote connection') : item.version
  const location = item => [item.source, item.path, versionText(item), item.transport].filter(Boolean).join(' · ')
  const config = t('此项需要额外配置。', 'Additional configuration is required.')
  function catalogView() {
    return h('form', { className: 'wsa-form', noValidate: true, onSubmit: e => { e.preventDefault(); search(1) } },
      h('div', { className: 'wsa-online-fields' },
        github && field('repository', t('公开 GitHub 仓库', 'Public GitHub repository'), kind === 'skill' ? 'anthropics/skills' : 'owner/repo', null, kind === 'local_tool'),
        field('query', t(`搜索${catalog}`, `Search ${catalog}`), t('名称或关键词', 'Name or keyword')),
        button('search', t('搜索', 'Search'), e => { e?.preventDefault?.(); return search(1) }, 'primary', { type: 'submit' })),
      h('p', null, risk),
      results && h(React.Fragment, null,
        !results.rows.length && h('p', { role: 'status' }, t('没有匹配项，请尝试其他关键词或指定来源。', 'No matches. Try another query or enter a source.')),
        !!results.rows.length && h('div', { className: 'wsa-list', key: results.page }, results.rows.map((item, i) =>
          h('div', { className: 'wsa-row', key: i, 'data-online-source': item.source },
            h('div', { className: 'wsa-body' }, h('strong', null, item.title || item.name || item.source),
              h('p', null, location(item)), item.description && item.description !== item.path && h('p', null, item.description), item.requiresConfig && h('p', null, config)),
            button('choose', t('选择', 'Choose'), () => edit({ source: item.source, path: item.path, name: item.name,
              version: item.version, catalogVersion:github?null:item.version, requiresConfig: item.requiresConfig }))))),
        (results.page > 1 || results.more) && h('div', { className: 'wsa-row' },
          results.page > 1 && button('prev', t('上一页', 'Previous'), () => search(results.page - 1)),
          t(`第 ${results.page} 页`, `Page ${results.page}`), results.more && button('next', t('下一页', 'Next'), () => search(results.page + 1)))))
  }
  function review(plan) {
    const detail = (label, value) => value != null && value !== '' && h('div', null, h('dt', null, label), h('dd', null, value))
    return h('div', { className: 'wsa-online-review', 'data-online-preview': plan.name, role: 'group', 'aria-label': t('核对变更', 'Review changes') },
      h('strong', null, t(`仅在本空间${actionText[pending.action]}：`, `${actionText[pending.action]} in this workspace only: `), plan.name),
      plan.description && h('p', null, plan.description),
      h('dl', null, detail(t('来源', 'Source'), plan.source), detail(t('路径', 'Path'), plan.path),
        detail(t('仓库', 'Repository'), plan.repository), detail(t('目录收录版本', 'Catalog version'), draft.catalogVersion),
        detail(t('npm 最新版本', 'npm latest'), plan.latest), detail(t('当前安装版本','Installed version'),draft.current),
        detail(t('版本', 'Version'), versionText(plan)), detail(t('跟踪引用', 'Tracked ref'), plan.ref),
        detail(t('直接依赖数', 'Direct dependencies'), plan.dependencies), detail(t('运行环境', 'Runtime requirements'), plan.engines && JSON.stringify(plan.engines)),
        detail(t('文件数', 'Files'), plan.fileCount), detail(t('完整性', 'Integrity'), plan.integrity),
        detail(t('连接方式', 'Transport'), plan.transport), detail(t('启动入口', 'Executable'), plan.bin),
        mcp && !remote && detail(t('启动参数', 'Arguments'), JSON.stringify(plan.args || []))),
      (mcp || kind === 'local_tool') && h('p', null, t('安装不改变对话权限，请在已安装项中单独授权。', 'Installation does not change chat access. Grant it separately in the installed list.')),
      plan.needsReload && h('p', null, t('确认后可能立即运行或连接。版本切换后建议空闲时重载本空间。', 'May run or connect immediately. Reload the workspace when idle after switching versions.')),
      plan.warnings?.map((warning, i) => h('p', { key: i }, localize(warning))),
      !pending.token && h('p', { role: 'alert' }, bins.length ? t('请选择启动入口，再重新预览。', 'Select an executable and preview again.') : problems.request))
  }
  function sourceView() {
    const source = draft.source?.trim()
    return h('div', { className: 'wsa-form', role: 'group', 'aria-label': t('安装来源', 'Installation source') },
      draft.update && h('strong', null, t(`更新 ${draft.name}，当前版本 ${draft.current}`, `Update ${draft.name} from ${draft.current}`)),
      h('div', { className: 'wsa-online-fields' },
        field('source', github ? t('公开 GitHub 仓库或链接', 'Public GitHub repository or URL') : mcp ? t('npm 包名、仓库链接或 HTTPS 端点', 'npm package, repository URL or HTTPS endpoint') : t('npm 包名或链接、GitHub 仓库链接', 'npm package, package URL or GitHub URL'),
          github ? 'owner/repo' : '@scope/name', null, true),
        github && field('path', kind === 'skill' ? t('技能子目录', 'Skill folder') : t('工具文件', 'Tool file'), kind === 'skill' ? 'skills/review' : 'tools/review.mjs'),
        !draft.update && (mcp || kind === 'local_tool') && field('name', t('本地名称', 'Local name'), kind === 'local_tool' ? 'spacejs_review' : 'my-mcp')),
      !remote && h('div', { className: 'wsa-online-fields' },
        field('version', github ? t('分支、标签或提交', 'Branch, tag or commit') : t('指定版本', 'Target version'),
          github ? t('默认引用', 'Default ref') : 'latest', versions?.length && draft.version && !versions.includes(draft.version) ? [draft.version, ...versions] : versions),
        !github && button('versions', t('查询版本', 'List versions'), () => source ? request({ action: 'versions', source }) : invalid('source')),
        mcp && !draft.update && field('bin', t('启动入口', 'Executable'), t('自动识别', 'Auto-detect'), bins),
        mcp && !draft.update && field('args', t('非敏感启动参数（JSON）', 'Non-secret arguments (JSON)'), '["--stdio"]')),
      versions?.length === 0 && h('p', { role: 'status' }, t('未查到可选版本，可手动填写。', 'No versions found. Enter a version manually.')),
      !github && /^https:\/\/github\.com\//i.test(source) && h('p',null,t('从仓库根目录识别包名，安装对应的 npm 发行版，不编译源码。','Resolves the repository root to a published npm package. Does not build source.')),
      draft.requiresConfig && h('p', null, config), h('p', null, risk),
      pending?.preview && review(pending.preview),
      h('div', { className: 'wsa-row' }, cancel(), pending?.token ? submit() : button('preview', t('预览', 'Preview'), preview, 'primary')))
  }
  function row(item) {
    const check = canUpdate(item) && updates.find(entry => entry.name === item.name)
    const asking = pending && pending.name === item.name && !pending.preview
    const change = action => button(action, actionText[action], () => {
      edit(null); setBrowse(false); setPending({ action, name: item.name,expected:item.expected })
    }, '', { 'aria-label': `${actionText[action]} ${item.name}` })
    return h('div', { className: 'wsa-row', key: item.name, 'data-online-name': item.name },
      h('div', { className: 'wsa-body' }, h('strong', null, item.name),
        h('p', null, [state[item.state], location(item)].filter(Boolean).join(' · ')),
        item.description && h('p', null, localize(item.description)),
        check && h('p', null, check.error ? localize(check.error) : check.updateAvailable && check.latest ? t(`可更新到 ${check.latest}`, `Update available: ${check.latest}`) :
          check.updateAvailable === false ? t('没有可用更新', 'No updates available') : t('未能确定最新版本', 'Latest version unknown')),
        asking && h('p', { role: 'status' }, t(`仅在本空间${actionText[pending.action]} ${item.name}？`, `${actionText[pending.action]} ${item.name} in this workspace only?`),
          pending.action === 'rollback' && ` ${item.version} → ${item.previous}`,
          ['enable', 'rollback'].includes(pending.action) && t(' 启用后可能执行第三方代码或连接远程服务。', ' May run third-party code or connect to remote services.'))),
      !locked && (mcp || kind === 'local_tool') && renderAccess?.(item),
      !locked && (asking ? h(React.Fragment, null, cancel(), submit()) : !pending && !draft && h(React.Fragment, null,
        canUpdate(item) && button('update', actionText.update, () => {
          setBrowse(false); edit({ update: true, name: item.name, source: item.source, path: item.path, current: item.version })
        }), item.previous && change('rollback'), change(item.enabled ? 'disable' : 'enable'), change('remove'))))
  }
  return h('div', { className: 'wsa-online', 'data-online-kind': kind, 'aria-busy': !!busy },
    h('div', { className: 'wsa-head' },
      h('div', { className: 'wsa-body' }, h('strong', null, t('在线安装', 'Online installs')),
        items && h('p', null, items.length ? t(`本空间已安装 ${items.length} 项。`, `${items.length} installed in this workspace.`) : t('本空间尚未在线安装。', 'No online installs in this workspace yet.'))),
      !draft && !pending && h(React.Fragment, null,
        !browse && button('refresh', error ? t('重试', 'Retry') : t('刷新在线项', 'Refresh online items'), load),
        !locked && !browse && items?.some(canUpdate) && button('updates', t('检查更新', 'Check updates'), () => request({ action: 'updates' })),
        !locked && items && button('direct', t('指定来源', 'Enter source'), () => { setBrowse(false); edit({}) }),
        !locked && items && button('browse', browse ? t('收起搜索', 'Close search') : t('在线搜索', 'Browse online'), () => {
          clear(); setBrowse(!browse)
        }, browse ? '' : 'primary', { 'aria-expanded': browse }))),
    locked && h('p', { role: 'status' }, t('当前仅可查看已安装项。', 'Installed items are read-only.')),
    !locked && (draft ? sourceView() : browse && catalogView()),
    busy && h('p', { role: 'status' }, progress[busy] || t(`正在${actionText[busy]}…`, `${actionText[busy]} in progress…`)),
    error && h('p', { role: 'alert', id: errorId }, error.detail ? localize(error.detail) : problems[error.code]),
    notice && h('p', { role: 'status' }, notice === 'updates' ? t('已检查更新，未更改安装项。', 'Update check finished. No changes made.') : t(`${actionText[notice]}完成。`, `${actionText[notice]} complete.`)),
    reload && h('p', { role: 'status' }, t('请等对话空闲后手动重载本空间。', 'Reload this workspace when chats are idle.')),
    items?.map(row))
}
