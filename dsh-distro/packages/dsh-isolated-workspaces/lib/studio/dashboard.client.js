// Served directly by the space host. React and the scoped API belong to the workbench shell.

// The identity swatch can be any user color. Pick the higher-contrast ink (minimum 4.58:1).
function ink(color) {
  const [r, g, b] = color.slice(1).match(/../g).map(v => parseInt(v, 16) / 255)
    .map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4)
  return .2126 * r + .7152 * g + .0722 * b > .179 ? '#000' : '#fff'
}
const format = value => typeof value === 'string' ? value : JSON.stringify(value, null, 2)
function dashboardError(value,t) {
  const pair=/^([\u3400-\u9fff].+?) \/ ([A-Za-z].*)$/.exec(value)
  return pair?t(pair[1],pair[2]):value
}
// A flow run can fail after validation. Reuse its panel's vocabulary only on
// this path, so Dashboard never needs an enabled Flows module just to open.
async function flowError(value,t) {
  if(typeof value!=='string'||!t(false,true)||!/[\u3400-\u9fff]/.test(value))return value
  try {
    const {flowText}=import.meta.url.endsWith('.mjs')?await import('./flows.mjs'):await import('./flows.client.js')
    return flowText(value)
  } catch {return value}
}
function asInputs(fields, values, t) {
  const inputs = {}
  for (const f of fields) {
    const value = values[f.key]
    if (value === '') {
      if (f.required) throw Error(`${f.label}: ${t('必填', 'Required')}`)
      // Omitted values use the saved default. Clear a default explicitly with null.
      if (f.default !== undefined) inputs[f.key] = null
    } else if (f.type === 'json') {
      try { inputs[f.key] = JSON.parse(value) } catch { throw Error(`${f.label}: ${t('请检查 JSON', 'Invalid JSON')}`) }
    } else if (f.type === 'number') {
      if (!Number.isFinite(Number(value))) throw Error(`${f.label}: ${t('请填写数字', 'Expected a number')}`)
      inputs[f.key] = Number(value)
    } else inputs[f.key] = f.type === 'boolean' ? value === 'true' : value
  }
  return inputs
}

function Runner({ ui, flow }) {
  const { h, React, t, api, sessionId, btn, note, select, navigate, statuses, refreshRuns, running: busy, waitForRun: wait } = ui
  const [values, set] = React.useState(() => Object.fromEntries(flow.fields.map(f => [f.key,
    f.type === 'json' && f.default !== undefined ? JSON.stringify(f.default, null, 2) : String(f.default ?? '')])))
  const [preview, setPreview] = React.useState(null)
  const [run, setRun] = React.useState(null)
  const [error, fail] = React.useState('')
  function update(key, value) {
    set(old => ({ ...old, [key]: value }))
    setPreview(null); setRun(null); fail('')
  }
  async function fromFile(event, f) {
    const file = event.target.files?.[0]
    if (!file) return
    event.target.value = ''
    wait(t('正在读取本地文件…', 'Reading file…'))
    try {
      if (file.size > 96 * 1024) throw Error(t('文件超过 96 KiB', 'File exceeds 96 KiB'))
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      if (text.includes('\0') || (f.type === 'text' && text.length > 32768)) {
        throw Error(t('请选择不超过 32768 字符的文本', 'Choose text up to 32,768 characters'))
      }
      update(f.key, text)
    } catch (e) { fail(e.message); setPreview(null) } finally { wait('') }
  }
  function field(f) {
    const value = values[f.key], onChange = v => update(f.key, v)
    const props = { name: f.key, value, required: f.required, disabled: !!busy, onChange: e => onChange(e.target.value) }
    const title = f.label + (f.required ? t('（必填）', ' (required)') : '')
    if (f.type === 'boolean' || f.type === 'select') {
      const options = f.type === 'boolean' ? [['true', t('是', 'Yes')], ['false', t('否', 'No')]] : f.options.map(v => [v, v])
      return h('label', { key: f.key }, title, select(props, [['', t('未选择', 'Not selected')], ...options]))
    }
    if (f.type === 'number') return h('label', { key: f.key }, title, h('input', { ...props, type: 'number', step: 'any' }))
    return h('div', { key: f.key, className: 'wsx-stack' },
      h('label', null, title + (f.type === 'json' ? ' (JSON)' : ''),
        h('textarea', { ...props, rows: 3, maxLength: f.type === 'text' ? 32768 : 98304 })),
      h('label', { className: 'wsx-note' }, t('从 UTF-8 文件填入此项', 'Fill from UTF-8 file'),
        h('input', { type: 'file', accept: '.txt,.md,.json,.csv,text/*', disabled: !!busy,
          'aria-label': `${title} / ${t('选择文件', 'Choose file')}`, onChange: event => fromFile(event, f) })))
  }
  async function execute(action) {
    if (busy) return
    fail(''); setRun(null)
    wait(action === 'run' ? t('正在执行流程…', 'Running flow…') : t('正在校验输入…', 'Checking inputs…'))
    try {
      const inputs = asInputs(flow.fields, values, t)
      const result = await api({ action, id: flow.id, version: flow.version, inputs, sessionId })
      if (action === 'previewFlow') setPreview(result)
      else { setRun({...result.run,error:await flowError(result.run.error,t)}); setPreview(null); refreshRuns() }
    } catch (e) { fail(await flowError(e.message,t)); setPreview(null) } finally { wait('') }
  }
  return h('div', { className: 'wsx-stack', 'aria-busy': !!busy },
    flow.description && note(flow.description),
    flow.fields.length > 0 && note(t('预览仅校验输入。运行后，流程工坊会保存输入和结果。请勿填写密钥。', 'Preview only validates. Running a flow saves inputs and results in Flows. Do not enter secrets.')),
    ...flow.fields.map(field),
    error && h('div', { className: 'wsx-error', role: 'alert' }, error),
    preview && h('div', { role: 'status' },
      h('div', null, t('执行顺序：', 'Steps: '), preview.nodes.map(n => n.op).join(' → ')),
      note(t('依赖：', 'Dependencies: ') + (preview.dependencies.join(', ') || t('无', 'None')))),
    h('div', { className: 'wsx-row' }, busy ? h('span', { role: 'status' }, busy) :
      preview ? btn(t('确认运行', 'Run flow'), () => execute('run'), { className: 'wsx-primary' })
        : btn(t('预览步骤', 'Preview steps'), () => execute('previewFlow'), { className: 'wsx-primary' }),
      btn(t('前往流程工坊', 'Open flows'), () => navigate('flows'), { disabled: !!busy })),
    run && h('div', { role: 'status', className: 'wsx-stack' },
      h('strong', null, statuses[run.status] || run.status, ' ', h('code', null, run.id)),
      run.output !== undefined && h('pre', null, format(run.output)),
      run.error && h('div', { className: 'wsx-error' }, format(run.error)),
      (run.status !== 'done' || run.output?.excerpt !== undefined) && note(t('请到流程工坊查看详情或继续处理。', 'Open flows for details or to continue.'))))
}

