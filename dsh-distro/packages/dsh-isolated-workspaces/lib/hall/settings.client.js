// Shared by both halls. Reading is the only action on entry. Saving a preference
// never installs a patch, starts a host or writes a workspace configuration.
const diagnostics = {
  '桌面文件和备份已核对。启动设置在下次常规冷启动时生效。': 'Desktop files and backups verified. Startup settings take effect on the next normal cold start.',
  '桌面单行引导与实时内存织入已就绪。启动设置在下次常规冷启动时生效。': 'Desktop single-line bootstrap and in-memory weaving are ready. Startup settings take effect on the next normal cold start.',
  '未发现大厅补丁。确认安装和专属备份目录后，完全退出桌面再手动安装。': 'Hall patch not found. Verify the installation and its backup folder, fully quit the desktop app and install manually.',
  '未发现大厅引导。确认安装和专属备份目录后，完全退出桌面再手动安装。': 'Hall bootstrap not found. Verify the installation and its backup folder, fully quit the desktop app and install manually.',
  '先核对官方版本与插件适配范围。仅在版本支持且备份匹配时，完全退出后手动更新补丁。': 'Check desktop compatibility first. Only if the version is supported and the backup matches, fully quit and update the patch manually.',
  '当前为旧版桌面补丁或桌面结构已变更。完全退出桌面端后可无损迁移至 v6 架构。': 'Older desktop patch or changed desktop layout detected. Fully quit the desktop app to migrate cleanly to v6.',
  '保留现状。核对官方更新、其他补丁和本次安装的专属备份，勿强制覆盖或跨版本还原。': 'Leave files intact. Check desktop updates, other patches and this installation’s backup. Never force an overwrite or restore across versions.',
  '请核对桌面路径与读取权限，用 --status 指定实际目标和专属备份目录复查。': 'Check desktop paths and read permissions. Run --status with the actual target and its backup folder.',
  '主入口当前无大厅引导（可能已被更新或其他补丁覆盖），可直接基于当前文件重新挂接 v6 单行引导。': 'No hall bootstrap in main entry (possibly overwritten by an update or another patch). Reattach the v6 bootstrap directly.',
  '独立大厅仅适配 @deepseek-ai/dsh-desktop（入口 lib/main.js），未改动桌面。': 'The independent hall only supports @deepseek-ai/dsh-desktop (entry lib/main.js). Desktop unchanged.',
  '目标或备份类型异常，可能存在联接或符号链接。': 'Unexpected target or backup type, possibly a junction or symlink.',
  '请只指定一个桌面目标。': 'Specify only one desktop target.',
  '同时发现 app.asar 与解包入口，未自动选择目标。': 'Both app.asar and an unpacked entry were found. No target selected.',
  'ASAR 条目越界或过大。': 'ASAR entry out of bounds or too large.',
  'ASAR 数据不完整。': 'Incomplete ASAR data.',
  'ASAR 头部格式异常。': 'Invalid ASAR header.',
  '不支持的 ASAR 完整性格式。': 'Unsupported ASAR integrity format.',
  'ASAR 缺失所需的内置条目。': 'A required embedded ASAR entry is missing.',
  'ASAR 条目完整性校验失败。': 'ASAR entry integrity check failed.',
  '目标不是可无损恢复的 UTF-8 文件。': 'The target is not losslessly restorable UTF-8.',
  '桌面标记顺序异常。': 'Desktop markers are out of order.',
  '补丁标记残缺或版本混用。': 'Incomplete patch markers or mixed revisions.',
  '桌面锚点缺失或不唯一，可能已升级或与其他补丁冲突。': 'Missing or ambiguous desktop anchor. Check for updates or conflicting patches.',
  '未定位到桌面文件。': 'Desktop files not found.',
  '解包入口缺失或过大。': 'Unpacked entry missing or too large.',
  '主入口和预加载的补丁版本不一致。': 'Main and preload patch revisions differ.',
  '已安装的补丁较新，不执行降级。': 'A newer patch is installed. No downgrade performed.',
  '未能确认 Electron Fuse #4 状态。': 'Electron Fuse #4 state unverified.',
  'Electron Fuse #4 开启，保留官方完整性保护。': 'Electron Fuse #4 is enabled. Built-in integrity protection retained.',
  '检测到未标记的大厅代码残留。': 'Unmarked hall code detected.',
  '补丁片段或所在位置发生变化，无法安全剥离。': 'Patch code or location changed. Removal would be unsafe.',
  '补丁操作进行中或上次操作未完成，请先核对备份。': 'Patch operation in progress or interrupted. Verify backups first.',
  '备份清单异常。': 'Invalid backup manifest.',
  '备份清单损坏。': 'Corrupt backup manifest.',
  '目标或备份目录与原清单不一致。': 'Target or backup folder differs from the original manifest.',
  '桌面清单已变更，请核对更新版本。': 'Desktop manifest changed. Verify the updated version.',
  '补丁版本与备份清单不符。': 'Patch revision differs from the backup manifest.',
  '发现补丁但缺少本次安装的备份清单。': 'Patch detected but this installation’s backup manifest is missing.',
  '发现无清单的历史备份，未覆盖。': 'Previous backup without a manifest detected. Nothing overwritten.',
  '原件备份缺失或 SHA-256 不符。': 'Original backup missing or SHA-256 mismatch.',
  '当前文件与备份清单不符，可能已更新或叠加其他补丁。': 'Files differ from the backup manifest. Check for updates or other patches.',
  '剥离结果与备份不符。': 'Restored content differs from the backup.',
  'ASAR 剥离结果与备份不符。': 'Restored ASAR content differs from the backup.',
  '无法从备份复核原补丁。': 'Could not verify the original patch against the backup.',
  '主入口和预加载均无大厅标记。': 'No hall markers in either the main entry or preload.',
  'desktop 档案未声明大厅或官方桌面 Host。': 'The desktop profile does not declare the hall or the official desktop Host.',
  '读取或解析桌面与备份信息失败。': 'Could not read or parse desktop and backup information.',
  '桌面检查未完成。': 'Desktop check incomplete.',
  '桌面增强标记残缺，请用完整备份还原。': 'Incomplete desktop markers. Restore from a complete backup.',
  '桌面增强标记顺序异常。': 'Desktop enhancement markers are out of order.',
  '桌面适配器可逆校验失败。': 'Desktop adapter reversibility check failed.',
}
// Shared with the CLI. Keep unknown diagnostics and dynamic paths verbatim.
export function patchText(zh, lang) {
  if (lang !== 'en' || typeof zh !== 'string') return zh
  if (Object.hasOwn(diagnostics, zh)) return diagnostics[zh]
  return zh.replace(/^两处入口均为 rev\.(\d+)，备份与当前文件哈希匹配。$/, 'Both entries are rev.$1. Backup and current file hashes verified.')
    .replace(/^检测到旧版 rev\.(\d+) 补丁，可无损剥离旧标记并迁移至 v6 单行尾钩（零改 preload-app\.cjs）。$/, 'Detected legacy rev.$1 patch. You can strip legacy markers cleanly and migrate to the v6 single-line bootstrap (preload-app.cjs untouched).')
    .replace(/^主入口已挂接 rev\.(\d+) 单行尾钩（preload-app\.cjs 零改动），已与外部补丁共存并通过实时 AST 织入核验。$/, 'Main entry uses the rev.$1 single-line bootstrap (preload-app.cjs untouched), coexisting with external patches and verified by live AST weaving.')
    .replace(/^主入口已挂接 rev\.(\d+) 单行尾钩（preload-app\.cjs 零改动），实时 AST 织入核验通过。$/, 'Main entry uses the rev.$1 single-line bootstrap (preload-app.cjs untouched), verified by live AST weaving.')
    .replace(/^ASAR 主入口已挂接 rev\.(\d+) 单行尾钩（preload-app\.cjs 零改动），原厂备份哈希已核验。$/, 'ASAR main entry uses the rev.$1 single-line bootstrap (preload-app.cjs untouched), with verified original backup hash.')
    .replace(/^已只读核验独立备份 (.+)；手动维护需明确指定 --backup-dir。$/, 'Verified separate backup $1 (read-only). Specify --backup-dir for manual maintenance.')
    .replace(/^独立大厅仅适配 (.+)，未改动桌面。$/, 'The independent hall only supports $1. Desktop unchanged.')
    .replace(/^DSH (\S+) 桌面锚点缺失或不唯一：(.+)$/, 'Missing or ambiguous DSH $1 desktop anchor: $2')
}

