// Browser ESM. A local status read is the only action on entry. Changing a field
// invalidates the review; a new check never reuses an old confirmation token.
const updateMessages = {
  '本地文件操作失败，请检查目录权限、文件占用和磁盘空间。':'Local file operation failed. Check permissions, open files and free disk space.',
  '版本格式不受支持。':'Unsupported version format.',
  '请填受信任的 HTTPS 源地址，不含账号、密码、参数或片段。':'Enter a trusted HTTPS registry without credentials, query parameters or fragments.',
  '此源未在桌面配置的 hall-update-sources.json 中授权。':'Registry not approved in the desktop profile’s hall-update-sources.json.',
  '源未返回可用内容。':'Registry returned no usable content.',
  '响应超过大小限制。':'Response exceeds the size limit.',
  '连接超时。':'Connection timed out.',
  '连接失败或发生重定向。':'Connection failed or was redirected.',
  '源返回的包名或版本表不匹配。':'Registry package name or version list mismatch.',
  '源缺少匹配的版本和 SHA-512 摘要。':'Registry lacks a matching version and SHA-512 digest.',
  '该通道没有可用版本。':'No version available on this channel.',
  '私有源版本摘要未授权或已变更。':'Private registry digest changed or not approved.',
  '镜像与独立来源的摘要不一致。':'Mirror digest differs from the independent source.',
  '暂时没有独立来源可核对镜像摘要。':'No independent source available to verify the mirror digest.',
  '下载包 SHA-512 不匹配。':'Downloaded package SHA-512 mismatch.',
  '压缩包损坏或展开后过大。':'Archive is corrupt or too large when unpacked.',
  '归档字段格式不受支持。':'Unsupported archive field format.',
  '归档头损坏，或含链接、目录及扩展条目。':'Invalid archive header or unsupported links, folders or extended entries.',
  '归档路径不安全。':'Unsafe archive path.',
  '归档含超出插件范围的文件。':'Archive contains files outside the plugin scope.',
  '归档路径重复或大小写冲突。':'Duplicate or case-conflicting archive paths.',
  '文件数量或大小超限。':'File count or size exceeds the limit.',
  '归档尾部异常。':'Invalid archive trailer.',
  '文件缺失、过大或路径含联接。':'Missing or oversized file, or junction in its path.',
  '安装目录异常或经过联接。':'Invalid installation folder or junction in its path.',
  '无法定位桌面档案。':'Desktop profile not found.',
  '未找到启用的桌面插件声明。':'No enabled desktop plugin declaration found.',
  '开发版或非标准依赖，仅支持检查。':'Development or nonstandard dependency. Check only.',
  '找不到已安装的插件。':'Installed plugin not found.',
  '开发联接或来源未知的联接，仅支持检查。':'Development or unknown junction. Check only.',
  '开发目录，仅支持检查。':'Development folder. Check only.',
  '本地包身份或版本异常。':'Invalid local package identity or version.',
  '虚拟仓路径与安装版本不符。':'Virtual store path differs from the installed version.',
  '插件包身份、版本或入口不匹配。':'Plugin package identity, version or entry point mismatch.',
  '依赖或宿主要求已变，请由插件管理器升级。':'Dependencies or host requirements changed. Upgrade in the plugin manager.',
  '包包含不支持的安装钩子。':'Package contains unsupported install hooks.',
  '更新包缺少大厅或插件入口。':'Hall or plugin entry point missing from the update.',
  '插件目录嵌套过深。':'Plugin directory nesting exceeds the limit.',
  '插件文件过多。':'Too many plugin files.',
  '插件含本地配置、开发目录或私有依赖，仅支持检查。':'Local configuration, development directory or private dependencies detected. Check only.',
  '插件中存在联接或异常文件，仅支持检查。':'Junction or abnormal plugin file detected. Check only.',
  '插件声明不唯一或不支持安全替换。':'Plugin declaration ambiguous or unsafe to replace.',
  '更新声明校验失败。':'Update declaration verification failed.',
  '更新入口已变更，停止替换。':'Update entry changed. Replacement stopped.',
  '桌面配置已变更，请重新检查。':'Desktop settings changed. Check again.',
  '主端重启超时。':'Main app restart timed out.',
  '主端未启动。':'Main app did not start.',
  '未收到主端插件加载回执。':'No plugin activation receipt from the main app.',
  '主端插件回执与版本或进程不一致。':'Plugin activation receipt does not match the version or process.',
  '主端重启失败。':'Main app restart failed.',
  '大厅已关闭，已取消安装。':'Hall closed. Installation canceled.',
  '本地安装已变化，请重新检查。':'Local installation changed. Check again.',
  '暂存校验失败。':'Staging verification failed.',
  '备份校验失败。':'Backup verification failed.',
  '新插件校验失败。':'New plugin verification failed.',
  '重启后版本或文件核对失败。':'Version or file verification failed after restart.',
  '旧版备份已变更。':'Previous backup changed.',
  '临时目录已占用。':'Temporary folder already in use.',
  '插件入口被占用。':'Plugin entry point in use.',
  '回退后校验失败。':'Rollback verification failed.',
  '存在更新锁：操作尚未结束或上次更新中断，请先核对安装与备份。':'Update locked: an operation is in progress or was interrupted. Verify installation and backups first.',
  '磁盘与当前大厅不一致，请完全退出后重新打开。':'Installed files differ from the running hall. Fully quit and reopen.',
  '请从支持主端重启的独立大厅安装。':'Install from the independent hall with main app restart support.',
  '更新仅限大厅手动操作。':'Only manual updates from the hall are supported.',
  '已有更新操作正在执行。':'An update is already running.',
  '私有源未预置匹配此版本的 SHA-512 摘要。':'No matching SHA-512 digest configured for this private registry version.',
  '请重新检查并确认更新。':'Check again and confirm the update.',
  '安装状态已变更，请重新检查。':'Installation status changed. Check again.',
}
function registryMessage(message) {
  if (typeof message !== 'string') return message
  if (Object.hasOwn(updateMessages,message)) return updateMessages[message]
  // Mirror failures can be joined in one error, each prefixed by its source key.
  return message.replace(/(^| )((?:npm|npmmirror|tencent|private): )([^。]+。)/g,
    (_,space,source,detail) => space + source + (Object.hasOwn(updateMessages,detail) ? updateMessages[detail] : detail))
}
export default function Panel({ React, h, api, lang, notify }) {
  const t = (zh, en) => lang === 'en' ? en : zh
  const message = value => lang === 'en' ? registryMessage(value) : value
  const [state, setState] = React.useState({})
  const [task, setTask] = React.useState('status')
  const [error, setError] = React.useState('')
  const [options, setOptions] = React.useState({ source: 'auto', prerelease: false, registry: '' })
  const [reviewed, setReviewed] = React.useState(false)
  const busy = !!task || !!state.busy
  const sources = {
    auto: t('自动 · npm 官方优先，失败后换镜像', 'Automatic · npm, then mirrors'),
    npm: t('npm 官方', 'npm registry'), npmmirror: 'npmmirror', tencent: t('腾讯镜像', 'Tencent mirror'),
    private: t('受信任的私有源', 'Trusted private registry'),
  }
  const outcomes = {
    installed: t('主端已加载新版本。下次完全退出再打开时，大厅与托盘将切换到新版。', 'Main loaded the update. The hall and tray will switch on the next full launch.'),
    failed: t('未完成安装，请核对当前状态。', 'Installation incomplete. Review the current state.'),
    rolledBack: t('更新失败，已恢复原版并核对文件。', 'Update failed. The previous files were restored and verified.'),
    restartFailed: t('已恢复原版文件，未能确认主端重启。', 'Previous files restored. Main restart not verified.'),
    recoveryRequired: t('自动回退未完成，请保留备份和更新锁，按恢复说明核对。', 'Automatic rollback incomplete. Keep the backup and lock for recovery.'),
  }
  function change(patch) {
    setOptions({ ...options, ...patch }); setError(''); setReviewed(false)
    setState({ local: state.local, kind: state.kind, blocked: state.blocked })
  }
  async function run(action) {
    const args = { action }
    if (action === 'check') {
      args.source = options.source; args.prerelease = options.prerelease
      if (options.source === 'private') {
        args.registry = options.registry.trim()
        if (!/^https:\/\/[a-zA-Z0-9.-]+(?::[0-9]{1,5})?(?:\/[a-zA-Z0-9._-]+)*\/?$/.test(args.registry)) {
          setError(t('请仅填 HTTPS 源地址，不含凭据和查询参数。', 'Enter an HTTPS registry without credentials or query parameters.')); return
        }
      }
    }
    if (action === 'install') {
      if (!state.token || !reviewed) return
      args.token = state.token; args.confirm = true
    }
    setTask(action); setReviewed(false); setError('')
    setState(s => ({ local: s.local, kind: s.kind, blocked: s.blocked }))
    try {
      const data = await api(args)
      setState(data)
      if (action === 'install' && data.last) notify?.(outcomes[data.last.outcome], data.last.outcome === 'installed' ? 'ok' : 'error')
    } catch (e) { setError(e?.message || t('请求失败，请刷新状态。', 'Request failed. Refresh the status.')) }
    finally { setTask('') }
  }
  React.useEffect(() => { run('status') }, [])
  const last = state.last
  const muted = text => h('p', { className: 'dshws-next-muted' }, text)
  const field = (text, control) => h('label', { className: 'dshws-next-field' }, text, control)
  const button = (text, action, disabled, primary = false) => h('button', {
    type: 'button', className: 'dshws-btn' + (primary ? ' dshws-btn-primary' : ''), disabled, onClick: () => run(action),
  }, text)
  const line = (title, value) => h('div', { className: 'dshws-next-row' }, h('span', null, title), h('strong', null, value))
  return h('div', { className: 'dshws-next dshws-next-stack' },
    h('div', { className: 'dshws-next-head' },
      h('span', { className: 'dshws-card-icon', 'aria-hidden': true },
        h('svg', { width: 20, height: 20, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' },
          h('path', { d: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5' }))),
      h('div', { className: 'dshws-card-body' },
        h('h2', null, t('工作空间插件更新', 'Workspace plugin updates')),
        muted(t('仅手动检查 dsh-isolated-workspaces，不更新其他插件。', 'Only dsh-isolated-workspaces is checked, on request.'))),
      state.kind && h('span', { className: 'dshws-badge' }, state.kind === 'protected' ? t('本地保护', 'Protected') : state.kind)),
    h('section', { className: 'dshws-next-section' },
      h('div', { className: 'dshws-next-grid', 'aria-live': 'polite' },
        line(t('本地版本', 'Local version'), state.local || '—'),
        line(state.source ? sources[state.source] : t('源版本', 'Registry version'), state.target || t('未检查', 'Not checked'))),
      state.blocked && h('p', { className: 'dshws-next-notice' }, message(state.blocked)),
      h('div', { className: 'dshws-next-grid' },
        field(t('更新来源', 'Registry'), h('select', { value: options.source, disabled: busy, onChange: e => change({ source: e.target.value }) },
          ...Object.entries(sources).map(([key, text]) => h('option', { key, value: key }, text)))),
        field(t('发布通道', 'Channel'), h('select', { value: options.prerelease ? 'all' : 'stable', disabled: busy,
          onChange: e => change({ prerelease: e.target.value === 'all' }) },
        h('option', { value: 'stable' }, t('稳定版', 'Stable')), h('option', { value: 'all' }, t('包含预发布版', 'Include prereleases'))))),
      options.source === 'private' && field(t('已授权的 HTTPS 源地址 · 请勿填写密钥', 'Approved HTTPS registry · no credentials'),
        h('input', { type: 'url', value: options.registry, disabled: busy, autoComplete: 'off', spellCheck: false, maxLength: 240,
          onChange: e => change({ registry: e.target.value }) })),
      h('div', { className: 'dshws-next-actions' },
        button(task === 'check' ? t('正在检查…', 'Checking…') : t('检查更新', 'Check for updates'), 'check', busy, !state.token),
        (state.busy || error) && button(t('刷新本地状态', 'Refresh status'), 'status', !!task),
        state.target && h('span', { role: 'status' }, state.available ? t('源版本较新', 'Newer version found') :
          state.local ? t('未发现比本地更新的版本', 'No newer version found') : t('无法比较本地版本', 'Local version unknown'))),
      state.target && h('details', null, h('summary', null, t('来源与校验摘要', 'Source and checksum')),
        h('pre', null, [sources[state.source], ...(state.failures || []).map(message), state.integrity].join('\n')))),
    error && h('p', { role: 'alert', className: 'dshws-next-error' }, message(error)),
    (state.busy || task === 'install') && h('p', { role: 'status', className: 'dshws-next-notice' },
      t('更新操作进行中，请保持大厅打开。', 'Update in progress. Keep the hall open.')),
    state.token && h('section', { className: 'dshws-next-section' },
      h('h3', null, t('确认更新至 ', 'Update to ') + state.target),
      h('p', null, t('先校验下载包、备份旧版，再修改桌面插件和版本声明。主端将启动或重启，进行中的对话和借用连接可能中断。',
        'The package is verified and backed up before changing the plugin and desktop version pin. Starting or restarting Main may interrupt chats and shared connections.')),
      muted(t('不会重启空间。若未收到主端插件回执，将尝试回退并重启原版。包管理器锁文件不改动。',
        'Spaces are not restarted. Missing activation triggers rollback and another restart. Package manager lockfiles are not changed.')),
      h('label', null, h('input', { type: 'checkbox', checked: reviewed, disabled: busy, onChange: e => setReviewed(e.target.checked) }),
        t('我已保存工作，允许中断主端', 'I saved my work and allow interrupting Main')),
      h('div', { className: 'dshws-next-actions' }, button(t('安装并重启主端', 'Install and restart Main'), 'install', busy || !reviewed, true))),
    last && h('div', { className: last.outcome === 'installed' ? 'dshws-next-section' : 'dshws-next-error', role: 'status' },
      h('p', null, outcomes[last.outcome]), last.restarted && muted(t('原版主端已重新加载。', 'Previous version reloaded.')),
      last.error && h('p', null, message(last.error)), last.rollbackError && h('p', null, message(last.rollbackError)),
      last.backupId && muted(t('操作编号：', 'Operation: ') + last.backupId)))
}