function Editor({ ui, data, draft, edit, review, save, cancel, busy }) {
  const { h, t, labels, btn, select, note } = ui
  const patch = partial => edit({ ...draft, ...partial })
  const choices = keys => keys.map(k => [k, labels[k]])
  const names = { name: t('首页别名', 'Display name'), icon: t('图标（单字）', 'Mark (one character)'), color: t('识别色', 'Color'),
    home: t('起始页', 'Start page'), sidebar: t('常用入口', 'Pinned navigation'), quick: t('首页快捷操作', 'Quick actions'),
    panels: t('首页面板', 'Widgets'), flowIds: t('固定流程（最多 12 个）', 'Pinned flows (up to 12)'), shortcuts: t('页面快捷键', 'Page shortcuts') }
  function group(key, options) {
    const current = draft[key]
    const label = id => options.find(([k]) => k === id)?.[1] ?? `${id} (${t('不可用', 'Unavailable')})`
    const keys = [...new Set([...current, ...options.map(([k]) => k)])]
    function move(index, delta) {
      const next = [...current]
      next.splice(index + delta, 0, ...next.splice(index, 1))
      patch({ [key]: next })
    }
    return h('fieldset', {className:'wsx-panel'}, h('legend', null, names[key]),
      !keys.length && note(t('暂无可选流程', 'No available flows')),
      ...keys.map((id, i) => {
        const checked = current.includes(id), name = label(id)
        const shift = delta => {
          const text = delta < 0 ? t('上移', 'Up') : t('下移', 'Down')
          return btn(text, () => move(i, delta), { disabled: i + delta < 0 || i + delta >= current.length,
            'aria-label': `${text} ${name}` })
        }
        return h('div', { key: id, className: 'wsx-row' },
          h('label', { className: 'desk-option desk-grow' }, h('input', { type: 'checkbox', checked, name: `${key}.${id}`,
            disabled: key === 'flowIds' && !checked && current.length >= 12,
            onChange: () => patch({ [key]: checked ? current.filter(k => k !== id) : [...current, id] }) }), name),
          checked && shift(-1), checked && shift(1))
      }))
  }
  const nav = ['dashboard', ...data.defaults.sidebar]
  const shortcuts = Array.from({ length: 9 }, (_, i) => `Alt+Shift+${i + 1}`)
  return h('div', { className: 'wsx-stack' },
    note(t('仅改变本空间布局。别名不会重命名空间，未固定的入口在“更多”中。', 'Only this layout changes. The alias does not rename the space. Other pages stay under More.')),
    h('div', { className: 'desk-options' },
      ...['name', 'icon', 'color'].map(k => h('label', { key: k }, names[k], h('input', { name: k, value: draft[k],
        type: k === 'color' ? 'color' : 'text', maxLength: k === 'name' ? 48 : undefined,
        onChange: e => patch({ [k]: k === 'icon' ? [...e.target.value].slice(0, 1).join('') : e.target.value }) }))),
      h('label', null, names.home, select({ name: 'home', value: draft.home, onChange: e => patch({ home: e.target.value }) }, choices(nav)))),
    h('div', { className: 'wsx-grid' }, group('sidebar', choices(data.defaults.sidebar)), group('quick', choices(data.defaults.sidebar))),
    h('div', { className: 'wsx-grid' }, group('panels', choices(data.defaults.panels)),
      group('flowIds', data.flows.map(f => [f.id, `${f.name} v${f.version}`]))),
    h('fieldset', { className: 'desk-options wsx-panel' }, h('legend', null, names.shortcuts), ...nav.map(key =>
      h('label', { key }, labels[key], select({ name: `shortcuts.${key}`, value: draft.shortcuts[key] || '', onChange: e => {
        const next = { ...draft.shortcuts }
        if (e.target.value) next[key] = e.target.value
        else delete next[key]
        patch({ shortcuts: next })
      } }, [['', t('未分配', 'Not set')], ...shortcuts.map(s => [s, s])])))),
    review && h('div', { role: 'status', className: 'wsx-stack' },
      review.length ? h('strong', null, t('确认变更', 'Review changes')) : note(t('没有变更', 'No changes')),
      ...review.map(({ key, before, after }) => h('div', { key }, names[key], ': ', JSON.stringify(before), ' → ', JSON.stringify(after)))),
    h('div', { className: 'wsx-row' },
      btn(review?.length ? t('保存首页', 'Save layout') : t('预览变更', 'Review changes'), save, { className: 'wsx-primary', disabled: busy || review?.length === 0 }),
      btn(t('恢复默认草稿', 'Use defaults'), () => edit(data.defaults)), btn(t('取消', 'Cancel'), cancel)))
}