export default function Settings({ React, h, api, lang, GearIcon }) {
  const t = (zh, en) => lang === 'en' ? en : zh
  const [saved, setSaved] = React.useState(null)
  const [choice, choose] = React.useState('')
  const [busy, setBusy] = React.useState('read')
  const [error, setError] = React.useState('')
  const [notice, setNotice] = React.useState('')
  const sequence = React.useRef(0)
  const dirty = !!saved && choice !== saved.startup
  const names = { main: t('主界面', 'Main'), hall: t('独立大厅', 'Independent hall') }
  const messages = {
    SETTINGS_STALE: t('另一窗口已更新设置。请刷新诊断，核对最新选择后再保存。', 'Settings changed in another window. Refresh diagnostics and review the latest choice before saving.'),
    SETTINGS_INVALID: t('设置或存储位置异常。请核对 hall-settings.json 及其目录后重试。', 'Invalid settings or location. Check hall-settings.json and its folder, then retry.'),
    SETTINGS_BUSY: t('其他窗口正在保存，请稍后刷新诊断。', 'Another window is saving. Refresh diagnostics in a moment.'),
    SETTINGS_FAILED: t('读写设置失败，请检查插件数据目录的访问权限。', 'Could not access settings. Check permissions on the plugin data folder.'),
  }
  async function request(write = false) {
    const id = ++sequence.current
    setBusy(write ? 'write' : 'read'); setError(''); setNotice('')
    try {
      const data = write ? await api({ revision: saved.revision, startup: choice }) : await api()
      if (id !== sequence.current) return
      if (data?.ok !== true || !Number.isSafeInteger(data.revision) || data.revision < 0 || !Object.hasOwn(names, data.startup) ||
          (write && data.startup !== choice)) throw Error()
      // A read is not consent to overwrite a concurrent edit or discard a draft.
      setSaved(data)
      if (write || !dirty) choose(data.startup)
      if (write) setNotice(data.patch?.state==='ready' ? t('已保存。下次完全退出并重新启动桌面端时使用此选择。', 'Saved for the next full desktop launch.') : t('偏好已保存。桌面增强就绪后才会生效。','Preference saved. It takes effect when the desktop adapter is ready.'))
      else if (dirty && data.revision !== saved.revision) setNotice(t('设置已更新，保留了你的选择。请核对后再保存。', 'Settings changed. Your selection was kept for review.'))
    } catch (e) {
      if (id !== sequence.current) return
      const code = e?.data?.code
      setError(Object.hasOwn(messages, code) ? messages[code] : e?.status === 401 ?
        t('大厅连接已过期，请重新打开大厅。', 'Hall session expired. Reopen the hall.') : write ?
        t('未能确认保存结果，请刷新诊断后核对。', 'Save not confirmed. Refresh diagnostics to check.') :
        t('未能读取总设置。请检查插件版本和大厅连接后重试。', 'Settings unavailable. Check the plugin version and hall connection, then retry.'))
    } finally { if (id === sequence.current) setBusy('') }
  }
  React.useEffect(() => { void request(); return () => { sequence.current++ } }, [api])

  const patch = saved?.patch || {}
  const states = {
    ready: t('补丁就绪', 'Patch ready'), missing: t('未安装补丁', 'Patch not installed'),
    outdated: t('版本不匹配', 'Version mismatch'), conflict: t('检测到冲突', 'Conflict detected'),
    unknown: t('无法确认状态', 'Status unknown'),
  }
  const state = Object.hasOwn(states, patch.state) ? patch.state : 'unknown'
  const muted = text => h('p', { className: 'dshws-next-muted' }, text)
  const fact = (key, value) => h('div', { className: 'dshws-next-row' }, h('span', null, key), h('strong', null, value || '—'))
  const option = (key, text) => h('label', null,
    h('input', { type: 'radio', name: 'startup', value: key, disabled: !!busy, checked: choice === key,
      onChange: () => { choose(key); setNotice('') } }),
    h('span', { className: 'dshws-card-body' }, h('strong', null, names[key]), h('span', { className: 'dshws-next-muted' }, text)))
  const details = Array.isArray(patch.details) ? patch.details.filter(s => typeof s === 'string') : []
  const recovery = h('details', null,
    h('summary', null, t('官方更新后如何恢复？', 'Recovery after a desktop update')),
    h('ol', null,
      h('li', null, t('先刷新诊断，确认桌面版本与插件支持的版本一致。', 'Refresh diagnostics and verify that the plugin supports this desktop version.')),
      h('li', null, t('保存工作，完全退出桌面端。按插件桌面指南检查补丁和备份；有冲突时不要覆盖现有文件。', 'Save your work and fully quit. Follow the plugin desktop guide to check the patch and backups. Never overwrite conflicting files.')),
      h('li', null, t('仅在版本匹配且无冲突时重新安装对应补丁。不要用旧版备份覆盖新版桌面端。重开后刷新诊断。', 'Reapply a compatible patch only if there are no conflicts. Do not restore an older desktop backup over an update. Reopen and refresh diagnostics.')),
      h('li', null, t('若当前为未解包 app.asar 且准备安装需校验原厂 ASAR 头哈希的第三方补丁（如 Purge），请先完全退出桌面并运行 npm run unpatch:desktop 一键还原原厂 app.asar，待对方解包完成后再运行 npm run patch:desktop 挂接单行引导。', 'If you use a sealed app.asar and plan to install another patch that verifies the official ASAR header hash (such as Purge), quit the app and run npm run unpatch:desktop to restore the stock app.asar first, then run npm run patch:desktop after unpacking.'))),
    muted(t('仅在已安装兼容的桌面增强时，完全退出后可用 --dsh-official-start 跳过大厅。', 'With a compatible adapter installed, fully quit and launch with --dsh-official-start to skip the hall.')))
  return h('div', { className: 'dshws-next dshws-next-stack dshws-startup', 'aria-busy': !!busy },
    h('div', { className: 'dshws-next-head' },
      GearIcon && h('span', { className: 'dshws-card-icon', 'aria-hidden': true }, h(GearIcon, { size: 20 })),
      h('div', { className: 'dshws-card-body' }, h('h2', null, t('工作空间总设置', 'Workspace plugin settings')),
        muted(t('仅管理工作空间插件，不更改各空间或官方应用的设置。', 'These settings affect the plugin only, not individual workspaces or app settings.'))),
      h('button', { type: 'button', className: 'dshws-btn', disabled: !!busy, onClick: () => request() },
        busy === 'read' ? t('正在读取…', 'Loading…') : !saved ? t('重试', 'Retry') : t('刷新诊断', 'Refresh diagnostics'))),
    error && h('p', { role: 'alert', className: 'dshws-next-error' }, error),
    saved && h('section', { className: 'dshws-next-section' },
      h('fieldset', null, h('legend', null, t('桌面启动时先打开', 'Open first on desktop launch')),
        h('div', { className: 'dshws-next-grid' },
          option('main', t('直接进入对话，之后可从托盘打开大厅。', 'Start in chat. Open the hall from the tray later.')),
          option('hall', t('先选择工作空间，按需启动主界面。', 'Choose a workspace first. Start Main when needed.')))),
      muted(state==='ready'?t('下次冷启动生效。请完全退出桌面端后再打开；仅关闭窗口或重启主界面不会切换入口。', 'Applies on cold start. Fully quit and reopen the desktop app. Closing a window or restarting Main is not enough.'):t('未接入桌面增强时，从主界面侧栏进入大厅。独立启动、托盘管理和单独退出主界面需要桌面增强。','Without the adapter, open the hall from the main sidebar. Independent startup, tray controls and stopping Main separately require the adapter.')),
      h('div', { className: 'dshws-next-actions' },
        h('button', { type: 'button', className: 'dshws-btn dshws-btn-primary', disabled: !!busy || !!error || !dirty, onClick: () => request(true) },
          busy === 'write' ? t('保存中…', 'Saving…') : t('保存设置', 'Save settings')),
        dirty && h('button', { type: 'button', className: 'dshws-btn', disabled: !!busy, onClick: () => { choose(saved.startup); setNotice('') } }, t('撤销更改', 'Discard changes')),
        muted(t('已保存：', 'Saved: ') + names[saved.startup])),
      notice && h('p', { role: 'status' }, notice)),
    h('section', { className: 'dshws-next-section' },
      h('div', { className: 'dshws-next-actions' }, h('h3', null, t('桌面补丁诊断', 'Desktop patch diagnostics')),
        saved && h('span', { role: 'status', className: 'dshws-badge' }, states[state])),
      saved && h('div', { className: 'dshws-next-grid' },
        fact(t('桌面版本', 'Desktop version'), [patch.version, patch.layout === 'asar' ? 'ASAR' : patch.layout === 'unpacked' ? t('解包目录', 'Unpacked') : ''].filter(Boolean).join(' · ')),
        fact(t('补丁版本', 'Patch revision'), patch.revision)),
      saved && state !== 'ready' && h('p', { className: 'dshws-next-notice' },
        t('可保存偏好，但未确认桌面端能按此启动。', 'You can save your preference, but startup behavior is not verified. '),
        state === 'conflict' ? t('请先排查冲突，不要覆盖已有补丁。', 'Resolve the conflict without overwriting other patches.') :
        state === 'unknown' ? t('请核对安装目录和读取权限。', 'Check the installation path and read permissions.') :
        t('启动选择需要与当前版本匹配的桌面补丁。', 'A compatible desktop patch is required.')),
      muted(t('诊断只读，不会安装补丁或重启桌面端。', 'Diagnostics are read-only. They do not install patches or restart the app.')),
      (details.length > 0 || !!patch.suggestion) && h('details', null,
        h('summary', null, t('检查记录与建议', 'Diagnostic details and advice')),
        h('pre', null, [...details, patch.suggestion].filter(Boolean).map(line => patchText(line, lang)).join('\n'))),
      recovery))
}