function Desk({ React, h, api, sessionId, spaceId, lang, notify, navigate }) {
  const t = (zh, en) => lang === 'en' ? en : zh
  const [data, setData] = React.useState(null)
  const [draft, setDraft] = React.useState(null)
  const [review, setReview] = React.useState(null)
  const [selected, choose] = React.useState('')
  const [error, fail] = React.useState('')
  const [busy, wait] = React.useState('')
  const [running, waitForRun] = React.useState('')
  const epoch = React.useRef(0)
  const labels = { dashboard: t('首页', 'Dashboard'), roles: t('角色库', 'Roles'), presets: t('预设', 'Presets'),
    flows: t('流程工坊', 'Flows'), knowledge: t('知识与记忆', 'Knowledge'), forms: t('运行流程', 'Run a flow'), history: t('最近运行', 'Recent runs') }
  const statuses = { done: t('已完成', 'Completed'), paused: t('已暂停', 'Paused'), failed: t('失败', 'Failed'), running: t('执行中', 'Running') }
  const btn = (label, onClick, props) => h('button', { type: 'button', onClick, ...props }, label)
  const select = (props, options) => h('select', props, ...options.map(([key, label]) => h('option', { key, value: key }, label)))
  const note = text => h('div', { className: 'wsx-note' }, text)
  const edit = next => { setDraft(next); setReview(null); fail('') }
  async function request(action = 'list') {
    const id = ++epoch.current
    fail(''); wait(action === 'list' ? t('正在读取首页…', 'Loading dashboard…') : t('正在处理布局…', 'Checking layout…'))
    try {
      if (action !== 'list') {
        const res = await api({ action, revision: data.revision, ...(action === 'undo' ? {} : { config: draft }) })
        if (id !== epoch.current) return
        if (action === 'preview') { setReview(res.changes); return }
        edit(null); setData(null)
        notify?.(t('首页布局已更新', 'Layout updated'))
      }
      const res = await api({ action: 'list' })
      if (epoch.current === id) setData(res)
    } catch (e) { if (epoch.current === id) fail(e.message) }
    finally { if (epoch.current === id) wait('') }
  }
  React.useEffect(() => { request(); return () => { epoch.current++ } }, [])
  const notice = error && h('div', { role: 'alert', className: 'wsx-error' }, dashboardError(error,t))
  if (!data) return h('div', { className: 'wsx-row', role: 'status' }, notice, busy || btn(t('重试', 'Retry'), () => request()))
  const config = draft ?? data.config
  const ui = { React, h, api, sessionId, t, labels, statuses, btn, select, note, navigate, running, waitForRun,
    refreshRuns: () => request() }
  const go = key => btn(labels[key], () => navigate(key))
  function panel(key) {
    const target = ['history', 'forms'].includes(key) ? 'flows' : key
    const row = (...children) => h('section', { key, className: 'wsx-stack wsx-panel' + (target==='flows'?' desk-wide':''), 'aria-label': labels[key] }, ...children)
    if (data.unavailable.includes(target)) return row(h('div', { className: 'wsx-row' }, go(target), note(t('暂时不可用，请刷新重试。', 'Unavailable. Refresh to retry.'))))
    if (key === 'history') return row(h('div', { className: 'wsx-row' }, h('strong', { className: 'desk-grow' }, labels.history), go('flows')),
      !data.runs.length && note(t('还没有运行记录', 'No runs yet')),
      ...data.runs.map(run => h('div', { key: run.id, className: 'wsx-row' },
        h('span', { className: 'desk-grow' }, run.name, ` v${run.version}`), statuses[run.status] ?? run.status,
        h('time', { dateTime: run.updatedAt }, new Date(run.updatedAt).toLocaleString(lang)))))
    if (key === 'forms') {
      const byId = id => data.flows.find(f => f.id === id)
      const flow = byId(selected) || config.flowIds.map(byId).find(Boolean) || data.flows[0]
      if (!flow) return row(note(t('先在流程工坊创建或启用一个流程。', 'Create or enable a flow first.')), go('flows'))
      return row(h('label', null, labels.forms, select({ name: 'flow', value: flow.id, disabled: !!running, onChange: e => choose(e.target.value) },
        data.flows.map(f => [f.id, `${f.name} v${f.version} / ${f.id}`]))),
      !!config.flowIds.length && h('div', { className: 'wsx-row' }, ...config.flowIds.map(id => btn(byId(id)?.name || `${id} (${t('不可用', 'Unavailable')})`,
        () => choose(id), { key: id, disabled: !!running || !byId(id), 'aria-pressed': id === flow.id }))),
      h(Runner, { key: `${flow.id}:${flow.version}`, ui, flow }))
    }
    const { presets: p, knowledge: k } = data
    const stat = key === 'presets' ? t(`共 ${p.count} 个，已注册 ${p.registered} 个`, `${p.registered} of ${p.count} registered`)
      : !k.enabled ? t('未启用', 'Disabled') : t(`资料 ${k.referenceCount} 份，规则 ${k.ruleCount} 条，待审 ${k.pendingCount} 条`,
        `${k.referenceCount} references, ${k.ruleCount} rules, ${k.pendingCount} pending`)
    return row(h('div', { className: 'wsx-row' }, go(key), note(stat)))
  }
  const title = config.name || data.spaceName
  return h('div', { className: 'dshws-next-studio wsx-stack wsx-desk' },
    h('header', { className: 'dshws-next-head' },
      h('div', { 'aria-hidden': true, className: 'dshws-card-icon', style: { backgroundColor: config.color, color: ink(config.color) } }, config.icon || [...title][0]),
      h('div', { className: 'dshws-card-body' }, h('h2', null, title),
        h('p', null, config.name && `${data.spaceName} / `, h('code', null, spaceId || data.spaceId))),
      !draft && btn(t('自定义首页', 'Customize'), () => edit(data.config), { disabled: !!busy || !!running }),
      !draft && data.canUndo && btn(t('撤销上次布局', 'Undo layout'), () => request('undo'), { disabled: !!busy || !!running }),
      !draft && btn(t('刷新', 'Refresh'), () => request(), { disabled: !!busy || !!running })),
    busy && h('div', { role: 'status' }, busy),
    draft ? h('fieldset', { disabled: !!busy }, h(Editor, { ui, data, draft, edit, review, busy: !!busy,
      save: () => request(review?.length ? 'save' : 'preview'), cancel: () => edit(null) }), notice) :
      h(React.Fragment, null, notice,
        !!config.quick.length && h('nav', { className: 'wsx-row', 'aria-label': t('快捷操作', 'Quick actions') }, ...config.quick.map(key =>
          btn(h(React.Fragment, null, labels[key], config.shortcuts[key] && h('kbd', null, config.shortcuts[key])), () => navigate(key), { key }))),
        !config.quick.length && !config.panels.length && note(t('自定义首页以添加面板或快捷操作。', 'Choose Customize to add widgets or actions.')),
        h('div',{className:'desk-panels'},config.panels.map(panel))))
}

export default function Panel(props) {
  return props.h(Desk, { ...props, key: JSON.stringify([props.spaceId, props.sessionId]) })
}
