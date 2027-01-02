/**
 * dsh-workspaces 客户端半边（DSH 0.3.0-rc.1 经典脚本协议，非 ESM）。
 *
 * 严格遵循 DSH 客户端 UI 铁律：
 * 1. 四处身份位严格等于 'dsh-workspaces'；
 * 2. 仅 require('react') 与 require('react-dom')，不依赖易漂移内部 primitives；
 * 3. 所有 ctx.slots.inject / register 均在 apply(ctx) 内方法调用，绝不解构；
 * 4. 回到常规会话一律调用 ctx.layout.selectPanel(null)，严禁传 'conversation'；
 * 5. 自绘背景元素一律显式声明 color 与真实 --dsw-alias-* CSS 变量；
 * 6. 弹层走 ReactDOM.createPortal(..., document.body) 越过 shell.overlay 的 z-index:20 上下文；
 * 7. 多标签视口严格让开 --dsh-frame-top-clearance（Windows 40px 原生拖拽标题栏）。
 *
 * 完整实现（Q1–Q66 全部交互闭环）：
 * - 统一侧栏「工作空间」导航项 + 拉出切换列表（主界面 / 已打开空间标签含状态灯、悬停×、右键菜单 / 进入大厅）
 * - 空间侧栏真清空（保留品牌拖拽 + 官方新会话 + 工作空间 + 设置 + 白名单插件座位 + 本空间会话列表）
 * - 工作空间大厅（黑底白鲸 logo + 三张卡片：分步创建向导+快速创建 / 快速启动台 / 左列表右六维详情管理）
 * - 双设置面分离（空间侧栏「设置」9 大分区含两层可编辑上下文管理；主界面 settings.section 全局管理）
 * - 会话内多目录徽章 + 本对话上下文快捷编辑按钮 + 插件变更确认重载条 + 安全模式/回滚强自愈
 * - 双模 SpaceViewAdapter（优先原生 Electron WebContentsView 补丁桥，零补丁无缝回退 <webview>）
 * - 内置 zh / en 双语字典
 */
;(function () {
  'use strict'
  if (typeof window === 'undefined' || !window.__ModuleLoader__) return
  if (window.__ModuleLoader__.modules && window.__ModuleLoader__.modules['dsh-isolated-workspaces']) return

  window.__ModuleLoader__.load({
    id: 'dsh-isolated-workspaces',
    factory: function (require) {
      var React = require('react')
      var ReactDOM = require('react-dom')
      var h = React.createElement

      var PLUGIN_ID = 'dsh-isolated-workspaces'
      var API = '/' + PLUGIN_ID
      // Dynamic import bypasses the proxy's fetch shim. Resolve these modules
      // against the child mount so the request carries its scoped cookie.
      function importWorkspaceModule(route) {
        const path = window.location.pathname
        const childMount = path.match(/^\/dsh-isolated-workspaces\/space-proxy\/[^/]+(?=\/|$)/)
        return import((childMount ? childMount[0] : '') + API + route)
      }
      var HALL_PANEL_ID = 'dsh-workspaces-hall'
      var SPACE_SETTINGS_PANEL_ID = 'dsh-workspaces-space-settings'
      var SESSION_ROLE_PANEL_ID = 'dsh-workspaces-session-role'
      var STYLE_ID = 'dsh-workspaces-style-v1'
      const MENU_SIGNAL = 'dsh-workspaces:show-chooser:v2'

      // ── 双语字典（zh / en，Q64） ───────────────────────────────────────
      var I18N = {
        zh: {
          workspaces: '工作空间',
          mainView: '主界面',
          exitToMain: '返回主界面',
          currentSpace: '当前空间',
          spaceSettings: '空间设置',
          openHall: '打开工作空间大厅',
          hallSub: '按白名单隔离插件、MCP、模型、Skills、多目录与两层上下文的独立工作空间',
          cardCreate: '创建工作空间',
          cardCreateDesc: '快速创建、详细定制、套用模板，或复制已有空间的设置。',
          cardSelect: '选择工作空间',
          cardSelectDesc: '快速启动台：实时查看运行中、任务中与休眠状态，一键切换标签页。',
          cardDetails: '查看各工作空间详情页',
          cardDetailsDesc: '六维总览与管理：台账摘要、白名单、磁盘占用、克隆、归档、模板导出与自愈。',
          quickCreate: '快速创建',
          wizardCreate: '分步向导',
          importTpl: '导入模板 (JSON/YAML/MD)',
          exportTpl: '导出脱敏模板',
          refresh: '刷新',
          backHall: '← 返回大厅',
          enter: '进入空间',
          safeModeOpen: '安全模式打开',
          restart: '重启空间',
          stopHost: '停止后台进程',
          closeTab: '关闭标签页',
          clone: '克隆空间',
          rename: '重命名',
          archive: '归档',
          unarchive: '取消归档',
          del: '删除',
          rollback: '回滚上一份配置',
          relocate: '重新定位目录',
          running: '运行中',
          busy: '任务进行中',
          keepalive: '保活待机',
          stopped: '已休眠',
          crashed: '异常停止',
          archived: '已归档',
          dirMissing: '目录丢失',
          needsReload: '配置已保存，重载本空间后生效（不影响主界面和其它空间）',
          panelError: '此面板显示出错。可重新打开首页，未保存的编辑将丢失。',
          recoverPanel: '重新打开首页',
          reloadNow: '立即重载',
          dismiss: '稍后',
          busyCloseTitle: '空间有任务正在运行',
          busyCloseBody: '当前空间存在正在执行的 Agent 任务。你可以选择让它在后台继续运行，或强制中止并关闭。',
          keepBackground: '后台继续运行',
          forceClose: '中止并关闭',
          cancel: '取消',
          save: '保存更改',
          saved: '已保存并热生效',
          dirsBadge: '空间目录',
          sessionCtxBtn: '本对话上下文',
          spaceCtxTab: '空间必注层',
          sessionCtxTab: '单对话层',
          noSpaces: '还没有创建任何工作空间，点击「创建工作空间」开始。',
          archivedGroup: '已归档空间',
          step1: '1. 名称与目录',
          step2: '2. 模板与白名单',
          step3: '3. 指令与台账',
          nextStep: '下一步 →',
          prevStep: '← 上一步',
          createAndEnter: '创建并立即进入',
          viewModeNative: '原生 WebContentsView 满血模式',
          viewModeWebview: '零补丁 WebView 兼容模式',
          globalSettingsTitle: '工作空间全局管理（dsh-workspaces）',
          patchHintTitle: '桌面多视图补丁状态',
          patchHintDesc: '大厅和空间切换无需安装补丁。独立启动、托盘管理和只退出主界面需要桌面增强。请在工作空间总设置中查看诊断。',
        },
        en: {
          workspaces: 'Workspaces',
          mainView: 'Main app',
          exitToMain: 'Return to main app',
          currentSpace: 'Current workspace',
          spaceSettings: 'Workspace Settings',
          openHall: 'Open Workspace Hall',
          hallSub: 'Isolate plugins, MCP, models and skills with allowlists. Use multiple directories and two layers of context.',
          cardCreate: 'Create Workspace',
          cardCreateDesc: 'Start clean, customize, use a template or copy an existing workspace.',
          cardSelect: 'Select Workspace',
          cardSelectDesc: 'See which workspaces are running, busy or sleeping, and switch tabs.',
          cardDetails: 'Workspace Details',
          cardDetailsDesc: 'Review the ledger, allowlists and disk usage. Clone, archive or repair a workspace and export templates.',
          quickCreate: 'Quick Create',
          wizardCreate: 'Guided Wizard',
          importTpl: 'Import Template (JSON/YAML/MD)',
          exportTpl: 'Export Sanitized Template',
          refresh: 'Refresh',
          backHall: '← Back to Workspace Hall',
          enter: 'Open Workspace',
          safeModeOpen: 'Open in Safe Mode',
          restart: 'Restart Workspace',
          stopHost: 'Stop Host',
          closeTab: 'Close Tab',
          clone: 'Clone',
          rename: 'Rename',
          archive: 'Archive',
          unarchive: 'Unarchive',
          del: 'Delete',
          rollback: 'Restore Previous Settings',
          relocate: 'Relocate Directory',
          running: 'Running',
          busy: 'Task Active',
          keepalive: 'Keep-Alive',
          stopped: 'Sleeping',
          crashed: 'Crashed',
          archived: 'Archived',
          dirMissing: 'Directory Missing',
          needsReload: 'Settings saved. Reload this workspace to apply them. The main app and other workspaces are unaffected.',
          panelError: 'This panel failed to render. Reopening its home page discards unsaved edits.',
          recoverPanel: 'Reopen home page',
          reloadNow: 'Reload Now',
          dismiss: 'Later',
          busyCloseTitle: 'Task in progress',
          busyCloseBody: 'An agent is working in this workspace. Keep it running in the background or stop it and close the workspace?',
          keepBackground: 'Run in Background',
          forceClose: 'Abort & Close',
          cancel: 'Cancel',
          save: 'Save Changes',
          saved: 'Saved & Applied',
          dirsBadge: 'Workspace Directories',
          sessionCtxBtn: 'Session Context',
          spaceCtxTab: 'Required Workspace Context',
          sessionCtxTab: 'Session Layer',
          noSpaces: 'No workspaces yet. Click "Create Workspace" to start.',
          archivedGroup: 'Archived Workspaces',
          step1: '1. Name & Directories',
          step2: '2. Templates & Allowlists',
          step3: '3. Prompt & Ledger',
          nextStep: 'Next →',
          prevStep: '← Back',
          createAndEnter: 'Create & Enter',
          viewModeNative: 'Native WebContentsView Mode',
          viewModeWebview: 'Zero-Patch WebView Mode',
          globalSettingsTitle: 'Workspaces Global Settings (dsh-workspaces)',
          patchHintTitle: 'Desktop Multi-View Patch Status',
          patchHintDesc: 'The hall and switcher work without a patch. Independent startup, tray controls and stopping Main separately need the desktop adapter. See plugin settings for diagnostics.',
        },
      }

      function detectLang() {
        try {
          var saved = window.localStorage && window.localStorage.getItem('dsh-workspaces/lang')
          if (saved === 'zh' || saved === 'en') return saved
        } catch {} // A restricted WebView may still expose navigator.language.
        const language = typeof navigator !== 'undefined' && navigator.language
        return !language || /^zh/i.test(language) ? 'zh' : 'en'
      }
      function isCloudWebSurface() {
        return typeof document !== 'undefined' && document.documentElement && document.documentElement.dataset && document.documentElement.dataset.xwSurface === 'cloud-web'
      }
      function XWorkmateHallLogoSvg(props) {
        var sz = (props && props.size) || 34
        return h('svg', { width: sz, height: sz, viewBox: '0 0 32 32', fill: 'none', 'aria-hidden': 'true' },
          h('rect', { x: 2, y: 2, width: 28, height: 28, rx: 8, fill: 'var(--xw-accent-primary,#0B57D0)' }),
          h('path', { d: 'M10 10l12 12M22 10L10 22', stroke: '#FFFFFF', strokeWidth: 3.2, strokeLinecap: 'round' }))
      }
      function cloudLocale() {
        if (!isCloudWebSurface()) return
        return store.state.ctx?.get?.('locale')
      }
      function changeLanguage(next, persist=true) {
        if (!['zh','en'].includes(next)) return
        if (persist && cloudLocale()) {
          cloudLocale().setLocale(next)
          return
        }
        if (persist) try { window.localStorage?.setItem('dsh-workspaces/lang',next) } catch {}
        if (window.__DSH_INDEPENDENT_HALL__ && typeof document !== 'undefined') {
          var brandTitle = isCloudWebSurface() ? 'XWorkmate' : 'DeepSeek Harness'
          document.documentElement.lang=next==='en'?'en':'zh-CN'
          document.title=next==='en'?'Workspace Hall · '+brandTitle:I18N.zh.workspaces+' · '+brandTitle
        }
        if (store.state.lang===next) return
        store.set({lang:next})
        if (typeof window.CustomEvent==='function') window.dispatchEvent(new window.CustomEvent('dsh-workspaces-language',{detail:next}))
      }
      function watchLanguage() {
        const sync=e=>{if(!cloudLocale() && (e.key==='dsh-workspaces/lang'||e.key===null))changeLanguage(detectLang(),false)}
        window.addEventListener('storage',sync)
        return ()=>window.removeEventListener('storage',sync)
      }
      function languageButton(lang) {
        var isZh = lang !== 'en'
        return h('div', {
          className: 'dshws-lang-seg',
          role: 'group',
          'aria-label': isZh ? '界面语言' : 'Interface language',
          'data-ws-language': lang,
          style: { display: 'inline-flex', alignItems: 'center', gap: 2, padding: 2, borderRadius: 7, background: 'var(--dsw-alias-bg-layer-2,rgba(15,23,42,0.06))', border: '1px solid var(--dsw-alias-border-l2,rgba(15,23,42,0.12))' },
        },
          h('button', {
            type: 'button',
            className: 'dshws-btn dshws-btn-sm',
            'data-ws-lang-opt': 'zh',
            'aria-pressed': isZh ? 'true' : 'false',
            style: { minHeight: 24, padding: '0 8px', fontSize: 11, border: 'none', borderRadius: 5, background: isZh ? 'var(--dsw-alias-bg-base,#fff)' : 'transparent', color: isZh ? 'var(--dsw-alias-label-primary,#101828)' : 'var(--dsw-alias-label-secondary,#667085)', fontWeight: isZh ? 600 : 500, boxShadow: isZh ? '0 1px 2px rgba(15,23,42,0.08)' : 'none', cursor: 'pointer' },
            onClick: function () { if (!isZh) changeLanguage('zh') },
          }, '中文'),
          h('button', {
            type: 'button',
            className: 'dshws-btn dshws-btn-sm',
            'data-ws-lang-opt': 'en',
            'aria-pressed': !isZh ? 'true' : 'false',
            style: { minHeight: 24, padding: '0 8px', fontSize: 11, border: 'none', borderRadius: 5, background: !isZh ? 'var(--dsw-alias-bg-base,#fff)' : 'transparent', color: !isZh ? 'var(--dsw-alias-label-primary,#101828)' : 'var(--dsw-alias-label-secondary,#667085)', fontWeight: !isZh ? 600 : 500, boxShadow: !isZh ? '0 1px 2px rgba(15,23,42,0.08)' : 'none', cursor: 'pointer' },
            onClick: function () { if (isZh) changeLanguage('en') },
          }, 'EN'))
      }

      // Translate only known service messages. Never walk arbitrary response text:
      // names, drafts, user prompts, paths, identifiers and approval payloads are data.
      const serviceMessages = {
        '未选择同步内容':'No settings selected for sync', '插件不在本空间同步清单中或选择为空':'Select at least one plugin from this workspace’s sync list',
        '插件配置路径无效':'Invalid plugin settings path',
        '大厅请求无效或连接已关闭':'The hall request is invalid or the connection has closed.',
        '空间不存在':'Workspace not found', '未找到空间配置':'Workspace configuration not found', '空间已归档':'Workspace archived',
        '未找到工作空间':'Workspace not found', '缺少主目录路径':'Missing home directory', '缺少路径信息':'Missing path information',
        '无法读取当前空间或主界面路径':'Cannot read the workspace or main app directory', '无法读取主界面路径':'Cannot read the main app directory',
        '工作空间名称不能为空':'Enter a workspace name', '新名称不能为空':'Enter a new name', '模板名称不能为空':'Enter a template name',
        '模板 JSON 格式无效':'Invalid template JSON', '请选择要套用的模板':'Choose a template to apply',
        '资源名称含本地路径或疑似私有标识，已取消分享':'Sharing cancelled: a resource name contains a local path or a potentially private identifier.',
        '提供商地址已变化，请重新输入密钥':'The endpoint changed. Enter a key for the new endpoint.', '拉取模型超时':'Model discovery timed out.',
        '拉取模型失败，请检查提供商地址、连接和密钥':'Model discovery failed. Check the endpoint, connection and API key.',
        '请填写 API Base URL 以拉取远端模型列表':'Enter the API base URL to discover models.', '请先填写 API Base URL（或已有 Provider ID）再拉取模型':'Enter a base URL or existing provider ID first.',
        'Provider ID 不能为空':'Enter a provider ID', '缺少 providerId':'Missing provider ID', 'API Base URL 不能为空':'Enter an API base URL',
        '预设切换桥接未就绪':'Preset switching is not ready', '当前模式不可切换':'This preset cannot be switched', '切换预设失败':'Preset switch failed',
        '空间增强未启用，切换后请重载空间':'Studio is off. Enable it and reload the workspace.', '当前入口不支持该模块':'This module is not available here.',
        '该模块已停用，重新开启后请重载空间':'This module is disabled. Enable it and reload the workspace.', '工作台参数必须是对象':'Studio expects an options object.',
        '未知工作台入口':'Unknown Studio endpoint', '当前模式未开放此模块':'This module is unavailable in the current mode.', '请求方式错误':'Unsupported request method',
        '请从当前工作台操作':'Use the current Studio page.', '未加载':'Not loaded', '空间管理器正在退出':'The workspace manager is shutting down.',
        '未确认空间进程已退出，拒绝重复启动':'Cannot confirm the previous process exited. A duplicate was not started.',
        '空间正在工作或无法确认空闲，请先在空间列表确认并停止该空间':'The workspace is busy or its state is unknown. Check and stop it from the workspace list first.',
        '旧实例尚未确认退出或管理器正在关闭':'The previous instance is still exiting or the manager is shutting down.',
        '空间 host 启动已被停止':'Workspace startup was cancelled.', '空间标识无效':'Invalid workspace ID', '独立大厅空间可能仍在运行或状态未确认，拒绝重复启动':'The independent hall may still be running this workspace. A duplicate was not started.',
        '空间不存在或无权分配':'Workspace missing or assignment not allowed', '请填写角色名称':'Enter a role name', '请使用完整的 provider/model':'Use a full provider/model ID.',
        '请勿在角色库中保存凭据':'Do not save credentials in roles.', '请勿在角色条目中保存凭据':'Do not save credentials in a role entry.',
        '模型路由过多或格式错误':'Too many routes or invalid route format', '模型路由需唯一且起点和终点不同':'Use unique source models and distinct destinations.',
        '角色已更新，请重新预览再切换':'The role changed. Preview it again before switching.', '角色库已变化，请刷新后核对差异再保存':'The library changed. Refresh and review the changes before saving.',
        '角色库已变化，请刷新后重新选择':'The library changed. Refresh and select again.', '角色库数据异常，拒绝覆盖':'The role library is invalid and was not overwritten.',
        '角色配置正在写入，请刷新后重试':'The library is being updated. Refresh and try again.', '角色数据过大，请精简配置':'The role library is too large. Reduce its size.',
        '角色不存在或不可见':'Role not found or not visible', '角色未分配到此空间':'Role not assigned to this workspace', '角色未分配到这个空间':'Role not assigned to this workspace',
        '角色不存在':'Role not found', '角色模板不存在':'Role template not found', '团队不存在':'Team not found', '记录不存在':'Record not found', '草稿不存在':'Draft not found',
        '本空间未启用角色增强':'Roles are disabled here', '简洁空间未启用角色':'Roles are disabled in Classic mode', '简洁或归档空间：不可分配角色':'Roles cannot be assigned to Classic or archived workspaces.',
        '目标空间未启用角色':'Roles are disabled in this workspace', '空间已暂停角色':'Roles are paused in this workspace', '团队角色未分配':'Team role not assigned',
        '会话忙碌，请等本轮结束后更换角色':'Wait until this turn finishes to change roles.', '会话忙碌，请稍后再试':'The chat is busy. Try again later.',
        '请先打开并恢复该对话':'Open and restore the chat first.', '正在更换角色，请稍后重试':'A role change is in progress. Try again shortly.',
        '当前没有可申请的工具组，请核对连接、技能或本对话设置':'No groups can be requested. Check connections, skills and chat settings.',
        '待处理申请过多，请先在审批中心处理':'Review pending requests in Monitoring Center before adding more.', '申请已失效':'Request expired', '角色申请已过期，请重新检查':'Role request expired. Review it again.',
        '每组最多 12 个短语':'Use at most 12 phrases per group.', '请移除空短语':'Remove empty phrases.', '工作区需为绝对路径或留空':'Enter an absolute folder path or leave it blank.',
        '请填写条目内容':'Enter the rule text.', '条目类型或状态无效':'Invalid entry type or status', '条目空间无效':'Invalid workspace for this entry',
        '角色条目已变化，请刷新后核对再保存':'Entries changed. Refresh and review before saving.', '条目不存在，请刷新':'Entry not found. Refresh the list.',
        '已有相同条目，请在大厅核对原条目':'Duplicate entry. Check the original in the hall.', '每个角色最多 256 条，请编辑已有条目':'Limit: 256 entries per role. Edit an existing one.',
        '核对空间':'Review workspace', '核对配置':'Review settings', '核对空间配置':'Review workspace settings', '前往重新定位':'Relocate directories', '忽略':'Dismiss',
        '从空间白名单移除':'Remove from allowlist', '保持现状（知晓并忽略）':'Keep as is and dismiss', '确认仅留在本空间':'Keep only in this workspace',
        '从该空间彻底移除':'Remove from this workspace', '转为本空间独立直连':'Use a direct connection', '为该空间开启长期常驻':'Keep this workspace alive', '暂不开启':'Not now',
        '重新启动空间':'Restart workspace', '回滚上一份快照':'Restore previous snapshot', '拒绝本次申请':'Reject request', '保留本地':'Keep local', '采用主界面':'Use main settings',
        '前往主界面救援':'Open Main App Rescue', '尝试启动主界面':'Try starting main app', '主界面':'Main App',
        '拒绝申请':'Reject request', '同步一次':'Sync once', '同步并订阅':'Sync and subscribe', '取消订阅':'Unsubscribe', '撤销':'Undo', '回滚失败':'Rollback failed',
        '差异已变化，请拒绝此申请后重新预览。':'The differences changed. Reject this request and preview again.', '已标记为已处理/忽略':'Marked as handled or dismissed',
        '请到空间详情核对设置差异和档案。未自动覆盖配置。':'Check settings and profile differences in Workspace Details. Nothing was overwritten.',
        '可选择将该插件从本空间复用名单移除，或保留为空间独立副本（不影响其他空间）。':'Remove the plugin from the shared list or keep a separate copy in this workspace.',
        '主界面已不再包含该插件依赖；建议从空间复用名单移除，或在空间官方「插件市场」单独重新安装。':'The main app no longer has this plugin. Remove it from the list or reinstall it from the workspace plugin marketplace.',
        '可一键将该 MCP 配置导入到本空间独立直连（不影响主界面保持关闭），或从空间共享池名单中移除。':'Import this MCP configuration as a direct connection or remove it from the shared list. The main app will remain unchanged.',
        '已批准列出的工具组。请在本空间重新核对连接、权限与实际可用性。':'Groups approved. Check connections, permissions and availability in this workspace.'
      }
      const servicePatterns = [
        [/^目标插件数据格式错误，未写入：(.+)$/,'Invalid destination plugin data. No changes written: $1'],
        [/^未找到工作空间: (.+)$/,'Workspace not found: $1'], [/^未找到工作空间模板: (.+)$/,'Template not found: $1'],
        [/^拉取模型失败：HTTP (\d+)$/,'Model discovery failed: HTTP $1'], [/^模块 (\w+) 不可用：(.+)$/,(_,key,err,d)=>`${key} unavailable: ${feedback(err,d+1)}`],
        [/^空间 host 启动超时（>(\d+)ms）$/,'Workspace startup timed out after $1 ms'], [/^空间 host (?:提前|意外)退出 (.*)$/,'Workspace stopped unexpectedly $1'],
        [/^子进程启动失败: (.*)$/,'Process failed to start: $1'], [/^工作空间 "(.*)" 已归档，请先取消归档再启动$/,'Unarchive "$1" before starting it.'],
        [/^条目字段格式错误或超过 (\d+) 字符$/,'Invalid entry or more than $1 characters'], [/^角色数据 (.*) 无法读取，已保留原件$/,'Cannot read $1. The original was preserved.'],
        [/^技能 (.+) 未启用，相关步骤不可用$/,'Skill $1 is disabled. Steps requiring it are unavailable.'], [/^工具 (.+) 未加载或被关闭$/,'Tool $1 is not loaded or is disabled.'],
        [/^工具 (.+) 须在目标空间核对$/,'Verify tool $1 in the target workspace.'], [/^流程 (.+) 未启用或未找到$/,'Flow $1 is disabled or missing.'],
        [/^模型偏好 (.+) 不在白名单$/,'Preferred model $1 is not on the allowlist.'], [/^模型 (.+) 不可用，且没有匹配的允许路由$/,'Model $1 is unavailable and no permitted route matches.'],
        [/^模型 (.+) 不可用，请手动检查当前对话的模型$/,'Model $1 is unavailable. Check the current chat model.'], [/^(.+) 已在本对话关闭$/,'$1 is disabled in this chat.'],
        [/^(.+) 未安装或未加载，相关工具步骤不可用$/,'$1 is missing or not loaded. Dependent steps are unavailable.'], [/^(.+) 被空间关闭，相关工具步骤不可用$/,'$1 is disabled in the workspace. Dependent steps are unavailable.'],
        [/^(.+) 未连接或不可用，需检查来源$/,'$1 is disconnected or unavailable. Check the source.'], [/^(.+) 须在目标空间核对预设$/,'Verify preset $1 in the target workspace.'],
        [/^(.+) 未在本空间注册$/,'$1 is not registered here.'], [/^角色绑定未完成（.+），请在会话选择器检查配置$/,'The role was not applied. Check the role selector in this chat.'],
        [/^角色会话模型 "(.+)" 不可用，按显式路由切换至 "(.+)"。$/,'Model "$1" is unavailable. Switched to "$2" using the configured route.'],
        [/^空间「(.+)」有 (\d+) 个绑定目录丢失$/,'$1 · Missing directories: $2'], [/^缺失路径：(.+)。请前往详情页重新定位目录。$/,'Missing: $1. Relocate the directories in Workspace Details.'],
        [/^主界面已移除插件「(.+)」，但空间「(.+)」仍在使用$/,'$2 still uses $1, which was removed from the main app.'], [/^空间「(.+)」新安装了独占插件「(.+)」$/,'$1 installed a workspace-only plugin: $2'],
        [/^当前仅在该工作空间生效（来源：(.+)），主界面未受影响。重载空间时将自动保留。$/,(_,src)=>`Workspace only (${src==='内置/市场'?'built-in/marketplace':src}). Retained on reload. The main app is unchanged.`],
        [/^共享 MCP「(.+)」在主界面未启用，但空间「(.+)」已勾选它$/,'$2 selected shared MCP server $1, which is disabled in the main app.'],
        [/^空间「(.+)」有 (\d+) 个启用的定时任务，但未开启长期常驻$/,'$1 · Active schedules: $2. Keep-alive is off.'],[/^定时任务：(.+)。开启「长期常驻」.*$/,'Schedules: $1. Keep this workspace alive to run them when its window closes.'],
        [/^空间「(.+)」上次运行异常退出$/,'$1 stopped unexpectedly'], [/^(.+)。可尝试以安全模式启动或一键回滚至上一份配置快照。$/,(_,msg,d)=>`${feedback(msg,d+1)}. Try safe mode or restore the previous snapshot.`],
        [/^(.+) · 无法检查订阅$/,'$1 · Subscription check failed'], [/^(.+) · 无法读取角色申请$/,'$1 · Cannot read role requests'], [/^(.+) 申请处理角色冲突$/,'$1 · Role conflict request'],
        [/^允许工具组：(.+)$/,'Allow groups: $1'], [/^申请启用：(.+)$/,'Requested groups: $1'], [/^(.+) · 订阅冲突：(.+)$/,'$1 · Subscription conflict: $2'],
        [/^(.+) · AI 申请：(.+)$/,(_,space,action,d)=>`${space} · AI request: ${feedback(action,d+1)}`], [/^批准(.+)$/,(_,action,d)=>`Approve: ${feedback(action,d+1)}`],
        [/^(.+)，请手动重载空间$/,(_,msg,d)=>`${feedback(msg,d+1)}. Reload the workspace manually.`], [/^(.+)，已处理$/,(_,msg,d)=>`${feedback(msg,d+1)}. Done.`],
        [/^上次主值 (.*)，本地 (.*)，主界面 (.*)。两种选择都保留订阅；采用后请手动重载。$/,(_,old,local,main)=>`Previous: ${old}; local: ${local}; main: ${main}. Both choices keep the subscription. Reload after applying.`.replaceAll('未显式设置','unset')],
        [/^(.+)。修改设置后请手动重载。$/,(_,changes)=>`${changes.replaceAll('未显式设置','unset')}. Reload after applying.`],
        [/^已从空间「(.+)」彻底移除(?:独占)?插件「(.+)」$/,'Removed plugin $2 from $1'], [/^已将 MCP「(.+)」导入至空间「(.+)」独立直连$/,'Imported $1 as a direct connection in $2'],
        [/^已从空间「(.+)」移除共享 MCP「(.+)」$/,'Removed shared MCP $2 from $1'],[/^已为空间「(.+)」开启长期常驻保活$/,'Keep-alive enabled for $1'],[/^已回滚至快照 (.+)$/,'Restored snapshot $1'],[/^已重新启动空间「(.+)」（port=(.+)）$/,'Restarted $1 (port $2)']
      ]
      function feedback(value, depth=0) {
        if (store.state.lang!=='en' || typeof value!=='string' || value.length>4096 || depth>4) return value
        if (Object.hasOwn(serviceMessages,value)) return serviceMessages[value]
        for (const [pattern,replacement] of servicePatterns) if (pattern.test(value)) {
          if (typeof replacement==='function') return replacement(...value.match(pattern), depth)
          return value.replace(pattern,replacement)
        }
        return value
      }
      function localizeFeedback(route,data) {
        if (typeof data.error==='string') data.error=feedback(data.error)
        if (route==='/events/resolve' && data.message) data.message=feedback(data.message)
        if (route!=='/roles') return
        for (const row of [data,data.session,...(Array.isArray(data.rows)?data.rows:[]),...(Array.isArray(data.pending)?data.pending:[])]) {
          if (!row || typeof row!=='object') continue
          if (Array.isArray(row.conflicts)) row.conflicts=row.conflicts.map(text=>feedback(text))
          for (const k of ['reason','routeNotice','roleNotice','blocked']) if(typeof row[k]==='string') row[k]=feedback(row[k])
        }
      }

      // ── HTTP 请求封装（永远 .text() 再 parse、永远不 reject、带 30s 超时） ──────
      function requestJson(route, init) {
        var opts = Object.assign({ credentials: 'same-origin' }, init || {})
        var controller = typeof AbortController === 'function' ? new AbortController() : null
        var timer = null
        if (controller && !opts.signal) {
          opts.signal = controller.signal
          timer = setTimeout(function () {
            try { controller.abort() } catch (_e) {}
          }, 30000)
        }
        return fetch(API + route, opts).then(function (res) {
          if (timer) clearTimeout(timer)
          return res.text().then(function (raw) {
            var data = null
            try { data = raw ? JSON.parse(raw) : null } catch (_e) { data = null }
            if (data && store.state.lang==='en') localizeFeedback(route,data)
            if (!res.ok || !data || data.ok === false) {
              return {
                ok: false,
                status: res.status,
                data: data,
                error: (data && data.error) || ('HTTP ' + res.status),
              }
            }
            return { ok: true, status: res.status, data: data }
          })
        }).catch(function (err) {
          if (timer) clearTimeout(timer)
          var isAbort = err && err.name === 'AbortError'
          return {
            ok: false,
            status: 0,
            data: null,
            error: isAbort
              ? roleText('请求超时（30s），请检查工作空间状态后重试', 'Request timed out (30s). Check workspace status and retry.')
              : String(err && err.message ? err.message : err),
          }
        })
      }

      function postJson(route, body) {
        return requestJson(route, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body || {}),
        })
      }

      // Shared request adapter for the inlined phase-2 panels: GET passes only
      // the route, POST passes the body, and both resolve to the unwrapped JSON.
      function panelRequest(route, body) {
        var pending = body === undefined ? requestJson(route) : postJson(route, body)
        return pending.then(function (r) {
          if (r.ok) return r.data || { ok: true }
          var data = r.data && typeof r.data === 'object' && !Array.isArray(r.data) ? r.data : {}
          return Object.assign({}, data, { ok: false, error: r.error || data.error || ('HTTP ' + r.status) })
        })
      }

      function formatBytes(n) {
        if (!n || n <= 0) return '0 B'
        if (n < 1024) return n + ' B'
        if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB'
        return (n / (1024 * 1024)).toFixed(1) + ' MB'
      }

      // ── 统一原生文件夹选择器（桌面原生桥优先，后端 Windows FolderBrowserDialog 兜底） ──
      function pickDirectory(initialDir, title) {
        try {
          if (window.__DSH_DIRECTORY_PICKER__ && typeof window.__DSH_DIRECTORY_PICKER__.pick === 'function') {
            return Promise.resolve(window.__DSH_DIRECTORY_PICKER__.pick()).then(function (picked) {
              if (!picked) return null
              if (typeof picked === 'string') return picked.trim() || null
              if (typeof picked === 'object') {
                var p = picked.path || picked.directory || (Array.isArray(picked.filePaths) ? picked.filePaths[0] : null)
                return typeof p === 'string' && p.trim() ? p.trim() : null
              }
              return null
            }).catch(function () {
              return postJson('/pick-directory', { initialDir: initialDir || '', title: title || roleText('选择工作目录', 'Select a working directory') }).then(function (r) {
                return (r.ok && r.data && !r.data.canceled && r.data.path) ? r.data.path : null
              })
            })
          }
        } catch (_e) {}
        return postJson('/pick-directory', { initialDir: initialDir || '', title: title || roleText('选择工作目录', 'Select a working directory') }).then(function (r) {
          return (r.ok && r.data && !r.data.canceled && r.data.path) ? r.data.path : null
        })
      }

      // ── 共享客户端状态容器（订阅发布，零额外依赖） ─────────────────────────
      var store = {
        state: {
          mode: 'loading', // 'main' | 'space'
          lang: detectLang(),
          ctx: null,
          // 主界面态
          spaces: [],
          events: [], // 大厅变更事件与审批中心待处理列表
          eventHistory: [], // 变更审批中心过往处理历史记录
          doctorReports: [], // 插件目录持久化保存的历史体检报告摘要
          doctorReportsDir: '', // 体检报告磁盘保存目录
          spaceMetrics: {}, // 各空间实时硬件指标（memoryMB / cpuPercent / processCount / uptimeMs / diskBytes）
          catalog: { plugins: [], mcp: { servers: [], tools: [] }, models: [], skills: [], templates: [], externalToolGateTemplates: [] },
          openTabs: [], // [{ id, name, launchUrl, origin, state, busy, safeMode }]
          activeTabId: 'main', // 'main' | <spaceId>
          hallSubView: 'home', // 'home' | 'create' | 'select' | 'details'
          selectedDetailId: null,
          switcherOpen: false,
          switcherAnchorRect: null,
          contextMenu: null, // { x, y, spaceId }
          busyConfirm: null, // { spaceId, name }
          // 空间态
          spaceInfo: null,
          needsReload: false,
          sessionCtxDrawerOpen: false,
          activeSessionId: '',
          roleSessionId: '',
          roleRefresh: 0,
          promptDialog: null, // { owner, title, description, placeholder, defaultValue, multiline, confirmText, resolve }
          toast: null,
        },
        listeners: [],
        set: function (patch) {
          this.state = Object.assign({}, this.state, typeof patch === 'function' ? patch(this.state) : patch)
          for (var i = 0; i < this.listeners.length; i++) {
            try { this.listeners[i](this.state) } catch (_e) {}
          }
        },
        subscribe: function (fn) {
          this.listeners.push(fn)
          var self = this
          return function () {
            var idx = self.listeners.indexOf(fn)
            if (idx >= 0) self.listeners.splice(idx, 1)
          }
        },
        toast: function (msg, kind) {
          var self = this
          self.set({ toast: { msg: String(msg), kind: kind || 'info', ts: Date.now() } })
          setTimeout(function () {
            if (self.state.toast && Date.now() - self.state.toast.ts >= 3000) {
              self.set({ toast: null })
            }
          }, 3200)
        },
        // 统一异步输入弹窗（替代 Electron 不支持的 window.prompt）
        prompt: function (opts) {
          var self = this
          var prev = self.state.promptDialog
          if (prev && typeof prev.resolve === 'function') {
            try { prev.resolve(null) } catch (_e) {}
          }
          return new Promise(function (resolve) {
            self.set({
              promptDialog: {
                owner: (opts && opts.owner) || 'hall',
                title: (opts && opts.title) || roleText('请输入', 'Enter a value'),
                description: (opts && opts.description) || '',
                placeholder: (opts && opts.placeholder) || '',
                defaultValue: (opts && opts.defaultValue != null) ? String(opts.defaultValue) : '',
                multiline: Boolean(opts && opts.multiline),
                confirmText: (opts && opts.confirmText) || roleText('确定', 'OK'),
                allowEmpty: Boolean(opts && opts.allowEmpty),
                resolve: resolve,
              },
            })
          })
        },
      }

      // 通用输入弹窗组件（按 owner 挂载，零 window.prompt 依赖）
      function PromptModal(props) {
        var st = useWsStore()
        var dlg = st.promptDialog
        var active = Boolean(dlg && dlg.owner === props.owner)
        var _val = React.useState('')
        var val = _val[0], setVal = _val[1]
        var inputRef = React.useRef(null)

        React.useEffect(function () {
          if (active && dlg) {
            setVal(dlg.defaultValue || '')
            setTimeout(function () {
              if (inputRef.current) {
                try {
                  inputRef.current.focus()
                  if (!dlg.multiline && typeof inputRef.current.select === 'function') inputRef.current.select()
                } catch (_e) {}
              }
            }, 10)
          }
        }, [active, dlg])

        if (!active || !dlg) return null

        function closeWith(result) {
          var resolver = dlg.resolve
          store.set({ promptDialog: null })
          if (typeof resolver === 'function') resolver(result)
        }

        function submit() {
          if (!dlg.allowEmpty && !val.trim()) return
          closeWith(val)
        }

        return h('div', {
          className: 'dshws-modal-mask',
          style: { zIndex: 1450 },
          onClick: function () { closeWith(null) },
        },
          h('div', {
            className: 'dshws-modal',
            style: { width: dlg.multiline ? 520 : 420 },
            onClick: function (e) { e.stopPropagation() },
          },
            h('h3', { style: { margin: '0 0 8px', fontSize: 15.5 } }, dlg.title),
            dlg.description && h('p', { style: { margin: '0 0 12px', fontSize: 12.5, lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary,#9ca3af)', whiteSpace: 'pre-wrap' } }, dlg.description),
            dlg.multiline
              ? h('textarea', {
                  ref: inputRef,
                  className: 'dshws-textarea',
                  style: { minHeight: 130, marginBottom: 14 },
                  placeholder: dlg.placeholder,
                  value: val,
                  onChange: function (e) { setVal(e.target.value) },
                  onKeyDown: function (e) {
                    if (e.key === 'Escape') { e.preventDefault(); closeWith(null) }
                  },
                })
              : h('input', {
                  ref: inputRef,
                  className: 'dshws-input',
                  style: { marginBottom: 14 },
                  placeholder: dlg.placeholder,
                  value: val,
                  onChange: function (e) { setVal(e.target.value) },
                  onKeyDown: function (e) {
                    if (e.key === 'Enter') { e.preventDefault(); submit() }
                    else if (e.key === 'Escape') { e.preventDefault(); closeWith(null) }
                  },
                }),
            h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8 } },
              h('button', { type: 'button', className: 'dshws-btn', onClick: function () { closeWith(null) } }, roleText('取消', 'Cancel')),
              h('button', {
                type: 'button',
                className: 'dshws-btn dshws-btn-primary',
                disabled: !dlg.allowEmpty && !val.trim(),
                onClick: submit,
              }, dlg.confirmText)
            )
          )
        )
      }

      function useWsStore() {
        return React.useSyncExternalStore(subscribeStore, getSnapshot, getSnapshot)
      }
      function subscribeStore(listener) { return store.subscribe(listener) }
      function getSnapshot() { return store.state }

      // Keep a child render failure inside this panel, before the host retires its slot.
      class PanelBoundary extends React.Component {
        state = { failed: false }
        static getDerivedStateFromError() { return { failed: true } }
        componentDidCatch(error, info) {
          console.error('[' + PLUGIN_ID + '] ' + this.props.panelKey, error.name, info.componentStack)
        }
        render() {
          if (!this.state.failed) return this.props.children
          return h('div', { className: 'dshws-root', role: 'alert', style: { padding: 24 } },
            h('p', null, t('panelError')),
            h('button', { type: 'button', className: 'dshws-btn', onClick: () => {
              store.set({ hallSubView: 'home', activeSessionId: '' })
              this.setState({ failed: false })
            } }, t('recoverPanel')))
        }
      }
      function guardedPanel(key, Panel) {
        return function WorkspacePanel(props) {
          return h(PanelBoundary, { panelKey: key }, h(Panel, props))
        }
      }

      function t(key) {
        var liveLoc = cloudLocale()
        var liveLang = liveLoc && liveLoc.getSnapshot ? (String(liveLoc.getSnapshot().active || '').startsWith('zh') ? 'zh' : 'en') : store.state.lang
        var dict = I18N[liveLang] || I18N.zh
        return dict[key] || I18N.zh[key] || key
      }

      // ── 注入样式（支持浅/深主题，且包含空间侧栏真清空 CSS 作用域） ───────────
      function injectStyles() {
        if (document.getElementById(STYLE_ID)) return
        var css = [
          '/* Workspace styles: see DESIGN_SYSTEM.md. */',
          '.dshws-root{flex:1 1 auto;min-height:0;overflow:auto;background:var(--dsw-alias-bg-base,#101217);color:var(--dsw-alias-label-primary,#f3f4f6);font-family:var(--dsw-font-family,"Segoe UI Variable","Microsoft YaHei UI",system-ui,-apple-system,sans-serif);box-sizing:border-box;-webkit-font-smoothing:antialiased}',
          '.dshws-root *{box-sizing:border-box}',
          '.dshws-root :focus-visible{outline:2px solid #3b82f6;outline-offset:1px}',
          '.dshws-hall{max-width:1060px;margin:0 auto;padding:28px 28px 64px}',
          '.dshws-topbar{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:24px;padding-bottom:14px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.14))}',
          '.dshws-stat-strip{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
          '.dshws-hero{display:flex;align-items:center;gap:18px;text-align:left;margin-bottom:24px;padding:20px 22px;border-radius:12px;background:var(--dsw-alias-bg-layer-1,#161922);border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.16));box-shadow:0 2px 8px rgba(0,0,0,0.10)}',
          '.dshws-whale{width:54px;height:54px;flex-shrink:0;border-radius:12px;background:var(--dsw-alias-bg-base,#101217);color:var(--dsw-alias-label-primary,#f3f4f6);border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.20));display:flex;align-items:center;justify-content:center}',
          '.dshws-ws-space-dot{position:absolute;top:-2px;right:-3px;width:7px;height:7px;border-radius:50%;background:#22c55e;border:1.5px solid var(--dsw-specific-sidebar-fill,var(--dsw-alias-bg-base,#101217));pointer-events:none}',
          '.dshws-hero-title{font-size:21px;font-weight:600;letter-spacing:-0.015em;margin:0 0 4px;color:var(--dsw-alias-label-primary,#f3f4f6)}',
          '.dshws-hero-sub{font-size:13px;color:var(--dsw-alias-label-secondary,#9ca3af);line-height:1.55;margin:0}',
          '.dshws-cards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;margin-top:16px}',
          '@media(max-width:780px){.dshws-cards{grid-template-columns:1fr}}',
          '.dshws-card{background:var(--dsw-alias-bg-layer-1,#161922);border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.16));border-radius:10px;padding:18px 20px;cursor:pointer;transition:border-color 120ms cubic-bezier(0.2,0,0,1),background-color 120ms cubic-bezier(0.2,0,0,1),box-shadow 120ms cubic-bezier(0.2,0,0,1);display:flex;align-items:flex-start;gap:14px;text-align:left;color:var(--dsw-alias-label-primary,#f3f4f6)}',
          '.dshws-card-col{flex-direction:column;align-items:stretch;gap:10px}',
          '.dshws-card:hover{border-color:rgba(59,130,246,0.55);background:var(--dsw-alias-interactive-bg-hover,rgba(148,163,184,0.09));box-shadow:0 4px 14px rgba(0,0,0,0.14)}',
          '.dshws-card-icon{width:36px;height:36px;flex-shrink:0;border-radius:8px;background:var(--dsw-alias-bg-base,#101217);border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.18));display:flex;align-items:center;justify-content:center;font-size:16px;font-weight:600;color:var(--dsw-alias-label-primary,#f3f4f6)}',
          '.dshws-card-body{display:flex;flex-direction:column;gap:4px;min-width:0;flex:1}',
          '.dshws-card-title{font-size:14.5px;font-weight:600;color:var(--dsw-alias-label-primary,#f3f4f6);display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
          '.dshws-cards .dshws-card{min-width:0;overflow-wrap:anywhere}.dshws-cards .dshws-card:active{box-shadow:inset 0 0 0 1px currentColor}',
          '.dshws-cards .dshws-badge{color:var(--dsw-alias-label-primary,#f3f4f6);white-space:normal}.dshws-cards .dshws-badge-isolated{background:rgba(37,99,235,.12);border-color:rgba(37,99,235,.4)}',
          '@media(prefers-reduced-motion:reduce){.dshws-root :is(.dshws-card,.dshws-btn,.dshws-nav-item){transition:none}}',
          '.dshws-card-desc{font-size:12.5px;line-height:1.55;color:var(--dsw-alias-label-secondary,#9ca3af)}',
          // Transparent controls must change text with the section surface on a theme switch.
          '.dshws-next.dshws-startup :is(label,summary){transition-property:background-color,border-color,box-shadow}',
          '.dshws-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:32px;padding:0 12px;border-radius:7px;border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.22));background:var(--dsw-alias-bg-layer-2,#1c202c);color:var(--dsw-alias-label-primary,#f3f4f6);font-size:12.5px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background-color 120ms cubic-bezier(0.2,0,0,1),border-color 120ms cubic-bezier(0.2,0,0,1),color 120ms cubic-bezier(0.2,0,0,1)}',
          '.dshws-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(148,163,184,0.14));border-color:var(--dsw-alias-label-tertiary,#64748b)}',
          '.dshws-btn:disabled{opacity:0.45;cursor:not-allowed}',
          '.dshws-btn-primary{background:#2563eb;border-color:#2563eb;color:#ffffff}',
          '.dshws-btn-primary:hover:not(:disabled){background:#1d4ed8;border-color:#1d4ed8}',
          '.dshws-btn-danger{border-color:rgba(220,38,38,0.42);color:#ef4444;background:transparent}',
          '.dshws-btn-danger:hover:not(:disabled){background:rgba(220,38,38,0.12);border-color:rgba(220,38,38,0.65)}',
          '.dshws-btn-sm{min-height:28px;padding:0 10px;font-size:12px;border-radius:6px}',
          '.dshws-input,.dshws-textarea,.dshws-select{width:100%;padding:8px 10px;border-radius:7px;border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.22));background:var(--dsw-alias-bg-base,#101217);color:var(--dsw-alias-label-primary,#f3f4f6);font-size:13px;font-family:inherit;outline:none;transition:border-color 120ms ease}',
          '.dshws-input:focus,.dshws-textarea:focus,.dshws-select:focus{border-color:#3b82f6;box-shadow:0 0 0 2px rgba(59,130,246,0.18)}',
          '.dshws-textarea{min-height:92px;resize:vertical;font-family:"Cascadia Mono",ui-monospace,Consolas,monospace;font-size:12.5px;line-height:1.55}',
          '.dshws-panel{background:var(--dsw-alias-bg-layer-1,#161922);border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.16));border-radius:10px;padding:18px}',
          '.dshws-badge{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:999px;font-size:11.5px;font-weight:500;white-space:nowrap;flex-shrink:0;background:var(--dsw-alias-bg-base,#101217);border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.18));color:var(--dsw-alias-label-secondary,#9ca3af)}',
          '.dshws-badge-warn{border-color:rgba(217,119,6,0.5);color:#d97706;background:rgba(217,119,6,0.12)}',
          '.dshws-badge-danger{border-color:rgba(220,38,38,0.5);color:#ef4444;background:rgba(220,38,38,0.12)}',
          '.dshws-badge-isolated{border-color:rgba(139,92,246,0.55);color:#a78bfa;background:rgba(139,92,246,0.14)}',
          '.dshws-mode-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}',
          '.dshws-cc{container-type:inline-size;margin-bottom:16px}.dshws-cc .dshws-mode-grid{grid-template-columns:repeat(4,minmax(0,1fr));gap:12px}.dshws-cc .dshws-mode-card:hover{border-color:var(--dsw-alias-label-secondary,currentColor)}.dshws-cc .dshws-mode-card:focus-visible{outline:2px solid currentColor;outline-offset:2px}@container (max-width:860px){.dshws-cc .dshws-mode-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}@container (max-width:440px){.dshws-cc .dshws-mode-grid{grid-template-columns:1fr}}',
          '.dshws-mode-card{padding:11px 13px;border-radius:9px;border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.20));background:var(--dsw-alias-bg-base,#101217);cursor:pointer;text-align:left;display:flex;flex-direction:column;gap:4px;transition:border-color 140ms ease,background-color 140ms ease}',
          '.dshws-mode-card[data-active="true"]{border-color:#3b82f6;background:rgba(59,130,246,0.10)}',
          '.dshws-mode-card[data-active="true"][data-isolated="true"]{border-color:#8b5cf6;background:rgba(139,92,246,0.12)}',
          '.dshws-adv-box{border-radius:9px;border:1px dashed var(--dsw-alias-border-l2,rgba(148,163,184,0.26));background:var(--dsw-alias-bg-base,#101217);padding:10px 12px;display:flex;flex-direction:column;gap:8px}',
          '.dshws-dot{width:7px;height:7px;border-radius:50%;display:inline-block;flex-shrink:0}',
          '.dshws-dot-running{background:#22c55e}',
          '.dshws-dot-busy{background:#3b82f6;animation:dshws-pulse 1.4s infinite}',
          '.dshws-dot-keepalive{background:#eab308}',
          '.dshws-dot-stopped{background:#6b7280}',
          '.dshws-dot-crashed,.dshws-dot-error{background:#ef4444}',
          '@keyframes dshws-pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:0.45;transform:scale(1.25)}}',
          '@media(prefers-reduced-motion:reduce){.dshws-root *{transition:none !important;animation:none !important}}',
          '.dshws-switcher-backdrop{position:fixed;inset:0;z-index:1190;background:transparent}',
          '.dshws-switcher-pop{position:fixed;z-index:1200;width:284px;max-height:72vh;overflow:auto;border-radius:12px;padding:6px;background:var(--dsw-alias-bg-layer-2,#1c202c);color:var(--dsw-alias-label-primary,#f3f4f6);border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.20));box-shadow:0 16px 40px rgba(0,0,0,0.42)}',
          '.dshws-switcher-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 10px 6px;font-size:11.5px;color:var(--dsw-alias-label-secondary,#9ca3af);border-bottom:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.16));margin-bottom:4px}',
          '.dshws-switcher-head strong{font-weight:600;color:var(--dsw-alias-label-primary,#f3f4f6);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:190px}',
          '.dshws-switcher-sep{height:1px;margin:5px 4px;background:var(--dsw-alias-border-l2,rgba(148,163,184,0.18))}',
          '.dshws-switcher-row{display:flex;align-items:center;gap:8px;width:100%;box-sizing:border-box;min-height:34px;padding:6px 10px;border:0;border-radius:7px;background:transparent;cursor:pointer;font:inherit;font-size:13px;text-align:left;color:var(--dsw-alias-label-primary,#f3f4f6);position:relative;transition:background-color 120ms ease}',
          '.dshws-switcher-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(148,163,184,0.12))}',
          '.dshws-switcher-row:focus-visible{outline:2px solid #3b82f6;outline-offset:-1px}',
          '.dshws-switcher-row[data-active="true"]{background:var(--dsw-alias-interactive-bg-hover,rgba(59,130,246,0.16));font-weight:600}',

          '.dshws-views-layer{position:fixed;inset:0;z-index:80;pointer-events:none}',
          '.dshws-view-slot{position:absolute;inset:0;visibility:hidden;pointer-events:none;background:var(--dsw-alias-bg-base,#ffffff);display:flex;flex-direction:column}',
          '.dshws-view-slot[data-active="true"]{visibility:visible;pointer-events:auto}',
          '.dshws-view-topbar{display:flex;align-items:center;justify-content:space-between;gap:10px;height:44px;flex:0 0 44px;padding:0 12px;background:var(--dsw-alias-bg-layer-1,#f8fafc);border-bottom:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.22));color:var(--dsw-alias-label-primary,#0f172a);font-size:13px}',
          '.dshws-view-topbar-left,.dshws-view-topbar-right{display:flex;align-items:center;gap:8px;min-width:0}',
          '.dshws-view-topbar-title{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:42vw}',
          '.dshws-webview{width:100%;height:100%;border:0;display:flex;flex:1;min-height:0;background:var(--dsw-alias-bg-base,#ffffff)}',
          '.dshws-space-state-mask{position:absolute;inset:0;z-index:35;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;background:var(--dsw-alias-bg-base,#101217);color:var(--dsw-alias-label-primary,#f3f4f6);padding:24px;text-align:center}',
          '.dshws-input-row{display:flex;gap:8px;align-items:center}',
          '.dshws-input-row > .dshws-input,.dshws-input-row > .dshws-select{flex:1 1 auto;min-width:0}',
          '.dshws-budget-bar{display:flex;height:10px;border-radius:5px;overflow:hidden;border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.16));background:var(--dsw-alias-bg-base,#101217)}',
          '.dshws-budget-bar>span{display:block;height:100%;transition:width 160ms ease}',
          '.dshws-budget-legend{display:flex;flex-wrap:wrap;gap:6px 14px;font-size:12px;color:var(--dsw-alias-label-secondary,#9ca3af)}',
          '.dshws-budget-legend i{display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:5px;vertical-align:middle}',
          '.dshws-ctx-card{border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.14));border-radius:10px;background:var(--dsw-alias-bg-layer-1,#161922);overflow:hidden}',
          '.dshws-ctx-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 12px;background:rgba(148,163,184,0.06);cursor:pointer;user-select:none}',
          '.dshws-ctx-card-body{padding:10px 12px;display:flex;flex-direction:column;gap:8px}',
          '.dshws-ctx-pre{margin:0;padding:8px 10px;border-radius:6px;background:var(--dsw-alias-bg-base,#101217);font-family:"Cascadia Mono",ui-monospace,Consolas,monospace;font-size:12px;line-height:1.55;white-space:pre-wrap;word-break:break-word;color:var(--dsw-alias-label-primary,#f3f4f6)}',
          '.dshws-ctx-more{border:0;background:transparent;color:#3b82f6;font-size:11.5px;cursor:pointer;padding:2px 0;text-align:left}',
          '.dshws-checklist-box{display:flex;flex-direction:column;gap:8px;padding:10px;border-radius:8px;background:var(--dsw-alias-bg-base,#101217);border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.14));max-height:280px;overflow-y:auto}',
          '.dshws-checklist-grid{display:flex;flex-wrap:wrap;gap:7px}',
          '.dshws-sharing .dshws-checklist-grid label{max-width:100%;white-space:normal;overflow-wrap:anywhere}',
          '.dshws-plugin-list{display:flex;flex-direction:column;gap:8px;width:100%}',
          '.dshws-plugin-row{display:flex;align-items:flex-start;gap:12px;width:100%;padding:12px 14px;border-radius:9px;border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.15));background:var(--dsw-alias-bg-base,#101217);cursor:pointer;transition:border-color 120ms ease,background-color 120ms ease;text-align:left}',
          '.dshws-plugin-row:hover{border-color:rgba(148,163,184,0.45);background:var(--dsw-alias-interactive-bg-hover,rgba(148,163,184,0.06))}',
          '.dshws-plugin-row[data-checked="true"]{border-color:#2563eb;background:rgba(37,99,235,0.09)}',
          '.dshws-plugin-row input[type="checkbox"]{margin-top:3px;width:16px;height:16px;flex-shrink:0;cursor:pointer}',
          '.dshws-plugin-body{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:4px}',
          '.dshws-plugin-head{display:flex;align-items:center;gap:7px;flex-wrap:wrap}',
          '.dshws-plugin-title{font-size:13.5px;font-weight:600;color:var(--dsw-alias-label-primary,#f3f4f6)}',
          '.dshws-plugin-pkg{font-family:"Cascadia Mono",ui-monospace,Consolas,monospace;font-size:11.5px;color:var(--dsw-alias-label-tertiary,#6b7280)}',
          '.dshws-plugin-desc{font-size:12.5px;line-height:1.55;color:var(--dsw-alias-label-secondary,#9ca3af);word-break:break-word}',
          '.dshws-tag-official{border-color:rgba(59,130,246,0.45);color:#3b82f6;background:rgba(59,130,246,0.10)}',
          '.dshws-tag-community{border-color:rgba(168,85,247,0.45);color:#a855f7;background:rgba(168,85,247,0.10)}',
          '.dshws-tag-main{border-color:rgba(22,163,74,0.5);color:#15803d;background:rgba(34,197,94,0.13)}',
          '.dshws-modal-mask{position:fixed;inset:0;z-index:1250;background:rgba(0,0,0,0.48);backdrop-filter:blur(2px);display:flex;align-items:center;justify-content:center;padding:20px}',
          '.dshws-modal,.dshws-modal-box{width:min(760px,96vw);max-height:86vh;overflow:auto;border-radius:12px;padding:20px;background:var(--dsw-alias-bg-layer-2,#1c202c);color:var(--dsw-alias-label-primary,#f3f4f6);border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.20));box-shadow:0 20px 56px rgba(0,0,0,0.48)}',
          '.dshws-modal.dshws-sync{width:min(920px,100%);font-size:13px;line-height:1.55;overflow-wrap:anywhere;display:flex;flex-direction:column;gap:12px}',
          '.dshws-sync-bar,.dshws-sync-row{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px}',
          '.dshws-sync-bar .dshws-btn,.dshws-sync .dshws-badge,.dshws-btn.dshws-sync-entry{white-space:normal;max-width:100%}',
          '.dshws-sync-list{overflow:auto;min-height:min(108px,25vh);max-height:48vh;overscroll-behavior:contain;padding:3px}',
          '.dshws-sync-row{padding:8px 12px;border-radius:7px}.dshws-sync-row[data-selected=true]{background:rgba(37,99,235,.12)}',
          '.dshws-sync label{display:flex;align-items:center;gap:8px;min-height:28px;cursor:pointer;border-radius:6px}.dshws-sync label:has(:disabled){cursor:not-allowed}.dshws-sync label:hover:has(:enabled){background:var(--dsw-alias-interactive-bg-hover,rgba(148,163,184,.10))}',
          '.dshws-sync-row label{flex:1 1 320px;min-width:0}.dshws-sync-row code{display:block;font-size:12px;color:var(--dsw-alias-label-secondary,#9ca3af)}',
          '.dshws-sync [role=alert]{padding:8px 12px;border-radius:7px;background:rgba(217,119,6,.14)}',
          '.dshws-banner{position:fixed;top:calc(var(--dsh-frame-top-clearance,40px) + 8px);left:50%;transform:translateX(-50%);z-index:1180;display:flex;align-items:center;gap:10px;padding:8px 14px;border-radius:10px;background:#1e3a8a;color:#eff6ff;border:1px solid #3b82f6;box-shadow:0 10px 28px rgba(0,0,0,0.35);font-size:12.5px}',
          '.dshws-toast{position:fixed;right:20px;bottom:20px;z-index:1300;padding:10px 14px;border-radius:9px;background:var(--dsw-alias-bg-layer-2,#1f2937);color:var(--dsw-alias-label-primary,#f9fafb);border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.20));box-shadow:0 12px 30px rgba(0,0,0,0.35);font-size:12.5px}',
          '.dshws-settings-grid{display:grid;grid-template-columns:216px minmax(0,1fr);gap:24px;max-width:1504px;margin:0 auto;padding:24px clamp(16px,2.2vw,32px);align-items:start}',
          '.wsx{--wsx-stroke:var(--dsw-alias-border-default,rgba(130,144,164,.32));--wsx-hover:var(--dsw-alias-interactive-bg-hover,rgba(120,144,170,.13));--wsx-bg:var(--dsw-alias-bg-base,#101217);font-size:13px;line-height:1.55;min-width:0;overflow-wrap:anywhere}',
          '.wsx :is(h2,h3,h4,p){margin:0}.wsx h2{font-size:18px}.wsx h3{font-size:15px}.wsx h4{font-size:13px}.wsx :is(h2,h3,h4){font-weight:600}',
          '.wsx-stack,.wsx-grid,.wsx-panel{display:grid;grid-template-columns:minmax(0,1fr);align-content:start;gap:12px;min-width:0}.wsx-row{display:flex;align-items:center;flex-wrap:wrap;gap:8px;min-width:0}.wsx-grid{grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr));align-items:start}.wsx-panel{padding:16px;border:1px solid var(--wsx-stroke);border-radius:8px}.wsx :is(label,fieldset){min-width:0;max-width:100%}.wsx fieldset{border:1px solid var(--wsx-stroke);border-radius:6px;padding:12px;margin:0}',
          '.wsx :is(button,input,textarea,select){box-sizing:border-box;max-width:100%;min-width:0;font:inherit;color:inherit;accent-color:#2563eb}.wsx :is(button,input:not([type=checkbox],[type=radio],[type=range],[type=color]),textarea,select){padding:5px 10px;min-height:32px;background:var(--wsx-bg);border:1px solid var(--wsx-stroke);border-radius:5px}.wsx textarea{display:block;width:100%;resize:vertical;min-height:80px}.wsx :is(button,summary,input[type=checkbox],select){cursor:pointer}.wsx :is(button,summary):hover:not(:disabled){background:var(--wsx-hover)}.wsx :disabled{opacity:.52;cursor:not-allowed}.wsx button.wsx-primary,.wsx button.wsx-primary:hover:not(:disabled){background:#155ebb;color:white;border-color:transparent}.wsx button.wsx-primary:hover:not(:disabled){background:#124e99}',
          '.wsx .wsx-note{font-size:12px;color:var(--dsw-alias-label-secondary,#9ca3af)}.wsx .wsx-error{padding:8px 12px;border-inline-start:3px solid #d13438;background:rgba(209,52,56,.10)}.wsx pre{font:12px/1.6 ui-monospace,Consolas,monospace;white-space:pre-wrap;overflow:auto;max-height:22rem;margin:0;background:var(--wsx-hover);border-radius:6px;padding:12px}.wsx table{width:100%;border-collapse:collapse}.wsx :is(td,th){text-align:start;border-bottom:1px solid var(--wsx-stroke);padding:6px 8px;vertical-align:top}.wsx tr:hover{background:var(--wsx-hover)}',
          '.wsx .wsx-nav{border-bottom:1px solid var(--wsx-stroke);padding-bottom:8px;margin-bottom:4px}.wsx .wsx-nav button{border-color:transparent;background:transparent}.wsx .wsx-nav button[aria-current=page],.wsx .wsx-choice[aria-pressed=true]{background:var(--wsx-hover);box-shadow:inset 0 -3px var(--wsx-accent,#3986ec);font-weight:600}.wsx .wsx-brand{display:inline-grid;place-items:center;min-width:32px;height:32px;border-radius:8px;background:var(--wsx-hover);border-inline-start:4px solid var(--wsx-accent,#3986ec)}.wsx .wsx-choice{text-align:start;padding:8px 16px;min-height:44px}.wsx .wsx-choice:disabled{opacity:1}.wsx .wsx-choice:disabled:not([aria-pressed=true]){opacity:.6}',
          '@media(max-width:820px){.dshws-settings-grid{grid-template-columns:1fr}}',
          '.dshws-nav-item{display:flex;align-items:center;gap:8px;width:100%;min-height:34px;padding:7px 11px;border-radius:7px;border:0;background:transparent;color:var(--dsw-alias-label-secondary,#9ca3af);cursor:pointer;text-align:left;font-size:13px;transition:background-color 120ms ease,color 120ms ease}',
          '.dshws-nav-item:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(148,163,184,0.10));color:var(--dsw-alias-label-primary,#f3f4f6)}',
          '.dshws-nav-item[data-active="true"]{background:var(--dsw-alias-interactive-bg-hover,rgba(59,130,246,0.15));color:var(--dsw-alias-label-primary,#f3f4f6);font-weight:600}',
          '.dshws-row-disabled{opacity:0.55;cursor:not-allowed}',
          '.dshws-roles{font:inherit;font-size:13px;line-height:1.55;overflow-wrap:anywhere;min-width:0;color:var(--dsw-alias-label-primary,#f3f4f6)}',
          '.dshws-roles h2{font-size:17px;font-weight:600;margin:0}.dshws-roles strong{font-size:13.5px;font-weight:600}',
          '.dshws-role-row,.dshws-role-actions{display:flex;align-items:center;flex-wrap:wrap;gap:8px}.dshws-role-row{justify-content:space-between;gap:12px}',
          '.dshws-role-stack{display:grid;grid-template-columns:minmax(0,1fr);gap:12px}.dshws-role-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));gap:12px}',
          '.dshws-role-item{border-top:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,.16));padding:12px 0}.dshws-role-summary{flex:1 1 220px;min-width:0}',
          '.dshws-role-note,.dshws-roles dt{font-size:12px;color:var(--dsw-alias-label-secondary,#9ca3af)}.dshws-role-notice{background:rgba(217,119,6,.14);padding:8px 12px;border-radius:7px}',
          '.dshws-roles dl{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,3fr);gap:6px 12px;margin:0}.dshws-roles dd{margin:0;white-space:pre-wrap;max-height:10em;overflow:auto}',
          '.dshws-roles .dshws-role-diff{grid-template-columns:minmax(0,1fr) repeat(2,minmax(0,2fr))}.dshws-role-diff dd{background:var(--dsw-alias-bg-base,#101217);border-radius:5px;padding:4px 8px}',
          '.dshws-roles fieldset{border:0;margin:0;padding:0;min-width:0}.dshws-roles legend{padding:0}.dshws-role-field{display:grid;gap:4px;min-width:0;align-content:start}',
          '.dshws-roles :is(summary,.dshws-role-check){cursor:pointer;min-height:28px;padding:4px;border-radius:5px}.dshws-role-check{display:inline-flex;gap:6px;align-items:center}.dshws-role-check input{flex:none}',
          '.dshws-roles :is(summary,.dshws-role-check):hover{background:var(--dsw-alias-interactive-bg-hover,rgba(148,163,184,.1))}.dshws-roles :is(input,textarea,select):hover{border-color:var(--dsw-alias-label-secondary,#9ca3af)}',
          '.dshws-roles :is(input,textarea,select){min-width:0}.dshws-roles :is(select,input[type=checkbox]){cursor:pointer}.dshws-roles :is(button,select,input,textarea):disabled{cursor:not-allowed;opacity:.55}',
          '.dshws-roles :focus-visible,.dshws-role-pill:focus-visible{outline:2px solid #3b82f6;outline-offset:1px}.dshws-roles :is(summary,button,.dshws-role-check):active,.dshws-role-pill:active{opacity:.8}',
          '.dshws-role-pill span{max-width:14ch;overflow:hidden;text-overflow:ellipsis}.dshws-role-pill[data-notice=true]{border-color:#d97706}',
          '.dshws-role-page,.dshws-role-page *{box-sizing:border-box}.dshws-roles .dshws-btn{white-space:normal;max-width:100%;overflow-wrap:anywhere}',
          '.dshws-settings-nav{display:flex;flex-direction:column;gap:4px}.dshws-root .dshws-settings-grid:has([data-role-detail]){grid-template-columns:minmax(0,1fr);max-width:1504px}.dshws-settings-grid:has([data-role-detail])>.dshws-settings-nav,.wsx:has([data-role-detail])>.wsx-row{display:none}',
          '@media(prefers-reduced-motion:no-preference){.dshws-roles :is(summary,.dshws-role-check){transition:background-color 120ms cubic-bezier(.2,0,0,1)}}',
          '@media(prefers-reduced-motion:reduce){.dshws-roles *,.dshws-role-pill{transition:none !important}}',
          '@media(max-width:768px){',
          'html[data-xw-surface="cloud-web"] .dshws-root{max-width:100vw;overflow-x:clip;}',
          'html[data-xw-surface="cloud-web"] .dshws-hall{padding:14px 12px max(28px,env(safe-area-inset-bottom,0px));}',
          'html[data-xw-surface="cloud-web"] .dshws-topbar{margin-bottom:14px;padding-bottom:10px;gap:8px;}',
          'html[data-xw-surface="cloud-web"] .dshws-hero{padding:14px;gap:12px;margin-bottom:14px;flex-wrap:wrap;}',
          'html[data-xw-surface="cloud-web"] .dshws-cards{grid-template-columns:minmax(0,1fr);gap:10px;}',
          'html[data-xw-surface="cloud-web"] .dshws-card{padding:14px;}',
          'html[data-xw-surface="cloud-web"] .dshws-view-topbar{height:auto;min-height:calc(44px + env(safe-area-inset-top,0px));flex:0 0 auto;padding:max(6px,env(safe-area-inset-top,0px)) max(10px,env(safe-area-inset-right,0px)) 6px max(10px,env(safe-area-inset-left,0px));gap:6px;}',
          'html[data-xw-surface="cloud-web"] .dshws-view-topbar-left{flex:1 1 auto;min-width:0;gap:6px;}',
          'html[data-xw-surface="cloud-web"] .dshws-view-topbar-right{flex:0 0 auto;gap:6px;}',
          'html[data-xw-surface="cloud-web"] .dshws-view-topbar-title{flex:1 1 auto;min-width:0;max-width:none;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
          'html[data-xw-surface="cloud-web"] .dshws-topbar-back-extra{display:none;}',
          'html[data-xw-surface="cloud-web"] .dshws-view-topbar .dshws-btn{min-height:40px;padding:0 10px;flex-shrink:0;touch-action:manipulation;}',
          'html[data-xw-surface="cloud-web"] .dshws-btn,html[data-xw-surface="cloud-web"] .dshws-nav-item{min-height:40px;touch-action:manipulation;}',
          'html[data-xw-surface="cloud-web"] .dshws-input,html[data-xw-surface="cloud-web"] .dshws-textarea,html[data-xw-surface="cloud-web"] .dshws-select{font-size:16px;min-height:40px;}',
          'html[data-xw-surface="cloud-web"] .dshws-modal-mask{align-items:flex-end;padding:0;}',
          'html[data-xw-surface="cloud-web"] .dshws-modal,html[data-xw-surface="cloud-web"] .dshws-modal-box{width:100% !important;max-width:100vw !important;max-height:92dvh !important;border-radius:16px 16px 0 0;padding:16px 14px max(18px,env(safe-area-inset-bottom,0px));}',
          'html[data-xw-surface="cloud-web"] .dshws-settings-grid{grid-template-columns:minmax(0,1fr);padding:14px 12px max(24px,env(safe-area-inset-bottom,0px));gap:14px;}',
          'html[data-xw-surface="cloud-web"] .dshws-switcher-backdrop{background:rgba(0,0,0,0.38);backdrop-filter:blur(2px);}',
          'html[data-xw-surface="cloud-web"] .dshws-switcher-pop{left:0 !important;right:0 !important;top:auto !important;bottom:0 !important;width:100% !important;max-width:100vw !important;max-height:75dvh !important;border-radius:16px 16px 0 0;padding:12px 12px max(16px,env(safe-area-inset-bottom,0px));}',
          'html[data-xw-surface="cloud-web"] .dshws-switcher-row{min-height:44px;}',
          'html[data-xw-surface="cloud-web"] .dshws-toast{left:12px;right:12px;bottom:max(12px,env(safe-area-inset-bottom,0px));}',
          '}',
          '@media(pointer:coarse){',
          'html[data-xw-surface="cloud-web"] .dshws-btn,html[data-xw-surface="cloud-web"] .dshws-view-topbar .dshws-btn{min-height:40px;touch-action:manipulation;}',
          '}',
          '/* Keep the native sidebar and settings available in the workspace. */',
        ].join('\n')
        var el = document.createElement('style')
        el.id = STYLE_ID
        el.textContent = css
        document.head.appendChild(el)
        const theme = document.createElement('link')
        theme.rel = 'stylesheet'
        theme.href = API + '/hall/theme.css'
        document.head.appendChild(theme)
        return function () { el.remove(); theme.remove() }
      }

      // ── SVG 图标（100% 复用官方 FishLogo.tsx 矢量路径 + 统一侧栏线性图标，Q68） ──
      var OFFICIAL_FISH_LOGO_PATH = 'M22.9168 1.43018C22.6713 1.31018 22.5658 1.53918 22.4223 1.65519C22.3733 1.69269 22.3318 1.74169 22.2903 1.78669C21.9317 2.1697 21.5127 2.42121 20.9657 2.39121C20.1657 2.34621 19.4827 2.59771 18.8787 3.20973C18.7502 2.45521 18.3236 2.0047 17.6746 1.71569C17.3351 1.56568 16.9916 1.41518 16.7536 1.08867C16.5876 0.856163 16.5421 0.597155 16.4591 0.341647C16.4061 0.187643 16.3536 0.0301382 16.1761 0.00363739C15.9836 -0.0263635 15.9081 0.135141 15.8326 0.270145C15.5306 0.822162 15.4136 1.43018 15.4251 2.0462C15.4516 3.43174 16.0366 4.53527 17.1991 5.3203C17.3311 5.4103 17.3651 5.5003 17.3236 5.63181C17.2441 5.90231 17.1501 6.16482 17.0671 6.43533C17.0141 6.60784 16.9351 6.64584 16.7501 6.57033C16.1121 6.30383 15.5611 5.90931 15.074 5.4328C14.2475 4.63328 13.5 3.75075 12.568 3.05973C12.349 2.89822 12.13 2.74822 11.9034 2.60522C10.9524 1.68169 12.028 0.923165 12.277 0.833162C12.5375 0.739159 12.3675 0.41615 11.5259 0.42015C10.6844 0.42365 9.91439 0.705658 8.93286 1.08117C8.78935 1.13767 8.63835 1.17867 8.48384 1.21267C7.59332 1.04367 6.66829 1.00617 5.70226 1.11517C3.88321 1.31768 2.43016 2.1777 1.36213 3.64575C0.0790928 5.4103 -0.222916 7.41536 0.146595 9.50642C0.535106 11.7105 1.66014 13.535 3.38869 14.9616C5.18125 16.4406 7.24581 17.1657 9.60138 17.0266C11.0319 16.9441 12.6245 16.7526 14.421 15.2321C14.874 15.4576 15.3496 15.5476 16.1381 15.6151C16.7456 15.6716 17.3306 15.5851 17.7836 15.4911C18.4931 15.3411 18.4441 14.6841 18.1876 14.5636C16.1081 13.595 16.5646 13.9891 16.1496 13.67C17.2061 12.42 18.8202 10.1979 19.3182 7.17235C19.3672 6.83834 19.4297 6.36783 19.4222 6.09732C19.4182 5.93231 19.4562 5.86831 19.6447 5.84931C20.1657 5.78931 20.6712 5.64681 21.1357 5.3913C22.4833 4.65528 23.0268 3.44624 23.1548 1.9972C23.1738 1.77569 23.1508 1.54668 22.9168 1.43018ZM11.1749 14.4736C9.15936 12.889 8.18184 12.3675 7.77832 12.39C7.40081 12.4125 7.46881 12.8445 7.55182 13.126C7.63882 13.404 7.75182 13.5955 7.91033 13.8396C8.01983 14.0011 8.09533 14.2411 7.80083 14.4216C7.15181 14.8231 6.02327 14.2866 5.97027 14.2601C4.65673 13.4865 3.5587 12.4655 2.78467 11.069C2.03715 9.72493 1.60314 8.28289 1.53164 6.74384C1.51264 6.37233 1.62214 6.24082 1.99215 6.17332C2.47916 6.08332 2.98118 6.06432 3.46769 6.13582C5.52476 6.43633 7.27581 7.35586 8.74385 8.8129C9.58188 9.64243 10.2159 10.634 10.8689 11.6025C11.5634 12.631 12.3105 13.611 13.262 14.4146C13.598 14.6961 13.866 14.9101 14.1225 15.0681C13.349 15.1546 12.058 15.1731 11.1749 14.4746L11.1749 14.4736ZM12.141 8.25988C12.141 8.09488 12.273 7.96338 12.439 7.96338C12.4765 7.96338 12.5105 7.97088 12.541 7.98188C12.5825 7.99688 12.6205 8.01938 12.6505 8.05338C12.7035 8.10588 12.7335 8.18088 12.7335 8.25988C12.7335 8.42489 12.6015 8.55639 12.4355 8.55639C12.2695 8.55639 12.141 8.42489 12.141 8.25988ZM15.1415 9.79893C14.949 9.87793 14.7565 9.94544 14.5715 9.95294C14.2845 9.96794 13.9715 9.85143 13.8015 9.70893C13.5375 9.48742 13.3485 9.36342 13.2695 8.97691C13.2355 8.8119 13.2545 8.55639 13.2845 8.40989C13.3525 8.09438 13.277 7.89187 13.0545 7.70787C12.8735 7.55786 12.643 7.51636 12.39 7.51636C12.2955 7.51636 12.209 7.47486 12.1445 7.44136C12.039 7.38886 11.9519 7.25735 12.035 7.09585C12.0615 7.04335 12.19 6.91584 12.22 6.89334C12.5635 6.69784 12.9595 6.76184 13.326 6.90834C13.6655 7.04735 13.9225 7.30236 14.292 7.66287C14.6695 8.09838 14.7375 8.21838 14.9525 8.54539C15.1225 8.8009 15.277 9.06341 15.3831 9.36392C15.4471 9.55142 15.3641 9.70493 15.1415 9.79893Z'

      function WhaleLogoSvg(props) {
        var sz = (props && props.size) || 38
        return h('svg', {
          width: sz,
          height: (sz * 17.04) / 23.16,
          viewBox: '0 0 23.16 17.04',
          fill: 'none',
          'aria-hidden': 'true',
        },
          h('path', {
            d: OFFICIAL_FISH_LOGO_PATH,
            fill: 'currentColor',
          }),
        )
      }

      function WorkspacesIcon(props) {
        var sz = (props && props.size) || 18
        return h('svg', { width: sz, height: sz, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
          h('rect', { x: 3, y: 3, width: 7, height: 7, rx: 1.5 }),
          h('rect', { x: 14, y: 3, width: 7, height: 7, rx: 1.5 }),
          h('rect', { x: 3, y: 14, width: 7, height: 7, rx: 1.5 }),
          h('rect', { x: 14, y: 14, width: 7, height: 7, rx: 1.5 })
        )
      }

      function GearIcon(props) {
        var sz = (props && props.size) || 18
        return h('svg', { width: sz, height: sz, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
          h('circle', { cx: 12, cy: 12, r: 3.2 }),
          h('path', { d: 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z' })
        )
      }

      // ── 双模多视图控制器（原生 WebContentsView 补丁优先，零补丁 <webview> 兜底） ──
      function hasNativeTabsBridge() {
        return Boolean(window.dshWorkspaceTabs && typeof window.dshWorkspaceTabs.switchTo === 'function')
      }

      function isSpaceProxyLocation() {
        try {
          var pathname = (window.location && window.location.pathname) || ''
          return /\/dsh-isolated-workspaces\/space-proxy\/[^/]+/.test(pathname)
        } catch (_e) {
          return false
        }
      }

      function navigateBackToMainHost() {
        try {
          if (window.top && window.top !== window && window.top.location && typeof window.top.location.assign === 'function') {
            window.top.location.assign('/')
            return true
          }
        } catch (_e) {}
        try {
          if (window.location && typeof window.location.assign === 'function') {
            window.location.assign('/')
            return true
          }
        } catch (_e) {}
        return false
      }

      var hydratedRunningTabs = false

      function triggerSpaceSelfReload() {
        var spId = store.state.spaceInfo && store.state.spaceInfo.spaceId
        store.toast(roleText('正在重启空间 Host 并切换到新视图...', 'Restarting the workspace host and switching to the new view…'), 'info')
        if (spId && window.dshHallShell?.reloadSpace) return shellAction(shell=>shell.reloadSpace(spId))
        if (spId && window.dshWorkspaceTabs && typeof window.dshWorkspaceTabs.requestReload === 'function') {
          try {
            window.dshWorkspaceTabs.requestReload(spId)
            return
          } catch (_e) {}
        }
        void postJson('/space-reload', {}).then(function (r) {
          if (!r.ok) {
            store.toast(r.error || roleText('重载空间失败，请返回主界面重试', 'Could not reload the workspace. Return to the main app and try again.'), 'error')
          }
        })
      }

      function reloadSpaceById(spaceId) {
        if (!spaceId) return Promise.resolve()
        store.toast(roleText('正在重启空间 Host...', 'Restarting the workspace host…'), 'info')
        const current=store.state.openTabs.find(tab=>tab.id===spaceId)
        return postJson('/spaces/reload', { id: spaceId, ...(current && {safeMode:!!current.safeMode}) }).then(function (r) {
          if (!r.ok) {
            store.toast(roleText('重启失败: ', 'Restart failed: ') + r.error, 'error')
            return r
          }
          var rt = r.data && r.data.runtime
          if (window.dshHallShell) return openSpaceTab(spaceId)
          if (rt && rt.launchUrl) {
            var sp = store.state.spaces.find(function (s) { return s.id === spaceId })
            var updatedTab = {
              id: spaceId,
              name: (sp && sp.name) || spaceId,
              launchUrl: rt.launchUrl,
              origin: rt.origin,
              port: rt.port,
              state: rt.state || 'running',
              busy: Boolean(rt.busy),
              safeMode: Boolean(rt.safeMode),
            }
            var nextTabs = store.state.openTabs.filter(function (x) { return x.id !== spaceId })
            nextTabs.push(updatedTab)
            store.set({ openTabs: nextTabs, activeTabId: spaceId, switcherOpen: false, contextMenu: null })
            if (hasNativeTabsBridge()) {
              try { window.dshWorkspaceTabs.openOrFocus(updatedTab) } catch (_e) {}
            }
          }
          void refreshMainData()
          return r
        })
      }

      function activateTab(tabId) {
        if (window.dshHallShell && (store.state.mode === 'space' || tabId !== 'main')) {
          store.set({ switcherOpen: false, contextMenu: null })
          return tabId === 'main' ? shellAction(shell => shell.main('start')) : openSpaceTab(tabId)
        }
        if (store.state.mode === 'space') {
          // 空间视图内点击切换：通知外层主窗口执行标签页切换；同窗 space-proxy 模式下直接退回主端 /
          store.set({ switcherOpen: false, contextMenu: null })
          try {
            if (window.dshWorkspaceTabs && typeof window.dshWorkspaceTabs.switchTo === 'function') {
              window.dshWorkspaceTabs.switchTo(tabId)
              return
            }
            if (tabId === 'main' && isSpaceProxyLocation() && navigateBackToMainHost()) {
              return
            }
            store.toast(roleText('请从打开此空间的窗口切换。','Switch from the window that opened this workspace.'),'info')
          } catch (_e) {}
          return
        }

        store.set({ activeTabId: tabId, switcherOpen: false, contextMenu: null })
        if (hasNativeTabsBridge()) {
          if (tabId === 'main') {
            try { window.dshWorkspaceTabs.switchTo('main') } catch (_e) {}
          } else {
            var targetTab = store.state.openTabs.find(function (x) { return x.id === tabId })
            if (targetTab && targetTab.launchUrl) {
              try { window.dshWorkspaceTabs.openOrFocus(targetTab) } catch (_e) {}
            } else {
              void openSpaceTab(tabId)
            }
          }
        }
        if (tabId === 'main') {
          try {
            var layout = store.state.ctx && store.state.ctx.get('layout')
            if (layout && typeof layout.selectPanel === 'function') {
              layout.selectPanel(null) // P0-01 铁律：回主会话一律传 null，严禁传 'conversation'
            }
          } catch (_e) {}
        }
      }

      function openHallView(subView) {
        if (store.state.mode === 'space') {
          if (window.dshHallShell) {
            const sidebarWidth = store.state.sidebarWidth
            store.set({switcherOpen:false,contextMenu:null})
            return shellAction(shell => shell.showHall(sidebarWidth ? {sidebarWidth} : {}))
          }
          store.set({ switcherOpen: false, contextMenu: null })
          try {
            if (window.dshWorkspaceTabs && typeof window.dshWorkspaceTabs.openHall === 'function') {
              window.dshWorkspaceTabs.openHall(subView || 'home')
              return
            }
            if (isSpaceProxyLocation() && navigateBackToMainHost()) {
              return
            }
            store.toast(roleText('请从主界面打开大厅。','Open the hall from the main app.'),'info')
          } catch (_e) {}
          return
        }
        // The standalone hall already is the hall. Never start Main from here.
        if (window.dshHallShell && window.dshHallShell.kind === 'hall') {
          store.set({ activeTabId: 'main', hallSubView: subView || 'home', switcherOpen: false, contextMenu: null })
          return
        }
        store.set({ activeTabId: 'main', hallSubView: subView || 'home', switcherOpen: false, contextMenu: null })
        if (hasNativeTabsBridge()) {
          try { window.dshWorkspaceTabs.switchTo('main') } catch (_e) {}
        }
        try {
          var layout = store.state.ctx && store.state.ctx.get('layout')
          if (layout && typeof layout.selectPanel === 'function') {
            layout.selectPanel(HALL_PANEL_ID)
          }
        } catch (_e) {}
      }

      // ── 主 Host 数据刷新与空间启停操作 ───────────────────────────────────
      var spacesSeq = 0, catalogSeq = 0, infoSeq = 0, refreshing = 0
      function refreshMainData() {
        var seq = ++catalogSeq
        return Promise.all([
          refreshSpaces(false),
          requestJson('/catalog').then(function (res) {
            if (seq !== catalogSeq) return
            if (res.ok) {
              store.set({ catalog: res.data })
              var isTenantMode = Boolean(res.data && res.data.tenantScope && (res.data.tenantScope.enforceRoot || res.data.tenantScope.scopeKey))
              if (!isTenantMode) {
                void requestJson('/events').then(function (evRes) {
                  if (seq !== catalogSeq) return
                  if (evRes.ok && evRes.data && Array.isArray(evRes.data.events)) {
                    store.set({
                      events: evRes.data.events,
                      eventHistory: Array.isArray(evRes.data.history) ? evRes.data.history : [],
                    })
                  }
                })
                void requestJson('/doctor/reports?limit=100').then(function (docRes) {
                  if (seq !== catalogSeq) return
                  if (docRes.ok && docRes.data && Array.isArray(docRes.data.reports)) {
                    store.set({
                      doctorReports: docRes.data.reports,
                      doctorReportsDir: docRes.data.reportsDir || '',
                    })
                  }
                })
              }
            } else {
              store.toast(res.error, 'error')
            }
          }),
          requestJson('/spaces/metrics').then(function (res) {
            if (seq !== catalogSeq) return
            if (res.ok && res.data && res.data.metrics) {
              store.set({ spaceMetrics: res.data.metrics })
            }
          }),
        ])
      }

      function refreshSpaceMetrics() {
        return requestJson('/spaces/metrics').then(function (res) {
          if (res.ok && res.data && res.data.metrics) {
            store.set({ spaceMetrics: res.data.metrics })
          }
        })
      }

      function formatBytesCompact(bytes) {
        if (typeof bytes !== 'number' || !isFinite(bytes) || bytes < 0) return '—'
        if (bytes < 1024) return bytes + ' B'
        if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
        if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
        return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB'
      }

      function formatUptimeCompact(ms) {
        if (typeof ms !== 'number' || !isFinite(ms) || ms < 0) return '—'
        var sec = Math.floor(ms / 1000)
        if (sec < 60) return sec + 's'
        var min = Math.floor(sec / 60)
        if (min < 60) return min + 'm'
        var hr = Math.floor(min / 60)
        var remMin = min % 60
        return hr + 'h ' + remMin + 'm'
      }

      function syncTraySpaces(spacesList) {
        if (!hasNativeTabsBridge() || typeof window.dshWorkspaceTabs.updateTraySpaces !== 'function') return
        try {
          var payload = (spacesList || []).filter(function (s) { return s && !s.archived }).map(function (s) {
            return {
              id: s.id,
              name: s.name,
              state: (s.runtime && s.runtime.state) || 'stopped',
              keepAlive: Boolean(s.keepAlive),
              isolationMode: (s.isolationMode === 'isolated' || (s.runtime && s.runtime.isolationMode === 'isolated')) ? 'isolated' : 'normal',
            }
          })
          void window.dshWorkspaceTabs.updateTraySpaces(payload)
        } catch (_e) {}
      }

      function refreshSpaces(light) {
        if (light && refreshing) return Promise.resolve()
        var seq = ++spacesSeq
        refreshing++
        return requestJson(light ? '/spaces?runtime=1' : '/spaces').then(function (sRes) {
          if (seq !== spacesSeq) return
          var patch = {}
          if (sRes.ok && Array.isArray(sRes.data.spaces)) {
            var rows = sRes.data.spaces
            // 同步更新已打开标签页的状态灯，并在首次加载主界面时自动恢复后台运行中的空间标签
            var byId = Object.create(null)
            for (var i = 0; i < rows.length; i++) byId[rows[i].id] = rows[i]
            patch.spaces = light ? store.state.spaces.map(function (s) {
              return byId[s.id] ? Object.assign({}, s, { runtime: byId[s.id].runtime }) : s
            }) : rows
            var baseTabs = store.state.openTabs.filter(function (tab) {
              if (byId[tab.id] && !byId[tab.id].archived) return true
              if (store.state.activeTabId === tab.id) patch.activeTabId = 'main'
              if (store.state.busyConfirm?.spaceId === tab.id) patch.busyConfirm = null
              if (store.state.contextMenu?.spaceId === tab.id) patch.contextMenu = null
              if (hasNativeTabsBridge()) {
                try { window.dshWorkspaceTabs.close(tab.id) } catch (_e) {}
              }
              return false
            })
            if (!hydratedRunningTabs && !window.dshHallShell && !window.__DSH_INDEPENDENT_HALL__) {
              hydratedRunningTabs = true
              var existingIds = {}
              for (var ei = 0; ei < baseTabs.length; ei++) existingIds[baseTabs[ei].id] = true
              var extra = []
              for (var si = 0; si < patch.spaces.length; si++) {
                var spItem = patch.spaces[si]
                var spRt = spItem.runtime || {}
                if (!spItem.archived && !existingIds[spItem.id] && (spRt.state === 'running' || spRt.state === 'keepalive') && spRt.launchUrl) {
                  extra.push({
                    id: spItem.id,
                    name: spItem.name,
                    launchUrl: spRt.launchUrl,
                    origin: spRt.origin,
                    port: spRt.port,
                    state: spRt.state,
                    busy: Boolean(spRt.busy),
                    safeMode: Boolean(spRt.safeMode),
                  })
                }
              }
              if (extra.length > 0) baseTabs = baseTabs.concat(extra)
            }
            patch.openTabs = baseTabs.map(function (tab) {
              var latest = byId[tab.id]
              if (!latest) return tab
              var rt = latest.runtime || {}
              var portChanged = Boolean(rt.port && rt.launchUrl && (rt.port !== tab.port || rt.launchUrl !== tab.launchUrl) && rt.state === 'running')
              var updatedTab = Object.assign({}, tab, {
                name: latest.name,
                state: rt.state || tab.state,
                busy: Boolean(rt.busy),
                safeMode: Boolean(rt.safeMode),
                port: portChanged ? rt.port : tab.port,
                origin: portChanged ? rt.origin : tab.origin,
                launchUrl: portChanged ? rt.launchUrl : tab.launchUrl,
              })
              // 若空间在内部触发了「重载空间」导致端口变更，自动把原生 WebContentsView 切到新端口 launchUrl
              if (portChanged && store.state.activeTabId === tab.id && hasNativeTabsBridge()) {
                try { window.dshWorkspaceTabs.openOrFocus(updatedTab) } catch (_e) {}
              }
              return updatedTab
            })
            store.set(patch)
            syncTraySpaces(patch.spaces)
          } else if (!light) store.toast(sRes.error || roleText('空间列表格式错误', 'Invalid workspace list format'), 'error')
        }).finally(function () { refreshing-- })
      }

      function refreshSpaceInfo() {
        var seq = ++infoSeq
        return requestJson('/space-info').then(function (res) {
          if (seq !== infoSeq) return
          if (res.ok && res.data) {
            store.set({ spaceInfo: res.data, needsReload: res.data.needsReload ?? store.state.needsReload })
          } else store.toast(res.error, 'error')
        })
      }

      function openSpaceTab(spaceId, opts) {
        opts = opts || {}
        if (window.dshHallShell) {
          store.set({switcherOpen:false,contextMenu:null})
          store.toast(roleText('正在打开空间…','Opening workspace…'))
          const toast=store.state.toast
          return shellAction(shell => shell.openSpace(spaceId,{safeMode:!!opts.safeMode})).then(result=>{
            if (toast===store.state.toast)store.set({toast:null})
            return result
          })
        }
        const existing=store.state.openTabs.find(item=>item.id===spaceId)
        if (existing?.state==='running' && !opts.safeMode && !existing.safeMode && !window.__DSH_INDEPENDENT_HALL__) {
          activateTab(spaceId)
          return Promise.resolve({ok:true})
        }
        store.toast(roleText('正在打开空间…','Opening workspace…'), 'info')
        return postJson('/spaces/start', { id: spaceId, safeMode: Boolean(opts.safeMode) }).then(function (res) {
          if (!res.ok) {
            store.toast(roleText('启动失败: ', 'Could not start the workspace: ') + res.error, 'error')
            return res
          }
          var rt = res.data?.runtime
          if (!rt?.launchUrl) {
            const error=roleText('未取得空间入口，请刷新后重试。','Workspace URL unavailable. Refresh and retry.')
            store.toast(error,'error');return {ok:false,error}
          }
          if (window.__DSH_INDEPENDENT_HALL__) {
            void refreshMainData()
            if (rt?.launchUrl && /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+\//.test(rt.launchUrl)) {
              window.open(rt.launchUrl, '_blank', 'noopener,noreferrer')
            } else store.toast(roleText('已启动，未取得本地入口。','Started without a local entry URL.'),'error')
            return res
          }
          var sp = store.state.spaces.find(function (s) { return s.id === spaceId })
          var tabObj = {
            id: spaceId,
            name: (sp && sp.name) || spaceId,
            launchUrl: rt.launchUrl,
            origin: rt.origin,
            port: rt.port,
            state: rt.state || 'running',
            busy: Boolean(rt.busy),
            safeMode: Boolean(rt.safeMode),
          }
          var nextTabs = store.state.openTabs.filter(function (x) { return x.id !== spaceId })
          nextTabs.push(tabObj)
          store.set({ openTabs: nextTabs, activeTabId: spaceId, switcherOpen: false, contextMenu:null, toast:null })
          if (hasNativeTabsBridge()) {
            try { window.dshWorkspaceTabs.openOrFocus(tabObj) } catch (_e) {}
          }
          void refreshMainData()
          return res
        })
      }

      function requestCloseTab(spaceId, force, immediate) {
        var endpoint = immediate ? '/spaces/stop' : '/spaces/close-tab'
        return postJson(endpoint, { id: spaceId, force: Boolean(force), immediate: Boolean(immediate) }).then(function (res) {
          if (res.data && res.data.blocked) {
            var sp = store.state.openTabs.find(function (x) { return x.id === spaceId })
              || store.state.spaces.find(function (x) { return x.id === spaceId })
            store.set({
              busyConfirm: {
                spaceId: spaceId,
                name: (sp && sp.name) || spaceId,
                reason: res.data.reason || 'busy',
                activity: res.data.activity || null,
                immediate: Boolean(immediate),
              },
            })
            return
          }
          if (!res.ok) {
            store.toast(roleText('关闭失败: ', 'Could not close the workspace: ') + res.error, 'error')
            return
          }
          var nextTabs = store.state.openTabs.filter(function (x) { return x.id !== spaceId })
          var wasActive = store.state.activeTabId === spaceId
          var nextActive = wasActive ? 'main' : store.state.activeTabId
          store.set({ openTabs: nextTabs, activeTabId: nextActive, busyConfirm: null, switcherOpen:false, contextMenu:null })
          if (window.dshHallShell?.closeSpace) return shellAction(shell=>shell.closeSpace(spaceId))
          if (hasNativeTabsBridge()) {
            try { window.dshWorkspaceTabs.close(spaceId) } catch (_e) {}
          }
          if (wasActive) activateTab('main')
          void refreshMainData()
        })
      }

      // ── 组件 1：统一「工作空间」下拉切换列表 + 右键菜单 + 繁忙关闭弹窗（Portal） ──
      function reloadNotice(inSettings=false){
        return h('div',{key:'reload-banner',className:inSettings?'wsa-reload wsa-row':'dshws-banner',role:'status'},
          h('span',{className:'wsa-body'},t('needsReload')),
          h('button',{type:'button',className:'dshws-btn dshws-btn-sm dshws-btn-primary',onClick:()=>{store.set({needsReload:false});triggerSpaceSelfReload()}},t('reloadNow')),
          h('button',{type:'button',className:'dshws-btn dshws-btn-sm',onClick:()=>store.set({needsReload:false})},t('dismiss')))
      }

      function SwitcherOverlay() {
        var st = useWsStore()
        var els = []

        if (st.switcherOpen) {
          const rect=st.switcherAnchorRect || {left:12,top:48}
          const close=()=>store.set({switcherOpen:false,contextMenu:null})
          const current=st.mode==='space'?st.spaceInfo?.spaceId:st.activeTabId!=='main'?st.activeTabId:null
          const guest=st.mode==='space'
          const spaceLabel=(st.spaceInfo && (st.spaceInfo.spaceName || st.spaceInfo.name || st.spaceInfo.spaceId)) || ''
          const canExitToMain=guest && (Boolean(window.dshHallShell) || hasNativeTabsBridge() || isSpaceProxyLocation())
          const popStyle={left:Math.max(4,Math.min(rect.left,window.innerWidth-292)),top:Math.max(4,Math.min(rect.top,window.innerHeight-340)),maxWidth:'calc(100vw - 8px)',boxSizing:'border-box',maxHeight:'min(360px,95vh)',overflowY:'auto'}
          els.push(h('div',{key:'shadow',className:'dshws-switcher-backdrop',onClick:close}),
            h('div',{key:'switcher',className:'dshws-switcher-pop',style:popStyle,role:'menu','aria-label':t('workspaces'),
              onKeyDown:e=>{if(e.key==='Escape'){e.preventDefault();close()}}},
              guest && spaceLabel && h('div',{className:'dshws-switcher-head'},
                h('span',null,t('currentSpace')),
                h('strong',{title:spaceLabel},spaceLabel)),
              canExitToMain && h('button',{type:'button',role:'menuitem',className:'dshws-switcher-row',onClick:()=>{close();return activateTab('main')}},
                h('span',{'aria-hidden':'true'},'←'),
                h('span',null,t('exitToMain'))),
              h('button',{type:'button',role:'menuitem',className:'dshws-switcher-row',onClick:()=>openHallView('home')},
                h('span',{'aria-hidden':'true'},'⊞'),
                h('span',null,t('openHall'))),
              h(LaunchBar,{side:true,popup:true,hideMain:canExitToMain}),
              current && h('div',{className:'dshws-switcher-sep',role:'separator'}),
              current && h('button',{type:'button',role:'menuitem',className:'dshws-switcher-row',onClick:()=>{close();return guest?triggerSpaceSelfReload():reloadSpaceById(current)}},
                h('span',{'aria-hidden':'true'},'↻'),
                h('span',null,t('restart'))),
              current && !guest && h('button',{type:'button',role:'menuitem',className:'dshws-switcher-row',onClick:()=>{close();return requestCloseTab(current,false)}},
                h('span',{'aria-hidden':'true'},'×'),
                h('span',null,t('closeTab')))))
        }

        // 右键菜单（重启空间 / 停止 host / 安全模式 / 打开详情）
        if (st.contextMenu) {
          var cm = st.contextMenu
          els.push(
            h('div', {
              key: 'cm-pop',
              className: 'dshws-switcher-pop',
              style: { left: Math.min(cm.x, window.innerWidth - 200), top: Math.min(cm.y, window.innerHeight - 180), width: 186, zIndex: 1220 },
            },
              h('div', {
                className: 'dshws-switcher-row',
                onClick: function () {
                  store.set({ contextMenu: null, switcherOpen: false })
                  void reloadSpaceById(cm.spaceId)
                },
              }, t('restart')),
              h('div', {
                className: 'dshws-switcher-row',
                onClick: function () {
                  store.set({ contextMenu: null, switcherOpen: false })
                  void openSpaceTab(cm.spaceId, { safeMode: true })
                },
              }, t('safeModeOpen')),
              h('div', {
                className: 'dshws-switcher-row',
                onClick: function () {
                  store.set({ contextMenu: null, switcherOpen: false, selectedDetailId: cm.spaceId })
                  openHallView('details')
                },
              }, t('cardDetails')),
              h('div', {
                className: 'dshws-switcher-row',
                style: { color: '#ef4444' },
                onClick: function () {
                  store.set({ contextMenu: null, switcherOpen: false })
                  void requestCloseTab(cm.spaceId, true)
                },
              }, t('stopHost'))
            )
          )
        }

        // 活跃后台任务 / 定时任务关闭确认弹窗（Q11 + Q40）
        if (st.busyConfirm) {
          var bc = st.busyConfirm
          var act = bc.activity || {}
          var schedList = Array.isArray(act.scheduledTasks) ? act.scheduledTasks : []
          var jobList = Array.isArray(act.activeJobs) ? act.activeJobs : []
          var hasSched = schedList.length > 0
          els.push(
            h('div', { key: 'busy-modal', className: 'dshws-modal-mask', style: { zIndex: 1460 } },
              h('div', { className: 'dshws-modal-box', style: { width: 460 } },
                h('h3', { style: { margin: '0 0 8px', fontSize: 16 } }, (hasSched && !act.busy ? roleText('存在运行中的定时任务', 'Scheduled tasks are enabled') : t('busyCloseTitle')) + ' · ' + bc.name),
                h('p', { style: { margin: '0 0 10px', fontSize: 13, color: 'var(--dsw-alias-label-secondary,#9ca3af)', lineHeight: 1.55 } },
                  hasSched
                    ? roleText('该工作空间当前存在后台任务或已启用的定时任务，直接关闭会导致任务中断或定时任务暂停执行。', 'This workspace has background jobs or enabled schedules. Closing it will interrupt running jobs or pause scheduled tasks.')
                    : t('busyCloseBody')),
                (act.activeTurns > 0 || jobList.length > 0 || schedList.length > 0) && h('div', {
                  style: {
                    padding: '10px 12px',
                    marginBottom: 14,
                    borderRadius: 8,
                    background: 'var(--dsw-alias-bg-base,#101217)',
                    border: '1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.16))',
                    fontSize: 12,
                    lineHeight: 1.65,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                  },
                },
                  act.activeTurns > 0 && h('div', null, roleText('• 正在进行的对话回合：', '• Active conversation turns: ') + act.activeTurns + roleText(' 个', '')),
                  jobList.length > 0 && h('div', null, roleText('• 活跃后台任务（', '• Active background jobs (') + jobList.length + roleText('）：', '): ') + jobList.slice(0, 3).map(function (j) { return j.label }).join(roleText('、', ', '))),
                  schedList.length > 0 && h('div', null, roleText('• 已启用定时任务（', '• Enabled scheduled tasks (') + schedList.length + roleText('）：', '): ') + schedList.slice(0, 3).map(function (s) { return s.title }).join(roleText('、', ', ')))
                ),
                h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' } },
                  h('button', { type: 'button', className: 'dshws-btn', onClick: function () { store.set({ busyConfirm: null }) } }, roleText('取消（不关闭）', 'Cancel and keep open')),
                  h('button', {
                    type: 'button',
                    className: 'dshws-btn dshws-btn-primary',
                    onClick: function () {
                      store.set({ busyConfirm: null, activeTabId: 'main' })
                      activateTab('main')
                    },
                  }, t('keepBackground')),
                  h('button', {
                    type: 'button',
                    className: 'dshws-btn dshws-btn-danger',
                    onClick: function () { void requestCloseTab(bc.spaceId, true, Boolean(bc.immediate)) },
                  }, roleText('强制中断并关闭', 'Force stop and close'))
                )
              )
            )
          )
        }

        // Both view adapters route sidebar navigation to the shared chooser.

        // 空间内插件变更提示条（Q37）
        if (st.mode === 'space' && st.needsReload) {
          els.push(reloadNotice())
        }

        // Toast 轻提示
        if (st.toast) {
          els.push(h('div', { key: 'toast', className: 'dshws-toast', role:st.toast.kind==='error'?'alert':'status' }, st.toast.msg))
        }

        if (els.length === 0) return null
        return typeof ReactDOM.createPortal === 'function'
          ? ReactDOM.createPortal(h(React.Fragment, null, els), document.body)
          : h(React.Fragment, null, els)
      }

      // Each compatibility view owns its lease; navigation stays in the host.
      function SpaceWebViewPane(props) {
        var st = useWsStore()
        var tab = props.tab
        var active = props.active
        var wvRef = React.useRef(null)
        var _lease = React.useState(null) // { lease, partition }
        var leaseInfo = _lease[0], setLeaseInfo = _lease[1]
        var _iframeUrl = React.useState('')
        var iframeUrl = _iframeUrl[0], setIframeUrl = _iframeUrl[1]
        var _phase = React.useState('acquiring') // 'acquiring' | 'loading' | 'ready' | 'error'
        var phase = _phase[0], setPhase = _phase[1]
        var _errText = React.useState('')
        var errText = _errText[0], setErrText = _errText[1]
        var navigatedRef = React.useRef(false)
        var [attempt, retry] = React.useReducer(function (n) { return n + 1 }, 0)
        const [linked,setLinked]=React.useState(false)
        function chooser(left=12,top=48) {
          const st=store.state
          if(st.activeTabId!==tab.id || st.busyConfirm || st.promptDialog || st.switcherOpen)return
          store.set({switcherOpen:true,contextMenu:null,switcherAnchorRect:{left,top}})
        }

        // 1. 获取官方 DesktopBrowserGuests 租约（main.js:24229-24247），卸载时自动 release
        React.useEffect(function () {
          var cancelled = false
          var activeLease = null
          navigatedRef.current = false
          setLinked(false);setLeaseInfo(null);setIframeUrl('')
          setPhase('acquiring')
          setErrText('')

          var browserApi = window.dshDesktop && window.dshDesktop.browser
          if (!browserApi || typeof browserApi.acquire !== 'function') {
            var targetUrl = API + '/space-proxy/' + encodeURIComponent(tab.id) + '/'
            setIframeUrl(targetUrl)
            setPhase('loading')
            return
          }

          var acquireTimer = setTimeout(function () {
            cancelled = true
            setPhase('error')
            setErrText(roleText('申请空间视图租约超时，请重新加载', 'The workspace view request timed out. Reload to try again.'))
          }, 18000)
          function release(lease) {
            if (lease && typeof browserApi.release === 'function') {
              Promise.resolve().then(function () { return browserApi.release(lease) }).catch(function () {})
            }
          }
          Promise.resolve().then(function () {
            if (!cancelled) return browserApi.acquire('dsh-space-' + tab.id)
          }).then(function (res) {
            clearTimeout(acquireTimer)
            if (cancelled || !res || !res.lease || !res.partition) {
              release(res?.lease)
              if (cancelled) return
              setPhase('error')
              setErrText(roleText('获取空间视图租约失败（返回空租约）', 'Could not open the workspace view: the host returned an empty lease.'))
              return
            }
            activeLease = res.lease
            setLeaseInfo(res)
            setPhase('loading')
          }).catch(function (err) {
            clearTimeout(acquireTimer)
            if (!cancelled) {
              setPhase('error')
              setErrText(roleText('申请空间视图租约失败: ', 'Could not acquire the workspace view lease: ') + String(err && err.message ? err.message : err))
            }
          })

          return function () {
            cancelled = true
            clearTimeout(acquireTimer)
            release(activeLease)
          }
        }, [tab.id, tab.launchUrl, attempt])

        // 2. 监听 <webview> dom-ready 握手：在 about:blank#<lease> 绑定完成后立刻导航到 tab.launchUrl
        React.useEffect(function () {
          var el = wvRef.current
          if (!el || !leaseInfo) return

          var navigationTimer, cancelled = false
          var loadTimeout = setTimeout(function () {
            setPhase('error')
            setErrText(roleText('空间页面加载超时（请检查是否有异常插件阻塞前端启动，可点击「安全模式打开」排查）', 'The workspace took too long to load. A plugin may be blocking startup. Try Open in Safe Mode to investigate.'))
          }, 18000)

          function onDomReady() {
            if (!navigatedRef.current) {
              navigatedRef.current = true
              // 留 30ms 给主进程 did-attach-webview 的 guest.once('dom-ready') 完成 lease.guest 绑定
              navigationTimer = setTimeout(async function () {
                try {
                  if (el && typeof el.loadURL === 'function') {
                    await el.loadURL(tab.launchUrl)
                  } else if (el) {
                    el.setAttribute('src', tab.launchUrl)
                  }
                } catch (err) {
                  if (cancelled || err?.errno === -3 || err?.code === 'ERR_ABORTED') return
                  clearTimeout(loadTimeout)
                  setPhase('error')
                  setErrText(roleText('导航空间 URL 失败: ', 'Could not open the workspace URL: ') + String(err && err.message ? err.message : err))
                }
              }, 30)
            }
          }

          // Electron guests are top-level documents, not iframes. Only accept a
          // request to show host-owned UI. Guests cannot select an action, a
          // workspace, a URL, or bypass the host's confirmation flow.
          const local=()=>{
            try {const u=new URL(el.getURL());return u.origin===tab.origin && u.protocol==='http:' && ['127.0.0.1','localhost','[::1]'].includes(u.hostname)} catch {return false}
          }
          const announce=()=>{
            if(typeof el.executeJavaScript!=='function')return
            Promise.resolve(el.executeJavaScript("window.dispatchEvent(new Event('dsh-ws-chooser-host'))")).catch(()=>{})
          }
          function onMenu(e, level, text){
            if(cancelled)return
            const message=typeof e?.message==='string'?e.message:(typeof text==='string'?text:(typeof e?.details?.message==='string'?e.details.message:''))
            if(!message.startsWith(MENU_SIGNAL+':')||!local())return
            const tail=message.slice(MENU_SIGNAL.length+1)
            if(tail==='ready'){setLinked(true);return}
            if(tail==='hello'){announce();return}
            const match=/^(\d{1,5}):(\d{1,5})$/.exec(tail)
            if(!match)return
            const bounds=el.getBoundingClientRect()
            chooser(bounds.left+Number(match[1]),bounds.top+Number(match[2]))
          }
          function onNavigate(e, urlArg){
            const url=typeof e?.url==='string'?e.url:(typeof urlArg==='string'?urlArg:'')
            if(!url||e?.isMainFrame===false)return
            try {if(new URL(url).origin!==tab.origin)setLinked(false)} catch {setLinked(false)}
          }
          function onFinishLoad() {
            try {
              var curUrl = typeof el.getURL === 'function' ? el.getURL() : ''
              if (curUrl && curUrl.indexOf('about:blank') !== 0) {
                clearTimeout(loadTimeout)
                setPhase('ready')
                // Fixed DOM event only. No runtime values, credentials, or host
                // API are passed into the guest. If unsupported keep a real exit.
                if(local())announce();else setLinked(false)
              }
            } catch (_e) {
              if (navigatedRef.current) {
                clearTimeout(loadTimeout)
                setPhase('ready')
              }
            }
          }

          function onFailLoad(ev) {
            if (ev && ev.isMainFrame === false) return
            if (ev && ev.errorCode === -3) return // -3 = ERR_ABORTED（303 重定向正常中止）
            clearTimeout(loadTimeout)
            setPhase('error')
            setErrText(roleText('空间视图加载失败 (', 'Workspace view failed to load (') + (ev ? (ev.errorCode + ': ' + ev.errorDescription) : 'unknown') + ')')
          }

          function onCrashed() {
            clearTimeout(loadTimeout)
            setPhase('error')
            setErrText(roleText('空间渲染进程意外崩溃', 'The workspace renderer crashed unexpectedly.'))
          }

          el.addEventListener('console-message', onMenu)
          el.addEventListener('did-start-navigation', onNavigate)
          el.addEventListener('render-process-gone',onCrashed)
          el.addEventListener('dom-ready', onDomReady)
          el.addEventListener('did-finish-load', onFinishLoad)
          el.addEventListener('did-fail-load', onFailLoad)
          el.addEventListener('crashed', onCrashed)
          return function () {
            cancelled = true
            clearTimeout(navigationTimer)
            clearTimeout(loadTimeout)
            el.removeEventListener('console-message', onMenu)
            el.removeEventListener('did-start-navigation', onNavigate)
            el.removeEventListener('render-process-gone',onCrashed)
            el.removeEventListener('dom-ready', onDomReady)
            el.removeEventListener('did-finish-load', onFinishLoad)
            el.removeEventListener('did-fail-load', onFailLoad)
            el.removeEventListener('crashed', onCrashed)
          }
        }, [leaseInfo, tab.launchUrl])

        function reloadView() {
          retry()
        }


        return h('div', {
          className: 'dshws-view-slot',
          'data-active': active ? 'true' : 'false',
        },
          !linked && h('div', { className: 'dshws-view-topbar' },
            h('div', { className: 'dshws-view-topbar-left' },
              h('button', {
                type: 'button',
                className: 'dshws-btn dshws-btn-sm',
                onClick: function () { openHallView('home') },
              }, roleText('← 返回', '← Back'), h('span', { className: 'dshws-topbar-back-extra' }, roleText('大厅', ' to Hall'))),
              h('button', {
                type: 'button',
                className: 'dshws-btn dshws-btn-sm',
                onClick: function () { chooser(12, 48) },
              }, t('workspaces')),
              h('span', { className: 'dshws-view-topbar-title' }, tab.name || tab.id)),
            h('div', { className: 'dshws-view-topbar-right' },
              isCloudWebSurface() && languageButton(st.lang),
              h('button', {
                type: 'button',
                className: 'dshws-btn dshws-btn-sm',
                onClick: retry,
              }, roleText('重新加载', 'Reload')))),
          leaseInfo && h('webview', {
            key: leaseInfo.lease,
            ref: wvRef,
            className: 'dshws-webview',
            src: 'about:blank#' + leaseInfo.lease,
            partition: leaseInfo.partition,
          }),
          !leaseInfo && iframeUrl && h('iframe', {
            key: iframeUrl + '#' + attempt,
            className: 'dshws-webview',
            src: iframeUrl,
            style: { width: '100%', height: '100%', border: 0, display: 'block', background: 'var(--dsw-alias-bg-base,#fff)' },
            onLoad: function () { setPhase('ready') },
            onError: function () {
              setPhase('error')
              setErrText(roleText('工作空间内嵌页面加载失败，请点击重新加载', 'Workspace iframe failed to load. Click Reload to retry.'))
            },
          }),

          (phase === 'acquiring' || phase === 'loading') && h('div', { className: 'dshws-space-state-mask' },
            h('div', { style: { fontSize: 15, fontWeight: 600 } }, roleText('正在加载工作空间「', 'Loading workspace “') + tab.name + roleText('」...', '”…')),
            h('div', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, roleText('独立 Host 已就绪 (', 'Dedicated host ready (') + (tab.origin || '') + roleText(')，正在完成安全鉴权与界面初始化', '). Authenticating and initializing the interface…')),
            h('div', { style: { display: 'flex', gap: 8, marginTop: 6 } },
              h('button', { type: 'button', className: 'dshws-btn', onClick: function () { activateTab('main') } }, roleText('← 先返回主界面', '← Return to main app')),
              h('button', { type: 'button', className: 'dshws-btn', onClick: function () { void openSpaceTab(tab.id, { safeMode: true }) } }, t('safeModeOpen'))
            )
          ),

          phase === 'error' && h('div', { className: 'dshws-space-state-mask' },
            h('div', { style: { fontSize: 16, fontWeight: 700, color: '#ef4444' } }, roleText('工作空间视图未能正常显示', 'Could not display the workspace')),
            h('div', { style: { fontSize: 13, maxWidth: 520, color: 'var(--dsw-alias-label-secondary,#9ca3af)', lineHeight: 1.6 } }, errText),
            h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center', marginTop: 8 } },
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-primary', onClick: reloadView }, roleText('重新加载', 'Reload')),
              h('button', { type: 'button', className: 'dshws-btn', onClick: function () { void openSpaceTab(tab.id, { safeMode: true }) } }, t('safeModeOpen')),
              h('button', { type: 'button', className: 'dshws-btn', onClick: function () { activateTab('main') } }, roleText('← 返回主界面', '← Back to main app'))
            )
          )
        )
      }

      function SpaceViewsOverlay() {
        var st = useWsStore()
        if (st.mode !== 'main' || window.dshHallShell || hasNativeTabsBridge() || window.__DSH_INDEPENDENT_HALL__) return null
        if (!st.openTabs || st.openTabs.length === 0) return null
        return h('div', { className: 'dshws-views-layer', 'data-dshws-views': '' },
          st.openTabs.map(function (tab) {
            return h(SpaceWebViewPane, {
              key: tab.id,
              tab: tab,
              active: st.activeTabId === tab.id,
            })
          })
        )
      }

      // ── 通用可搜索复选框名单选择器（彻底消灭所有名单类手动输入！） ──
      function ChecklistSelector(props) {
        var title = props.title
        var items = props.items || [] // [{ id, label, desc?, disabled?, tag? }]
        var selected = props.selected || []
        var emptyText = props.emptyText || roleText('暂无可选项', 'No options available')
        const selectable = props.countEnabledOnly ? items.filter(it => !it.disabled) : items
        const checkedCount = props.countEnabledOnly ? selectable.filter(it => selected.includes(it.id)).length : selected.length
        var _kw = React.useState('')
        var kw = _kw[0], setKw = _kw[1]

        var q = kw.trim().toLowerCase()
        var filtered = items.filter(function (it) {
          if (!q) return true
          return String(it.id).toLowerCase().indexOf(q) >= 0
            || String(it.label || '').toLowerCase().indexOf(q) >= 0
            || String(it.desc || '').toLowerCase().indexOf(q) >= 0
        })

        function toggleOne(id) {
          var exists = selected.indexOf(id) >= 0
          props.onChange(exists ? selected.filter(function (x) { return x !== id }) : selected.concat([id]))
        }

        function selectAllVisible() {
          var addIds = filtered.filter(function (it) { return !it.disabled }).map(function (it) { return it.id })
          var next = selected.slice()
          for (var i = 0; i < addIds.length; i++) {
            if (next.indexOf(addIds[i]) === -1) next.push(addIds[i])
          }
          props.onChange(next)
        }

        function clearAll() {
          props.onChange([])
        }

        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 } },
            h('div', { style: { fontSize: 13, fontWeight: 600 } }, title + roleText('（已选 ', ' (selected: ') + checkedCount + roleText(' / 共 ', ' / ') + selectable.length + roleText('）', ')')),
            h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
              h('input', {
                className: 'dshws-input',
                style: { width: 170, height: 26, padding: '3px 8px', fontSize: 12 },
                placeholder: roleText('搜索过滤...', 'Filter…'),
                value: kw,
                onChange: function (e) { setKw(e.target.value) },
              }),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: selectAllVisible }, roleText('全选', 'Select all')),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: clearAll }, roleText('清空', 'Clear'))
            )
          ),
          filtered.length === 0
            ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)', padding: '6px 0' } }, emptyText)
            : h('div', { className: 'dshws-checklist-box' },
                h('div', { className: 'dshws-checklist-grid' },
                  filtered.map(function (it) {
                    var checked = selected.indexOf(it.id) >= 0
                    return h('label', {
                      key: it.id,
                      title: it.desc || it.id,
                      className: 'dshws-badge ' + (it.disabled ? 'dshws-row-disabled' : ''),
                      style: {
                        padding: '5px 10px',
                        cursor: it.disabled ? 'not-allowed' : 'pointer',
                        borderColor: checked ? '#3b82f6' : undefined,
                        background: checked ? 'rgba(37,99,235,0.14)' : undefined,
                        color: checked ? 'var(--dsw-alias-label-primary,#f3f4f6)' : undefined,
                      },
                    },
                      h('input', {
                        type: 'checkbox',
                        disabled: Boolean(it.disabled),
                        checked: checked,
                        onChange: function () { toggleOne(it.id) },
                      }),
                      h('span', null, it.label || it.id),
                      it.tag && h('span', { style: { fontSize: 11, opacity: 0.72 } }, '· ' + it.tag)
                    )
                  })
                )
              )
        )
      }

      // ── 宽敞单列两行插件白名单选择器（支持官方系统插件 + 社区/自制插件，每行一个独立大选项） ──
      function PluginCardSelector(props) {
        var rawItems = props.plugins || []
        var selected = props.selected || []
        var _filter = React.useState('all') // 'all' | 'official' | 'community' | 'selected'
        var filter = _filter[0], setFilter = _filter[1]
        var _kw = React.useState('')
        var kw = _kw[0], setKw = _kw[1]

        // 兼容对象数组与旧字符串数组
        var normalized = []
        var seen = Object.create(null)
        for (var i = 0; i < rawItems.length; i++) {
          var it = rawItems[i]
          if (typeof it === 'string') {
            if (!seen[it]) {
              seen[it] = true
              normalized.push({ id: it, name: it, title: it, description: '', source: it.indexOf('@deepseek-ai/') === 0 ? 'official' : 'community', installedInMain: true })
            }
          } else if (it && it.id && !seen[it.id]) {
            seen[it.id] = true
            normalized.push(it)
          }
        }
        // 把当前已选但不在目录中的插件也补上，防止丢失可见性
        for (var j = 0; j < selected.length; j++) {
          var sid = selected[j]
          if (sid && !seen[sid]) {
            seen[sid] = true
            normalized.push({ id: sid, name: sid, title: sid, description: roleText('（主界面当前未安装此插件）', '(Not installed in the main app)'), source: sid.indexOf('@deepseek-ai/') === 0 ? 'official' : 'community', installedInMain: false })
          }
        }

        var officialCount = normalized.filter(function (p) { return p.source === 'official' }).length
        var communityCount = normalized.filter(function (p) { return p.source !== 'official' }).length
        var q = kw.trim().toLowerCase()

        var visible = normalized.filter(function (p) {
          if (filter === 'official' && p.source !== 'official') return false
          if (filter === 'community' && p.source === 'official') return false
          if (filter === 'selected' && selected.indexOf(p.id) === -1) return false
          if (q) {
            return String(p.title || '').toLowerCase().indexOf(q) >= 0
              || String(p.id || '').toLowerCase().indexOf(q) >= 0
              || String(p.description || '').toLowerCase().indexOf(q) >= 0
          }
          return true
        })

        function toggleOne(id) {
          var exists = selected.indexOf(id) >= 0
          props.onChange(exists ? selected.filter(function (x) { return x !== id }) : selected.concat([id]))
        }

        function selectVisible() {
          var next = selected.slice()
          for (var k = 0; k < visible.length; k++) {
            if (next.indexOf(visible[k].id) === -1) next.push(visible[k].id)
          }
          props.onChange(next)
        }

        function clearVisible() {
          var visSet = Object.create(null)
          for (var k = 0; k < visible.length; k++) visSet[visible[k].id] = true
          props.onChange(selected.filter(function (id) { return !visSet[id] }))
        }

        function selectMainOfficial() {
          var next = selected.slice()
          for (var k = 0; k < normalized.length; k++) {
            var p = normalized[k]
            if (p.source === 'official' && p.installedInMain && next.indexOf(p.id) === -1) {
              next.push(p.id)
            }
          }
          props.onChange(next)
        }

        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12, width: '100%' } },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 } },
            h('div', { style: { fontSize: 13.5, fontWeight: 600 } },
              (props.title || roleText('插件白名单（含官方系统插件与社区/自制插件，未勾选插件不会加载）', 'Plugin allowlist (only selected official, community and custom plugins will load)')) + roleText(' · 已选 ', ' · Selected: ') + selected.length + ' / ' + normalized.length),
            props.extraAction || null
          ),

          // 分类筛选栏 + 搜索框 + 快捷操作
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 } },
            h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
              [
                { id: 'all', label: roleText('全部 (', 'All (') + normalized.length + ')' },
                { id: 'official', label: roleText('官方系统插件 (', 'Official (') + officialCount + ')' },
                { id: 'community', label: roleText('社区与自制 (', 'Community & custom (') + communityCount + ')' },
                { id: 'selected', label: roleText('已勾选 (', 'Selected (') + selected.length + ')' },
              ].map(function (tabItem) {
                return h('button', {
                  key: tabItem.id,
                  type: 'button',
                  className: 'dshws-btn dshws-btn-sm ' + (filter === tabItem.id ? 'dshws-btn-primary' : ''),
                  onClick: function () { setFilter(tabItem.id) },
                }, tabItem.label)
              })
            ),
            h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
              h('input', {
                className: 'dshws-input',
                style: { width: 210, height: 28, padding: '4px 9px', fontSize: 12 },
                placeholder: roleText('按插件名 / 包名 / 说明搜索...', 'Search by plugin, package or description…'),
                value: kw,
                onChange: function (e) { setKw(e.target.value) },
              }),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: selectMainOfficial }, roleText('勾选主界面官方插件', 'Select official main app plugins')),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: selectVisible }, roleText('全选当前', 'Select visible')),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: clearVisible }, roleText('清空当前', 'Clear visible'))
            )
          ),

          // 宽敞单列列表（一行一个独立大选项：第一行名字 + 来源标，第二行说明）
          visible.length === 0
            ? h('div', { style: { padding: '20px 12px', textAlign: 'center', fontSize: 12.5, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, roleText('当前筛选下没有匹配的插件', 'No plugins match the current filters.'))
            : h('div', { className: 'dshws-plugin-list' },
                visible.map(function (p) {
                  var checked = selected.indexOf(p.id) >= 0
                  var isOfficial = p.source === 'official'
                  return h('label', {
                    key: p.id,
                    className: 'dshws-plugin-row',
                    'data-checked': checked ? 'true' : 'false',
                  },
                    h('input', {
                      type: 'checkbox',
                      checked: checked,
                      onChange: function () { toggleOne(p.id) },
                    }),
                    h('div', { className: 'dshws-plugin-body' },
                      h('div', { className: 'dshws-plugin-head' },
                        h('span', { className: 'dshws-plugin-title' }, p.title || p.id),
                        h('span', { className: 'dshws-badge ' + (isOfficial ? 'dshws-tag-official' : 'dshws-tag-community') }, isOfficial ? roleText('官方系统', 'Official') : roleText('社区/自制', 'Community/custom')),
                        p.installedInMain && p.mainEnabled !== false && h('span', { className: 'dshws-badge dshws-tag-main' }, roleText('主界面已启用', 'Enabled in main app')),
                        p.installedInMain && p.mainEnabled === false && h('span', { className: 'dshws-badge dshws-badge-warn' }, roleText('主界面已装未启用（可单连）', 'Installed but disabled in main app (can connect directly)')),
                        p.title !== p.id && h('span', { className: 'dshws-plugin-pkg' }, p.id)
                      ),
                      h('div', { className: 'dshws-plugin-desc' },
                        p.description || (isOfficial ? roleText('DeepSeek Harness 官方内置可选功能包。', 'Optional feature bundled with DeepSeek Harness.') : roleText('暂无功能说明。', 'No description available.')))
                    )
                  )
                })
              )
        )
      }

      // ── 通用模型白名单分组选择器 + 子代理选模开关组件（创建向导 & 空间设置共用） ──
      function ModelWhitelistEditor(props) {
        var models = props.models || []
        var selected = props.selected || []
        const localKeys=new Set(models.filter(Boolean).map(x=>x.key||x.provider+'/'+(x.id||x.model||x.name)))
        if(props.assetRows&&!props.privateOnly) {
          models=models.concat(selected.filter(k=>!localKeys.has(k)&&!props.privateIds?.has(k.split('/')[0])).map(key=>({key,provider:key.split('/')[0],name:key,missing:true})))
          for(const x of models)localKeys.add(x.key||x.provider+'/'+x.id)
        }
        var defaultModel = props.defaultModel || (selected[0] || null)
        var allowSubagentOther = Boolean(props.allowSubagentOther)
        var subagentSelected = props.subagentSelected || []
        var _search = React.useState('')
        var search = _search[0], setSearch = _search[1]
        var _manual = React.useState('')
        var manual = _manual[0], setManual = _manual[1]

        // 按 provider 分组
        var groups = Object.create(null)
        var kw = search.trim().toLowerCase()
        for (var i = 0; i < models.length; i++) {
          var m = models[i]
          if (!m || typeof m !== 'object') continue
          var key = m.key || ((m.provider ? m.provider + '/' : '') + (m.id || m.model || m.name))
          var label = m.name || m.id || key
          if (kw && key.toLowerCase().indexOf(kw) === -1 && String(label).toLowerCase().indexOf(kw) === -1) continue
          var pKey = m.providerName || m.provider || 'other'
          if (!groups[pKey]) groups[pKey] = []
          groups[pKey].push({ key: key, label: label, provider: m.provider || pKey, id: m.id || key,info:m })
        }
        var groupNames = Object.keys(groups).sort()

        function changeAllowed(next) {
          var nextDef = (defaultModel && next.indexOf(defaultModel) >= 0) ? defaultModel : (next[0] || null)
          var nextSub = subagentSelected.filter(function (x) { return next.indexOf(x) >= 0 })
          props.onChange({ allowed: next, defaultModel: nextDef, allowSubagentOtherModels: allowSubagentOther, subagentAllowedModels: nextSub })
        }

        function toggleModel(key) {
          changeAllowed(selected.includes(key) ? selected.filter(function (x) { return x !== key }) : selected.concat([key]))
        }

        function addManualModel() {
          var v = manual.trim()
          if (!v) return
          var next = selected.indexOf(v) >= 0 ? selected : selected.concat([v])
          props.onChange({ allowed: next, defaultModel: defaultModel || v, allowSubagentOtherModels: allowSubagentOther, subagentAllowedModels: subagentSelected })
          setManual('')
        }

        function toggleSubModel(key) {
          var base = subagentSelected.length > 0 ? subagentSelected : selected
          var exists = base.indexOf(key) >= 0
          var nextSub = exists ? base.filter(function (x) { return x !== key }) : base.concat([key])
          props.onChange({ allowed: selected, defaultModel: defaultModel, allowSubagentOtherModels: allowSubagentOther, subagentAllowedModels: nextSub })
        }

        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 } },
            h('div', { style: { fontSize: 13, fontWeight: 600 } },
              (props.privateOnly?roleText('专属模型（已选 ','Local models (selected: '):roleText('模型白名单（已选 ', 'Model allowlist (selected: ')) + selected.filter(k=>localKeys.has(k)).length + ' / ' + models.length + (props.assetRows?roleText('；两区均不选则不限制）', '; empty in both sections means unrestricted)'):roleText('；留空则不限制）','; empty means unrestricted)'))),
            h('div', { style: { display: 'flex', gap: 6 } },
              h('input', {
                className: 'dshws-input',
                style: { width: 190, height: 28, padding: '4px 8px', fontSize: 12 },
                placeholder: roleText('搜索 provider / 模型名...', 'Search by provider or model…'),
                value: search,
                onChange: function (e) { setSearch(e.target.value) },
              }),
              selected.some(k=>localKeys.has(k)) && h('button', {
                type: 'button',
                className: 'dshws-btn dshws-btn-sm',
                onClick: function () {
                  if(props.assetRows)return changeAllowed(selected.filter(k=>!localKeys.has(k)))
                  props.onChange({ allowed: [], defaultModel: null, allowSubagentOtherModels: false, subagentAllowedModels: [] })
                },
              }, roleText('清空', 'Clear'))
            )
          ),

          groupNames.length === 0
            ? h('div', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)', padding: '8px 0' } },
                models.length === 0 ? roleText('未自动探测到模型（可在下方手动输入 provider/model 添加，或先在主界面设置配置模型提供方）', 'No models detected. Enter provider/model below or configure a provider in the main app settings.') : roleText('没有匹配搜索条件的模型', 'No models match your search.'))
            : h('div', props.assetRows?{className:'wsa-list'}:{ style: { display: 'flex', flexDirection: 'column', gap: 10, maxHeight: 260, overflow: 'auto', padding: 10, borderRadius: 8, background: 'var(--dsw-alias-bg-base,#111318)', border: '1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.1))' } },
                groupNames.map(function (gName) {
                  var items = groups[gName]
                  return h('div', { key: gName },
                    h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 } },
                      h('span', { style: { fontSize: 12, fontWeight: 600, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, gName + ' (' + items.length + ')'),
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-sm',
                        style: { height: 22, fontSize: 11 },
                        onClick: function () {
                          var keys = items.map(function (x) { return x.key })
                          var allIn = keys.every(function (k) { return selected.indexOf(k) >= 0 })
                          var next = allIn
                            ? selected.filter(function (k) { return keys.indexOf(k) === -1 })
                            : selected.concat(keys.filter(function (k) { return selected.indexOf(k) === -1 }))
                          changeAllowed(next)
                        },
                      }, roleText('全选/反选本组', 'Select or clear group'))
                    ),
                    h('div', props.assetRows?{}:{ style: { display: 'flex', flexWrap: 'wrap', gap: 6 } },
                      items.map(function (item) {
                        var checked = selected.indexOf(item.key) >= 0
                        var isDef = checked && defaultModel === item.key
                        if(props.assetRows){
                          const info=item.info
                          const desc=[item.key,info.missing&&roleText('当前目录未找到','Not in catalog'),info.contextWindow&&`${info.contextWindow} ctx`,info.inputModalities?.join?.(' + '),info.defaultReasoningEffort].filter(Boolean).join(' · ')
                          return h('div',{className:'wsa-row',key:item.key,'data-selected':checked},
                            h('label',{className:'wsa-access wsa-body'},h('input',{type:'checkbox',checked,onChange:()=>toggleModel(item.key)}),h('span',{className:'wsa-body'},h('strong',null,item.label),h('span',{className:'wsa-desc'},desc))),
                            checked&&h('button',{type:'button',className:'dshws-btn',disabled:isDef,onClick:()=>props.onChange({allowed:selected,defaultModel:item.key,allowSubagentOtherModels:allowSubagentOther,subagentAllowedModels:subagentSelected})},isDef?roleText('默认','Default'):roleText('设为默认','Set default')))
                        }
                        return h('div', {
                          key: item.key,
                          className: 'dshws-badge',
                          style: {
                            padding: '4px 8px',
                            borderColor: checked ? '#3b82f6' : undefined,
                            background: checked ? 'rgba(37,99,235,0.14)' : undefined,
                          },
                        },
                          h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' } },
                            h('input', { type: 'checkbox', checked: checked, onChange: function () { toggleModel(item.key) } }),
                            h('span', { title: item.key, style: { color: checked ? 'var(--dsw-alias-label-primary,#f3f4f6)' : undefined } }, item.label)
                          ),
                          checked && h('button', {
                            type: 'button',
                            title: isDef ? roleText('当前默认回退模型', 'Current default fallback model') : roleText('设为默认回退模型', 'Set as default fallback model'),
                            style: { marginLeft: 4, border: 0, background: 'transparent', cursor: 'pointer', color: isDef ? '#facc15' : '#9ca3af', fontSize: 11, padding: '0 2px' },
                            onClick: function () {
                              props.onChange({ allowed: selected, defaultModel: item.key, allowSubagentOtherModels: allowSubagentOther, subagentAllowedModels: subagentSelected })
                            },
                          }, isDef ? roleText('★默认', '★ Default') : '☆')
                        )
                      })
                    )
                  )
                })
              ),

          // 手动补充任意 provider/model
          !props.privateOnly && h('div', { className: 'dshws-input-row' },
            h('input', {
              className: 'dshws-input',
              style: { height: 30, fontSize: 12 },
              placeholder: roleText('手动添加模型：provider/modelId', 'Add a model: provider/modelId'),
              value: manual,
              onChange: function (e) { setManual(e.target.value) },
              onKeyDown: function (e) { if (e.key === 'Enter') { e.preventDefault(); addManualModel() } },
            }),
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: addManualModel }, roleText('＋ 添加', '+ Add'))
          ),

          // 子代理可选空间白名单模型配置（用户新需求）
          !props.privateOnly && h('div', { style: { padding: 10, borderRadius: 8, background: 'var(--dsw-alias-bg-base,#111318)', border: '1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.1))' } },
            h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 12.5, fontWeight: 600 } },
              h('input', {
                type: 'checkbox',
                checked: allowSubagentOther,
                onChange: function (e) {
                  props.onChange({
                    allowed: selected,
                    defaultModel: defaultModel,
                    allowSubagentOtherModels: e.target.checked,
                    subagentAllowedModels: e.target.checked ? (subagentSelected.length > 0 ? subagentSelected : selected.slice()) : [],
                  })
                },
              }),
              h('span', null, roleText('允许主模型调用子代理时使用自己以外的模型（从本空间模型白名单中选择）', 'Allow subagents to use other models from this workspace’s allowlist'))
            ),
            h('div', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)', marginTop: 4 } },
              allowSubagentOther
                ? (selected.length === 0
                    ? roleText('请先在上方至少勾选 1 个空间白名单模型；勾选后主模型即可为子代理选择这些模型。', 'Select at least one model above so the main agent can assign it to subagents.')
                    : roleText('已启用：主模型调派子代理时，可在下方勾选的白名单子集里自由指定子代理模型（严禁越权出白名单）。', 'The main agent can assign only the models selected below to subagents.'))
                : roleText('未勾选：子代理默认强制沿用当前主对话所使用的模型。', 'Subagents must use the same model as the current conversation.')),
            allowSubagentOther && selected.length > 0 && h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 } },
              selected.map(function (k) {
                var effectiveSub = subagentSelected.length > 0 ? subagentSelected : selected
                var subOn = effectiveSub.indexOf(k) >= 0
                return h('label', { key: k, className: 'dshws-badge', style: { padding: '4px 8px', cursor: 'pointer', borderColor: subOn ? '#22c55e' : undefined } },
                  h('input', { type: 'checkbox', checked: subOn, onChange: function () { toggleSubModel(k) } }),
                  h('span', null, k)
                )
              })
            )
          )
        )
      }

      // ── 隔离模式默认配置、徽章、折叠高级选项与按需同步插件配置弹窗（Q1–Q14） ──
      var DEFAULT_ISO_OPTS = {
        credentialsPolicy: 'isolated-snapshot',
        initialCredentialsSnapshot: true,
        physicalCopyAssets: true,
        smartConflictAvoidance: true,
        inheritPluginConfigsOnCreate: false,
        controlPlaneScope: 'full',
      }

      function normalizeClientIsoOpts(raw) {
        var s = (raw && typeof raw === 'object') ? raw : {}
        return {
          credentialsPolicy: s.credentialsPolicy === 'layered-ro' ? 'layered-ro' : 'isolated-snapshot',
          initialCredentialsSnapshot: s.initialCredentialsSnapshot !== false,
          physicalCopyAssets: s.physicalCopyAssets !== false,
          smartConflictAvoidance: s.smartConflictAvoidance !== false,
          inheritPluginConfigsOnCreate: Boolean(s.inheritPluginConfigsOnCreate),
          controlPlaneScope: s.controlPlaneScope === 'minimal' ? 'minimal' : 'full',
        }
      }

      function renderIsolationBadge(mode, compact) {
        if (mode !== 'isolated') return null
        return h('span', {
          className: 'dshws-badge dshws-badge-isolated',
          style: compact ? { fontSize: 10.5, padding: '1px 6px' } : undefined,
          title: roleText('隔离模式：MCP 与插件完全单开、零业务进程共享', 'Isolated mode: MCP servers and plugins run in separate processes with no shared application processes.'),
        }, compact ? roleText('隔离', 'Isolated') : roleText('🛡 隔离模式', '🛡 Isolated mode'))
      }

      function ExperienceEditor({value, onChange, record, local}) {
        const tr = roleText, actual = (record?.experienceMode || value) === 'studio' ? 'studio' : 'classic'
        const [pending,setPending] = React.useState(false)
        const [hint,setHint] = React.useState('')
        React.useEffect(() => setHint(''),[record?.id])
        function choose(next) {
          if (pending || actual === next) return
          if (!record) return onChange(next)
          return save({experienceMode:next})
        }
        async function save(patch) {
          setPending(true);setHint('')
          const response = await postJson(local?'/space-settings':'/spaces/update',local?{patch}:{id:record.id,patch})
          if (!response.ok) { setHint(response.error);setPending(false);return }
          setHint(response.data.needsReload ? tr('已保存。请在本轮结束后手动重载空间，完成切换。','Saved. Reload the workspace after this turn to finish switching.') : t('saved'))
          await (local ? refreshSpaceInfo() : refreshMainData())
          setPending(false)
        }
        return h('section',{className:'wsx wsx-stack'},
          h('h3',null,tr('使用方式','Experience')),
          h('div',{className:'wsx-grid',role:'group','aria-label':tr('使用方式','Experience')},
            [['classic',tr('简洁模式','Classic'),tr('使用官方对话和会话中枢。暂停角色，保留历史。','Standard chat and Session Hub. Pause roles without losing history.')],
             ['studio',tr('允许选择角色','Studio (allow roles)'),tr('可为新对话设默认角色，或按对话选择。','Set a default for new chats or choose per conversation.')]].map(([id,title,desc])=>
              h('button',{key:id,type:'button',className:'wsx-choice','data-experience':id,'aria-pressed':actual===id,disabled:pending,onClick:()=>choose(id)},
                h('div',null,title),h('div',{className:'wsx-note'},desc)))),
          record && h('div',{className:'wsx-note'},tr('切换保留配置和会话，不改变运行隔离方式。','Switching preserves settings, conversations and runtime isolation.')),
          record && actual==='studio' && h('details',null,
            h('summary',null,tr('单独启停空间增强模块','Enable individual modules')),
            h('div',{className:'wsx-row',style:{paddingBlock:8}},[['dashboard',tr('首页','Home')],['presets',tr('预设与工具箱','Presets')],['flows',tr('流程与技能','Flows')],['knowledge',tr('上下文与知识','Knowledge')]].map(([id,label])=>{
              const off=record.studioDisabled || []
              return h('label',{key:id},h('input',{type:'checkbox',checked:!off.includes(id),disabled:pending,
                onChange:e=>save({studioDisabled:e.target.checked?off.filter(k=>k!==id):[...off,id]})}),label)
            })),h('span',{className:'wsx-note'},tr('取消勾选会停用相应增强，保留已有数据。角色开关在个人角色库。','Disabling a module retains its data. Roles have their own switch.'))),
          hint && h('div',{role:'status'},hint))
      }

      function IsolationModeEditor(props) {
        var mode = props.isolationMode === 'isolated' ? 'isolated' : 'normal'
        var opts = normalizeClientIsoOpts(props.isolationOptions)
        var _openAdv = React.useState(false)
        var openAdv = _openAdv[0], setOpenAdv = _openAdv[1]

        function patchOpt(patch) {
          if (typeof props.onChangeOptions === 'function') {
            props.onChangeOptions(Object.assign({}, opts, patch))
          }
        }

        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
          h('div', { style: { fontSize: 12.5, fontWeight: 600 } }, props.title || roleText('工作空间运行模式', 'Workspace runtime mode')),
          h('div', { className: 'dshws-mode-grid' },
            h('button', {
              type: 'button',
              className: 'dshws-mode-card',
              'data-active': mode === 'normal' ? 'true' : 'false',
              'data-isolated': 'false',
              onClick: function () { if (typeof props.onChangeMode === 'function') props.onChangeMode('normal') },
            },
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 } },
                h('strong', { style: { fontSize: 13 } }, roleText('普通模式（默认）', 'Normal (default)')),
                h('span', { className: 'dshws-badge' }, roleText('省资源 · 混合共享', 'Low overhead · Shared resources'))
              ),
              h('div', { style: { fontSize: 11.5, lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                roleText('复用主界面共享 MCP 池、分层只读凭据与轻量插件软链，低内存秒开，同时支持空间独占扩展。', 'Uses the main app’s MCP pool, layered read-only credentials and plugin links for fast startup and low memory use. You can also add workspace-only extensions.'))
            ),
            h('button', {
              type: 'button',
              className: 'dshws-mode-card',
              'data-active': mode === 'isolated' ? 'true' : 'false',
              'data-isolated': 'true',
              onClick: function () { if (typeof props.onChangeMode === 'function') props.onChangeMode('isolated') },
            },
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 } },
                h('strong', { style: { fontSize: 13 } }, roleText('🛡 隔离模式', '🛡 Isolated')),
                h('span', { className: 'dshws-badge dshws-badge-isolated' }, roleText('默认独立 · 共享需确认', 'Independent by default · Confirm sharing'))
              ),
              h('div', { style: { fontSize: 11.5, lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                roleText('所有 MCP 与插件完全独立单开，不共享任何业务进程；凭据与代码物理断连，默认不写入主界面插件配置（可随时按需手动同步）。', 'Runs MCP servers and plugins in separate processes, with independent credentials and code. By default, plugin settings from the main app are not copied. You can sync them manually at any time.'))
            )
          ),

          mode === 'isolated' && h('div', { className: 'dshws-adv-box' },
            h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 } },
              h('button', {
                type: 'button',
                className: 'dshws-btn dshws-btn-sm',
                style: { border: 0, background: 'transparent', padding: '2px 4px', fontWeight: 600 },
                onClick: function () { setOpenAdv(!openAdv) },
              }, (openAdv ? '▾ ' : '▸ ') + roleText('隔离模式高级选项（折叠）', 'Advanced isolation options')),
              h('span', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } },
                opts.credentialsPolicy === 'isolated-snapshot' ? roleText('凭据断连', 'Isolated credentials') : roleText('分层凭据', 'Layered credentials'),
                ' · ', opts.physicalCopyAssets ? roleText('物理复制', 'Local copies') : roleText('软链复用', 'Symbolic links'),
                ' · ', opts.smartConflictAvoidance ? roleText('智能防冲突', 'Avoid port conflicts') : roleText('原始端口', 'Original ports'),
                ' · ', opts.inheritPluginConfigsOnCreate ? roleText('创建即同步插件配置', 'Sync plugin settings on creation') : roleText('插件配置默认留白', 'Start without plugin settings')
              )
            ),
            openAdv && h('div', { style: { display: 'flex', flexDirection: 'column', gap: 9, paddingTop: 6, borderTop: '1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.16))', fontSize: 12.5 } },
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' } },
                h('div', null,
                  h('div', { style: { fontWeight: 600 } }, roleText('1. 凭据隔离策略', '1. Credential isolation')),
                  h('div', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, roleText('默认极致断连：运行期绝不读取或监听主界面 .credentials.yaml', 'By default, the workspace never reads or monitors the main app’s .credentials.yaml at runtime.'))
                ),
                h('select', {
                  className: 'dshws-select',
                  style: { width: 220 },
                  value: opts.credentialsPolicy,
                  onChange: function (e) { patchOpt({ credentialsPolicy: e.target.value }) },
                },
                  h('option', { value: 'isolated-snapshot' }, roleText('极致断连（仅空间私有快照 · 默认）', 'Private snapshot only (default)')),
                  h('option', { value: 'layered-ro' }, roleText('分层只读回退主界面凭据', 'Read-only fallback to main app'))
                )
              ),
              h('label', { style: { display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer' } },
                h('input', { type: 'checkbox', checked: opts.initialCredentialsSnapshot, onChange: function (e) { patchOpt({ initialCredentialsSnapshot: e.target.checked }) } }),
                h('span', null, h('strong', null, roleText('2. 创建时自动拍一次主界面凭据快照', '2. Take a one-time snapshot of main app credentials on creation')), roleText('（默认开启，保证创建后立即可用模型；取消勾选则为纯空凭据）', ' (On by default so models are available immediately. Turn off to start with no credentials.)'))
              ),
              h('label', { style: { display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer' } },
                h('input', { type: 'checkbox', checked: opts.physicalCopyAssets, onChange: function (e) { patchOpt({ physicalCopyAssets: e.target.checked }) } }),
                h('span', null, h('strong', null, roleText('3. 彻底物理复制插件、Skills 与轻量工具', '3. Copy plugins, skills and local tools into the workspace')), roleText('（默认开启，100% 免疫主界面插件升级或卸载；取消勾选则改用轻量软链）', ' (On by default to keep local copies independent of plugin upgrades and removals in the main app. Turn off to use symbolic links.)'))
              ),
              h('label', { style: { display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer' } },
                h('input', { type: 'checkbox', checked: opts.smartConflictAvoidance, onChange: function (e) { patchOpt({ smartConflictAvoidance: e.target.checked }) } }),
                h('span', null, h('strong', null, roleText('4. 智能冲突避让', '4. Avoid conflicts automatically')), roleText('（默认开启：自动隔离 playwright 浏览器目录，并为 opencode-pool 等分配 18800+ 独立端口并改写 baseURL）', ' (On by default. Isolates the Playwright browser directory, assigns dedicated ports starting at 18800 to services such as opencode-pool, and updates baseURL.)'))
              ),
              h('label', { style: { display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer' } },
                h('input', { type: 'checkbox', checked: opts.inheritPluginConfigsOnCreate, onChange: function (e) { patchOpt({ inheritPluginConfigsOnCreate: e.target.checked }) } }),
                h('span', null, h('strong', null, roleText('5. 创建时自动继承主界面插件配置与 plugin-data', '5. Copy plugin settings and plugin-data from the main app on creation')), roleText('（默认关闭留白；需要时推荐在空间设置里按需手动勾选同步）', ' (Off by default. You can sync individual plugins later in workspace settings.)'))
              ),
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' } },
                h('div', null,
                  h('div', { style: { fontWeight: 600 } }, roleText('6. 管理控制面范围', '6. Management controls')),
                  h('div', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, roleText('精简模式将禁用大厅实时硬件遥测与跨空间委托，仅保留启停与重载', 'Minimal mode keeps only start, stop and reload. It disables live hardware metrics in Workspace Hall and cross-workspace delegation.'))
                ),
                h('select', {
                  className: 'dshws-select',
                  style: { width: 220 },
                  value: opts.controlPlaneScope,
                  onChange: function (e) { patchOpt({ controlPlaneScope: e.target.value }) },
                },
                  h('option', { value: 'full' }, roleText('完整控制面（遥测/托盘/委托 · 默认）', 'Full: metrics, tray, delegation (default)')),
                  h('option', { value: 'minimal' }, roleText('精简控制面（仅启停与重载）', 'Minimal: start, stop, reload'))
                )
              )
            )
          )
        )
      }

      // 插件配置同步与白名单、共享 MCP 池各自独立，入口不提交任何设置草稿。
      function PluginConfigSyncButton({ onClick, disabled }) {
        return h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-sync-entry', onClick, disabled },
          roleText('⚙ 从主界面同步插件配置（按需勾选）', '⚙ Sync plugin settings from the main app'))
      }

      function PluginConfigSyncModal(props) {
        const tr = roleText
        const [items, setItems] = React.useState(null)
        const [selected, setSelected] = React.useState([])
        const [syncCordis, setSyncCordis] = React.useState(true)
        const [syncData, setSyncData] = React.useState(true)
        const [submitting, setSubmitting] = React.useState(false)
        const [error, setError] = React.useState('')
        const [retry, setRetry] = React.useState(0)
        const dialog = React.useRef(null)
        const title = tr('从主界面按需同步插件配置', 'Sync plugin settings from the main app')
        const names = {
          'dsh-session-hub': tr('会话中枢', 'Session Hub'),
          'dsh-int-model-router': tr('模型路由与路由模板', 'Model routing and route templates'),
          'dsh-prompt-palette': tr('提示词面板', 'Prompt palette'),
          'dsh-int-tool-visibility-gate': tr('工具可见性门控', 'Tool visibility gate'),
          'dsh-int-model-search': tr('模型收藏', 'Favorite models'),
        }
        function isShared(it) { return it.shared || props.linked?.has(it.viaHub ? 'dsh-session-hub' : it.id) }
        function hasData(it) { return it.hasPluginData && !isShared(it) }
        function available(it) { return it.hasCordisConfig || hasData(it) }
        function skipReason(reason) {
          switch (reason) {
            case 'unchanged': return tr('配置相同', 'unchanged')
            case 'protected': return tr('含受保护内容', 'protected content')
            case 'invalid-or-linked': return tr('格式无效或文件为联接', 'invalid or linked file')
            case 'shared-or-linked': return tr('共享或联接目录', 'shared or linked folder')
            case 'no-settings': return tr('没有可同步的配置', 'no settings available')
            default: return tr('未同步', 'not synced')
          }
        }
        const eligible = (items || []).filter(it => (syncCordis && it.hasCordisConfig) || (syncData && hasData(it)))
        const allIds = eligible.map(it => it.id)
        const selectedIds = allIds.filter(id => selected.includes(id))

        React.useEffect(function () {
          const previous = dialog.current?.ownerDocument.activeElement
          dialog.current?.querySelector('button')?.focus()
          return () => previous?.focus?.()
        }, [])

        React.useEffect(function () {
          let cancelled = false
          const url = props.spaceId
            ? ('/spaces/syncable-plugin-configs?id=' + encodeURIComponent(props.spaceId))
            : '/syncable-plugin-configs'
          requestJson(url).then(function (r) {
            if (cancelled) return
            if (!r.ok || !Array.isArray(r.data?.items)) {
              setError(tr('读取插件配置失败：', 'Could not load plugin settings: ') + (r.error || tr('清单格式不正确', 'Invalid settings list')))
              return
            }
            const list = r.data.items.filter(it => typeof it?.id === 'string' && it.id.trim())
            setItems(list)
            setSelected(list.filter(available).map(it => it.id))
          })
          return () => { cancelled = true }
        }, [props.spaceId, retry])

        function onKeyDown(e) {
          if (e.key === 'Escape') {
            e.stopPropagation()
            if (!submitting) props.onClose()
          } else if (e.key === 'Tab') {
            const controls = e.currentTarget.querySelectorAll('button:enabled,input:enabled')
            const first = controls[0], last = controls[controls.length - 1]
            if (!first || e.target === (e.shiftKey ? first : last)) {
              e.preventDefault()
              ;(e.shiftKey ? last : first)?.focus()
            }
          }
        }

        function doSync(ids) {
          // 不传空数组：旧协议会将其解释为整个白名单。共享数据只读，仍可单独同步 Cordis。
          const targets = eligible.filter(it => ids.includes(it.id))
          if (submitting || !targets.length) return
          setError('')
          setSubmitting(true)
          const url = props.spaceId ? '/spaces/sync-plugin-configs' : '/sync-plugin-configs'
          const body = {
            mode: 'settings',
            pluginIds: targets.map(it => it.id),
            syncCordisConfig: syncCordis && targets.some(it => it.hasCordisConfig),
            syncPluginData: syncData && targets.some(hasData),
          }
          if (props.spaceId) body.id = props.spaceId
          postJson(url, body).then(function (r) {
            setSubmitting(false)
            if (!r.ok) {
              setError(tr('同步插件配置失败：', 'Could not sync plugin settings: ') + r.error)
              return
            }
            const d = r.data || {}
            const cordisCount = d.syncedCordisIds?.length || 0
            const fileCount = d.filesCopied || d.syncedDataIds?.length || 0
            const skipped = Array.isArray(d.skipped) ? d.skipped : []
            const skipText = skipped.length ? tr(' 跳过 ', ' Skipped ') + skipped.length + tr(' 项：', ': ') +
              skipped.slice(0, 4).map(it => it.id + ' (' + skipReason(it.reason) + ')').join(', ') + (skipped.length > 4 ? '…' : '') : ''
            if (d.changed === false || (!cordisCount && !fileCount)) {
              setError(tr('没有可更新的配置。', 'No settings changed.') + skipText)
              return
            }
            const reload = d.needsReload ? tr(' 请先重载空间，再编辑配置。', ' Reload the workspace before editing settings.') : ''
            const summary = tr('已更新 Cordis 设置：', 'Cordis settings updated: ') + cordisCount + tr('，配置文件：', ' · Settings files: ') + fileCount + reload
            props.onDone(d)
            if (skipped.length) {
              setError(summary + skipText)
              return
            }
            store.toast(summary)
            props.onClose()
          })
        }

        function renderItem(it) {
          const enabled = allIds.includes(it.id)
          const checked = enabled && selected.includes(it.id)
          const name = Object.hasOwn(names, it.id) ? names[it.id] : it.title || it.id
          const labels = Array.isArray(it.dataLabels) ? it.dataLabels.join(', ') : ''
          return h('div', { key: it.id, className: 'dshws-sync-row', 'data-selected': checked },
            h('label', null,
              h('input', { type: 'checkbox', value: it.id, checked, disabled: submitting || !enabled,
                onChange: () => setSelected(checked ? selected.filter(id => id !== it.id) : selected.concat(it.id)) }),
              h('span', { style: { minWidth: 0 } },
                h('strong', null, name),
                it.viaHub && h('span', null, tr('（会话中枢内置）', ' (built into Session Hub)')),
                it.id !== name && h('code', null, it.id),
                hasData(it) && labels && h('code', null, labels)
              )
            ),
            it.hasCordisConfig && h('span', { className: 'dshws-badge' }, tr('Cordis 设置', 'Cordis settings')),
            hasData(it) && h('span', { className: 'dshws-badge' }, tr('配置文件：', 'Files: ') + (it.pluginDataFiles ?? it.dataLabels?.length ?? 0)),
            isShared(it) && h('span', { className: 'dshws-badge' }, tr('共享或联接目录，不复制数据', 'Shared or linked folder, data not copied')),
            !!it.skipped?.length && h('span', { className: 'dshws-badge' }, skipReason(it.skipped[0])),
            !isShared(it) && !available(it) && !it.skipped?.length && h('span', { className: 'dshws-badge' }, tr('主界面无配置', 'No settings in main app')),
            !!it.assignedPort && h('span', { className: 'dshws-badge' }, tr('端口 ', 'Port ') + it.assignedPort + tr(' 已保护', ' protected')),
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', disabled: submitting || !enabled,
              'aria-label': tr('只同步此项：', 'Sync only: ') + name, onClick: () => doSync([it.id]) }, tr('只同步此项', 'Sync only this'))
          )
        }

        return h('div', {
          className: 'dshws-modal-mask',
          onClick: function (ev) { if (!submitting && ev.target === ev.currentTarget) props.onClose() },
        },
          h('div', { className: 'dshws-modal dshws-sync', ref: dialog, role: 'dialog', 'aria-label': title, 'aria-modal': true, onKeyDown },
            h('div', { className: 'dshws-sync-bar' },
              h('strong', { style: { fontSize: 17 } }, title, props.spaceName && ' → ' + props.spaceName),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', disabled: submitting, 'aria-label': tr('关闭', 'Close'), onClick: props.onClose }, '×')
            ),
            h('div', null,
              h('strong', null, tr('主界面会覆盖同名设置和同 ID 或同名模板。', 'Main app settings replace matching settings and templates with the same ID or name.')),
              tr(' 保留空间独有模板和已有默认模板选择。提示词按文本去重，编号冲突时保留本地条目并追加新词条。', ' Workspace-only templates and the current default selection are kept. Duplicate prompt text is skipped. Number conflicts keep the local prompt and append the new one.'),
              h('div', null, tr('只复制设置和模板，不复制整个数据目录，不启用插件，也不更改 MCP 连接。', 'Only settings and templates are copied, not entire data folders. No plugins are enabled or MCP connections changed.'))),
            h('div', { className: 'dshws-sync-bar', style: { justifyContent: 'flex-start', gap: 16 } },
              h('label', null, h('input', { type: 'checkbox', checked: syncCordis, disabled: submitting, onChange: e => setSyncCordis(e.target.checked) }), tr('插件设置（Cordis）', 'Plugin settings (Cordis)')),
              h('label', null, h('input', { type: 'checkbox', checked: syncData, disabled: submitting, onChange: e => setSyncData(e.target.checked) }), tr('配置文件与模板（含路由、提示词）', 'Settings files and templates (routes, prompts)'))
            ),
            items && items.length > 0 && h('div', { className: 'dshws-sync-bar' },
              h('span', null, tr('已选 ', 'Selected ') + selectedIds.length + tr(' / 可同步 ', ' / available ') + allIds.length),
              h('div', { className: 'dshws-sync-bar' },
                roleButton(tr('全选', 'Select all'), () => setSelected(allIds), submitting || !allIds.length),
                roleButton(tr('清空', 'Clear'), () => setSelected([]), submitting || !selectedIds.length))
            ),
            items && items.length > 0 && h('div', { className: 'dshws-sync-list' }, items.map(renderItem)),
            error && h('div', { role: 'alert' }, error),
            !items && !error && h('div', { role: 'status' }, tr('正在读取主界面插件配置…', 'Loading plugin settings from the main app…')),
            !items && error && roleButton(tr('重试', 'Retry'), () => { setError(''); setRetry(retry + 1) }),
            items && !allIds.length && h('div', { role: 'status' },
              !items.some(available)
                ? tr('暂无可同步的插件配置。请检查主界面是否已保存配置，以及本空间已保存的插件白名单和共享状态。', 'No plugin settings available to sync. Check saved settings in the main app and the workspace’s saved plugin allowlist and sharing status.')
                : tr('没有匹配的配置，请调整上方同步内容。', 'No matching settings. Change the options above.')),
            h('div', { className: 'dshws-sync-bar' },
              roleButton(tr('取消', 'Cancel'), props.onClose, submitting),
              h('div', { className: 'dshws-sync-bar' },
                roleButton(tr('一键同步全部', 'Sync all'), () => doSync(allIds), submitting || !allIds.length),
                roleButton(submitting ? tr('同步中…', 'Syncing…') : tr('确认同步选中项', 'Sync selected'), () => doSync(selectedIds), submitting || !selectedIds.length, true))
            )
          )
        )
      }

      // ── 模板全维度摘要格式化助手 ──────────────────────────────────────────
      function formatTemplateSummary(tpl) {
        if (!tpl || typeof tpl !== 'object') return ''
        var parts = []
        var rolesCount = (tpl.roles && tpl.roles.length) || 0
        if (rolesCount > 0) parts.push(roleText('角色 ', 'Roles: ') + rolesCount)
        parts.push(tpl.experienceMode === 'studio' ? roleText('允许选择角色','Studio') : roleText('简洁模式','Classic'))
        if (tpl.isolationMode === 'isolated' || (tpl.workspaceTemplate && tpl.workspaceTemplate.isolationMode === 'isolated')) parts.push(roleText('隔离模式', 'Isolated'))
        var pluginCount = (tpl.workspaceTemplate && Array.isArray(tpl.workspaceTemplate.plugins) ? tpl.workspaceTemplate.plugins.length : 0) || ((tpl.plugins && tpl.plugins.length) || 0)
        parts.push(roleText('插件 ', 'Plugins: ') + pluginCount)
        parts.push(roleText('组 ', 'Tool groups: ') + ((tpl.allowedGroups && tpl.allowedGroups.length) || 0))
        parts.push(roleText('模型 ', 'Models: ') + ((tpl.models && tpl.models.allowed && tpl.models.allowed.length) || 0))
        var skCount = (tpl.workspaceTemplate && Array.isArray(tpl.workspaceTemplate.allowedSkills) ? tpl.workspaceTemplate.allowedSkills.length : 0) || ((tpl.allowedSkills && tpl.allowedSkills.length) || 0)
        if (skCount > 0) parts.push('Skills ' + skCount)
        var ltCount = (tpl.allowedLocalTools && tpl.allowedLocalTools.length) || 0
        if (ltCount > 0) parts.push(roleText('轻量工具 ', 'Local tools: ') + ltCount)
        var sdCount = (tpl.sharedPluginData && tpl.sharedPluginData.length) || 0
        if (sdCount > 0) parts.push(roleText('共享数据 ', 'Shared data: ') + sdCount)
        var blkCount = (tpl.context && tpl.context.mandatoryBlocks && tpl.context.mandatoryBlocks.length) || 0
        if (blkCount > 0) parts.push(roleText('必注块 ', 'Required blocks: ') + blkCount)
        var envCount = tpl.env ? Object.keys(tpl.env).length : 0
        if (envCount > 0) parts.push(roleText('环境变量 ', 'Environment variables: ') + envCount)
        if (tpl.appSettings && (tpl.appSettings.cordisOutsideYaml || (tpl.appSettings.presetFileCount || 0) > 0)) {
          parts.push(roleText('含独立App设置', 'Includes workspace app settings'))
        }
        return parts.join(' · ')
      }

      function triggerTemplateDownload(filename, contentType, content) {
        try {
          var blob = new Blob([content], { type: contentType || 'text/plain;charset=utf-8' })
          var url = URL.createObjectURL(blob)
          var a = document.createElement('a')
          a.href = url
          a.download = filename || 'template.json'
          document.body.appendChild(a)
          a.click()
          document.body.removeChild(a)
          setTimeout(function () { try { URL.revokeObjectURL(url) } catch (_e) {} }, 1000)
          return true
        } catch (_e) {
          return false
        }
      }

      function exportPortableTemplateFile(tpl, format) {
        var key = (tpl && (tpl.name || tpl.scenarioId || tpl.id)) || ''
        if (!key) return
        var qs = '?name=' + encodeURIComponent(key) + '&format=' + encodeURIComponent(format || 'json')
        void requestJson('/templates/export' + qs).then(function (r) {
          if (!r || !r.ok) {
            store.toast((r && r.error) || roleText('导出模板失败', 'Template export failed'), 'error')
            return
          }
          var ok = triggerTemplateDownload(r.filename, r.contentType, r.content)
          store.toast(ok ? (roleText('已导出模板 ', 'Exported ') + r.filename) : roleText('已生成导出内容', 'Export ready'))
        })
      }

      function instantiateScenarioTemplate(tpl, onDone) {
        if (!tpl) return
        var scenarioId = tpl.scenarioId || tpl.id || ''
        var payload = {
          scenarioId: scenarioId || undefined,
          templateName: tpl.name || undefined,
          name: tpl.titleZh || tpl.name || scenarioId || undefined,
          autoStart: false,
        }
        void postJson('/templates/instantiate', payload).then(function (r) {
          if (!r || !r.ok) {
            store.toast((r && r.error) || roleText('创建空间失败', 'Failed to create workspace'), 'error')
            return
          }
          store.toast(
            r.created
              ? roleText('已基于模板创建工作空间「', 'Created workspace “') + ((r.space && r.space.name) || '') + roleText('」', '”')
              : roleText('已复用现有场景工作空间「', 'Reused existing workspace “') + ((r.space && r.space.name) || '') + roleText('」', '”'),
            'info',
          )
          if (typeof onDone === 'function') onDone(r)
        })
      }

      function openTemplateFilePicker(onSuccess) {
        try {
          var input = document.createElement('input')
          input.type = 'file'
          input.accept = '.json,.yaml,.yml,.md'
          input.onchange = function () {
            var file = input.files && input.files[0]
            if (!file) return
            var ext = (file.name || '').toLowerCase()
            var fmt = ext.endsWith('.json') ? 'json' : (ext.endsWith('.md') ? 'md' : ((ext.endsWith('.yaml') || ext.endsWith('.yml')) ? 'yaml' : 'auto'))
            file.text().then(function (rawText) {
              void postJson('/spaces/import-template', {
                content: rawText,
                format: fmt,
                createOpts: null,
              }).then(function (r) {
                store.toast(r && r.ok ? roleText('模板已导入并保存', 'Template imported and saved') : ((r && r.error) || roleText('导入失败', 'Import failed')), r && r.ok ? 'info' : 'error')
                if (r && r.ok && typeof onSuccess === 'function') onSuccess(r)
              })
            }).catch(function () {
              store.toast(roleText('读取模板文件失败', 'Failed to read template file'), 'error')
            })
          }
          input.click()
        } catch (_e) {
          store.toast(roleText('当前环境不支持文件选择器', 'File picker unavailable'), 'error')
        }
      }

      // ── 组件 3：创建工作空间（Step 1 直接套用全维度模板 → 一键直建或逐步微调） ──
      function CreateWorkspaceView(props) {
        var st = useWsStore()
        var _creationMode = React.useState('custom') // 'quick' | 'custom' | 'template' | 'copy'
        var creationMode = _creationMode[0], setCreationMode = _creationMode[1]
        var mode = creationMode === 'quick' ? 'quick' : 'wizard'
        var _copyFrom = React.useState('')
        var copyFrom = _copyFrom[0], setCopyFrom = _copyFrom[1]
        var _confirmAccountReuse = React.useState(false)
        var confirmAccountReuse = _confirmAccountReuse[0], setConfirmAccountReuse = _confirmAccountReuse[1]
        var _instancePolicy = React.useState(function () { return _dshwsIpNormalizePolicy(null, false) })
        var instancePolicy = _instancePolicy[0], setInstancePolicy = _instancePolicy[1]
        function changePolicy(next) {
          setInstancePolicy(next)
          setExperienceMode(['roles','preferences','knowledge','flows'].some(k=>next.features[k]) ? 'studio' : 'classic')
        }
        function changeExperience(next) {
          changePolicy({...instancePolicy,features:{...instancePolicy.features,...(next==='studio' ? {roles:true} : {roles:false,preferences:false,knowledge:false,flows:false})}})
        }
        function setMode(next) {
          if (next === 'quick') { setCreationMode('quick'); return }
          setCreationMode(creationMode === 'quick' ? (tplRef ? 'template' : 'custom') : (creationMode === 'copy' ? 'custom' : creationMode))
        }
        function chooseCreationMode(next) {
          if (['quick', 'custom', 'template', 'copy'].indexOf(next) < 0) return
          if (next !== creationMode) { setStep(1); setConfirmAccountReuse(false) }
          if (next === 'custom' && tplRef) resetToBlankDefaults()
          setCreationMode(next)
          if (next !== 'copy') setCopyFrom('')
        }
        var _step = React.useState(1)
        var step = _step[0], setStep = _step[1]
        var _name = React.useState('')
        var name = _name[0], setName = _name[1]
        var [experienceMode,setExperienceMode] = React.useState('classic')
        var _isoMode = React.useState('normal')
        var isolationMode = _isoMode[0], setIsolationMode = _isoMode[1]
        var _isoOpts = React.useState(function () { return Object.assign({}, DEFAULT_ISO_OPTS) })
        var isolationOptions = _isoOpts[0], setIsolationOptions = _isoOpts[1]
        var _primary = React.useState('')
        var primaryDir = _primary[0], setPrimaryDir = _primary[1]
        var _extraDirs = React.useState([])
        var extraDirs = _extraDirs[0], setExtraDirs = _extraDirs[1]
        var _ledgerMode = React.useState('shared-primary')
        var ledgerMode = _ledgerMode[0], setLedgerMode = _ledgerMode[1]
        var _ledgerProto = React.useState('v3')
        var ledgerProto = _ledgerProto[0], setLedgerProto = _ledgerProto[1]
        var autoInitLedger = false
        var _plugins = React.useState([])
        var selPlugins = _plugins[0], setSelPlugins = _plugins[1]
        var _pluginCfgSnap = React.useState({})
        var pluginConfigsSnapshot = _pluginCfgSnap[0], setPluginConfigsSnapshot = _pluginCfgSnap[1]
        var _groups = React.useState(['builtin:core', 'builtin:filesystem', 'builtin:shell', 'builtin:subagent', 'builtin:skills', 'plugin:dsh-isolated-workspaces', 'plugin:dsh-ledger-memory', 'plugin:*'])
        var selGroups = _groups[0], setSelGroups = _groups[1]
        var _modelsCfg = React.useState({ allowed: [], defaultModel: null, allowSubagentOtherModels: false, subagentAllowedModels: [], defaultParams: {} })
        var modelsCfg = _modelsCfg[0], setModelsCfg = _modelsCfg[1]
        var _skills = React.useState([])
        var selSkills = _skills[0], setSelSkills = _skills[1]
        const [seedAbilities,setSeedAbilities]=React.useState(false)
        var _localTools = React.useState([])
        var selLocalTools = _localTools[0], setSelLocalTools = _localTools[1]
        var _sharedData = React.useState([])
        var selSharedData = _sharedData[0], setSelSharedData = _sharedData[1]
        var _prompt = React.useState('')
        var spacePrompt = _prompt[0], setSpacePrompt = _prompt[1]
        var _mandBlocks = React.useState([])
        var mandatoryBlocks = _mandBlocks[0], setMandatoryBlocks = _mandBlocks[1]
        var _srcOverrides = React.useState({})
        var sourceOverrides = _srcOverrides[0], setSourceOverrides = _srcOverrides[1]
        var _guideExtra = React.useState('')
        var guideSkillExtra = _guideExtra[0], setGuideSkillExtra = _guideExtra[1]
        var _envRows = React.useState([])
        var envRows = _envRows[0], setEnvRows = _envRows[1]
        var _tplAppSettings = React.useState(null)
        var tplAppSettings = _tplAppSettings[0], setTplAppSettings = _tplAppSettings[1]
        var _includeAppSet = React.useState(true)
        var includeTplAppSettings = _includeAppSet[0], setIncludeTplAppSettings = _includeAppSet[1]
        var _tplRef = React.useState('')
        var tplRef = _tplRef[0], setTplRef = _tplRef[1]
        var _showExtTpls = React.useState(false)
        var showExtTpls = _showExtTpls[0], setShowExtTpls = _showExtTpls[1]
        var _submitting = React.useState(false)
        var submitting = _submitting[0], setSubmitting = _submitting[1]

        function envRowsToObj(rows) {
          var out = {}
          ;(rows || []).forEach(function (r) {
            if (r && r.key && String(r.key).trim()) out[String(r.key).trim()] = String(r.value || '')
          })
          return out
        }

        // 恢复所有后续步骤字段为干净空白默认
        function resetToBlankDefaults() {
          if (creationMode === 'template') setCreationMode('custom')
          setCopyFrom('')
          setConfirmAccountReuse(false)
          setTplRef('')
          setExperienceMode('classic')
          setIsolationMode('normal')
          setIsolationOptions(Object.assign({}, DEFAULT_ISO_OPTS))
          setLedgerMode('shared-primary')
          setLedgerProto('v3')
          setInstancePolicy(_dshwsIpNormalizePolicy(null,false))
          setSeedAbilities(false)
          setSelPlugins([])
          setPluginConfigsSnapshot({})
          setSelGroups(['builtin:core', 'builtin:filesystem', 'builtin:shell', 'builtin:subagent', 'builtin:skills', 'plugin:dsh-isolated-workspaces', 'plugin:dsh-ledger-memory', 'plugin:*'])
          setModelsCfg({ allowed: [], defaultModel: null, allowSubagentOtherModels: false, subagentAllowedModels: [], defaultParams: {} })
          setSelSkills([])
          setSelLocalTools([])
          setSelSharedData([])
          setSpacePrompt('')
          setMandatoryBlocks([])
          setSourceOverrides({})
          setGuideSkillExtra('')
          setEnvRows([])
          setTplAppSettings(null)
          setIncludeTplAppSettings(false)
        }

        // 选中模板后，立刻用模板顶替后续步骤所有应该填的配置（支持进入下一步逐项微调）
        function applySavedTemplate(tpl) {
          if (!tpl) {
            resetToBlankDefaults()
            return
          }
          setCreationMode('template')
          changePolicy(_dshwsIpNormalizePolicy(tpl.instancePolicy || (tpl.experienceMode==='studio'?{features:{roles:true}}:null),false))
          setTplRef(tpl.name)
          setIsolationMode(tpl.isolationMode === 'isolated' ? 'isolated' : 'normal')
          setIsolationOptions(normalizeClientIsoOpts(tpl.isolationOptions))
          setSelPlugins(Array.isArray(tpl.plugins) ? tpl.plugins.slice() : [])
          setPluginConfigsSnapshot(tpl.pluginConfigsSnapshot && typeof tpl.pluginConfigsSnapshot === 'object' ? Object.assign({}, tpl.pluginConfigsSnapshot) : {})
          setSelGroups(Array.isArray(tpl.allowedGroups) ? tpl.allowedGroups.slice() : ['builtin:filesystem', 'builtin:shell', 'builtin:subagent', 'builtin:skills'])
          setSelSkills(Array.isArray(tpl.allowedSkills) ? tpl.allowedSkills.slice() : [])
          setSelLocalTools(Array.isArray(tpl.allowedLocalTools) ? tpl.allowedLocalTools.slice() : [])
          setSelSharedData(Array.isArray(tpl.sharedPluginData) ? tpl.sharedPluginData.slice() : [])
          setGuideSkillExtra(typeof tpl.guideSkillExtra === 'string' ? tpl.guideSkillExtra : '')
          if (tpl.models && typeof tpl.models === 'object') {
            setModelsCfg({
              allowed: Array.isArray(tpl.models.allowed) ? tpl.models.allowed.slice() : [],
              defaultModel: tpl.models.defaultModel || null,
              allowSubagentOtherModels: Boolean(tpl.models.allowSubagentOtherModels),
              subagentAllowedModels: Array.isArray(tpl.models.subagentAllowedModels) ? tpl.models.subagentAllowedModels.slice() : [],
              defaultParams: tpl.models.defaultParams && typeof tpl.models.defaultParams === 'object' ? Object.assign({}, tpl.models.defaultParams) : {},
            })
          } else {
            setModelsCfg({ allowed: [], defaultModel: null, allowSubagentOtherModels: false, subagentAllowedModels: [], defaultParams: {} })
          }
          var ctxObj = tpl.context && typeof tpl.context === 'object' ? tpl.context : {}
          setSpacePrompt(typeof ctxObj.spacePrompt === 'string' ? ctxObj.spacePrompt : '')
          setMandatoryBlocks(Array.isArray(ctxObj.mandatoryBlocks) ? ctxObj.mandatoryBlocks.map(function (b) { return Object.assign({}, b) }) : [])
          setSourceOverrides(ctxObj.sourceOverrides && typeof ctxObj.sourceOverrides === 'object' ? Object.assign({}, ctxObj.sourceOverrides) : {})
          if (tpl.ledger && typeof tpl.ledger === 'object') {
            setLedgerMode(tpl.ledger.mode === 'isolated-subdir' ? 'isolated-subdir' : 'shared-primary')
            setLedgerProto(tpl.ledger.protocol === 'v4' ? 'v4' : 'v3')
          } else {
            setLedgerMode('shared-primary')
            setLedgerProto('v3')
          }
          var nextEnv = []
          var envSrc = tpl.env && typeof tpl.env === 'object' ? tpl.env : {}
          for (var ek in envSrc) {
            if (Object.prototype.hasOwnProperty.call(envSrc, ek)) nextEnv.push({ key: ek, value: String(envSrc[ek]) })
          }
          setEnvRows(nextEnv)
          setTplAppSettings(tpl.appSettings && typeof tpl.appSettings === 'object' ? tpl.appSettings : null)
          setIncludeTplAppSettings(Boolean(tpl.appSettings))
          store.toast(roleText('已套用模板「', 'Applied template “') + tpl.name + roleText('」，后续步骤全部配置已自动填入，可微调或直接创建', '”. All steps are filled in. Adjust the settings or create the workspace now.'))
        }

        // 将当前向导全维度配置保存为一个新的用户自有模板
        function saveCurrentAsTemplate() {
          void store.prompt({
            owner: 'hall',
            title: roleText('将当前配置存为模板', 'Save current settings as a template'),
            description: roleText('将当前向导里的全部设置保存为模板，下次创建工作空间时可直接选用。', 'Save all settings in this wizard for use when creating another workspace.'),
            placeholder: roleText('输入模板名称', 'Enter a template name'),
            defaultValue: name.trim() ? (name.trim() + roleText('模板', ' template')) : (tplRef || ''),
            confirmText: roleText('保存模板', 'Save template'),
          }).then(function (tplName) {
            if (!tplName || !tplName.trim()) return
            void postJson('/templates/save', {
               name: tplName.trim(),
               template: {
                instancePolicy,
                experienceMode,
                studioDisabled:selectedTplObj?.studioDisabled || [],
                 isolationMode: isolationMode,
                isolationOptions: isolationOptions,
                plugins: selPlugins,
                pluginConfigsSnapshot: pluginConfigsSnapshot,
                allowedGroups: selGroups,
                allowedSkills: selSkills,
                allowedLocalTools: selLocalTools,
                sharedPluginData: selSharedData,
                guideSkillExtra: guideSkillExtra,
                models: modelsCfg,
                ledger: { mode: ledgerMode, protocol: ledgerProto, autoInit: autoInitLedger },
                context: { spacePrompt: spacePrompt, mandatoryBlocks: mandatoryBlocks, sourceOverrides: sourceOverrides },
                env: envRowsToObj(envRows),
                appSettings: includeTplAppSettings ? tplAppSettings : null,
              },
            }).then(function (r) {
              if (!r.ok) { store.toast(roleText('保存模板失败: ', 'Could not save template: ') + r.error, 'error'); return }
              setTplRef(tplName.trim())
              store.toast(roleText('模板「', 'Saved template “') + tplName.trim() + roleText('」已保存', '”.'))
              void refreshMainData()
            })
          })
        }

        function deleteSavedTemplate(tplName) {
          if (!tplName) return
          if (!window.confirm(roleText('确定删除工作空间模板「', 'Delete workspace template “') + tplName + roleText('」？', '”?'))) return
          void postJson('/templates/delete', { name: tplName }).then(function (r) {
            if (!r.ok) { store.toast(roleText('删除模板失败: ', 'Could not delete template: ') + r.error, 'error'); return }
            if (tplRef === tplName) resetToBlankDefaults()
            store.toast(roleText('已删除模板「', 'Deleted template “') + tplName + roleText('」', '”.'))
            void refreshMainData()
          })
        }

        function replaceMcpGroups(next) {
          setSelGroups(function (previous) {
            return previous.filter(function (g) { return !g.startsWith('mcp:') }).concat(next)
          })
        }

        // 可选：从工具门控导入单条旧模板的 MCP 勾选
        function importFromToolGateTemplate(extTpl) {
          var hidden = extTpl.hiddenGroups || []
          var allGroups = (st.catalog.mcp && st.catalog.mcp.servers ? st.catalog.mcp.servers : [])
            .filter(function (s) { return s.connected })
            .map(function (s) { return s.groupId })
          replaceMcpGroups(allGroups.filter(function (g) {
            if (g.startsWith('mcp:') && Array.isArray(extTpl.allowedGroups)) return extTpl.allowedGroups.includes(g)
            return !hidden.includes(g)
          }))
          store.toast(roleText('已从工具门控导入「', 'Imported tool selections from Tool Gate template “') + extTpl.name + roleText('」的工具勾选（可点击「存为新模板」保存）', '”. Choose “Save as template” to keep them.'))
        }

        var isTemplateMode = Boolean(props && props.templateMode)

        function doCreate() {
          if (isTemplateMode) {
            if (!name.trim()) {
              store.toast(roleText('请先填写模板名称', 'Enter a template name first.'), 'error')
              return
            }
            setSubmitting(true)
            var tplPayload = {
              name: name.trim(),
              template: {
                instancePolicy,
                experienceMode,
                studioDisabled:selectedTplObj?.studioDisabled || [],
                isolationMode: isolationMode,
                isolationOptions: isolationOptions,
                plugins: selPlugins,
                pluginConfigsSnapshot: pluginConfigsSnapshot,
                allowedGroups: selGroups,
                allowedSkills: selSkills,
                allowedLocalTools: selLocalTools,
                sharedPluginData: selSharedData,
                guideSkillExtra: guideSkillExtra,
                models: modelsCfg,
                ledger: { mode: ledgerMode, protocol: ledgerProto, autoInit: autoInitLedger },
                context: {
                  spacePrompt: spacePrompt,
                  mandatoryBlocks: mandatoryBlocks,
                  sourceOverrides: sourceOverrides,
                },
                env: envRowsToObj(envRows),
                appSettings: (includeTplAppSettings && tplAppSettings) ? tplAppSettings : null,
              },
            }
            postJson('/templates/save', tplPayload).then(function (res) {
              setSubmitting(false)
              if (!res.ok) {
                store.toast(roleText('保存模板失败: ', 'Could not save template: ') + res.error, 'error')
                return
              }
              store.toast(roleText('通用模板「', 'Saved reusable template “') + name.trim() + roleText('」已保存，创建工作空间时可直接选用！', '”. You can now select it when creating a workspace.'), 'info')
              void refreshMainData().then(function () {
                if (typeof props.onBack === 'function') props.onBack()
              })
            })
            return
          }
          if (!name.trim() || !primaryDir.trim()) {
            store.toast(roleText('请先填写工作空间名称与主工作目录', 'Enter a workspace name and primary directory first.'), 'error')
            return
          }
          var cleanExtras = extraDirs.map(function (l) { return String(l || '').trim() }).filter(Boolean)
          if (creationMode==='template' && !tplRef) {
            setStep(1); store.toast(roleText('请先选择一个模板，或切换到详细定制。','Select a template or switch to Custom setup.'),'error'); return
          }
          if (creationMode === 'copy') {
            var copySource = (st.spaces || []).find(function (s) {
              return s && !s.archived && String(s.id) === String(copyFrom)
            })
            if (!copySource) {
              store.toast(roleText('请选择要复制的已有空间', 'Choose an existing workspace to copy from.'), 'error')
              return
            }
          }
          setSubmitting(true)
          var policyPayload = _dshwsIpPolicyPayload(instancePolicy, false)
          var payload
          if (creationMode === 'quick') {
            payload = {
              name: name.trim(),
              primaryDir: primaryDir.trim(),
              creationMode: 'quick',
              isolationMode: isolationMode,
              isolationOptions: isolationOptions,
              instancePolicy: policyPayload,
            }
          } else if (creationMode === 'copy') {
            // Copy takes its creation fields from the source. Never send the
            // wizard's default arrays/objects here or they would overwrite it.
            payload = {
              name: name.trim(),
              primaryDir: primaryDir.trim(),
              extraDirs: cleanExtras,
              creationMode: 'copy',
              copyFrom: copyFrom,
              confirmAccountReuse: confirmAccountReuse === true,
            }
          } else {
            payload = {
              name: name.trim(),
              creationMode: creationMode === 'template' ? 'template' : 'custom',
              instancePolicy: policyPayload,
              experienceMode,
              studioDisabled:selectedTplObj?.studioDisabled || [],
              isolationMode: isolationMode,
              isolationOptions: isolationOptions,
              primaryDir: primaryDir.trim(),
              extraDirs: cleanExtras,
              ledger: { mode: ledgerMode, protocol: ledgerProto, autoInit: autoInitLedger },
              plugins: selPlugins,
              pluginConfigsSnapshot: pluginConfigsSnapshot,
              allowedGroups: selGroups,
              allowedSkills: selSkills,
              allowedLocalTools: selLocalTools,
              sharedPluginData: selSharedData,
              guideSkillExtra: guideSkillExtra,
              models: modelsCfg,
              context: {
                spacePrompt: spacePrompt,
                mandatoryBlocks: mandatoryBlocks,
                sourceOverrides: sourceOverrides,
              },
              env: envRowsToObj(envRows),
              templateRef: tplRef || null,
              seedAbilities:seedAbilities&&!tplRef,
              includeTemplateAppSettings: Boolean(includeTplAppSettings && tplAppSettings),
              appSettings: (includeTplAppSettings && tplAppSettings) ? tplAppSettings : null,
            }
          }
          postJson('/spaces/create', payload).then(function (res) {
            setSubmitting(false)
            if (!res.ok) {
              store.toast(roleText('创建失败: ', 'Could not create workspace: ') + res.error, 'error')
              return
            }
            if(res.data.appSettingsApplied?.abilities?.ok===false||res.data.ledgerInit?.ok===false){void refreshMainData();store.toast(roleText('空间已创建，设置或台账初始化未完成，请检查空间详情。','Created, but settings or ledger initialization is incomplete. Review workspace details.'),'error');return}
            store.toast(roleText('工作空间已创建，正在启动...', 'Workspace created. Starting…'), 'info')
            void refreshMainData().then(function () {
              void openSpaceTab(res.data.space.id)
            })
          })
        }

        var myTemplates = st.catalog.templates || []
        var extTemplates = st.catalog.externalToolGateTemplates || []
        var selectedTplObj = myTemplates.find(function (x) { return x.name === tplRef }) || null

        // 极简直观的「使用工作空间模板」选择栏（选中即顶替后续全部步骤配置，仍可进入后续步骤任意微调）
        function renderTemplatePickerCard() {
          return h('div', {
            style: {
              padding: 12,
              borderRadius: 10,
              background: 'var(--dsw-alias-bg-base,#111318)',
              border: '1px solid ' + (tplRef ? '#3b82f6' : 'var(--dsw-alias-border-l2,rgba(255,255,255,0.12))'),
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            },
          },
            h('label', { style: { display: 'block', fontSize: 12.5, fontWeight: 600 } }, roleText('使用工作空间模板（可选）', 'Workspace template (optional)')),
            h('div', { className: 'dshws-input-row' },
              h('select', {
                className: 'dshws-select',
                value: tplRef,
                onChange: function (e) {
                  var pickedName = e.target.value
                  if (!pickedName) {
                    resetToBlankDefaults()
                    store.toast(roleText('已切换为不使用模板（恢复空白默认配置）', 'Template cleared. Default settings restored.'))
                    return
                  }
                  var found = myTemplates.find(function (x) { return x.name === pickedName })
                  if (found) applySavedTemplate(found)
                },
              },
                h('option', { value: '' }, myTemplates.length > 0 ? roleText('不使用模板（空白默认）', 'No template (defaults)') : roleText('暂无已保存模板（可在空间详情页点击「存为模板」）', 'No saved templates. Choose “Save as template” in workspace details.')),
                myTemplates.map(function (tpl) {
                  var suffix = tpl.sourceSpaceName ? (roleText(' · 来自「', ' · from “') + tpl.sourceSpaceName + roleText('」', '”')) : ''
                  return h('option', { key: tpl.name, value: tpl.name }, tpl.name + suffix + roleText('（', ' (') + formatTemplateSummary(tpl) + roleText('）', ')'))
                })
              ),
              tplRef && h('button', {
                type: 'button',
                className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
                onClick: function () { deleteSavedTemplate(tplRef) },
              }, roleText('删除此模板', 'Delete template'))
            ),
            !isTemplateMode && !tplRef && h('label',{style:{fontSize:14,display:'flex',gap:8,alignItems:'center'}},h('input',{type:'checkbox',checked:seedAbilities,onChange:e=>setSeedAbilities(e.target.checked)}),roleText('沿用主界面的并行上限、子智能体数量与层级、网页提供方和终端限额（仅创建时，不同步权限）','Start with main app limits for concurrency, subagents and terminals, plus web provider choices. Permissions stay independent.')),
            selectedTplObj && h('div', { style: { fontSize: 12, lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary,#9ca3af)', display: 'flex', flexDirection: 'column', gap: 5 } },
              h('div', null, roleText('✓ 后续步骤的全部设置已由模板「', '✓ Template “') + selectedTplObj.name + roleText('」自动顶替（', '” filled in the remaining steps (') + formatTemplateSummary(selectedTplObj) + roleText('）。填好名称与目录后可直接创建，或点下一步对任意配置继续微调。', '). Enter a name and directory to create the workspace now, or select Next to adjust the settings.')),
              tplAppSettings && h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer', color: 'var(--dsw-alias-label-primary,#e5e7eb)' } },
                h('input', { type: 'checkbox', checked: includeTplAppSettings, onChange: function (e) { setIncludeTplAppSettings(e.target.checked) } }),
                h('span', null, roleText('同时套用模板里的空间独立 App 设置与 Agent 预设（', 'Also apply the template’s workspace app settings and agent presets (preset files: ') + (tplAppSettings.presetFileCount || 0) + roleText(' 个预设文件）', ')'))
              )
            )
          )
        }

        var creationChooser = !isTemplateMode && h(CreationChooser, {
          mode: creationMode,
          spaces: st.spaces || [],
          copyFrom: copyFrom,
          onSelect: chooseCreationMode,
          onSource: function (id) { setCopyFrom(id); setConfirmAccountReuse(false) },
        })
        var policyEditor = h(InstancePolicyPanel, {
          spaceId: 'new-space',
          initial: instancePolicy,
          onChange: changePolicy,
        })
        var copyPanel = h('div', { className: 'dshws-panel', 'data-creation-panel': 'copy', style: { display: 'flex', flexDirection: 'column', gap: 16 } },
          creationChooser,
          h('div', null,
            h('label', { style: { display: 'block', fontSize: 12.5, marginBottom: 5 } }, roleText('新空间名称 *', 'New workspace name *')),
            h('input', { className: 'dshws-input', placeholder: roleText('例如：已有空间的副本', 'e.g. Copy of an existing workspace'), value: name, onChange: function (e) { setName(e.target.value) } })
          ),
          h('div', null,
            h('label', { style: { display: 'block', fontSize: 12.5, marginBottom: 5 } }, roleText('重新选择主工作目录（绝对路径）*', 'Choose a new primary directory (absolute path) *')),
            h('div', { className: 'dshws-input-row' },
              h('input', { className: 'dshws-input', placeholder: 'D:\\work\\main-repo', value: primaryDir, onChange: function (e) { setPrimaryDir(e.target.value) } }),
              h('button', { type: 'button', className: 'dshws-btn', onClick: function () {
                void pickDirectory(primaryDir, roleText('选择主工作目录', 'Choose primary directory')).then(function (p) { if (p) setPrimaryDir(p) })
              } }, roleText('📁 选择文件夹', '📁 Choose folder'))
            )
          ),
          h('div', null,
            h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6, gap: 8, flexWrap: 'wrap' } },
              h('label', { style: { fontSize: 12.5 } }, roleText('附加工作目录（可选，不沿用来源目录）', 'Additional directories (optional; source folders are not reused)')),
              h('div', { style: { display: 'flex', gap: 6 } },
                h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () {
                  void pickDirectory(primaryDir, roleText('选择附加工作目录', 'Choose additional directory')).then(function (p) {
                    if (p && extraDirs.indexOf(p) === -1) setExtraDirs(extraDirs.concat([p]))
                  })
                } }, roleText('📁 浏览并添加', '📁 Browse and add')),
                h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { setExtraDirs(extraDirs.concat([''])) } }, roleText('＋ 手动新增一行', '＋ Add row manually'))
              )
            ),
            extraDirs.length === 0
              ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)', padding: '6px 0' } }, roleText('未添加附加目录', 'No additional directories.'))
              : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                  extraDirs.map(function (dirVal, idx) {
                    return h('div', { key: idx, className: 'dshws-input-row' },
                      h('input', { className: 'dshws-input', placeholder: roleText('附加工作目录绝对路径', 'Absolute path to additional directory'), value: dirVal, onChange: function (e) {
                        var next = extraDirs.slice(); next[idx] = e.target.value; setExtraDirs(next)
                      } }),
                      h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-danger', 'aria-label': roleText('移除附加目录', 'Remove additional directory'), onClick: function () {
                        setExtraDirs(extraDirs.filter(function (_x, i) { return i !== idx }))
                      } }, '×')
                    )
                  })
                )
          ),
          h('label', { style: { display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 12.5, lineHeight: 1.55, cursor: 'pointer' } },
            h('input', { type: 'checkbox', checked: confirmAccountReuse, onChange: function (e) { setConfirmAccountReuse(e.target.checked) } }),
            h('span', null, roleText('确认复用来源空间的模型清单、Provider 与账号引用（仅复用引用，不复制私有凭据；未确认时只照搬模型清单）', 'Confirm reusing the source workspace’s model list, providers and account references (references only; private credentials are never copied; without confirmation only the model list is copied)'))
          ),
          h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8 } },
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-primary', disabled: submitting, onClick: doCreate }, t('createAndEnter'))
          )
        )

        return h('div', { className: 'dshws-hall' },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 18 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 10 } },
              h('button', { type: 'button', className: 'dshws-btn', onClick: props.onBack }, t('backHall')),
              h('h2', { style: { margin: 0, fontSize: 18 } }, isTemplateMode ? roleText('创建通用工作空间模板', 'Create a reusable workspace template') : t('cardCreate')),
              isTemplateMode && h('span', { className: 'dshws-badge dshws-tag-official' }, roleText('仅保存为模板 · 不创建空间', 'Template only · No workspace will be created'))
            ),
            languageButton(st.lang)
          ),

          (!isTemplateMode && mode === 'quick')
            ? h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 16 } },
                creationChooser,
                h('div', { className: 'dshws-next-notice', role: 'note' }, roleText('快速创建从空白账号与模型开始，不带第三方扩展；外观、官方行为、审批偏好与全局用户指令仅从主端复制一次，此后独立。', 'Quick create starts with blank accounts and models and no third-party extensions. Appearance, official behavior, approval preferences and global user instructions are copied from Main once, then stay independent.')),
                h(ExperienceEditor,{value:experienceMode,onChange:changeExperience}),
                h(IsolationModeEditor, {
                  isolationMode: isolationMode,
                  isolationOptions: isolationOptions,
                  onChangeMode: setIsolationMode,
                  onChangeOptions: setIsolationOptions,
                }),
                policyEditor,
                h('div', null,
                  h('label', { style: { display: 'block', fontSize: 12.5, marginBottom: 5 } }, roleText('空间名称 *', 'Workspace name *')),
                  h('input', { className: 'dshws-input', placeholder: roleText('例如：逆向工程 / 前端重构', 'e.g. Reverse engineering or frontend refactor'), value: name, onChange: function (e) { setName(e.target.value) } })
                ),
                h('div', null,
                  h('label', { style: { display: 'block', fontSize: 12.5, marginBottom: 5 } }, roleText('主工作目录（绝对路径）*', 'Primary directory (absolute path) *')),
                  h('div', { className: 'dshws-input-row' },
                    h('input', { className: 'dshws-input', placeholder: roleText('例如：D:\\work\\my-project', 'e.g. D:\\work\\my-project'), value: primaryDir, onChange: function (e) { setPrimaryDir(e.target.value) } }),
                    h('button', {
                      type: 'button',
                      className: 'dshws-btn',
                      onClick: function () {
                        void pickDirectory(primaryDir, roleText('选择主工作目录', 'Choose primary directory')).then(function (p) { if (p) setPrimaryDir(p) })
                      },
                    }, roleText('📁 选择文件夹', '📁 Choose folder'))
                  )
                ),
                h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                  h('button', { type: 'button', className: 'dshws-btn', onClick: function () { setMode('wizard'); setStep(2) } }, roleText('去分步向导微调配置 →', 'Adjust settings in the wizard →')),
                  h('button', { type: 'button', className: 'dshws-btn dshws-btn-primary', disabled: submitting, onClick: doCreate }, (!isTemplateMode && creationMode !== 'quick' && tplRef) ? (roleText('✓ 按模板「', '✓ Create now using “') + tplRef + roleText('」立即创建', '”')) : t('createAndEnter'))
                )
              )
            : (!isTemplateMode && creationMode === 'copy')
              ? copyPanel
            : h('div', { className: 'dshws-panel' },
                !isTemplateMode && creationChooser,
                h('div', { style: { display: 'flex', gap: 12, marginBottom: 18, borderBottom: '1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.1))', paddingBottom: 12, alignItems: 'center', flexWrap: 'wrap' } },
                  [1, 2, 3].map(function (n) {
                    return h('button', {
                      key: n,
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm ' + (step === n ? 'dshws-btn-primary' : ''),
                      onClick: function () { setStep(n) },
                    }, t('step' + n))
                  }),
                  tplRef && h('span', { className: 'dshws-badge dshws-tag-main', style: { marginLeft: 'auto' } }, roleText('当前模板：', 'Current template: ') + tplRef)
                ),

                step === 1 && h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14 } },
                  renderTemplatePickerCard(),
                  h(ExperienceEditor,{value:experienceMode,onChange:changeExperience}),
                  h(IsolationModeEditor, {
                    isolationMode: isolationMode,
                    isolationOptions: isolationOptions,
                    onChangeMode: setIsolationMode,
                    onChangeOptions: setIsolationOptions,
                  }),
                  policyEditor,
                  h('div', null,
                    h('label', { style: { display: 'block', fontSize: 12.5, marginBottom: 5 } }, isTemplateMode ? roleText('模板名称 *', 'Template name *') : roleText('工作空间名称 *', 'Workspace name *')),
                    h('input', {
                      className: 'dshws-input',
                      placeholder: isTemplateMode ? roleText('例如：通用研发模板 / 游戏模组模板', 'e.g. General development or game modding') : roleText('例如：逆向分析空间', 'e.g. Reverse engineering'),
                      value: name,
                      onChange: function (e) { setName(e.target.value) },
                    })
                  ),
                  !isTemplateMode && h('div', null,
                    h('label', { style: { display: 'block', fontSize: 12.5, marginBottom: 5 } }, roleText('主工作目录（cwd + 台账归属）*', 'Primary directory (cwd and project ledger) *')),
                    h('div', { className: 'dshws-input-row' },
                      h('input', { className: 'dshws-input', placeholder: 'D:\\work\\main-repo', value: primaryDir, onChange: function (e) { setPrimaryDir(e.target.value) } }),
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn',
                        onClick: function () {
                          void pickDirectory(primaryDir, roleText('选择主工作目录', 'Choose primary directory')).then(function (p) { if (p) setPrimaryDir(p) })
                        },
                      }, roleText('📁 选择文件夹', '📁 Choose folder'))
                    )
                  ),
                  !isTemplateMode && h('div', null,
                    h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 } },
                      h('label', { style: { fontSize: 12.5 } }, roleText('附加工作目录（全部平等可读写，自动合并 AGENTS.md）', 'Additional directories (equal read/write access; AGENTS.md files merge automatically)')),
                      h('div', { style: { display: 'flex', gap: 6 } },
                        h('button', {
                          type: 'button',
                          className: 'dshws-btn dshws-btn-sm',
                          onClick: function () {
                            void pickDirectory(primaryDir, roleText('选择附加工作目录', 'Choose additional directory')).then(function (p) {
                              if (p && extraDirs.indexOf(p) === -1) setExtraDirs(extraDirs.concat([p]))
                            })
                          },
                        }, roleText('📁 浏览并添加', '📁 Browse and add')),
                        h('button', {
                          type: 'button',
                          className: 'dshws-btn dshws-btn-sm',
                          onClick: function () { setExtraDirs(extraDirs.concat([''])) },
                        }, roleText('＋ 手动新增一行', '＋ Add row manually'))
                      )
                    ),
                    extraDirs.length === 0
                      ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)', padding: '6px 0' } }, roleText('未添加附加目录（可点右侧按钮快速选择文件夹）', 'No additional directories. Choose “Browse and add” to select a folder.'))
                      : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                          extraDirs.map(function (dirVal, idx) {
                            return h('div', { key: idx, className: 'dshws-input-row' },
                              h('input', {
                                className: 'dshws-input',
                                placeholder: roleText('附加工作目录绝对路径', 'Absolute path to additional directory'),
                                value: dirVal,
                                onChange: function (e) {
                                  var next = extraDirs.slice()
                                  next[idx] = e.target.value
                                  setExtraDirs(next)
                                },
                              }),
                              h('button', {
                                type: 'button',
                                className: 'dshws-btn dshws-btn-sm',
                                onClick: function () {
                                  void pickDirectory(dirVal || primaryDir, roleText('选择附加工作目录', 'Choose additional directory')).then(function (p) {
                                    if (!p) return
                                    var next = extraDirs.slice()
                                    next[idx] = p
                                    setExtraDirs(next)
                                  })
                                },
                              }, roleText('📁 选择', '📁 Browse')),
                              h('button', {
                                type: 'button',
                                className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
                                'aria-label': roleText('移除附加目录', 'Remove additional directory'), onClick: function () {
                                  setExtraDirs(extraDirs.filter(function (_x, i) { return i !== idx }))
                                },
                              }, '×')
                            )
                          })
                        )
                  ),
                  h('div', { style: { display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' } },
                    h('label', { style: { fontSize: 12.5 } }, roleText('同主目录台账模式：', 'Ledger for the same primary directory:')),
                    h('select', { className: 'dshws-select', style: { width: 280 }, value: ledgerMode, onChange: function (e) { setLedgerMode(e.target.value) } },
                      h('option', { value: 'shared-primary' }, roleText('默认共享主目录台账', 'Share primary directory ledger (default)')),
                      h('option', { value: 'isolated-subdir' }, roleText('为本空间指定独立台账子目录（完全分家）', 'Use a separate ledger subdirectory'))
                    )
                  )
                ),

                step === 2 && h('div', { style: { display: 'flex', flexDirection: 'column', gap: 18 } },
                  h(CreationSources,{spaces:st.spaces,catalog:st.catalog,onMerge:function(items){
                    const merge=(prev,add)=>Array.from(new Set(prev.concat(add)))
                    setSelPlugins(prev=>merge(prev,items.plugins));setSelSkills(prev=>merge(prev,items.skills))
                    setSelLocalTools(prev=>merge(prev,items.tools));setModelsCfg(prev=>({...prev,allowed:merge(prev.allowed||[],items.models)}))
                  }}),
                  h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 } },
                    h('span', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                      tplRef ? (roleText('当前正基于模板「', 'Editing the allowlist from template “') + tplRef + roleText('」微调白名单，所有改动仅作用于本次新空间（也可点右侧另存为新模板）。', '”. Changes apply only to this new workspace unless you save them as a new template.')) : roleText('挑选本空间允许启用的白名单项（未入选的插件不会加载）：', 'Choose what this workspace can use. Unselected plugins will not load.')),
                    h('div', { style: { display: 'flex', gap: 6 } },
                      h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: saveCurrentAsTemplate }, roleText('💾 将当前配置存为模板', '💾 Save as template')),
                      extTemplates.length > 0 && h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-sm',
                        onClick: function () { setShowExtTpls(!showExtTpls) },
                      }, (showExtTpls ? roleText('收起', 'Collapse') : roleText('从工具门控导入 (', 'Import from Tool Gate (') + extTemplates.length + ')'))
                    )
                  ),
                  showExtTpls && extTemplates.length > 0 && h('div', { style: { padding: 10, borderRadius: 8, background: 'var(--dsw-alias-bg-base,#111318)', border: '1px dashed var(--dsw-alias-border-l2,rgba(255,255,255,0.12))' } },
                    h('div', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)', marginBottom: 6 } }, roleText('外部插件（工具可见性门控）中的已有模板（只读引用，点击仅导入其 MCP 勾选）：', 'Read-only templates from the Tool Gate plugin. Select a template to import only its MCP selections.')),
                    h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 6 } },
                      extTemplates.map(function (et) {
                        return h('button', {
                          key: et.name,
                          type: 'button',
                          className: 'dshws-btn dshws-btn-sm',
                          onClick: function () { importFromToolGateTemplate(et) },
                        }, roleText('导入：', 'Import: ') + et.name)
                      })
                    )
                  ),

                  h(ChecklistSelector, {
                    title: roleText('MCP 白名单（L2，全局未接入项置灰）', 'MCP allowlist (L2; disconnected servers are disabled)'),
                    items: ((st.catalog.mcp && st.catalog.mcp.servers) || []).map(function (srv) {
                      return {
                        id: srv.groupId,
                        label: srv.server,
                        disabled: !srv.connected,
                        tag: srv.connected ? (srv.toolCount + roleText(' 工具', srv.toolCount === 1 ? ' tool' : ' tools')) : roleText('全局未接入', 'Not connected in main app'),
                      }
                    }),
                    selected: selGroups.filter(function (g) { return g.startsWith('mcp:') }),
                    onChange: replaceMcpGroups,
                    emptyText: roleText('当前主界面未接入任何 MCP 服务器', 'No MCP servers are connected in the main app.'),
                  }),

                  h('label', null, h('input', { type: 'checkbox', checked: selGroups.includes('plugin:*'), onChange: function (e) {
                    setSelGroups(selGroups.filter(g=>g!=='plugin:*' && g!=='policy:explicit-plugins').concat(e.target.checked?'plugin:*':'policy:explicit-plugins'))
                  } }), ' ', roleText('默认放行已加载插件和未归类扩展工具（不含 MCP）', 'Allow loaded plugin tools and unclassified extensions by default (excludes MCP)')),
                  isolationMode === 'isolated' && h('div', { style: { padding: '9px 12px', borderRadius: 8, background: 'rgba(139,92,246,0.10)', border: '1px solid rgba(139,92,246,0.35)', fontSize: 12, lineHeight: 1.55, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                    roleText('🛡 隔离模式提示：下方勾选的第三方插件与依赖将物理复制到本空间（默认不写入主界面插件配置；如启用端口冲突插件会自动分配 18800+ 独立端口）。', '🛡 Isolated mode copies selected third-party plugins and dependencies into the workspace. By default, it omits plugin settings from the main app and assigns dedicated ports starting at 18800 to avoid conflicts.')),
                  h(PluginCardSelector, {
                    title: roleText('插件白名单（支持官方系统插件与社区/自制插件，未入选插件不会加载）', 'Plugin allowlist (official, community and custom plugins; only selected plugins load)'),
                    plugins: st.catalog.plugins || [],
                    selected: selPlugins,
                    onChange: setSelPlugins,
                  }),

                  h(ChecklistSelector, {
                    title: roleText('可选技能（留空不引入；电脑操作说明跟随官方开关）', 'Optional skills (empty adds none; computer instructions follow the official setting)'),
                    items: (st.catalog.skills || []).filter(sk=>(sk.name||sk)!=='computer-use').map(function (sk) {
                      var n = typeof sk === 'string' ? sk : sk.name
                      return { id: n, label: n, desc: sk.description || '', tag: sk.source || '' }
                    }),
                    selected: selSkills.filter(n=>n!=='deny:computer-use'&&n!=='computer-use'),
                    onChange: items=>setSelSkills(items.concat(selSkills.filter(n=>n==='deny:computer-use'))),
                    emptyText: roleText('未检测到已安装的 Skills', 'No installed skills found.'),
                  }),

                  h(ChecklistSelector, {
                    title: roleText('轻量 JS 扩展工具白名单（零重启热生效）', 'Local JS tool allowlist (no restart required)'),
                    items: (st.catalog.localTools || []).map(function (lt) {
                      return { id: lt.name, label: lt.name, desc: lt.description || '' }
                    }),
                    selected: selLocalTools,
                    onChange: setSelLocalTools,
                    emptyText: roleText('主界面轻量工具库暂无工具', 'No local tools in the main app.'),
                  }),

                  isolationMode !== 'isolated' && h(ChecklistSelector, {
                    title: roleText('高级：共享主界面 plugin-data 数据目录（按插件勾选）', 'Advanced: share plugin-data directories from the main app by plugin'),
                    countEnabledOnly: true,
                    items: (st.catalog.plugins || [])
                      .filter(function (p) { return p && p.source !== 'official' && p.id !== PLUGIN_ID && p.id !== 'dsh-workspaces' })
                      .map(function (p) {
                        var isBridged = (st.catalog.bridgeManagedPlugins || []).indexOf(p.id) >= 0
                        return {
                          id: p.id,
                          label: p.title ? (p.title + ' (' + p.id + ')') : p.id,
                          desc: isBridged ? roleText('已通过主 Host 从属桥接模式共享，无需目录挂载', 'Already shared through the main app host bridge. No directory mount needed.') : (p.description || ''),
                          disabled: isBridged,
                          tag: isBridged ? roleText('已桥接共享', 'Shared via bridge') : '',
                        }
                      }),
                    selected: selSharedData,
                    onChange: setSelSharedData,
                    emptyText: roleText('暂无可配置的社区/自定义插件', 'No community or custom plugins to configure.'),
                  }),

                  // 完整分组模型白名单 + 子代理选模开关
                  h(ModelWhitelistEditor, {
                    models: st.catalog.models || [],
                    selected: modelsCfg.allowed,
                    defaultModel: modelsCfg.defaultModel,
                    allowSubagentOther: modelsCfg.allowSubagentOtherModels,
                    subagentSelected: modelsCfg.subagentAllowedModels,
                    onChange: function (nextM) {
                      setModelsCfg(Object.assign({}, nextM, { defaultParams: modelsCfg.defaultParams || {} }))
                    },
                  })
                ),

                step === 3 && h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14 } },
                  h('div', null,
                    h('label', { style: { display: 'block', fontSize: 12.5, marginBottom: 5 } }, roleText('空间专属系统指令（必注本空间所有对话）', 'Workspace system instructions (included in every conversation)')),
                    h('textarea', { className: 'dshws-textarea', placeholder: roleText('为该工作空间设定角色、规范或约束...', 'Define roles, conventions or constraints for this workspace…'), value: spacePrompt, onChange: function (e) { setSpacePrompt(e.target.value) } })
                  ),
                  h('div', null,
                    h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 } },
                      h('label', { style: { fontSize: 12.5 } }, roleText('空间必注上下文块（', 'Required workspace context blocks (') + mandatoryBlocks.length + roleText(' 块，可对模板带入的块继续微调）', '; blocks from templates are editable)')),
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-sm',
                        onClick: function () {
                          void store.prompt({
                            owner: 'hall',
                            title: roleText('新增空间必注上下文块', 'Add a required workspace context block'),
                            placeholder: roleText('输入必注块标题', 'Enter a block title'),
                            defaultValue: roleText('自定义规则', 'Custom rules'),
                            confirmText: roleText('添加', 'Add'),
                          }).then(function (tTitle) {
                            if (!tTitle || !tTitle.trim()) return
                            setMandatoryBlocks(mandatoryBlocks.concat([{
                              id: 'blk-' + Date.now().toString(36),
                              title: tTitle.trim(),
                              text: '',
                              enabled: true,
                              order: mandatoryBlocks.length,
                            }]))
                          })
                        },
                      }, roleText('＋ 新增必注块', '＋ Add required block'))
                    ),
                    mandatoryBlocks.length === 0
                      ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, roleText('无额外必注块', 'No additional required blocks.'))
                      : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                          mandatoryBlocks.map(function (blk, idx) {
                            return h('div', { key: blk.id || idx, style: { padding: 10, borderRadius: 8, background: 'var(--dsw-alias-bg-base,#111318)', border: '1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.1))', display: 'flex', flexDirection: 'column', gap: 6 } },
                              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 } },
                                h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 600, cursor: 'pointer' } },
                                  h('input', {
                                    type: 'checkbox',
                                    checked: blk.enabled !== false,
                                    onChange: function (e) {
                                      var next = mandatoryBlocks.slice()
                                      next[idx] = Object.assign({}, blk, { enabled: e.target.checked })
                                      setMandatoryBlocks(next)
                                    },
                                  }),
                                  h('span', null, blk.title || blk.id)
                                ),
                                h('button', {
                                  type: 'button',
                                  className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
                                  onClick: function () { setMandatoryBlocks(mandatoryBlocks.filter(function (_x, i) { return i !== idx })) },
                                }, roleText('移除', 'Remove'))
                              ),
                              h('textarea', {
                                className: 'dshws-textarea',
                                style: { minHeight: 62 },
                                value: blk.text || '',
                                onChange: function (e) {
                                  var next = mandatoryBlocks.slice()
                                  next[idx] = Object.assign({}, blk, { text: e.target.value })
                                  setMandatoryBlocks(next)
                                },
                              })
                            )
                          })
                        )
                  ),
                  h('div', null,
                    h('label', { style: { display: 'block', fontSize: 12.5, marginBottom: 5 } }, roleText('必载技能 dsh-workspace-guide 自定义补充段（可选）', 'Additional instructions for the required dsh-workspace-guide skill (optional)')),
                    h('textarea', { className: 'dshws-textarea', style: { minHeight: 68 }, placeholder: roleText('可选：补充本空间专属操作提示...', 'Add workspace-specific guidance…'), value: guideSkillExtra, onChange: function (e) { setGuideSkillExtra(e.target.value) } })
                  ),
                  h('div', null,
                    h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 } },
                      h('label', { style: { fontSize: 12.5 } }, roleText('空间专属环境变量（', 'Workspace environment variables (') + envRows.length + roleText(' 项）', ')')),
                      h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { setEnvRows(envRows.concat([{ key: '', value: '' }])) } }, roleText('＋ 新增变量', '＋ Add variable'))
                    ),
                    envRows.length === 0
                      ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, roleText('无自定义环境变量', 'No custom environment variables.'))
                      : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
                          envRows.map(function (row, idx) {
                            return h('div', { key: idx, className: 'dshws-input-row' },
                              h('input', {
                                className: 'dshws-input',
                                style: { maxWidth: 200 },
                                placeholder: 'KEY',
                                value: row.key,
                                onChange: function (e) { var next = envRows.slice(); next[idx] = { key: e.target.value, value: row.value }; setEnvRows(next) },
                              }),
                              h('span', { style: { opacity: 0.6 } }, '='),
                              h('input', {
                                className: 'dshws-input',
                                placeholder: 'VALUE',
                                value: row.value,
                                onChange: function (e) { var next = envRows.slice(); next[idx] = { key: row.key, value: e.target.value }; setEnvRows(next) },
                              }),
                              h('button', {
                                type: 'button',
                                className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
                                'aria-label': roleText('移除环境变量', 'Remove environment variable'), onClick: function () { setEnvRows(envRows.filter(function (_x, i) { return i !== idx })) },
                              }, '×')
                            )
                          })
                        )
                  ),
                  tplAppSettings && h('div', { style: { padding: 10, borderRadius: 8, background: 'var(--dsw-alias-bg-base,#111318)', border: '1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.12))' } },
                    h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 12.5, fontWeight: 600 } },
                      h('input', { type: 'checkbox', checked: includeTplAppSettings, onChange: function (e) { setIncludeTplAppSettings(e.target.checked) } }),
                      h('span', null, roleText('同时继承模板中的独立 App 设置与 Agent 预设（YAML ', 'Also apply workspace app settings and agent presets from the template (YAML characters: ') + ((tplAppSettings.cordisOutsideYaml && tplAppSettings.cordisOutsideYaml.length) || 0) + roleText(' 字符，预设文件 ', ', preset files: ') + (tplAppSettings.presetFileCount || 0) + roleText(' 个）', ')'))
                    )
                  ),
                  h('div', { style: { display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' } },
                    h('span', null, roleText('创建时不初始化项目台账。需要时在空间内手动初始化。', 'No ledger is created automatically. Initialize one manually in the workspace if needed.')),
                    h('select', { className: 'dshws-select', style: { width: 170 }, value: ledgerProto, onChange: function (e) { setLedgerProto(e.target.value) } },
                      h('option', { value: 'v3' }, roleText('V3 协议 (.dsh-ledger.json)', 'V3 protocol (.dsh-ledger.json)')),
                      h('option', { value: 'v4' }, roleText('V4 中立协议 (.ledger-memory.json)', 'V4 neutral protocol (.ledger-memory.json)'))
                    )
                  )
                ),

                h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 20, paddingTop: 14, borderTop: '1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.1))' } },
                  h('button', { type: 'button', className: 'dshws-btn', disabled: step <= 1, onClick: function () { setStep(step - 1) } }, t('prevStep')),
                  h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
                    !isTemplateMode && step === 3 && h('button', { type: 'button', className: 'dshws-btn', onClick: saveCurrentAsTemplate }, roleText('💾 将当前配置存为模板', '💾 Save as template')),
                    step < 3 && h('button', { type: 'button', className: 'dshws-btn', onClick: function () { setStep(step + 1) } }, tplRef ? roleText('下一步：微调配置 →', 'Next: adjust settings →') : t('nextStep')),
                    (step === 3 || tplRef || isTemplateMode) && h('button', { type: 'button', className: 'dshws-btn dshws-btn-primary', disabled: submitting, onClick: doCreate },
                      isTemplateMode ? roleText('✓ 保存为通用模板', '✓ Save as reusable template') : (step < 3 ? roleText('✓ 保存并直接创建', '✓ Save and create now') : t('createAndEnter')))
                  )
                )
              )
        )
      }

      // ── 组件 4：快速启动台（卡 2，含硬件指标与卡片级快捷启停/重载） & 六维详情管理（卡 3） ──
      function SelectWorkspaceView(props) {
        var st = useWsStore()
        var activeSpaces = st.spaces.filter(function (s) { return !s.archived })
        var _opBusy = React.useState({})
        var opBusy = _opBusy[0], setOpBusy = _opBusy[1]

        React.useEffect(function () {
          void refreshSpaceMetrics()
          if (typeof setInterval !== 'function') return undefined
          var timer = setInterval(function () { void refreshSpaceMetrics() }, 5000)
          return function () { if (typeof clearInterval === 'function') clearInterval(timer) }
        }, [])

        function setBusyFor(id, val) {
          setOpBusy(function (prev) {
            var next = Object.assign({}, prev)
            if (val) next[id] = val
            else delete next[id]
            return next
          })
        }

        return h('div', { className: 'dshws-hall' },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 18 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 10 } },
              h('button', { type: 'button', className: 'dshws-btn', onClick: props.onBack }, t('backHall')),
              h('h2', { style: { margin: 0, fontSize: 18 } }, t('cardSelect'))
            ),
            h('button', { type: 'button', className: 'dshws-btn', onClick: function () { void refreshMainData() } }, t('refresh'))
          ),
          activeSpaces.length === 0
            ? h('div', { className: 'dshws-panel', style: { textAlign: 'center', padding: 36, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, t('noSpaces'))
            : h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(320px,1fr))', gap: 14 } },
                activeSpaces.map(function (sp) {
                  var rt = sp.runtime || { state: 'stopped', busy: false }
                  var isLive = rt.state === 'running' || rt.state === 'keepalive' || rt.state === 'starting'
                  var missing = sp.dirHealth && !sp.dirHealth.ok
                  var dotCls = missing ? 'dshws-dot-error' : (rt.busy ? 'dshws-dot-busy' : (rt.state === 'running' ? 'dshws-dot-running' : (rt.state === 'keepalive' ? 'dshws-dot-keepalive' : 'dshws-dot-stopped')))
                  var statusText = missing ? t('dirMissing') : (rt.busy ? t('busy') : t(rt.state || 'stopped'))
                  var met = (st.spaceMetrics && st.spaceMetrics[sp.id]) || null
                  var busyAction = opBusy[sp.id] || ''
                  return h('div', {
                    key: sp.id,
                    className: 'dshws-card dshws-card-col',
                    onClick: function () {
                      if (missing) {
                        store.set({ selectedDetailId: sp.id, hallSubView: 'details' })
                        return
                      }
                      void openSpaceTab(sp.id)
                    },
                  },
                    h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, minWidth: 0 } },
                      h('strong', { style: { fontSize: 15, fontWeight: 600, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: sp.name }, sp.name),
                      h('span', { className: 'dshws-badge' }, h('span', { className: 'dshws-dot ' + dotCls }), statusText)
                    ),
                    h('div', { style: { fontSize: 12, lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)', wordBreak: 'break-all' } }, sp.primaryDir),
                    h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                      renderIsolationBadge(sp.isolationMode, false),
                      h('span',{className:'dshws-badge'},sp.experienceMode === 'studio' ? roleText('允许选择角色','Studio') : roleText('简洁模式','Classic')),
                      sp.keepAlive && h('span', { className: 'dshws-badge', style: { borderColor: 'rgba(34,197,94,0.4)', color: '#22c55e' } }, roleText('常驻', 'Keep alive')),
                      h('span', { className: 'dshws-badge' }, roleText('目录 ', 'Folders: ') + (1 + (sp.extraDirs ? sp.extraDirs.length : 0))),
                      h('span', { className: 'dshws-badge' }, roleText('插件 ', 'Plugins: ') + (sp.plugins ? sp.plugins.length : 0)),
                      h('span', { className: 'dshws-badge' }, roleText('组 ', 'Tool groups: ') + (sp.allowedGroups ? sp.allowedGroups.length : 0)),
                      sp.isolationMode === 'isolated' && sp.isolatedPorts && Object.keys(sp.isolatedPorts).length > 0 &&
                        h('span', { className: 'dshws-badge dshws-badge-isolated' }, roleText('独立端口 ', 'Dedicated ports: ') + Object.values(sp.isolatedPorts).join('/'))
                    ),
                    h('div', {
                      style: {
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: '4px 12px',
                        padding: '8px 10px',
                        borderRadius: 7,
                        background: 'var(--dsw-alias-bg-base,#101217)',
                        border: '1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.14))',
                        fontSize: 11.5,
                        color: 'var(--dsw-alias-label-secondary,#9ca3af)',
                        fontVariantNumeric: 'tabular-nums',
                      },
                    },
                      h('span', null, roleText('内存 ', 'Memory: ') + (isLive && met && met.memoryMB !== null ? (met.memoryMB + ' MB') : '—')),
                      h('span', null, 'CPU ' + (isLive && met && met.cpuPercent !== null ? (met.cpuPercent + '%') : '—')),
                      isLive && met && met.processCount > 0 && h('span', null, roleText('进程 ', 'Processes: ') + met.processCount),
                      isLive && met && met.uptimeMs !== null && h('span', null, roleText('时长 ', 'Uptime: ') + formatUptimeCompact(met.uptimeMs)),
                      h('span', null, roleText('磁盘 ', 'Disk: ') + (met && met.diskBytes !== null ? formatBytesCompact(met.diskBytes) : '—'))
                    ),
                    h('div', {
                      style: {
                        display: 'flex',
                        gap: 8,
                        flexWrap: 'wrap',
                        justifyContent: 'flex-end',
                        paddingTop: 6,
                        borderTop: '1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.12))',
                      },
                      onClick: function (ev) { ev.stopPropagation() },
                    },
                      !isLive && h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                        disabled: Boolean(busyAction) || missing,
                        onClick: function () {
                          setBusyFor(sp.id, 'start')
                          void openSpaceTab(sp.id).finally(function () { setBusyFor(sp.id, '') })
                        },
                      }, busyAction === 'start' ? roleText('启动中...', 'Starting…') : roleText('▶ 启动', '▶ Start')),
                      isLive && h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                        disabled: Boolean(busyAction),
                        onClick: function () { void openSpaceTab(sp.id) },
                      }, roleText('进入', 'Open')),
                      isLive && h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-sm',
                        disabled: Boolean(busyAction),
                        onClick: function () {
                          setBusyFor(sp.id, 'reload')
                          void reloadSpaceById(sp.id).finally(function () {
                            setBusyFor(sp.id, '')
                            void refreshSpaceMetrics()
                          })
                        },
                      }, busyAction === 'reload' ? roleText('重载中...', 'Reloading…') : roleText('↻ 重载', '↻ Reload')),
                      isLive && h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
                        disabled: Boolean(busyAction),
                        onClick: function () {
                          setBusyFor(sp.id, 'stop')
                          void requestCloseTab(sp.id, true).finally(function () {
                            setBusyFor(sp.id, '')
                            void refreshSpaceMetrics()
                          })
                        },
                      }, busyAction === 'stop' ? roleText('关闭中...', 'Closing…') : roleText('⏹ 关闭', '⏹ Close')),
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-sm',
                        onClick: function () { store.set({ selectedDetailId: sp.id, hallSubView: 'details' }) },
                      }, roleText('详情', 'Details'))
                    )
                  )
                })
              )
        )
      }

      /** 通用弹窗：用已保存模板覆盖已有工作空间的全部 12 维配置（保留目录/历史会话/项目台账，改前自动留快照） */
      function ApplyTemplateModal(props) {
        var open = Boolean(props && props.open)
        var spaceId = (props && props.spaceId) || ''
        var spaceName = (props && props.spaceName) || roleText('工作空间', 'Workspace')
        var endpoint = (props && props.endpoint) || '/spaces/apply-template'
        var templatesUrl = (props && props.templatesUrl) || '/templates'
        var isLive = Boolean(props && props.isLive)
        var _tpls = React.useState(Array.isArray(props && props.initialTemplates) ? props.initialTemplates : [])
        var tpls = _tpls[0], setTpls = _tpls[1]
        var _selected = React.useState('')
        var selected = _selected[0], setSelected = _selected[1]
        var _applyApp = React.useState(true)
        var applyApp = _applyApp[0], setApplyApp = _applyApp[1]
        var _autoReload = React.useState(false)
        var autoReload = _autoReload[0], setAutoReload = _autoReload[1]
        var _busy = React.useState(false)
        var busy = _busy[0], setBusy = _busy[1]

        React.useEffect(function () {
          if (!open) return
          void requestJson(templatesUrl).then(function (r) {
            if (r.ok && r.data && Array.isArray(r.data.templates)) {
              setTpls(r.data.templates)
              setSelected(function (prev) {
                if (prev && r.data.templates.some(function (t) { return t.name === prev })) return prev
                return r.data.templates[0] ? r.data.templates[0].name : ''
              })
            }
          })
        }, [open, templatesUrl])

        if (!open) return null
        var curTpl = tpls.find(function (t) { return t.name === selected }) || null

        function submit() {
          if (!selected || busy) return
          setBusy(true)
          var payload = endpoint === '/apply-template'
            ? { templateName: selected, applyAppSettings: applyApp, autoReload: autoReload }
            : { id: spaceId, templateName: selected, applyAppSettings: applyApp, autoReload: autoReload }
          void postJson(endpoint, payload).then(function (r) {
            setBusy(false)
            if (!r.ok) {
              store.toast(r.error || roleText('套用模板覆盖失败', 'Could not apply the template.'), 'error')
              return
            }
            var d = r.data || {}
            store.toast(roleText('已用模板「', 'Applied template “') + selected + roleText('」覆盖「', '” to all settings in “') + spaceName + roleText('」全部设置（原配置已留快照）', '”. A snapshot of the previous settings was saved.') + (d.reloaded || d.reloading ? roleText('，正在重载生效', ' Reloading now.') : (d.needsReload ? roleText('，请重载空间生效', ' Reload the workspace to apply the changes.') : '')))
            if (props.onApplied) props.onApplied(d)
            if (props.onClose) props.onClose()
          })
        }

        var box = h('div', {
          className: 'dshws-modal-mask',
          onClick: function (ev) { if (ev.target === ev.currentTarget && props.onClose) props.onClose() },
        },
          h('div', { className: 'dshws-modal-box', style: { width: 'min(540px, 94vw)' } },
            h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 } },
              h('strong', { style: { fontSize: 15 } }, roleText('📋 套用模板覆盖「', '📋 Replace settings for “') + spaceName + roleText('」设置', '” with a template')),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: props.onClose }, '×')
            ),
            h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)', lineHeight: 1.55, marginBottom: 12 } },
              roleText('将用所选模板的 12 维配置（运行模式、插件/MCP/工具/模型/Skills/轻量工具白名单、空间指令、环境变量、台账策略与独立 App 设置）覆盖当前空间。当前空间的绑定目录、历史对话与项目台账完整保留；覆盖前自动拍一份配置快照以便随时一键回滚。', 'The selected template will replace 12 groups of settings, including the runtime mode, allowlists for plugins, MCP, tools, models, skills and lightweight tools, workspace instructions, environment variables, ledger policy and app settings. Your linked folders, chat history and project ledger will stay intact. A snapshot will be saved first so you can restore the previous settings in one click.')
            ),
            tpls.length === 0
              ? h('div', { className: 'dshws-panel', style: { fontSize: 12.5, padding: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                  roleText('暂无可用模板。请先在空间详情页点击「存为模板」，或在大厅通过「创建工作空间模板」新建一个通用模板。', 'No templates yet. Choose “Save as template” in Workspace Details or create a workspace template in Workspace Hall.'))
              : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
                  h('div', null,
                    h('label', { style: { display: 'block', fontSize: 12.5, marginBottom: 4, fontWeight: 600 } }, roleText('选择目标模板', 'Choose a template')),
                    h('select', {
                      className: 'dshws-select',
                      value: selected,
                      onChange: function (e) { setSelected(e.target.value) },
                    },
                      tpls.map(function (tpl) {
                        var modeTag = tpl.isolationMode === 'isolated' ? roleText('[隔离模式] ', '[Isolated] ') : roleText('[普通模式] ', '[Normal] ')
                        return h('option', { key: tpl.name, value: tpl.name }, modeTag + tpl.name + roleText('（', ' (') + formatTemplateSummary(tpl) + roleText('）', ')'))
                      })
                    )
                  ),
                  curTpl && h('div', { className: 'dshws-panel', style: { padding: '10px 12px', fontSize: 12, lineHeight: 1.65 } },
                    h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 4 } },
                      h('strong', null, curTpl.name),
                      renderIsolationBadge(curTpl.isolationMode, true),
                      curTpl.appSettings && h('span', { className: 'dshws-badge' }, roleText('含独立 App 设置与预设', 'Includes app settings and presets'))
                    ),
                    curTpl.description && h('div', { style: { color: 'var(--dsw-alias-label-secondary,#9ca3af)', marginBottom: 4 } }, curTpl.description),
                    h('div', { style: { color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, formatTemplateSummary(curTpl))
                  ),
                  h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer' } },
                    h('input', { type: 'checkbox', checked: applyApp, onChange: function (e) { setApplyApp(e.target.checked) } }),
                    h('span', null, roleText('同时覆盖空间独立官方 App 设置与 Agent 预设（如模板包含）', 'Also replace the workspace’s app settings and agent presets if the template includes them'))
                  ),
                  isLive && h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer' } },
                    h('input', { type: 'checkbox', checked: autoReload, onChange: function (e) { setAutoReload(e.target.checked) } }),
                    h('span', null, roleText('覆盖后立即重载该运行中的空间使其立刻生效', 'Reload this running workspace immediately to apply the changes'))
                  )
                ),
            h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 } },
              h('button', { type: 'button', className: 'dshws-btn', onClick: props.onClose }, roleText('取消', 'Cancel')),
              h('button', {
                type: 'button',
                className: 'dshws-btn dshws-btn-primary',
                disabled: !selected || busy,
                onClick: submit,
              }, busy ? roleText('覆盖中...', 'Applying…') : roleText('确认用模板覆盖设置', 'Replace settings'))
            )
          )
        )
        return (typeof document !== 'undefined' && document.body && typeof ReactDOM.createPortal === 'function')
          ? ReactDOM.createPortal(box, document.body)
          : box
      }

      function DetailsWorkspaceView(props) {
        var st = useWsStore()
        var _showArch = React.useState(false)
        var showArch = _showArch[0], setShowArch = _showArch[1]
        var activeList = st.spaces.filter(function (s) { return !s.archived })
        var archivedList = st.spaces.filter(function (s) { return s.archived })
        var selId = st.selectedDetailId || (activeList[0] && activeList[0].id) || (archivedList[0] && archivedList[0].id) || null
        var cur = st.spaces.find(function (s) { return s.id === selId }) || null
        var _editIsoMode = React.useState('normal')
        var editIsoMode = _editIsoMode[0], setEditIsoMode = _editIsoMode[1]
        var _editIsoOpts = React.useState(function () { return Object.assign({}, DEFAULT_ISO_OPTS) })
        var editIsoOpts = _editIsoOpts[0], setEditIsoOpts = _editIsoOpts[1]
        var _isoBusy = React.useState(false)
        var isoBusy = _isoBusy[0], setIsoBusy = _isoBusy[1]
        var _syncPlugModal = React.useState(false)
        var syncPlugModal = _syncPlugModal[0], setSyncPlugModal = _syncPlugModal[1]
        var _applyTplModal = React.useState(false)
        var applyTplModal = _applyTplModal[0], setApplyTplModal = _applyTplModal[1]

        React.useEffect(function () {
          if (!cur) return
          setEditIsoMode(cur.isolationMode === 'isolated' ? 'isolated' : 'normal')
          setEditIsoOpts(normalizeClientIsoOpts(cur.isolationOptions))
        }, [cur && cur.id, cur && cur.isolationMode, cur && JSON.stringify(cur.isolationOptions || {})])

        function applyDetailIsolationChange() {
          if (!cur) return
          setIsoBusy(true)
          var modeChanged = (cur.isolationMode || 'normal') !== editIsoMode
          var req = modeChanged
            ? postJson('/spaces/switch-isolation-mode', { id: cur.id, isolationMode: editIsoMode, isolationOptions: editIsoOpts, autoReload: false })
            : postJson('/spaces/update', { id: cur.id, patch: { isolationOptions: editIsoOpts } })
          req.then(function (r) {
            setIsoBusy(false)
            if (!r.ok) return store.toast(r.error || roleText('切换失败', 'Could not switch modes.'), 'error')
            var reloadHint = r.data && r.data.needsReload ? roleText('（该空间正在运行，请点重载生效）', ' This workspace is running. Click Reload to apply the changes.') : ''
            store.toast((modeChanged ? (roleText('已平滑切换至', 'Switched to ') + (editIsoMode === 'isolated' ? roleText('隔离模式', 'isolated mode') : roleText('普通模式', 'normal mode'))) : roleText('已保存隔离模式高级选项', 'Advanced isolation settings saved.')) + reloadHint)
            void refreshMainData()
          })
        }

        function doDetailSyncCreds(mode) {
          if (!cur) return
          if (mode === 'overwrite' && !window.confirm(roleText('确定用主界面凭据快照全量覆盖本空间私有凭据？（空间 Web 登录态会自动保留）', 'Replace all private credentials in this workspace with the credential snapshot from the main app? You will stay signed in to the workspace web app.'))) return
          setIsoBusy(true)
          postJson('/spaces/sync-credentials-snapshot', { id: cur.id, mode: mode }).then(function (r) {
            setIsoBusy(false)
            if (!r.ok) return store.toast(r.error || roleText('凭据快照同步失败', 'Could not sync the credential snapshot.'), 'error')
            var d = r.data || {}
            store.toast(mode === 'overwrite'
              ? (roleText('已全量覆盖凭据快照：写入 ' + ((d.addedRefs || 0) + (d.overwrittenRefs || 0)) + ' 项 Key', 'Credential snapshot replaced. Keys written: ' + ((d.addedRefs || 0) + (d.overwrittenRefs || 0))))
              : (roleText('已增量合并凭据快照：补齐 ' + (d.addedRefs || 0) + ' 项 Key，更新 ' + (d.updatedRecords || 0) + ' 条记录，保留本空间私有 Key ' + (d.preservedLocalRefs || 0) + ' 项', 'Credential snapshot merged. Keys added: ' + (d.addedRefs || 0) + ' · Records updated: ' + (d.updatedRecords || 0) + ' · Private keys kept: ' + (d.preservedLocalRefs || 0))))
          })
        }

        function doDetailRefreshAssets() {
          if (!cur) return
          setIsoBusy(true)
          postJson('/spaces/refresh-isolated-assets', { id: cur.id }).then(function (r) {
            setIsoBusy(false)
            if (!r.ok) return store.toast(r.error || roleText('刷新副本失败', 'Could not refresh the local copies.'), 'error')
            var cnt = (r.data && r.data.refreshedPlugins && r.data.refreshedPlugins.length) || 0
            store.toast(roleText('已从主界面刷新 ' + cnt + ' 个物理插件副本、Skills 与轻量工具副本', 'Refreshed local copies of plugins (' + cnt + '), skills and lightweight tools from the main app.') + (r.data && r.data.needsReload ? roleText('（重载空间后生效）', ' Reload the workspace to apply the changes.') : ''))
          })
        }

        function doRename() {
          if (!cur) return
          void store.prompt({
            owner: 'hall',
            title: roleText('重命名工作空间', 'Rename workspace'),
            placeholder: roleText('输入新的工作空间名称', 'Enter a new workspace name'),
            defaultValue: cur.name,
            confirmText: roleText('保存名称', 'Save name'),
          }).then(function (next) {
            if (!next || !next.trim()) return
            void postJson('/spaces/update', { id: cur.id, patch: { name: next.trim() } }).then(function (r) {
              store.toast(r.ok ? roleText('重命名成功', 'Workspace renamed.') : r.error)
              void refreshMainData()
            })
          })
        }

        function doClone() {
          if (!cur) return
          void store.prompt({
            owner: 'hall',
            title: roleText('克隆工作空间', 'Clone workspace'),
            placeholder: roleText('输入新工作空间名称', 'Enter a name for the new workspace'),
            defaultValue: cur.name + roleText(' (副本)', ' (copy)'),
            confirmText: roleText('确认克隆', 'Clone'),
          }).then(function (nextName) {
            if (!nextName || !nextName.trim()) return
            void postJson('/spaces/clone', { sourceId: cur.id, overrides: { name: nextName.trim() } }).then(function (r) {
              store.toast(r.ok ? roleText('克隆成功', 'Workspace cloned.') : r.error)
              void refreshMainData()
            })
          })
        }

        function doRelocate() {
          if (!cur) return
          void pickDirectory(cur.primaryDir, roleText('重新定位主工作目录', 'Relocate primary folder')).then(function (picked) {
            var finish = function (nextDir) {
              if (!nextDir || !nextDir.trim()) return
              void postJson('/spaces/relocate', { id: cur.id, relocation: { primaryDir: nextDir.trim() } }).then(function (r) {
                store.toast(r.ok ? (r.data.needsReload ? t('needsReload') : roleText('目录已重新定位', 'Primary folder relocated.')) : r.error)
                void refreshMainData()
              })
            }
            if (picked) { finish(picked); return }
            void store.prompt({
              owner: 'hall',
              title: roleText('重新定位主工作目录', 'Relocate primary folder'),
              placeholder: roleText('输入新的主工作目录绝对路径', 'Enter the absolute path to the new primary folder'),
              defaultValue: cur.primaryDir,
              confirmText: roleText('确定', 'OK'),
            }).then(finish)
          })
        }

        function doSaveAsTemplate() {
          if (!cur) return
          void store.prompt({
            owner: 'hall',
            title: roleText('将工作空间「', 'Save workspace “') + cur.name + roleText('」存为模板', '” as a template'),
            description: roleText('将完整保存该空间的全部配置（插件、MCP/工具白名单、模型与子代理、Skills、轻量工具、上下文指令、环境变量、台账与独立 App 设置）。', 'This saves all workspace settings, including plugins, MCP and tool allowlists, models and subagents, skills, lightweight tools, context instructions, environment variables, the ledger and app settings.'),
            placeholder: roleText('输入模板名称', 'Enter a template name'),
            defaultValue: cur.name + roleText('模板', ' template'),
            confirmText: roleText('保存模板', 'Save template'),
          }).then(function (tplName) {
            if (!tplName || !tplName.trim()) return
            void postJson('/templates/save-from-space', { spaceId: cur.id, name: tplName.trim(), includeAppSettings: true }).then(function (r) {
              store.toast(r.ok ? (roleText('已将「', 'Saved “') + cur.name + roleText('」存为模板「', '” as template “') + tplName.trim() + roleText('」', '”.')) : (r.error || roleText('保存失败', 'Could not save the template.')), r.ok ? 'info' : 'error')
              void refreshMainData()
            })
          })
        }

        function doExportTemplate() {
          if (!cur) return
          void postJson('/spaces/export-template', { id: cur.id }).then(function (r) {
            if (!r.ok) { store.toast(r.error, 'error'); return }
            var json = JSON.stringify(r.data.template, null, 2)
            var fallbackShow = function () {
              void store.prompt({
                owner: 'hall',
                title: roleText('脱敏配置模板 JSON（请全选复制）', 'Sanitized template JSON (select all and copy)'),
                defaultValue: json,
                multiline: true,
                confirmText: roleText('关闭', 'Close'),
                allowEmpty: true,
              })
            }
            if (navigator.clipboard && navigator.clipboard.writeText) {
              navigator.clipboard.writeText(json).then(function () {
                store.toast(roleText('已复制分享模板，发送前请核对资源名称', 'Shareable template copied. Check the resource names before sending it.'))
              }).catch(fallbackShow)
            } else {
              fallbackShow()
            }
          })
        }

        function doDelete() {
          if (!cur) return
          if (!window.confirm(roleText('确定删除工作空间「', 'Delete workspace “') + cur.name + roleText('」？\n（项目代码与项目台账绝对保留不被删，仅将该空间的配置与会话移入回收区）', '”?\nOnly the workspace settings and sessions will move to the trash. Your project code and ledger will stay intact.'))) return
          void postJson('/spaces/delete', { id: cur.id }).then(function (r) {
            if (!r.ok) return store.toast(r.error, 'error')
            store.toast(roleText('已移入回收区', 'Workspace moved to the trash.'))
            store.set({ selectedDetailId: null })
            void refreshMainData()
          })
        }

        return h('div', { className: 'dshws-settings-grid' },
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
            h('button', { type: 'button', className: 'dshws-btn', style: { marginBottom: 8 }, onClick: props.onBack }, t('backHall')),
            activeList.map(function (sp) {
              return h('button', {
                key: sp.id,
                type: 'button',
                className: 'dshws-nav-item',
                'data-active': cur && cur.id === sp.id ? 'true' : 'false',
                onClick: function () { store.set({ selectedDetailId: sp.id }) },
              },
                h('span', { className: 'dshws-dot dshws-dot-' + ((sp.runtime && sp.runtime.state) || 'stopped') }),
                h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, sp.name)
              )
            }),
            archivedList.length > 0 && h('div', { style: { marginTop: 10 } },
              h('button', {
                type: 'button',
                className: 'dshws-nav-item',
                onClick: function () { setShowArch(!showArch) },
              }, (showArch ? '▾ ' : '▸ ') + t('archivedGroup') + ' (' + archivedList.length + ')'),
              showArch && archivedList.map(function (sp) {
                return h('button', {
                  key: sp.id,
                  type: 'button',
                  className: 'dshws-nav-item',
                  style: { paddingLeft: 20, opacity: 0.75 },
                  'data-active': cur && cur.id === sp.id ? 'true' : 'false',
                  onClick: function () { store.set({ selectedDetailId: sp.id }) },
                }, sp.name)
              })
            )
          ),

          !cur
            ? h('div', { className: 'dshws-panel' }, t('noSpaces'))
            : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14 } },
                h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 12 } },
                  h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 } },
                    h('div', null,
                      h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 4 } },
                        h('h2', { style: { margin: 0, fontSize: 18 } }, cur.name),
                        renderIsolationBadge(cur.isolationMode, false)
                      ),
                      h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, 'ID: ' + cur.id + roleText(' · 磁盘占用: ', ' · Disk usage: ') + formatBytes(cur.disk && cur.disk.bytes))
                    ),
                    h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
                      !cur.archived && h('button', { type: 'button', className: 'dshws-btn dshws-btn-primary', onClick: function () { void openSpaceTab(cur.id) } }, t('enter')),
                      !cur.archived && roleButton(roleText('设置同步与订阅','Settings sync & subscriptions'),()=>store.set({selectedDetailId:cur.id,hallSubView:'subscriptions'})),
                      !cur.archived && roleButton(roleText('独立运行与迁移','Portable workspaces'),()=>store.set({selectedDetailId:cur.id,hallSubView:'portable'})),
                      !cur.archived && (cur.runtime && (cur.runtime.state === 'running' || cur.runtime.state === 'keepalive')) && h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-danger',
                        onClick: function () { void requestCloseTab(cur.id, false, true) },
                      }, roleText('⏹ 关闭空间', '⏹ Close workspace')),
                      !cur.archived && h('button', {
                        type: 'button',
                        className: 'dshws-btn',
                        onClick: function () {
                          var nextKa = !cur.keepAlive
                          void postJson('/spaces/keepalive', { id: cur.id, keepAlive: nextKa }).then(function (r) {
                            store.toast(r.ok ? (nextKa ? roleText('已开启长期常驻（后台保活）', 'Keep alive enabled. The workspace will stay running in the background.') : roleText('已关闭长期常驻', 'Keep alive disabled.')) : (r.error || roleText('操作失败', 'Operation failed.')))
                            void refreshMainData()
                          })
                        },
                      }, cur.keepAlive ? roleText('● 长期常驻：已开启', '● Keep alive: on') : roleText('○ 开启长期常驻', '○ Enable keep alive')),
                      !cur.archived && h('button', { type: 'button', className: 'dshws-btn', onClick: function () { void openSpaceTab(cur.id, { safeMode: true }) } }, t('safeModeOpen')),
                      h('button', { type: 'button', className: 'dshws-btn', onClick: doRename }, t('rename')),
                      h('button', { type: 'button', className: 'dshws-btn', onClick: doClone }, t('clone')),
                      h('button', { type: 'button', className: 'dshws-btn', onClick: doSaveAsTemplate }, roleText('存为模板', 'Save as template')),
                      !cur.archived && h('button', { type: 'button', className: 'dshws-btn', onClick: function () { setApplyTplModal(true) } }, roleText('📋 套用模板覆盖设置', '📋 Replace settings from template')),
                      h('button', { type: 'button', className: 'dshws-btn', onClick: doExportTemplate }, t('exportTpl')),
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn',
                        onClick: function () {
                          void postJson('/spaces/rollback', { id: cur.id }).then(function (r) {
                            store.toast(r.ok ? roleText('已回滚到最近一份配置快照', 'Restored the latest settings snapshot.') : r.error)
                          })
                        },
                      }, t('rollback')),
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn',
                        onClick: function () {
                          void postJson('/spaces/archive', { id: cur.id, archived: !cur.archived }).then(function (r) {
                            if (!r.ok) return store.toast(r.error, 'error')
                            void refreshMainData()
                          })
                        },
                      }, cur.archived ? t('unarchive') : t('archive')),
                      h('button', { type: 'button', className: 'dshws-btn dshws-btn-danger', onClick: doDelete }, t('del'))
                    )
                  ),
                  cur.dirHealth && !cur.dirHealth.ok && h('div', { style: { padding: 10, borderRadius: 8, background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12.5 } },
                    h('span', null, roleText('检测到该空间绑定的目录已丢失或被移动，请重新定位目录。', 'The linked folder is missing or has moved. Select its new location.')),
                    h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', onClick: doRelocate }, t('relocate'))
                  )
                ),

                h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 12 } },
                  h(ExperienceEditor,{key:cur.id,record:cur}),
                  h(IsolationModeEditor, {
                    title: roleText('运行模式与隔离同步（支持随时双向无损互切）', 'Runtime mode and sync (switch modes at any time without losing data)'),
                    isolationMode: editIsoMode,
                    isolationOptions: editIsoOpts,
                    onChangeMode: setEditIsoMode,
                    onChangeOptions: setEditIsoOpts,
                  }),
                  cur.isolationMode === 'isolated' && cur.isolatedPorts && Object.keys(cur.isolatedPorts).length > 0 &&
                    h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)', display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } },
                      h('span', null, roleText('已分配防冲突独立端口：', 'Dedicated ports assigned to avoid conflicts:')),
                      Object.keys(cur.isolatedPorts).map(function (k) {
                        return h('span', { key: k, className: 'dshws-badge dshws-badge-isolated' }, k + ' → 127.0.0.1:' + cur.isolatedPorts[k])
                      })
                    ),
                  h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } },
                    h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                      disabled: isoBusy,
                      onClick: applyDetailIsolationChange,
                    }, isoBusy ? roleText('处理中...', 'Working…') : roleText('保存运行模式与高级选项', 'Save runtime mode and advanced settings')),
                    h(PluginConfigSyncButton, { disabled: isoBusy, onClick: () => setSyncPlugModal(true) }),
                    cur.isolationMode === 'isolated' && h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm',
                      disabled: isoBusy,
                      onClick: function () { doDetailSyncCreds('merge') },
                    }, roleText('🔑 增量同步凭据快照', '🔑 Merge credential snapshot')),
                    cur.isolationMode === 'isolated' && h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm',
                      disabled: isoBusy,
                      onClick: function () { doDetailSyncCreds('overwrite') },
                    }, roleText('全量覆盖主凭据快照', 'Overwrite with main app credentials')),
                    cur.isolationMode === 'isolated' && h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm',
                      disabled: isoBusy,
                      onClick: doDetailRefreshAssets,
                    }, roleText('↻ 从主界面刷新物理插件副本', '↻ Refresh local plugin copies from the main app'))
                  ),
                  syncPlugModal && h(PluginConfigSyncModal, {
                    key: 'sync-' + cur.id,
                    spaceId: cur.id,
                    spaceName: cur.name || cur.id,
                    onClose: function () { setSyncPlugModal(false) },
                    onDone: function () { void refreshMainData() },
                  })
                ),

                h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: 14 } },
                  h('div', { className: 'dshws-panel' },
                    h('div', { style: { fontWeight: 600, marginBottom: 8, fontSize: 13.5 } }, roleText('项目台账概览', 'Project ledger overview')),
                    cur.ledgerSummary && cur.ledgerSummary.initialized
                      ? h('div', { style: { fontSize: 12.5, lineHeight: 1.7, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                          h('div', null, roleText('协议：V', 'Protocol: V') + cur.ledgerSummary.protocolVersion + roleText(' · 模式：', ' · Mode: ') + cur.ledgerSummary.mode),
                          h('div', null, roleText('活跃台账：', 'Active ledger lines: ') + cur.ledgerSummary.activeLines + roleText(' 行 · 决策卡：', ' · Decision cards: ') + cur.ledgerSummary.decisionsCount + roleText(' · 目标：', ' · Goals: ') + cur.ledgerSummary.goalsCount),
                          h('pre', { style: { marginTop: 8, padding: 8, borderRadius: 6, background: 'var(--dsw-alias-bg-base,#111318)', fontSize: 11.5, maxHeight: 110, overflow: 'auto', whiteSpace: 'pre-wrap' } }, cur.ledgerSummary.preview || '')
                        )
                      : h('div', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, roleText('尚未初始化项目台账', 'Project ledger not initialized yet.'))
                  ),
                  h('div', { className: 'dshws-panel' },
                    h('div', { style: { fontWeight: 600, marginBottom: 8, fontSize: 13.5 } }, roleText('目录、插件与白名单', 'Folders, plugins and allowlists')),
                    h('div', { style: { fontSize: 12.5, lineHeight: 1.7, color: 'var(--dsw-alias-label-secondary,#9ca3af)', wordBreak: 'break-all' } },
                      h('div', null, roleText('主目录：', 'Primary folder: ') + cur.primaryDir),
                      h('div', null, roleText('附加目录：', 'Additional folders: ') + ((cur.extraDirs && cur.extraDirs.length) ? cur.extraDirs.join(roleText('；', '; ')) : roleText('无', 'None'))),
                      h('div', null, roleText('插件白名单：', 'Allowed plugins: ') + ((cur.plugins && cur.plugins.length) ? cur.plugins.join(', ') : roleText('仅核心', 'Core only'))),
                      h('div', null, roleText('L2 工具/MCP 组：', 'L2 tool and MCP groups: ') + ((cur.allowedGroups && cur.allowedGroups.length) ? cur.allowedGroups.join(', ') : roleText('无', 'None'))),
                      h('div', null, roleText('模型白名单：', 'Allowed models: ') + ((cur.models && cur.models.allowed && cur.models.allowed.length) ? cur.models.allowed.join(', ') : roleText('跟随主界面', 'Use main app settings')))
                    )
                  ),
                  h(ApplyTemplateModal, {
                    open: applyTplModal,
                    spaceId: cur.id,
                    spaceName: cur.name,
                    endpoint: '/spaces/apply-template',
                    templatesUrl: '/templates',
                    initialTemplates: (st.catalog && st.catalog.templates) || [],
                    isLive: Boolean(cur.runtime && (cur.runtime.state === 'running' || cur.runtime.state === 'keepalive')),
                    onClose: function () { setApplyTplModal(false) },
                    onApplied: function () { void refreshMainData() },
                  })
                )
              )
        )
      }

      // ── 组件 4.5：大厅「监测中心」（原审批中心 · 支持待处理事件、主界面救援与过往历史追溯） ──
      function EventsCenterView(props) {
        var st = useWsStore()
        var _busyId = React.useState('')
        var busyId = _busyId[0], setBusyId = _busyId[1]
        var _subTab = React.useState('pending') // 'pending' | 'rescue' | 'history'
        var subTab = _subTab[0], setSubTab = _subTab[1]
        var _rescue = React.useState(null)
        var rescue = _rescue[0], setRescue = _rescue[1]
        var _rescueLoading = React.useState(false)
        var rescueLoading = _rescueLoading[0], setRescueLoading = _rescueLoading[1]
        var _rescueBusy = React.useState('')
        var rescueBusy = _rescueBusy[0], setRescueBusy = _rescueBusy[1]
        var _openLogId = React.useState('')
        var openLogId = _openLogId[0], setOpenLogId = _openLogId[1]
        var _showFailDetail = React.useState(false)
        var showFailDetail = _showFailDetail[0], setShowFailDetail = _showFailDetail[1]
        var list = st.events || []
        var history = st.eventHistory || []
        var hasMainAlert = list.some(function (evt) { return evt && evt.category === 'main-runtime' }) || (rescue && ((rescue.profileHealth && !rescue.profileHealth.ok) || !!rescue.mainFailure))

        function loadRescue() {
          setRescueLoading(true)
          return requestJson('/main-rescue').then(function (r) {
            setRescueLoading(false)
            if (r.ok && r.data) setRescue(r.data)
            else store.toast(r.error || roleText('读取主界面状态失败', 'Failed to inspect main app status.'), 'error')
          })
        }

        React.useEffect(function () {
          if (subTab === 'rescue' && !rescue && !rescueLoading) void loadRescue()
        }, [subTab])

        function handleToggleMainPlugin(plug) {
          var nextEnabled = !plug.enabled
          var confirmMsg = nextEnabled
            ? roleText('确定在主界面重新启用插件「' + plug.name + '」？操作前会自动备份主端配置。', 'Re-enable "' + plug.name + '" in the main app? A backup will be created first.')
            : roleText('确定在主界面停用插件「' + plug.name + '」？（仅停用这一项，保留其他插件；操作前会自动备份主端配置）', 'Disable "' + plug.name + '" in the main app? Other plugins stay intact and a backup is created first.')
          if (!window.confirm(confirmMsg)) return
          setRescueBusy('plugin:' + plug.name)
          void postJson('/main-rescue/toggle-plugin', { pkgName: plug.name, enabled: nextEnabled }).then(function (r) {
            setRescueBusy('')
            store.toast(r.ok ? ((r.data && r.data.message) || roleText('已更新主界面插件状态', 'Main app plugin updated.')) : (r.error || roleText('操作失败', 'Action failed.')), r.ok ? 'info' : 'error')
            void loadRescue()
            void refreshMainData()
          })
        }

        function handleRestoreMainBackup(bk) {
          var confirmMsg = roleText('确定从备份「' + bk.name + '」恢复主界面配置文件（' + (bk.files || []).join('、') + '）？恢复前会先为当前现场另存一份保护备份。', 'Restore main app files (' + (bk.files || []).join(', ') + ') from backup "' + bk.name + '"? Current files will be backed up first.')
          if (!window.confirm(confirmMsg)) return
          setRescueBusy('backup:' + bk.id)
          void postJson('/main-rescue/restore-backup', { backupId: bk.id }).then(function (r) {
            setRescueBusy('')
            store.toast(r.ok ? ((r.data && r.data.message) || roleText('已恢复主界面备份', 'Main app backup restored.')) : (r.error || roleText('恢复失败', 'Restore failed.')), r.ok ? 'info' : 'error')
            void loadRescue()
            void refreshMainData()
          })
        }

        function handleStartMainFromRescue() {
          setRescueBusy('start-main')
          void postJson('/main-rescue/start-main', {}).then(function (r) {
            setRescueBusy('')
            store.toast(r.ok ? ((r.data && r.data.message) || roleText('已尝试启动主界面', 'Attempted to start main app.')) : (r.error || roleText('主界面启动失败，请查看下方崩溃日志', 'Main app failed to start. Check crash logs below.')), r.ok ? 'info' : 'error')
            void loadRescue()
            void refreshMainData()
          })
        }

        function handleAction(evt, act) {
          if (act.id === 'open-details' && evt.spaceId) {
            store.set({ selectedDetailId: evt.spaceId, hallSubView: 'details' })
            return
          }
          if (act.id === 'open-main-rescue') {
            setSubTab('rescue')
            void loadRescue()
            return
          }
          setBusyId(evt.id)
          void postJson('/events/resolve', {
            eventId: evt.id,
            actionId: act.id,
            actionLabel: act.label || act.id,
            eventMeta: {
              spaceId: evt.spaceId || null,
              spaceName: evt.spaceName || null,
              category: evt.category || 'general',
              severity: evt.severity || 'info',
              title: evt.title || evt.id,
            },
            spaceId: evt.spaceId || null,
            payload: evt.payload || {},
          }).then(function (r) {
            setBusyId('')
            store.toast(r.ok ? ((r.data && r.data.message) || roleText('已处理', 'Done.')) : (r.error || roleText('执行失败', 'Action failed.')), r.ok ? 'info' : 'error')
            void refreshMainData()
          })
        }

        function formatHistoryTime(iso) {
          if (!iso) return ''
          try {
            var d = new Date(iso)
            return d.toLocaleString(roleText('zh-CN', 'en-US'), { hour12: false })
          } catch (_e) {
            return String(iso)
          }
        }

        function renderRescuePanel() {
          if (rescueLoading && !rescue) {
            return h('div', { className: 'dshws-panel', style: { textAlign: 'center', padding: 32, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
              roleText('正在扫描主界面状态、崩溃日志与配置备份…', 'Scanning main app status, crash logs and backups…'))
          }
          var r = rescue || { mainStatus: {}, mainFailure: null, profileHealth: { ok: true, issues: [] }, plugins: [], logs: [], backups: [], canStartMain: false }
          var health = r.profileHealth || { ok: true, issues: [] }
          var thirdParty = (r.plugins || []).filter(function (p) { return !p.official })
          var officialCount = (r.plugins || []).filter(function (p) { return p.official }).length
          return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14 } },
            // 1. 主界面状态与一键启动
            h('div', { className: 'dshws-next-section dshws-next-stack' },
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' } },
                h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                  h('strong', { style: { fontSize: 14 } }, roleText('主界面状态与档案健康', 'Main App Status & Profile Health')),
                  h('span', { className: 'dshws-badge ' + (r.mainStatus && r.mainStatus.state === 'running' ? 'dshws-tag-main' : (r.mainFailure ? 'dshws-badge-danger' : '')) },
                    roleText('运行状态：', 'State: ') + ((r.mainStatus && r.mainStatus.state) || 'unknown')),
                  h('span', { className: 'dshws-badge ' + (health.ok ? 'dshws-tag-official' : 'dshws-badge-danger') },
                    health.ok ? roleText('主端档案完好', 'Profile OK') : roleText('主端档案异常', 'Profile Damaged'))
                ),
                h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
                  r.canStartMain && h('button', {
                    type: 'button',
                    className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                    disabled: rescueBusy === 'start-main',
                    onClick: handleStartMainFromRescue,
                  }, rescueBusy === 'start-main' ? roleText('启动中…', 'Starting…') : roleText('尝试启动主界面', 'Try starting main app')),
                  h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', disabled: rescueLoading, onClick: function () { void loadRescue() } }, t('refresh'))
                )
              ),
              h('div', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)', lineHeight: 1.6 } },
                roleText('本面板直接读取本机档案与日志，不依赖 AI 模型。主界面故障期间各工作空间可继续使用；所有修改前都会自动拍保护快照。', 'This panel works directly on local files and logs without requiring any AI model. Workspaces remain usable while the main app is down; every change creates a backup first.')),
              !health.ok && h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6, padding: 10, borderRadius: 8, border: '1px solid rgba(239,68,68,0.45)', background: 'rgba(239,68,68,0.08)' } },
                (health.issues || []).map(function (iss, idx) {
                  return h('div', { key: idx, style: { fontSize: 12.5, color: '#fca5a5' } }, '• [' + iss.file + '] ' + iss.message)
                })
              ),
              r.mainFailure && h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6, padding: 10, borderRadius: 8, border: '1px solid rgba(239,68,68,0.45)', background: 'rgba(239,68,68,0.08)' } },
                h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' } },
                  h('strong', { style: { fontSize: 13, color: '#fca5a5' } }, roleText('最近主界面报错 [', 'Last main app error [') + (r.mainFailure.code || 'MAIN_START') + ']'),
                  h('span', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, formatHistoryTime(r.mainFailure.at))
                ),
                h('div', { style: { fontSize: 12.5, wordBreak: 'break-word' } }, r.mainFailure.summary || ''),
                r.mainFailure.detail && r.mainFailure.detail !== r.mainFailure.summary && h('div', null,
                  h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { setShowFailDetail(!showFailDetail) } },
                    showFailDetail ? roleText('收起诊断详情', 'Hide detail') : roleText('展开诊断详情', 'Show detail')),
                  showFailDetail && h('pre', { style: { marginTop: 8, padding: 10, borderRadius: 6, background: 'rgba(0,0,0,0.35)', fontSize: 11.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 280, overflow: 'auto' } }, r.mainFailure.detail)
                )
              )
            ),
            // 2. 第三方插件逐项停用/启用
            h('div', { className: 'dshws-next-section dshws-next-stack' },
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' } },
                h('strong', { style: { fontSize: 14 } }, roleText('主界面第三方插件（逐项停用 / 启用）', 'Main App Third-Party Plugins')),
                h('span', { className: 'dshws-badge' }, roleText('第三方 ' + thirdParty.length + ' 项 · 官方核心 ' + officialCount + ' 项受保护', thirdParty.length + ' third-party · ' + officialCount + ' official protected'))
              ),
              thirdParty.length === 0
                ? h('div', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, roleText('未发现第三方插件或主界面 package.json 尚未恢复。', 'No third-party plugins found or package.json is unreadable.'))
                : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                    thirdParty.map(function (plug) {
                      var busyKey = 'plugin:' + plug.name
                      return h('div', { key: plug.name, className: 'dshws-next-row', style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' } },
                        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', minWidth: 0 } },
                          h('span', { className: 'dshws-badge ' + (plug.enabled ? 'dshws-tag-main' : 'dshws-badge-warn') },
                            plug.enabled ? roleText('已启用', 'Enabled') : roleText('已停用', 'Disabled')),
                          h('strong', { style: { fontSize: 13 } }, plug.name),
                          plug.spec && h('span', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-tertiary,#6b7280)', wordBreak: 'break-all' } }, plug.spec)
                        ),
                        h('button', {
                          type: 'button',
                          className: 'dshws-btn dshws-btn-sm ' + (plug.enabled ? 'dshws-btn-danger' : 'dshws-btn-primary'),
                          disabled: rescueBusy === busyKey,
                          onClick: function () { handleToggleMainPlugin(plug) },
                        }, plug.enabled ? roleText('停用此插件', 'Disable') : roleText('重新启用', 'Enable'))
                      )
                    })
                  )
            ),
            // 3. 配置与锁文件备份回滚
            h('div', { className: 'dshws-next-section dshws-next-stack' },
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' } },
                h('strong', { style: { fontSize: 14 } }, roleText('主界面配置与锁文件备份回滚', 'Main Profile & Lockfile Backups')),
                h('span', { className: 'dshws-badge' }, (r.backups || []).length + roleText(' 份可用', ' available'))
              ),
              (!r.backups || r.backups.length === 0)
                ? h('div', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, roleText('暂未发现可恢复的自动备份。', 'No restorable backups found yet.'))
                : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                    r.backups.map(function (bk) {
                      var busyKey = 'backup:' + bk.id
                      return h('div', { key: bk.id, className: 'dshws-next-row', style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' } },
                        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 } },
                          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                            h('strong', { style: { fontSize: 13 } }, bk.name),
                            h('span', { className: 'dshws-badge' }, (bk.files || []).join(' + '))
                          ),
                          h('div', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } },
                            (bk.reason || '') + (bk.at ? ' · ' + formatHistoryTime(bk.at) : ''))
                        ),
                        h('button', {
                          type: 'button',
                          className: 'dshws-btn dshws-btn-sm',
                          disabled: rescueBusy === busyKey,
                          onClick: function () { handleRestoreMainBackup(bk) },
                        }, roleText('恢复此备份', 'Restore'))
                      )
                    })
                  )
            ),
            // 4. 崩溃报告与插件操作日志
            h('div', { className: 'dshws-next-section dshws-next-stack' },
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' } },
                h('strong', { style: { fontSize: 14 } }, roleText('崩溃日志与插件操作记录（已脱敏）', 'Crash & Plugin Operation Logs (Redacted)')),
                h('span', { className: 'dshws-badge' }, (r.logs || []).length + roleText(' 份', ''))
              ),
              (!r.logs || r.logs.length === 0)
                ? h('div', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, roleText('未发现近期桌面崩溃报告或插件操作日志。', 'No recent desktop crash or plugin operation logs found.'))
                : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                    r.logs.map(function (lg) {
                      var expanded = openLogId === lg.id
                      return h('div', { key: lg.id, className: 'dshws-next-row', style: { display: 'flex', flexDirection: 'column', gap: 6 } },
                        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' } },
                          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                            h('span', { className: 'dshws-badge ' + (lg.source === 'plugin-manager' ? 'dshws-badge-warn' : 'dshws-tag-official') },
                              lg.source === 'plugin-manager' ? 'pnpm' : roleText('桌面日志', 'Desktop')),
                            h('strong', { style: { fontSize: 12.5 } }, lg.name),
                            h('span', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, formatHistoryTime(lg.at))
                          ),
                          h('button', {
                            type: 'button',
                            className: 'dshws-btn dshws-btn-sm',
                            onClick: function () { setOpenLogId(expanded ? '' : lg.id) },
                          }, expanded ? roleText('收起', 'Hide') : roleText('查看日志', 'View log'))
                        ),
                        expanded && h('pre', { style: { margin: 0, padding: 10, borderRadius: 6, background: 'rgba(0,0,0,0.35)', fontSize: 11.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 320, overflow: 'auto' } }, lg.content || roleText('（日志为空）', '(Empty log)'))
                      )
                    })
                  )
            )
          )
        }

        return h('div', { className: 'dshws-hall dshws-next dshws-approval' },
          h('div', { className:'dshws-next-head' },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
              h('button', { type: 'button', className: 'dshws-btn', onClick: props.onBack }, t('backHall')),
              h('h2', { style: { margin: 0, fontSize: 18 } }, roleText('监测中心', 'Monitoring Center')),
              h('span', { className: 'dshws-badge ' + (hasMainAlert ? 'dshws-badge-danger' : (list.length > 0 ? 'dshws-badge-warn' : '')) }, list.length + roleText(' 条待处理', ' pending')),
              h('span', { className: 'dshws-badge' }, roleText('历史 ' + history.length + ' 条', 'History: ' + history.length))
            ),
            h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
              subTab === 'pending' && h('button', {
                type: 'button',
                className: 'dshws-btn dshws-btn-sm',
                onClick: function () {
                  void postJson('/events/reset-dismissed', {}).then(function (r) {
                    if (!r.ok) return store.toast(r.error,'error')
                    store.toast(roleText('已重置忽略记录并重新扫描', 'Dismissals reset and items rescanned.'))
                    void refreshMainData()
                  })
                },
              }, roleText('重新扫描全部忽略项', 'Rescan dismissed items')),
              subTab === 'history' && history.length > 0 && h('button', {
                type: 'button',
                className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
                onClick: function () {
                  if (!window.confirm(roleText('清空全部监测历史？此操作无法撤销。', 'Clear all monitoring history? This cannot be undone.'))) return
                  void postJson('/events/history/clear', {}).then(function (r) {
                    if (!r.ok) return store.toast(r.error,'error')
                    store.toast(roleText('已清空过往监测历史记录', 'Monitoring history cleared.'))
                    void refreshMainData()
                  })
                },
              }, roleText('清空历史记录', 'Clear history')),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { void refreshMainData(); if (subTab === 'rescue') void loadRescue() } }, t('refresh'))
            )
          ),
          h('div', { style: { display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap' } },
            h('button', {
              type: 'button',
              className: 'dshws-btn dshws-btn-sm ' + (subTab === 'pending' ? 'dshws-btn-primary' : ''),
              onClick: function () { setSubTab('pending') },
            }, roleText('待处理事件 (', 'Pending events (') + list.length + ')'),
            h('button', {
              type: 'button',
              className: 'dshws-btn dshws-btn-sm ' + (subTab === 'rescue' ? 'dshws-btn-primary' : (hasMainAlert ? 'dshws-btn-danger' : '')),
              onClick: function () { setSubTab('rescue') },
            }, roleText('主界面救援', 'Main App Rescue') + (hasMainAlert ? roleText(' · 异常', ' · Alert') : '')),
            h('button', {
              type: 'button',
              className: 'dshws-btn dshws-btn-sm ' + (subTab === 'history' ? 'dshws-btn-primary' : ''),
              onClick: function () { setSubTab('history') },
            }, roleText('过往历史记录 (', 'History (') + history.length + ')')
          ),
          subTab === 'rescue'
            ? renderRescuePanel()
            : subTab === 'pending'
            ? (list.length === 0
              ? h('div', { className: 'dshws-panel', style: { textAlign: 'center', padding: 40, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                  h('div', { style: { fontSize: 14, fontWeight: 600, color: 'var(--dsw-alias-label-primary,#f3f4f6)', marginBottom: 6 } }, roleText('当前无待处理的监测与变更事件', 'No pending monitoring or change events')),
                  h('div', { style: { fontSize: 12.5 } }, roleText('主界面启动报错、插件增删、共享 MCP 断开、独占扩展安装、定时任务常驻提醒或目录变动将自动汇总于此；若主界面异常，也可随时切到「主界面救援」排查。', 'Main app startup errors, plugin changes, shared MCP disconnections, workspace-only extensions, keep-alive reminders and folder issues appear here. Use Main App Rescue anytime to inspect logs or restore backups.')))
              : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
                  list.map(function (evt) {
                    var sevClass = evt.severity === 'danger' ? 'dshws-badge-danger' : (evt.severity === 'warning' ? 'dshws-badge-warn' : 'dshws-tag-official')
                    var sevLabel = evt.severity === 'danger' ? roleText('需立即处理', 'Immediate action required') : (evt.severity === 'warning' ? roleText('变更需确认', 'Review required') : roleText('状态知会', 'Status update'))
                    return h('div', { key: evt.id, className: 'dshws-next-section dshws-next-stack' },
                      h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' } },
                        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                          h('span', { className: 'dshws-badge ' + sevClass }, sevLabel),
                          evt.spaceName && h('span', { className: 'dshws-badge' }, feedback(evt.spaceName)),
                          h('strong', { style: { fontSize: 13.5 } }, feedback(evt.title))
                        )
                      ),
                      h('div', { style: { fontSize: 12.5, lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, feedback(evt.detail)),
                      h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' } },
                        (evt.actions || []).map(function (act) {
                          var cls = act.style === 'primary' ? 'dshws-btn dshws-btn-sm dshws-btn-primary'
                            : (act.style === 'danger' ? 'dshws-btn dshws-btn-sm dshws-btn-danger' : 'dshws-btn dshws-btn-sm')
                          return h('button', {
                            key: act.id,
                            type: 'button',
                            className: cls,
                            disabled: busyId === evt.id,
                            onClick: function () { handleAction(evt, act) },
                          }, feedback(act.label))
                        })
                      )
                    )
                  })
                ))
            : (history.length === 0
              ? h('div', { className: 'dshws-panel', style: { textAlign: 'center', padding: 40, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                  h('div', { style: { fontSize: 14, fontWeight: 600, color: 'var(--dsw-alias-label-primary,#f3f4f6)', marginBottom: 6 } }, roleText('暂无过往监测历史记录', 'No monitoring history yet')),
                  h('div', { style: { fontSize: 12.5 } }, roleText('此后你在监测中心执行的每一条确认、移除、直连转换、常驻开启、主端重试或回滚操作都会按时间倒序永久记录在此。', 'Confirmations, removals, switches to direct connections, keep-alive activations, main retries and rollbacks are saved here, newest first.')))
              : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
                  history.map(function (item) {
                    return h('div', { key: item.id, className: 'dshws-next-row' },
                      h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' } },
                        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                          h('span', { className: 'dshws-badge dshws-tag-main' }, feedback(item.actionLabel) || item.actionId),
                          item.spaceName && h('span', { className: 'dshws-badge' }, feedback(item.spaceName)),
                          h('strong', { style: { fontSize: 13.5 } }, feedback(item.title))
                        ),
                        h('span', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-tertiary,#6b7280)', fontVariantNumeric: 'tabular-nums' } }, formatHistoryTime(item.at))
                      ),
                      item.message && h('div', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)', lineHeight: 1.55 } }, roleText('执行结果：', 'Result: ') + feedback(item.message))
                    )
                  })
                ))
        )
      }

      // ── 组件 4.7：大厅第 7 卡「跨空间团队看板」（活跃委托角色 + 跨空间任务板 + 全局与单空间策略设置，Q11/Q12） ──
      function TeamBoardView(props) {
        var st = useWsStore()
        var _tab = React.useState('board') // 'board' | 'global' | 'per-space'
        var tab = _tab[0], setTab = _tab[1]
        var _loading = React.useState(false)
        var loading = _loading[0], setLoading = _loading[1]
        var _board = React.useState({ aliases: [], tasks: [], settings: { global: {}, perSpace: {} }, effectiveBySpace: {} })
        var board = _board[0], setBoard = _board[1]
        var _newSubj = React.useState('')
        var newSubj = _newSubj[0], setNewSubj = _newSubj[1]
        var _newDesc = React.useState('')
        var newDesc = _newDesc[0], setNewDesc = _newDesc[1]
        var _newSpaceId = React.useState('')
        var newSpaceId = _newSpaceId[0], setNewSpaceId = _newSpaceId[1]
        var _newAlias = React.useState('')
        var newAlias = _newAlias[0], setNewAlias = _newAlias[1]
        var _globalDraft = React.useState(null)
        var globalDraft = _globalDraft[0], setGlobalDraft = _globalDraft[1]
        var _selSpaceId = React.useState('')
        var selSpaceId = _selSpaceId[0], setSelSpaceId = _selSpaceId[1]
        var _spaceDraft = React.useState({ mode: 'inherit' })
        var spaceDraft = _spaceDraft[0], setSpaceDraft = _spaceDraft[1]
        var _busy = React.useState(false)
        var busy = _busy[0], setBusy = _busy[1]

        var activeSpaces = (st.spaces || []).filter(function (s) { return s && !s.archived })

        function loadBoard() {
          setLoading(true)
          return requestJson('/team-board').then(function (r) {
            setLoading(false)
            if (r.ok && r.data) {
              setBoard(r.data)
              var g = (r.data.settings && r.data.settings.global) || {}
              setGlobalDraft(Object.assign({
                injectRoutingCard: true,
                sessionReusePolicy: 'tri-mode',
                workspaceRoutingPolicy: 'five-tier',
                sandboxBoundaryPolicy: 'auto-inside-decide-outside',
                newSessionModelPolicy: 'whitelist-session-only',
                inputRequiredPolicy: 'tiered',
                autoStartSleepingOnWrite: true,
                defaultWaitSeconds: 180,
              }, g))
              var pickId = selSpaceId || (activeSpaces[0] && activeSpaces[0].id) || ''
              if (pickId) {
                setSelSpaceId(pickId)
                var ov = (r.data.settings && r.data.settings.perSpace && r.data.settings.perSpace[pickId]) || { mode: 'inherit' }
                setSpaceDraft(Object.assign({ mode: 'inherit' }, ov))
              }
            }
          })
        }

        React.useEffect(function () {
          void loadBoard()
        }, [])

        function onSelectSpaceForPolicy(sid) {
          setSelSpaceId(sid)
          var ov = (board.settings && board.settings.perSpace && board.settings.perSpace[sid]) || { mode: 'inherit' }
          setSpaceDraft(Object.assign({ mode: 'inherit' }, ov))
        }

        function createBoardTask() {
          if (!newSubj.trim()) return store.toast(roleText('请输入任务标题', 'Enter a task title.'), 'error')
          setBusy(true)
          postJson('/team-board/tasks/create', {
            subject: newSubj.trim(),
            description: newDesc.trim(),
            ownerSpaceId: newSpaceId || null,
            ownerAlias: newAlias.trim() || null,
          }).then(function (r) {
            setBusy(false)
            if (!r.ok) return store.toast(r.error || roleText('创建任务失败', 'Could not create the task.'), 'error')
            setNewSubj(''); setNewDesc(''); setNewAlias('')
            store.toast(roleText('已添加到跨空间共享任务板', 'Task added to the shared board.'))
            void loadBoard()
          })
        }

        function setTaskStatus(taskId, status) {
          postJson('/team-board/tasks/update', { id: taskId, patch: { status: status } }).then(function (r) {
            if (!r.ok) return store.toast(r.error || roleText('更新失败', 'Could not update the task.'), 'error')
            void loadBoard()
          })
        }

        function archiveDoneTasks() {
          postJson('/team-board/tasks/archive-completed', {}).then(function (r) {
            if (!r.ok) return store.toast(r.error || roleText('归档失败', 'Could not archive completed tasks.'), 'error')
            store.toast(roleText('已归档 ' + ((r.data && r.data.archivedCount) || 0) + ' 条已完成任务', 'Completed tasks archived: ' + ((r.data && r.data.archivedCount) || 0)))
            void loadBoard()
          })
        }

        function saveGlobalPolicy() {
          if (!globalDraft) return
          setBusy(true)
          postJson('/team-board/settings/global', { settings: globalDraft }).then(function (r) {
            setBusy(false)
            if (!r.ok) return store.toast(r.error || roleText('保存失败', 'Could not save the global policy.'), 'error')
            store.toast(roleText('已保存跨空间团队全局策略（所有「跟随全局」的空间立即可用）', 'Global team policy saved. All workspaces that inherit it now use the new settings.'))
            void loadBoard()
          })
        }

        function savePerSpacePolicy() {
          if (!selSpaceId) return
          setBusy(true)
          postJson('/team-board/settings/space', { spaceId: selSpaceId, override: spaceDraft }).then(function (r) {
            setBusy(false)
            if (!r.ok) return store.toast(r.error || roleText('保存失败', 'Could not save the workspace policy.'), 'error')
            store.toast(spaceDraft.mode === 'custom' ? roleText('已保存该空间的自定义团队策略', 'Custom team policy saved for this workspace.') : roleText('已切换该空间为跟随全局策略', 'This workspace now uses the global policy.'))
            void loadBoard()
          })
        }

        var aliases = Array.isArray(board.aliases) ? board.aliases : []
        var tasks = Array.isArray(board.tasks) ? board.tasks : []

        return h('div', { className: 'dshws-hall' },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16, flexWrap: 'wrap', gap: 10 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
              h('button', { type: 'button', className: 'dshws-btn', onClick: props.onBack }, t('backHall')),
              h('h2', { style: { margin: 0, fontSize: 18 } }, roleText('跨空间团队看板', 'Cross-workspace team board')),
              h('span', { className: 'dshws-badge' }, roleText('活跃角色 ', 'Active roles: ') + aliases.length),
              h('span', { className: 'dshws-badge' }, roleText('活跃任务 ', 'Active tasks: ') + tasks.length)
            ),
            h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm ' + (tab === 'board' ? 'dshws-btn-primary' : ''), onClick: function () { setTab('board') } }, roleText('角色与任务板', 'Roles and tasks')),
              roleButton(roleText('分工与评审','Team review'),()=>store.set({hallSubView:'teams'})),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm ' + (tab === 'global' ? 'dshws-btn-primary' : ''), onClick: function () { setTab('global') } }, roleText('全局团队策略', 'Global team policy')),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm ' + (tab === 'per-space' ? 'dshws-btn-primary' : ''), onClick: function () { setTab('per-space') } }, roleText('按空间策略覆写', 'Workspace overrides')),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', disabled: loading, onClick: loadBoard }, loading ? roleText('刷新中...', 'Refreshing…') : roleText('↻ 刷新', '↻ Refresh'))
            )
          ),

          tab === 'board' && h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14 } },
            st.teamTemplate && h('div',{className:'dshws-next dshws-next-stack'},
              h('div',{className:'dshws-next-head'},h('h2',null,st.teamTemplate.name),
                roleButton(roleText('按模板分工','Plan with template'),()=>goHall('teams'),false,true),
                roleButton(roleText('移除模板','Detach template'),()=>{setNewDesc('');store.set({teamTemplate:null})})),
              roleNote(roleText('进入分工与评审后点击「载入团队模板」，核对草案后再派发。','Select Load team template in Team review and verify the draft before sending.')),
              st.teamTemplate.members.map(m=>h('div',{className:'dshws-next-row',key:m.id},
                [m.id,st.spaces.find(s=>s.id===m.spaceId)?.name || m.spaceId,m.duty].filter(Boolean).join(' · '),
                roleButton(roleText('填入任务草稿','Fill task draft'),()=>{
                  setNewSpaceId(m.spaceId);setNewAlias('');setNewSubj((st.teamTemplate.name+' · '+(m.duty || m.id)).slice(0,120))
                  setNewDesc([m.duty,st.teamTemplate.handoff,st.teamTemplate.summary].filter(Boolean).join('\n'))
                })))),
            h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 10 } },
              h('strong', { style: { fontSize: 14 } }, roleText('活跃委托角色别名句柄（像智能体团队一样按角色名跨空间协作）', 'Active role aliases for cross-workspace delegation')),
              aliases.length === 0
                ? h('div', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, roleText('暂无已绑定的角色别名。当主对话使用 workspaces_delegate(..., alias: "后端排查员") 派发任务后，将自动持久化显示在这里。', 'No role aliases yet. When the main session delegates a task using workspaces_delegate(..., alias: "Backend reviewer"), the alias is saved and shown here.'))
                : h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(280px,1fr))', gap: 10 } },
                    aliases.map(function (a) {
                      var dotCls = a.spaceRuntimeState === 'running' ? 'dshws-dot-running' : (a.spaceRuntimeState === 'keepalive' ? 'dshws-dot-keepalive' : 'dshws-dot-stopped')
                      return h('div', {
                        key: a.alias,
                        style: { padding: '10px 12px', borderRadius: 9, background: 'var(--dsw-alias-bg-base,#101217)', border: '1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.16))', display: 'flex', flexDirection: 'column', gap: 6 },
                      },
                        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 } },
                          h('strong', { style: { fontSize: 13.5 } }, '@' + a.alias),
                          h('span', { className: 'dshws-badge' }, h('span', { className: 'dshws-dot ' + dotCls }), a.spaceName)
                        ),
                        h('div', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                          roleText('会话: ', 'Session: ') + a.sessionId + (a.model ? (roleText(' · 模型: ', ' · Model: ') + a.model) : '') + roleText(' · 状态: ', ' · Status: ') + (a.status || 'idle')),
                        a.lastReplySnippet && h('div', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-tertiary,#6b7280)', maxHeight: 42, overflow: 'hidden' } }, a.lastReplySnippet),
                        h('div', { style: { display: 'flex', gap: 6, justifyContent: 'flex-end', marginTop: 2 } },
                          h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', onClick: function () { void openSpaceTab(a.spaceId) } }, roleText('↗ 打开空间', '↗ Open workspace')),
                          h('button', {
                            type: 'button',
                            className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
                            onClick: function () {
                              postJson('/team-board/aliases/remove', { alias: a.alias }).then(function () { void loadBoard() })
                            },
                          }, roleText('移除', 'Remove'))
                        )
                      )
                    })
                  )
            ),

            h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 12 } },
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 } },
                h('strong', { style: { fontSize: 14 } }, roleText('共享跨空间任务板（持久化 team-board.json）', 'Shared task board (saved in team-board.json)')),
                h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: archiveDoneTasks }, roleText('归档已完成任务', 'Archive completed tasks'))
              ),
              h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
                h('input', { className: 'dshws-input', style: { flex: '2 1 180px' }, placeholder: roleText('新任务标题（如：核查后端接口并发锁）', 'Task title (e.g. Check API concurrency locks)'), value: newSubj, onChange: function (e) { setNewSubj(e.target.value) } }),
                h('select', { className: 'dshws-select', style: { flex: '1 1 140px' }, value: newSpaceId, onChange: function (e) { setNewSpaceId(e.target.value) } },
                  h('option', { value: '' }, roleText('未指定归属空间', 'No workspace assigned')),
                  activeSpaces.map(function (s) { return h('option', { key: s.id, value: s.id }, s.name) })
                ),
                h('input', { className: 'dshws-input', style: { flex: '1 1 120px' }, placeholder: roleText('角色别名（可选）', 'Role alias (optional)'), value: newAlias, onChange: function (e) { setNewAlias(e.target.value) } }),
                h('button', { type: 'button', className: 'dshws-btn dshws-btn-primary', disabled: busy, onClick: createBoardTask }, roleText('＋ 添加任务', '＋ Add task'))
              ),
              st.teamTemplate && h('label',{className:'dshws-role-field'},roleText('任务说明（提交前核对交接内容）','Task details (review before submitting)'),
                h('textarea',{className:'dshws-textarea',rows:3,value:newDesc,onChange:e=>setNewDesc(e.target.value)})),
              tasks.length === 0
                ? h('div', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, roleText('当前没有活跃跨空间任务。主对话调用 workspaces_team_tasks 或在上方添加即可协作追踪。', 'No active cross-workspace tasks. Add one above or call workspaces_team_tasks from the main session to track work together.'))
                : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                    tasks.map(function (tk) {
                      var stBadge = tk.status === 'completed' ? 'dshws-tag-main' : (tk.status === 'in_progress' ? 'dshws-tag-official' : (tk.status === 'blocked' ? 'dshws-badge-danger' : ''))
                      var stLabel = tk.status === 'completed' ? roleText('已完成', 'Completed') : (tk.status === 'in_progress' ? roleText('进行中', 'In progress') : (tk.status === 'blocked' ? roleText('阻塞中', 'Blocked') : roleText('待办', 'To do')))
                      return h('div', {
                        key: tk.id,
                        style: { padding: '10px 12px', borderRadius: 8, background: 'var(--dsw-alias-bg-base,#101217)', border: '1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.16))', display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center' },
                      },
                        h('div', { style: { flex: 1, minWidth: 220 } },
                          h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 3 } },
                            h('span', { className: 'dshws-badge ' + stBadge }, stLabel),
                            tk.ready && h('span', { className: 'dshws-badge', style: { borderColor: 'rgba(34,197,94,0.45)', color: '#22c55e' } }, roleText('就绪', 'Ready')),
                            h('strong', { style: { fontSize: 13 } }, tk.subject),
                            tk.ownerSpaceName && h('span', { className: 'dshws-badge' }, tk.ownerSpaceName),
                            tk.ownerAlias && h('span', { className: 'dshws-badge dshws-badge-isolated' }, '@' + tk.ownerAlias)
                          ),
                          (tk.description || tk.resultSummary) && h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, tk.resultSummary || tk.description)
                        ),
                        h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                          tk.ownerSpaceId && h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { void openSpaceTab(tk.ownerSpaceId) } }, roleText('↗ 空间', '↗ Workspace')),
                          tk.status !== 'in_progress' && tk.status !== 'completed' && h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { setTaskStatus(tk.id, 'in_progress') } }, roleText('开始', 'Start')),
                          tk.status !== 'completed' && h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', onClick: function () { setTaskStatus(tk.id, 'completed') } }, roleText('✓ 完成', '✓ Complete'))
                        )
                      )
                    })
                  )
            )
          ),

          tab === 'global' && globalDraft && h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 820 } },
            h('div', null,
              h('strong', { style: { fontSize: 14.5 } }, roleText('全局跨空间团队编排策略（所有「跟随全局」的工作空间共享此默认配置）', 'Global team policy for all workspaces that inherit it')),
              h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)', marginTop: 4 } },
                roleText('此设置集中管理在团队看板中，不侵入创建工作空间流程；各项默认值已严格按团队编排对齐规范预设。', 'Manage these settings on the team board, not during workspace creation. The defaults follow the team coordination rules.'))
            ),
            h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13 } },
              h('input', { type: 'checkbox', checked: globalDraft.injectRoutingCard !== false, onChange: function (e) { setGlobalDraft(Object.assign({}, globalDraft, { injectRoutingCard: e.target.checked })) } }),
              h('span', null, h('strong', null, roleText('主界面常驻注入「跨空间团队路由速查卡」', 'Always include the cross-workspace routing guide in the main app')), roleText('（约 250 tok，固化 5 级路由与选模铁律）', ' (about 250 tokens covering five-tier routing and model selection)'))
            ),
            h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(280px,1fr))', gap: 12 } },
              h('div', null,
                h('label', { style: { display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 } }, roleText('对话复用策略（旧对话 / 分叉 / 新开）', 'Session reuse (resume, fork or start new)')),
                h('select', { className: 'dshws-select', value: globalDraft.sessionReusePolicy, onChange: function (e) { setGlobalDraft(Object.assign({}, globalDraft, { sessionReusePolicy: e.target.value })) } },
                  h('option', { value: 'tri-mode' }, roleText('三分法标准（推荐默认：同主题复用 / 分支 fork / 新任务或换模新开）', 'Standard (default): resume the same topic, fork a branch, start fresh for a new task or model')),
                  h('option', { value: 'conservative' }, roleText('保守复用（默认优先新开，明确续聊才复用）', 'Conservative: start fresh unless asked to resume')),
                  h('option', { value: 'aggressive' }, roleText('激进复用（同区有未归档对话优先续聊）', 'Aggressive: resume an unarchived session in the same folder if available'))
                )
              ),
              h('div', null,
                h('label', { style: { display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 } }, roleText('空间与工作区路由策略', 'Workspace and folder routing')),
                h('select', { className: 'dshws-select', value: globalDraft.workspaceRoutingPolicy, onChange: function (e) { setGlobalDraft(Object.assign({}, globalDraft, { workspaceRoutingPolicy: e.target.value })) } },
                  h('option', { value: 'five-tier' }, roleText('五级阶梯决策（推荐默认：目录归属 → 隔离边界 → 最小变动）', 'Five tiers (default): folder ownership → isolation boundaries → fewest changes')),
                  h('option', { value: 'prefer-extend' }, roleText('优先复用已有空间并扩展 extraDirs', 'Reuse a workspace and extend extraDirs when possible')),
                  h('option', { value: 'one-project-one-space' }, roleText('严格一项目一空间', 'One workspace per project'))
                )
              ),
              h('div', null,
                h('label', { style: { display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 } }, roleText('空间内沙箱边界联动策略', 'Workspace sandbox boundaries')),
                h('select', { className: 'dshws-select', value: globalDraft.sandboxBoundaryPolicy, onChange: function (e) { setGlobalDraft(Object.assign({}, globalDraft, { sandboxBoundaryPolicy: e.target.value })) } },
                  h('option', { value: 'auto-inside-decide-outside' }, roleText('沙箱内自动建区、沙箱外先决策（默认）', 'Auto-add folders inside the sandbox; decide first outside (default)')),
                  h('option', { value: 'auto-extend' }, roleText('超出沙箱自动追加 extraDir 并重载', 'Automatically add an extraDir and reload for outside paths')),
                  h('option', { value: 'strict-reject' }, roleText('严格静态边界（超出直接拒绝）', 'Reject all paths outside the sandbox'))
                )
              ),
              h('div', null,
                h('label', { style: { display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 } }, roleText('新建委托对话选模作用范围', 'Model selection for new delegated sessions')),
                h('select', { className: 'dshws-select', value: globalDraft.newSessionModelPolicy, onChange: function (e) { setGlobalDraft(Object.assign({}, globalDraft, { newSessionModelPolicy: e.target.value })) } },
                  h('option', { value: 'whitelist-session-only' }, roleText('仅作用于本次新对话、不改空间默认（默认）', 'Use only for the new session (default)')),
                  h('option', { value: 'whitelist-and-save-default' }, roleText('同时保存为空间全局默认模型', 'Also save as the workspace default model'))
                )
              ),
              h('div', null,
                h('label', { style: { display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 } }, roleText('子空间触发 input-required 授权策略', 'When a workspace requests input (input-required)')),
                h('select', { className: 'dshws-select', value: globalDraft.inputRequiredPolicy, onChange: function (e) { setGlobalDraft(Object.assign({}, globalDraft, { inputRequiredPolicy: e.target.value })) } },
                  h('option', { value: 'tiered' }, roleText('分级授权（普通提问有依据可代答；权限审批一律转用户 · 默认）', 'Tiered: answer routine questions with evidence; always ask the user for approval (default)')),
                  h('option', { value: 'always-escalate' }, roleText('全部人工拍板（任何提问与审批一律转用户）', 'Ask the user for every question and approval'))
                )
              ),
              h('div', null,
                h('label', { style: { display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 } }, roleText('同步委托默认等待秒数（5–600）', 'Default wait for synchronous delegation (5–600 seconds)')),
                h('input', { type: 'number', min: 5, max: 600, className: 'dshws-input', value: globalDraft.defaultWaitSeconds, onChange: function (e) { setGlobalDraft(Object.assign({}, globalDraft, { defaultWaitSeconds: Number(e.target.value) || 180 })) } })
              )
            ),
            h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13 } },
              h('input', { type: 'checkbox', checked: globalDraft.autoStartSleepingOnWrite !== false, onChange: function (e) { setGlobalDraft(Object.assign({}, globalDraft, { autoStartSleepingOnWrite: e.target.checked })) } }),
              h('span', null, roleText('写操作 / 委托任务遇休眠空间时默认自动按需拉起（只读查询保持离线直读）', 'Start sleeping workspaces for writes and delegated tasks. Read-only queries stay offline.'))
            ),
            h('div', { style: { display: 'flex', justifyContent: 'flex-end' } },
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-primary', disabled: busy, onClick: saveGlobalPolicy }, busy ? roleText('保存中...', 'Saving…') : roleText('保存全局团队策略', 'Save global team policy'))
            )
          ),

          tab === 'per-space' && h('div', { className: 'dshws-settings-grid' },
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
              activeSpaces.map(function (sp) {
                var isCustom = Boolean(board.settings && board.settings.perSpace && board.settings.perSpace[sp.id] && board.settings.perSpace[sp.id].mode === 'custom')
                return h('button', {
                  key: sp.id,
                  type: 'button',
                  className: 'dshws-nav-item',
                  'data-active': selSpaceId === sp.id ? 'true' : 'false',
                  onClick: function () { onSelectSpaceForPolicy(sp.id) },
                },
                  h('span', { style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, sp.name),
                  h('span', { className: 'dshws-badge ' + (isCustom ? 'dshws-badge-isolated' : ''), style: { fontSize: 10, padding: '1px 6px' } }, isCustom ? roleText('自定义', 'Custom') : roleText('跟随全局', 'Global'))
                )
              })
            ),
            !selSpaceId
              ? h('div', { className: 'dshws-panel' }, roleText('暂无可配置的工作空间', 'No workspaces to configure'))
              : h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 12 } },
                  h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 } },
                    h('strong', { style: { fontSize: 14 } }, roleText('单空间策略模式：', 'Policy for ') + ((activeSpaces.find(function (x) { return x.id === selSpaceId }) || {}).name || selSpaceId)),
                    h('select', {
                      className: 'dshws-select',
                      style: { width: 220 },
                      value: spaceDraft.mode === 'custom' ? 'custom' : 'inherit',
                      onChange: function (e) { setSpaceDraft(Object.assign({}, spaceDraft, { mode: e.target.value })) },
                    },
                      h('option', { value: 'inherit' }, roleText('跟随全局策略（默认）', 'Use global policy (default)')),
                      h('option', { value: 'custom' }, roleText('本空间自定义覆写', 'Custom overrides'))
                    )
                  ),
                  spaceDraft.mode !== 'custom'
                    ? h('div', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)', lineHeight: 1.6 } },
                        roleText('当前空间完全继承「全局团队策略」中的全部规则；切换到「本空间自定义覆写」即可为该空间单独定制委托开关、首选模型、边界策略或授权规则。', 'This workspace inherits all rules from Global team policy. Choose “Custom overrides” to change delegation, the preferred model, sandbox boundaries or approvals for this workspace.'))
                    : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
                        h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13 } },
                          h('input', { type: 'checkbox', checked: spaceDraft.allowDelegation !== false, onChange: function (e) { setSpaceDraft(Object.assign({}, spaceDraft, { allowDelegation: e.target.checked })) } }),
                          h('span', null, roleText('允许主对话向该空间派发跨空间远程委托任务', 'Allow the main session to delegate tasks to this workspace'))
                        ),
                        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(240px,1fr))', gap: 10 } },
                          h('div', null,
                            h('label', { style: { display: 'block', fontSize: 12, marginBottom: 4 } }, roleText('对话复用策略（留空跟随全局）', 'Session reuse (leave blank to inherit)')),
                            h('select', { className: 'dshws-select', value: spaceDraft.sessionReusePolicy || '', onChange: function (e) { setSpaceDraft(Object.assign({}, spaceDraft, { sessionReusePolicy: e.target.value || undefined })) } },
                              h('option', { value: '' }, roleText('跟随全局', 'Use global policy')),
                              h('option', { value: 'tri-mode' }, roleText('三分法标准', 'Standard: resume, fork or start new')),
                              h('option', { value: 'conservative' }, roleText('保守优先新开', 'Conservative: prefer new sessions')),
                              h('option', { value: 'aggressive' }, roleText('激进优先复用', 'Aggressive: prefer reuse'))
                            )
                          ),
                          h('div', null,
                            h('label', { style: { display: 'block', fontSize: 12, marginBottom: 4 } }, roleText('沙箱边界联动', 'Sandbox boundaries')),
                            h('select', { className: 'dshws-select', value: spaceDraft.sandboxBoundaryPolicy || '', onChange: function (e) { setSpaceDraft(Object.assign({}, spaceDraft, { sandboxBoundaryPolicy: e.target.value || undefined })) } },
                              h('option', { value: '' }, roleText('跟随全局', 'Use global policy')),
                              h('option', { value: 'auto-inside-decide-outside' }, roleText('沙箱内自动建区、沙箱外先决策', 'Auto-add folders inside; decide first outside')),
                              h('option', { value: 'auto-extend' }, roleText('自动追加 extraDir', 'Automatically add an extraDir')),
                              h('option', { value: 'strict-reject' }, roleText('严格拒绝越界', 'Reject paths outside the sandbox'))
                            )
                          ),
                          h('div', null,
                            h('label', { style: { display: 'block', fontSize: 12, marginBottom: 4 } }, roleText('input-required 授权策略', 'Input policy (input-required)')),
                            h('select', { className: 'dshws-select', value: spaceDraft.inputRequiredPolicy || '', onChange: function (e) { setSpaceDraft(Object.assign({}, spaceDraft, { inputRequiredPolicy: e.target.value || undefined })) } },
                              h('option', { value: '' }, roleText('跟随全局', 'Use global policy')),
                              h('option', { value: 'tiered' }, roleText('分级授权', 'Tiered approvals')),
                              h('option', { value: 'always-escalate' }, roleText('全部人工拍板', 'Always ask the user'))
                            )
                          ),
                          h('div', null,
                            h('label', { style: { display: 'block', fontSize: 12, marginBottom: 4 } }, roleText('新建委托首选模型（白名单内 provider/model，可选）', 'Preferred model for new delegations (allowed provider/model, optional)')),
                            h('input', { className: 'dshws-input', placeholder: roleText('留空使用空间默认或每次指定', 'Leave blank for the workspace default or choose per task'), value: spaceDraft.preferredModel || '', onChange: function (e) { setSpaceDraft(Object.assign({}, spaceDraft, { preferredModel: e.target.value })) } })
                          )
                        )
                      ),
                  h('div', { style: { display: 'flex', justifyContent: 'flex-end' } },
                    h('button', { type: 'button', className: 'dshws-btn dshws-btn-primary', disabled: busy, onClick: savePerSpacePolicy }, busy ? roleText('保存中...', 'Saving…') : roleText('保存该空间策略', 'Save workspace policy'))
                  )
                )
          )
        )
      }

      // 个人角色：本体、空间覆盖、对话快照分开写。只展示服务端解析的模型与权限结果。
/* Instructions editor and observed-only read view (embedded classic-script fragment).
 *
 * Contract: lead inlines this file inside lib/client.js factory, where React,
 * h (= React.createElement) and roleText(zh, en) already exist. Nothing is
 * imported or exported and no globals are created.
 *
 * Component: InstructionsPanel({ request, readOnly, sessions?, sessionId?, observed? })
 *   request(route, body?) -> Promise<{ ok, ... }>; GET calls pass only the route.
 *   GET  /instance-instructions          -> { ok, targets, ... }
 *   GET  /instance-instructions?id=user  -> { ok, content, revision, requiresAck, affected, ... }
 *   POST /instance-instructions          -> { id, baseRevision, content, acknowledgeImpact? }
 *   GET  /instance-policy                -> { ok, sessions?: [{ id, title }], ... }
 *   GET  /context/preview?sessionId=...  -> { ok, blocks, readOnly?, observedOnly?, ... }
 *
 * readOnly=true never calls /instance-instructions: it renders only blocks the
 * server actually observed as effective, with no next-turn prediction or token
 * estimation. Editable mode guards against lost updates with CONFLICT re-read,
 * and asks for explicit impact confirmation before writing a shared project original.
 */
function InstructionsPanel(props) {
  'use strict'

  props = props || {}
  var tr = roleText
  var readOnly = props.readOnly === true
  var requestRef = React.useRef(props.request)
  requestRef.current = props.request
  var aliveRef = React.useRef(true)
  var editSeq = React.useRef(0)
  var obsSeq = React.useRef(0)

  var targetsState = React.useState([])
  var targets = targetsState[0], setTargets = targetsState[1]
  var selectedState = React.useState('')
  var selectedId = selectedState[0], setSelectedId = selectedState[1]
  var listLoadingState = React.useState(false)
  var listLoading = listLoadingState[0], setListLoading = listLoadingState[1]
  var listErrorState = React.useState('')
  var listError = listErrorState[0], setListError = listErrorState[1]

  var docState = React.useState(null)
  var doc = docState[0], setDoc = docState[1]
  var draftState = React.useState('')
  var draft = draftState[0], setDraft = draftState[1]
  var docLoadingState = React.useState(false)
  var docLoading = docLoadingState[0], setDocLoading = docLoadingState[1]
  var docErrorState = React.useState('')
  var docError = docErrorState[0], setDocError = docErrorState[1]
  var savingState = React.useState(false)
  var saving = savingState[0], setSaving = savingState[1]
  var conflictState = React.useState(null)
  var conflict = conflictState[0], setConflict = conflictState[1]
  var ackState = React.useState(null)
  var ack = ackState[0], setAck = ackState[1]
  var feedbackState = React.useState(null)
  var feedback = feedbackState[0], setFeedback = feedbackState[1]

  var obsSessionsState = React.useState([])
  var obsSessions = obsSessionsState[0], setObsSessions = obsSessionsState[1]
  var obsSessionState = React.useState(props.sessionId ? String(props.sessionId) : '')
  var obsSessionId = obsSessionState[0], setObsSessionId = obsSessionState[1]
  var obsBlocksState = React.useState([])
  var obsBlocks = obsBlocksState[0], setObsBlocks = obsBlocksState[1]
  var obsLoadingState = React.useState(readOnly)
  var obsLoading = obsLoadingState[0], setObsLoading = obsLoadingState[1]
  var obsLoadedState = React.useState(false)
  var obsLoaded = obsLoadedState[0], setObsLoaded = obsLoadedState[1]
  var obsErrorState = React.useState('')
  var obsError = obsErrorState[0], setObsError = obsErrorState[1]

  var INS_CSS = [
    '.dshws-ins-root{display:grid;grid-template-columns:minmax(0,1fr);gap:14px;align-content:start}',
    '.dshws-ins-root .dshws-ins-head{gap:12px;align-items:flex-start}',
    '.dshws-ins-root .dshws-ins-head h2{font-size:22px}',
    '.dshws-ins-root .dshws-ins-context{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}',
    '.dshws-ins-root h3{font-size:13.5px;font-weight:600;margin:0;color:var(--hall-text,#f3f4f6);overflow-wrap:anywhere}',
    '.dshws-ins-root code{font:11.5px/1.5 var(--hall-mono,Consolas,monospace);overflow-wrap:anywhere}',
    '.dshws-ins-root .dshws-ins-toolbar{display:flex;flex-wrap:wrap;align-items:flex-end;gap:10px}',
    '.dshws-ins-root .dshws-ins-field{display:grid;gap:4px;flex:1 1 220px;min-width:0;font-size:12px;font-weight:500;color:var(--hall-muted,#9ca3af)}',
    '.dshws-ins-root .dshws-ins-field .dshws-select,.dshws-ins-root .dshws-ins-field .dshws-textarea{width:100%;box-sizing:border-box}',
    '.dshws-ins-root .dshws-ins-card{display:grid;gap:10px;padding:14px 16px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:10px;background:var(--hall-surface,#161922);min-width:0}',
    '.dshws-ins-root .dshws-ins-tabs{display:flex;flex-wrap:wrap;gap:6px}',
    '.dshws-ins-root .dshws-ins-target[aria-pressed="true"]{background:var(--hall-selection,rgba(59,130,246,.12));border-color:var(--hall-ring,#3b82f6)}',
    '.dshws-ins-root .dshws-ins-meta{display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;font-size:12px;line-height:1.55;color:var(--hall-muted,#9ca3af);min-width:0}',
    '.dshws-ins-root .dshws-ins-muted{font-size:12px;line-height:1.55;color:var(--hall-muted,#9ca3af)}',
    '.dshws-ins-root .dshws-ins-actions{display:flex;flex-wrap:wrap;align-items:center;gap:6px}',
    '.dshws-ins-root .dshws-ins-editor{min-height:260px;resize:vertical;font:12.5px/1.6 var(--hall-mono,Consolas,monospace);tab-size:2;white-space:pre}',
    '.dshws-ins-root .dshws-ins-pill{display:inline-flex;align-items:center;max-width:100%;padding:1px 8px;border-radius:999px;border:1px solid var(--hall-line,rgba(148,163,184,.22));font-size:11.5px;font-weight:500;line-height:1.55;white-space:normal;overflow-wrap:anywhere}',
    '.dshws-ins-root .dshws-ins-pill[data-tone="accent"]{color:var(--hall-text,#f3f4f6);background:var(--hall-selection,rgba(59,130,246,.12))}',
    '.dshws-ins-root .dshws-ins-pill[data-tone="warn"]{color:var(--hall-text,#f3f4f6);background:var(--hall-attention,rgba(217,119,6,.12))}',
    '.dshws-ins-root .dshws-ins-pill[data-tone="muted"]{color:var(--hall-muted,#9ca3af)}',
    '.dshws-ins-root .dshws-ins-conflict{display:grid;gap:6px;padding:10px 12px;border-radius:8px;background:var(--hall-error,rgba(220,38,38,.10));border:1px solid rgba(220,38,38,.28);font-size:12.5px;line-height:1.55;color:var(--hall-text,#f3f4f6)}',
    '.dshws-ins-root .dshws-ins-conflict strong{font-size:13px}',
    '.dshws-ins-root .dshws-ins-conflict p,.dshws-ins-root .dshws-ins-confirm p{margin:0}',
    '.dshws-ins-root .dshws-ins-confirm{display:grid;gap:8px;padding:10px 12px;border-radius:8px;background:var(--hall-attention,rgba(217,119,6,.12));border:1px solid rgba(217,119,6,.28);font-size:12.5px;line-height:1.55;color:var(--hall-text,#f3f4f6)}',
    '.dshws-ins-root .dshws-ins-confirm strong{font-size:13px}',
    '.dshws-ins-root .dshws-ins-affected{margin:0;padding-inline-start:20px;display:grid;gap:3px;font-size:12px}',
    '.dshws-ins-root .dshws-ins-affected code{color:var(--hall-muted,#9ca3af)}',
    '.dshws-ins-root .dshws-ins-feedback{font-size:12.5px;line-height:1.55;overflow-wrap:anywhere}',
    '.dshws-ins-root .dshws-ins-hint{margin:0;font-size:12px;line-height:1.6;color:var(--hall-muted,#9ca3af)}',
    '.dshws-ins-root .dshws-ins-empty{padding:18px;border:1px dashed var(--hall-line,rgba(148,163,184,.24));border-radius:10px;font-size:12.5px;line-height:1.6;color:var(--hall-muted,#9ca3af);text-align:center}',
    '.dshws-ins-root .dshws-ins-empty p{margin:4px 0 0}',
    '.dshws-ins-root .dshws-ins-summary{font-size:12px;color:var(--hall-muted,#9ca3af)}',
    '.dshws-ins-root .dshws-ins-observed-list{display:grid;gap:10px}',
    '.dshws-ins-root .dshws-ins-block{display:grid;gap:7px;padding:12px 14px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:10px;background:var(--hall-surface,#161922);min-width:0}',
    '.dshws-ins-root .dshws-ins-block-head{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px}',
    '.dshws-ins-root .dshws-ins-block-head h3{flex:1 1 220px;min-width:0}',
    '.dshws-ins-root .dshws-ins-text{margin:0;padding:10px 12px;border-radius:8px;background:var(--hall-control,#1c202c);white-space:pre-wrap;overflow-wrap:anywhere;font:12.5px/1.6 var(--hall-mono,Consolas,monospace);color:var(--hall-text,#f3f4f6);max-height:320px;overflow:auto}',
    '.dshws-ins-root .dshws-ins-alert{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;font-size:12.5px;line-height:1.55}',
    '@media (max-width:620px){.dshws-ins-root .dshws-ins-card,.dshws-ins-root .dshws-ins-block{padding:12px}.dshws-ins-root .dshws-ins-actions .dshws-btn{flex:1 1 auto}}',
    '@media (prefers-reduced-motion:reduce){.dshws-ins-root *{transition:none!important}}',
  ].join('\n')

  React.useEffect(function () {
    aliveRef.current = true
    return function () {
      aliveRef.current = false
      editSeq.current++
      obsSeq.current++
    }
  }, [])

  React.useEffect(function () {
    editSeq.current++
    obsSeq.current++
    setConflict(null)
    setAck(null)
    setFeedback(null)
    if (readOnly) {
      setTargets([])
      setSelectedId('')
      setDoc(null)
      setDraft('')
      setListLoading(false)
      setDocLoading(false)
      setListError('')
      setDocError('')
      setSaving(false)
      void bootstrapObserved()
    } else {
      setObsSessions([])
      setObsSessionId('')
      setObsBlocks([])
      setObsLoading(false)
      setObsLoaded(false)
      setObsError('')
      void bootstrapEditable()
    }
  }, [readOnly])

  function errorText(e, fallback) {
    if (e && typeof e === 'object' && typeof e.message === 'string' && e.message) return e.message
    if (typeof e === 'string' && e) return e
    return fallback
  }

  function normalizeResponse(res) {
    if (!res || typeof res !== 'object' || Array.isArray(res)) return res
    if (res.data && typeof res.data === 'object' && !Array.isArray(res.data) &&
      res.targets === undefined && res.content === undefined && res.revision === undefined && res.blocks === undefined) {
      var out = Object.assign({}, res.data)
      if (out.ok === undefined && typeof res.ok === 'boolean') out.ok = res.ok
      if (res.error && out.error === undefined) out.error = res.error
      return out
    }
    return res
  }

  function normalizeTargets(raw) {
    var list = []
    if (!Array.isArray(raw)) return list
    for (var i = 0; i < raw.length; i++) {
      var t = raw[i]
      if (!t || typeof t !== 'object' || typeof t.id !== 'string' || !t.id) continue
      list.push(Object.assign({}, t))
    }
    return list
  }

  function dirNameOf(p) {
    if (typeof p !== 'string' || !p) return ''
    var clean = p.replace(/[\\/]+$/, '')
    var parts = clean.split(/[\\/]/)
    return parts.length > 1 ? parts[parts.length - 2] : ''
  }

  function targetTitle(t) {
    if (!t) return ''
    if (t.id === 'user' || t.kind === 'user' || t.scope === 'self-user') return tr('本实例用户指令', 'This instance’s user instructions')
    if (t.kind === 'project' || t.scope === 'project-original') {
      var name = dirNameOf(t.path)
      var kind = t.role === 'extra' ? tr('附加目录项目指令', 'Additional directory original') : tr('主目录项目指令', 'Primary directory original')
      return kind + (name ? ' · ' + name : '')
    }
    return t.label || t.name || t.id
  }

  function affectedOf(docObj) {
    var raw = docObj && Array.isArray(docObj.affected) ? docObj.affected : (docObj && docObj.impact && Array.isArray(docObj.impact.affected) ? docObj.impact.affected : [])
    var out = []
    for (var i = 0; i < raw.length; i++) {
      var r = raw[i]
      if (!r || typeof r !== 'object' || r.id === undefined || r.id === null) continue
      out.push({ id: String(r.id), name: typeof r.name === 'string' && r.name ? r.name : String(r.id), self: r.self === true })
    }
    return out
  }

  function requiresAck(docObj) {
    if (!docObj) return false
    if (docObj.requiresAck === true) return true
    return (docObj.kind === 'project' || docObj.scope === 'project-original') && docObj.requiresAck !== false
  }

  function impactNotice(info) {
    var zh = info && typeof info.notice === 'string' ? info.notice : ''
    var en = info && typeof info.noticeEn === 'string' ? info.noticeEn : ''
    if (zh || en) return tr(zh || en, en || zh)
    return tr('项目原件可能被多个实例共用，保存后这些实例都会读到新内容。', 'This project original may be shared by several instances; saving makes the new content visible to them.')
  }

  function shortRevision(rev) {
    if (typeof rev !== 'string' || !rev) return tr('未知', 'Unknown')
    if (rev === 'missing') return tr('尚未创建', 'Not created')
    return rev.length > 25 ? rev.slice(0, 22) + '…' : rev
  }

  async function loadDoc(id, token, options) {
    options = options || {}
    if (token === undefined || token === null) token = editSeq.current
    setDocLoading(true)
    setDocError('')
    setConflict(null)
    setAck(null)
    if (!options.keepFeedback) setFeedback(null)
    var req = requestRef.current
    if (typeof req !== 'function') {
      if (aliveRef.current && token === editSeq.current) {
        setDoc(null)
        setDraft('')
        setDocLoading(false)
        setDocError(tr('缺少请求函数，无法读取指令原件。', 'Request function is unavailable; the instruction original cannot be loaded.'))
      }
      return false
    }
    try {
      var res = normalizeResponse(await req('/instance-instructions?id=' + encodeURIComponent(id)))
      if (!aliveRef.current || token !== editSeq.current) return false
      if (!res || res.ok === false) {
        setDoc(null)
        setDraft('')
        setDocError((res && typeof res.error === 'string' && res.error) || tr('读取指令原件失败，请重试。', 'Could not load the instruction original. Try again.'))
        setDocLoading(false)
        return false
      }
      var nextDoc = Object.assign({}, res)
      if (nextDoc.id === undefined) nextDoc.id = id
      if (typeof nextDoc.content !== 'string') nextDoc.content = ''
      setDoc(nextDoc)
      setDraft(nextDoc.content)
      setDocLoading(false)
      return true
    } catch (e) {
      if (aliveRef.current && token === editSeq.current) {
        setDoc(null)
        setDraft('')
        setDocLoading(false)
        setDocError(errorText(e, tr('读取指令原件失败，请重试。', 'Could not load the instruction original. Try again.')))
      }
      return false
    }
  }

  async function bootstrapEditable() {
    var token = ++editSeq.current
    setListError('')
    setListLoading(true)
    var req = requestRef.current
    if (typeof req !== 'function') {
      if (aliveRef.current && token === editSeq.current) {
        setListLoading(false)
        setListError(tr('缺少请求函数，无法读取指令原件。', 'Request function is unavailable; the instruction originals cannot be loaded.'))
      }
      return
    }
    try {
      var res = normalizeResponse(await req('/instance-instructions'))
      if (!aliveRef.current || token !== editSeq.current) return
      if (!res || res.ok === false || !Array.isArray(res.targets)) {
        setListLoading(false)
        setListError((res && typeof res.error === 'string' && res.error) || tr('读取指令原件列表失败，请重试。', 'Could not load the instruction originals. Try again.'))
        return
      }
      var list = normalizeTargets(res.targets)
      setTargets(list)
      setListLoading(false)
      if (!list.length) {
        setSelectedId('')
        setDoc(null)
        setDraft('')
        return
      }
      var initial = list.some(function (t) { return t.id === 'user' }) ? 'user' : list[0].id
      setSelectedId(initial)
      await loadDoc(initial, token)
    } catch (e) {
      if (aliveRef.current && token === editSeq.current) {
        setListLoading(false)
        setListError(errorText(e, tr('读取指令原件列表失败，请重试。', 'Could not load the instruction originals. Try again.')))
      }
    }
  }

  function selectTarget(id) {
    if (saving || !id || (id === selectedId && doc && !docError)) return
    var token = ++editSeq.current
    setSelectedId(id)
    setFeedback(null)
    setConflict(null)
    setAck(null)
    void loadDoc(id, token)
  }

  async function reloadDoc(message) {
    if (saving || !selectedId) return
    var token = ++editSeq.current
    var ok = await loadDoc(selectedId, token, { keepFeedback: true })
    if (ok && aliveRef.current && token === editSeq.current) {
      setFeedback({
        kind: 'notice',
        text: message || tr('已重新读取最新原件，草稿已替换为磁盘内容。', 'Reloaded the latest original; the draft now contains the file on disk.'),
      })
    }
  }

  async function save(acknowledged) {
    if (saving || !doc || docLoading || conflict) return
    if (typeof draft !== 'string') return
    var currentContent = typeof doc.content === 'string' ? doc.content : ''
    if (draft === currentContent) return
    if (requiresAck(doc) && acknowledged !== true) {
      setAck({
        affected: affectedOf(doc),
        notice: typeof doc.notice === 'string' ? doc.notice : '',
        noticeEn: typeof doc.noticeEn === 'string' ? doc.noticeEn : '',
      })
      return
    }
    var req = requestRef.current
    if (typeof req !== 'function') {
      setFeedback({ kind: 'error', text: tr('缺少请求函数，无法保存原件。', 'Request function is unavailable; the original cannot be saved.') })
      return
    }
    var token = editSeq.current
    var id = doc.id
    var content = draft
    var baseRevision = doc.revision
    setSaving(true)
    setFeedback(null)
    try {
      var payload = { id: id, content: content, baseRevision: baseRevision }
      if (acknowledged === true) payload.acknowledgeImpact = true
      var res = normalizeResponse(await req('/instance-instructions', payload))
      if (!aliveRef.current || token !== editSeq.current) return
      if (res && res.ok === true) {
        var nextRev = typeof res.revision === 'string' && res.revision ? res.revision : baseRevision
        var nextAffected = Array.isArray(res.affected) ? res.affected : undefined
        setDoc(function (prev) {
          if (!prev || prev.id !== id) return prev
          return Object.assign({}, prev, {
            content: content,
            revision: nextRev,
            exists: res.exists !== undefined ? res.exists : true,
            changed: res.changed,
            modifiedAt: res.modifiedAt || prev.modifiedAt,
            size: res.size !== undefined ? res.size : prev.size,
            affected: nextAffected || prev.affected,
            affectedIds: Array.isArray(res.affectedIds) ? res.affectedIds : prev.affectedIds,
            notice: typeof res.notice === 'string' && res.notice ? res.notice : prev.notice,
            noticeEn: typeof res.noticeEn === 'string' && res.noticeEn ? res.noticeEn : prev.noticeEn,
            requiresAck: res.requiresAck !== undefined ? res.requiresAck === true : prev.requiresAck,
          })
        })
        setDraft(content)
        setAck(null)
        setConflict(null)
        setTargets(function (list) {
          return list.map(function (t) {
            if (t.id !== id) return t
            return Object.assign({}, t, {
              exists: res.exists !== undefined ? res.exists : true,
              revision: nextRev,
              modifiedAt: res.modifiedAt || t.modifiedAt,
              status: 'ok',
            })
          })
        })
        setFeedback({
          kind: 'ok',
          text: res.changed === false
            ? tr('内容与原件一致，无需保存。', 'The content already matches the original; nothing was saved.')
            : tr('已保存原件。', 'Saved the original.'),
        })
      } else if (res && (res.code === 'CONFLICT' || res.conflict === true)) {
        setConflict({
          message: (typeof res.error === 'string' && res.error) || tr('原件已在别处被修改，已拒绝覆盖。请重新读取后再保存。', 'The original changed elsewhere; the overwrite was refused. Reload and review before saving.'),
          current: res.current || null,
        })
        setAck(null)
      } else if (res && res.code === 'IMPACT_ACK_REQUIRED') {
        var nextAck = {
          affected: Array.isArray(res.affected) ? res.affected : affectedOf(doc),
          notice: typeof res.notice === 'string' ? res.notice : (typeof doc.notice === 'string' ? doc.notice : ''),
          noticeEn: typeof res.noticeEn === 'string' ? res.noticeEn : (typeof doc.noticeEn === 'string' ? doc.noticeEn : ''),
        }
        setDoc(function (prev) {
          if (!prev || prev.id !== id) return prev
          return Object.assign({}, prev, {
            requiresAck: true,
            affected: nextAck.affected,
            notice: nextAck.notice,
            noticeEn: nextAck.noticeEn,
          })
        })
        setAck(nextAck)
      } else {
        setFeedback({
          kind: 'error',
          text: (res && typeof res.error === 'string' && res.error) || tr('保存失败，草稿仍保留。', 'Save failed; your draft is still here.'),
        })
      }
    } catch (e) {
      if (aliveRef.current && token === editSeq.current) {
        setFeedback({ kind: 'error', text: errorText(e, tr('保存请求失败，草稿仍保留。', 'The save request failed; your draft is still here.')) })
      }
    } finally {
      if (aliveRef.current) setSaving(false)
    }
  }

  function normalizeSessions(raw) {
    var out = []
    if (!Array.isArray(raw)) return out
    for (var i = 0; i < raw.length; i++) {
      var s = raw[i]
      if (typeof s === 'string' && s) out.push({ id: s, title: s })
      else if (s && typeof s === 'object' && typeof s.id === 'string' && s.id) out.push({ id: s.id, title: typeof s.title === 'string' && s.title ? s.title : s.id })
    }
    return out
  }

  function mergeSessions(current, extra) {
    var out = []
    var index = {}
    for (var i = 0; i < current.length; i++) {
      if (!current[i] || !current[i].id || index[current[i].id] !== undefined) continue
      index[current[i].id] = out.length
      out.push({ id: current[i].id, title: current[i].title || current[i].id })
    }
    for (var j = 0; j < extra.length; j++) {
      var s = extra[j]
      if (!s || !s.id) continue
      var at = index[s.id]
      if (at === undefined) {
        index[s.id] = out.length
        out.push({ id: s.id, title: s.title || s.id })
      } else if (out[at].title === out[at].id && s.title && s.title !== s.id) {
        out[at].title = s.title
      }
    }
    return out
  }

  function filterObservedBlocks(blocks) {
    var out = []
    if (!Array.isArray(blocks)) return out
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i]
      if (!b || typeof b !== 'object' || b.enabled === false) continue
      var observed = b.observed === true || b.layer === 'observed' || (b.readOnly === true && b.editableKind === 'observed')
      if (observed) out.push(b)
    }
    return out
  }

  function blockText(b) {
    if (!b || typeof b !== 'object') return ''
    if (typeof b.effectiveText === 'string') return b.effectiveText
    if (typeof b.originalText === 'string') return b.originalText
    return ''
  }

  function providedObserved() {
    var source = props.observed !== undefined ? props.observed : (props.preview !== undefined ? props.preview : props.contextPreview)
    if (Array.isArray(source)) return source
    if (source && typeof source === 'object' && Array.isArray(source.blocks)) return source.blocks
    return null
  }

  async function loadObservedFor(sid, token) {
    setObsLoading(true)
    setObsError('')
    var req = requestRef.current
    if (typeof req !== 'function') {
      var fallback = providedObserved()
      if (fallback) {
        setObsBlocks(filterObservedBlocks(fallback))
        setObsLoaded(true)
        setObsLoading(false)
        setObsError('')
      } else {
        setObsBlocks([])
        setObsLoaded(false)
        setObsLoading(false)
        setObsError(tr('缺少请求函数，无法读取已观测内容。', 'Request function is unavailable; observed content cannot be loaded.'))
      }
      return
    }
    try {
      var route = '/context/preview' + (sid ? '?sessionId=' + encodeURIComponent(sid) : '')
      var res = normalizeResponse(await req(route))
      if (!aliveRef.current || token !== obsSeq.current) return
      if (!res || res.ok === false || !Array.isArray(res.blocks)) {
        setObsBlocks([])
        setObsLoaded(false)
        setObsLoading(false)
        setObsError((res && typeof res.error === 'string' && res.error) || tr('读取已观测内容失败，请重试。', 'Could not load observed content. Try again.'))
        return
      }
      if (Array.isArray(res.knownSessions) && res.knownSessions.length) {
        var known = normalizeSessions(res.knownSessions)
        if (known.length) setObsSessions(function (prev) { return mergeSessions(prev, known) })
      }
      setObsBlocks(filterObservedBlocks(res.blocks))
      setObsLoaded(true)
      setObsLoading(false)
      setObsError('')
    } catch (e) {
      if (!aliveRef.current || token !== obsSeq.current) return
      setObsBlocks([])
      setObsLoaded(false)
      setObsLoading(false)
      setObsError(errorText(e, tr('读取已观测内容失败，请重试。', 'Could not load observed content. Try again.')))
    }
  }

  async function bootstrapObserved() {
    var token = ++obsSeq.current
    setObsLoading(true)
    setObsError('')
    setObsLoaded(false)
    setObsBlocks([])
    var req = requestRef.current
    var sessionsList = normalizeSessions(props.sessions)
    if (!Array.isArray(props.sessions) && typeof req === 'function') {
      try {
        var policyRes = normalizeResponse(await req('/instance-policy'))
        if (!aliveRef.current || token !== obsSeq.current) return
        if (policyRes && policyRes.ok !== false && Array.isArray(policyRes.sessions)) sessionsList = normalizeSessions(policyRes.sessions)
      } catch (e) { /* Observed preview can still load without the session list. */ }
    }
    if (!aliveRef.current || token !== obsSeq.current) return
    setObsSessions(sessionsList)
    var preferred = props.sessionId ? String(props.sessionId) : ''
    var hasPreferred = preferred && sessionsList.some(function (s) { return s.id === preferred })
    var chosen = hasPreferred ? preferred : (sessionsList.length ? sessionsList[0].id : '')
    setObsSessionId(chosen)
    await loadObservedFor(chosen, token)
  }

  function changeObservedSession(next) {
    if (obsLoading || next === undefined || next === null) return
    var token = ++obsSeq.current
    setObsSessionId(next)
    void loadObservedFor(next, token)
  }

  function refreshObserved() {
    if (obsLoading) return
    var token = ++obsSeq.current
    void loadObservedFor(obsSessionId, token)
  }

  var isDirty = !!doc && draft !== (typeof doc.content === 'string' ? doc.content : '')
  var ackNeeded = requiresAck(doc)
  var canSave = !!doc && !docLoading && !saving && isDirty && !conflict && !ack
  var reloadLabel = conflict
    ? tr('重新读取最新原件', 'Reload latest original')
    : (isDirty ? tr('放弃草稿并重读', 'Discard draft & reload') : tr('重新读取', 'Reload'))

  function onReloadClick() {
    var msg
    if (conflict) msg = tr('已重新读取最新原件，草稿已替换为磁盘内容。请确认后再编辑保存。', 'Reloaded the latest original; the draft now contains the file on disk. Review and edit before saving.')
    else if (isDirty) msg = tr('已重新读取原件，未保存的草稿已丢弃。', 'Reloaded the original; the unsaved draft was discarded.')
    else msg = tr('已重新读取原件。', 'Reloaded the original.')
    void reloadDoc(msg)
  }

  if (readOnly) {
    var observedChars = 0
    for (var oc = 0; oc < obsBlocks.length; oc++) observedChars += blockText(obsBlocks[oc]).length
    return h('section', {
      className: 'dshws-next dshws-next-stack dshws-ins-root',
      'data-ins-root': true,
      'data-ins-mode': 'readonly',
      'aria-busy': obsLoading ? true : undefined,
      'aria-label': tr('指令与原件（只读）', 'Instructions & originals (read-only)'),
    },
      h('style', { key: 'ins-style' }, INS_CSS),
      h('div', { className: 'dshws-next-head dshws-ins-head' },
        h('div', { className: 'dshws-card-body' },
          h('h2', null, tr('指令与原件', 'Instructions & originals')),
          h('p', { className: 'dshws-next-muted' }, tr('上下文增强已关闭。这里只展示已实际观测到的生效内容，不读取当前文件、不预测下一轮，也不额外注入。', 'Context enhancement is off. Only content actually observed as effective is shown; current files are not read, the next turn is not predicted, and nothing extra is injected.')),
          h('div', { className: 'dshws-ins-context' },
            h('span', { className: 'dshws-badge', 'data-ins-role': 'readonly' }, tr('只读 · 仅已观测', 'Read-only · Observed only')),
            h('span', { className: 'dshws-badge' }, tr('不读取原件文件', 'Originals are not read')))))
      ,
      h('div', { className: 'dshws-ins-toolbar' },
        obsSessions.length > 0 ? h('label', { className: 'dshws-ins-field' },
          h('span', null, tr('选择对话', 'Conversation')),
          h('select', {
            className: 'dshws-select',
            'data-ins-session': true,
            value: obsSessionId,
            disabled: obsLoading,
            'aria-label': tr('选择对话以查看已观测内容', 'Choose a conversation to view observed content'),
            onChange: function (e) { changeObservedSession(e.target.value) },
          },
            obsSessionId === '' ? h('option', { key: '__recent-observed__', value: '' }, tr('最近观测到的内容', 'Recently observed content')) : null,
            obsSessions.map(function (s) {
              return h('option', { key: s.id, value: s.id }, s.title === s.id ? s.id : s.title + ' (' + s.id + ')')
            }))) : null,
        h('button', {
          type: 'button',
          className: 'dshws-btn dshws-btn-sm',
          'data-ins-action': 'refresh-observed',
          disabled: obsLoading,
          onClick: refreshObserved,
        }, obsLoading ? tr('刷新中…', 'Refreshing…') : tr('刷新观测', 'Refresh observed')))
      ,
      obsError ? h('div', { role: 'alert', className: 'dshws-next-error dshws-ins-alert', 'data-ins-error': true },
        h('span', null, obsError),
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-ins-action': 'retry-observed', disabled: obsLoading, onClick: refreshObserved,
        }, tr('重试', 'Retry'))) : null
      ,
      obsLoading && !obsLoaded ? h('div', { role: 'status', className: 'dshws-next-muted', 'data-ins-loading': true }, tr('正在读取已观测内容…', 'Loading observed content…')) : null
      ,
      !obsLoading && obsLoaded && obsBlocks.length === 0 ? h('div', { className: 'dshws-ins-empty', role: 'status', 'data-ins-empty': true },
        h('strong', null, tr('尚未观测到已生效内容', 'No effective content has been observed yet')),
        h('p', null, tr('开始对话后，实际进入模型上下文的观测内容会显示在这里；不会读取当前文件或估算下一轮用量。', 'After a conversation runs, content actually observed entering the model context appears here. Current files are not read and next-turn usage is not estimated.'))) : null
      ,
      obsLoaded && obsBlocks.length > 0 ? h('div', { className: 'dshws-ins-observed-list', 'data-ins-observed-list': true },
        h('div', { className: 'dshws-ins-summary', 'data-ins-role': 'observed-summary' }, tr('已观测 ' + obsBlocks.length + ' 块 · 共 ' + observedChars + ' 字符', obsBlocks.length + ' observed block(s) · ' + observedChars + ' characters')),
        obsBlocks.map(function (b, index) {
          var sid = typeof b.sourceId === 'string' && b.sourceId ? b.sourceId : ('observed-' + index)
          var title = typeof b.title === 'string' && b.title ? b.title : sid
          var text = blockText(b)
          return h('article', { key: sid + '|' + index, className: 'dshws-ins-block', 'data-ins-observed': sid },
            h('div', { className: 'dshws-ins-block-head' },
              h('h3', null, title),
              h('span', { className: 'dshws-ins-pill', 'data-tone': 'accent' }, tr('已观测', 'Observed')),
              h('span', { className: 'dshws-ins-pill', 'data-tone': 'muted' }, tr('只读', 'Read-only'))),
            h('div', { className: 'dshws-ins-meta' },
              h('span', null, tr('来源：', 'Source: '), h('code', null, sid)),
              h('span', null, tr('字符数：', 'Characters: ') + text.length)),
            h('pre', { className: 'dshws-ins-text', 'data-ins-observed-text': true }, text || tr('（无文本）', '(No text)')))
        })) : null
      ,
      h('p', { className: 'dshws-ins-hint' }, tr('只读模式不会调用指令原件接口，也不会把已保存但当前未生效的配置当作生效内容。', 'Read-only mode never calls the instruction original endpoints and never presents saved but currently inactive configuration as effective content.'))
    )
  }

  return h('section', {
    className: 'dshws-next dshws-next-stack dshws-ins-root',
    'data-ins-root': true,
    'data-ins-mode': 'edit',
    'aria-busy': listLoading || docLoading || saving ? true : undefined,
    'aria-label': tr('指令与原件', 'Instructions & originals'),
  },
    h('style', { key: 'ins-style' }, INS_CSS),
    h('div', { className: 'dshws-next-head dshws-ins-head' },
      h('div', { className: 'dshws-card-body' },
        h('h2', null, tr('指令与原件', 'Instructions & originals')),
        h('p', { className: 'dshws-next-muted' }, tr('编辑本实例的官方用户指令，或查看并修改已授权目录的项目原件。保存前会核对磁盘版本；项目原件可能被多个实例共用。', 'Edit this instance’s official user instructions or an authorized project original. Saves check the on-disk revision; a project original may be shared by several instances.')),
        h('div', { className: 'dshws-ins-context' },
          h('span', { className: 'dshws-badge', 'data-ins-role': 'editable' }, tr('可编辑原件', 'Editable originals')),
          doc ? h('span', { className: 'dshws-badge' }, (doc.kind === 'project' || doc.scope === 'project-original') ? tr('项目原件', 'Project original') : tr('本实例用户指令', 'This instance’s user instructions')) : null)))
    ,
    feedback ? h('div', {
      role: feedback.kind === 'error' ? 'alert' : 'status',
      className: (feedback.kind === 'error' ? 'dshws-next-error ' : 'dshws-next-notice ') + 'dshws-ins-feedback',
      'data-ins-feedback': feedback.kind,
    }, feedback.text) : null
    ,
    listLoading ? h('div', { role: 'status', className: 'dshws-next-muted', 'data-ins-list-loading': true }, tr('正在读取指令原件列表…', 'Loading instruction originals…')) : null
    ,
    listError ? h('div', { role: 'alert', className: 'dshws-next-error dshws-ins-alert', 'data-ins-list-error': true },
      h('span', null, listError),
      h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-ins-action': 'retry-list', disabled: listLoading, onClick: function () { void bootstrapEditable() } }, tr('重试', 'Retry'))) : null
    ,
    targets.length > 0 ? h('div', { className: 'dshws-ins-tabs', role: 'group', 'aria-label': tr('选择指令原件', 'Choose an instruction original') },
      targets.map(function (t) {
        var active = t.id === selectedId
        var sharedProject = (t.kind === 'project' || t.scope === 'project-original') && t.requiresAck === true
        return h('button', {
          key: t.id,
          type: 'button',
          className: 'dshws-btn dshws-btn-sm dshws-ins-target',
          'data-ins-target': t.id,
          'aria-pressed': active,
          disabled: saving || docLoading,
          onClick: function () { selectTarget(t.id) },
        }, targetTitle(t) + (t.exists === false ? ' · ' + tr('未创建', 'Not created') : '') + (sharedProject ? ' · ' + tr('共享原件', 'Shared original') : ''))
      })) : null
    ,
    !listLoading && !listError && targets.length === 0 ? h('div', { className: 'dshws-ins-empty', role: 'status', 'data-ins-empty': true },
      h('strong', null, tr('没有可编辑的指令目标', 'No editable instruction targets')),
      h('p', null, tr('本实例未提供用户指令文件或已授权目录。', 'No user instruction file or authorized directory is available for this instance.'))) : null
    ,
    docLoading ? h('div', { role: 'status', className: 'dshws-next-muted', 'data-ins-doc-loading': true }, tr('正在读取原件…', 'Loading the original…')) : null
    ,
    docError ? h('div', { role: 'alert', className: 'dshws-next-error dshws-ins-alert', 'data-ins-doc-error': true },
      h('span', null, docError),
      h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-ins-action': 'retry-doc', disabled: docLoading || saving || !selectedId, onClick: onReloadClick }, tr('重试', 'Retry'))) : null
    ,
    doc && !docLoading ? h('div', { className: 'dshws-ins-card', 'data-ins-editor-card': true, 'data-ins-revision': typeof doc.revision === 'string' ? doc.revision : '' },
      h('div', { className: 'dshws-ins-meta' },
        h('span', null, tr('原件：', 'Original: '), h('code', { 'data-ins-path': true }, typeof doc.path === 'string' ? doc.path : '')),
        h('span', null, tr('版本：', 'Revision: '), h('code', { title: typeof doc.revision === 'string' ? doc.revision : '' }, shortRevision(doc.revision))),
        doc.exists === false ? h('span', { className: 'dshws-ins-pill', 'data-tone': 'muted' }, tr('尚未创建', 'Not created')) : null,
        ackNeeded ? h('span', { className: 'dshws-ins-pill', 'data-tone': 'warn' }, tr('影响多个实例前需确认', 'Impact confirmation required')) : null,
        doc.modifiedAt ? h('span', null, tr('修改时间：', 'Modified: ') + doc.modifiedAt) : null)
      ,
      conflict ? h('div', { role: 'alert', className: 'dshws-ins-conflict', 'data-ins-conflict': true },
        h('strong', null, tr('原件已被修改，未覆盖', 'Original changed; not overwritten')),
        h('p', null, conflict.message),
        h('p', { className: 'dshws-ins-muted' }, tr('你的草稿仍保留在编辑框中。请使用下方「重新读取最新原件」，确认内容后再保存。', 'Your draft is still in the editor. Use “Reload latest original” below, review the content, then save.'))) : null
      ,
      h('label', { className: 'dshws-ins-field' },
        h('span', null, tr('指令内容', 'Instruction content')),
        h('textarea', {
          className: 'dshws-textarea dshws-ins-editor',
          'data-ins-editor': true,
          value: draft,
          disabled: saving,
          spellCheck: false,
          'aria-label': tr('指令内容', 'Instruction content'),
          'aria-invalid': conflict ? true : undefined,
          onChange: function (e) {
            setDraft(e.target.value)
            setAck(null)
            setFeedback(null)
          },
        }))
      ,
      h('div', { className: 'dshws-ins-meta' },
        h('span', { 'data-ins-role': 'char-count' }, tr(draft.length + ' 字符', draft.length + ' characters')),
        isDirty ? h('span', { className: 'dshws-ins-pill', 'data-tone': 'warn', 'data-ins-role': 'dirty' }, tr('未保存的草稿', 'Unsaved draft')) : h('span', { className: 'dshws-ins-pill', 'data-tone': 'muted', 'data-ins-role': 'clean' }, tr('与原件一致', 'In sync with original')),
        saving ? h('span', { role: 'status' }, tr('正在保存…', 'Saving…')) : null)
      ,
      ack ? h('div', { className: 'dshws-ins-confirm', role: 'region', 'aria-label': tr('确认修改影响', 'Confirm edit impact'), 'data-ins-ack': true },
        h('strong', null, tr('确认修改共享项目原件？', 'Edit this shared project original?')),
        h('p', { 'data-ins-ack-notice': true }, impactNotice(ack)),
        affectedOf(ack).length > 0 ? h('ul', { className: 'dshws-ins-affected' },
          affectedOf(ack).map(function (r) {
            return h('li', { key: r.id, 'data-ins-affected': r.id }, r.name + ' ', h('code', null, '(' + r.id + ')'), r.self ? ' · ' + tr('当前实例', 'this instance') : '')
          })) : null,
        h('p', { className: 'dshws-ins-muted' }, tr('确认后才会写入项目原件；其他使用该目录的实例也会读到新内容。', 'Nothing is written until you confirm. Other instances using this directory will also read the new content.')),
        h('div', { className: 'dshws-ins-actions' },
          h('button', {
            type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-ins-action': 'confirm-save', disabled: saving,
            onClick: function () { return save(true) },
          }, saving ? tr('保存中…', 'Saving…') : tr('确认影响并保存', 'Confirm impact and save')),
          h('button', {
            type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-ins-action': 'cancel-ack', disabled: saving,
            onClick: function () { setAck(null) },
          }, tr('取消', 'Cancel')))) : null
      ,
      h('div', { className: 'dshws-ins-actions' },
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-ins-action': 'save', disabled: !canSave,
          onClick: function () { return save(false) },
        }, saving ? tr('保存中…', 'Saving…') : tr('保存原件', 'Save original')),
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-ins-action': 'reload', disabled: saving || docLoading,
          onClick: onReloadClick,
        }, reloadLabel),
        conflict ? h('span', { className: 'dshws-ins-muted' }, tr('冲突未解决前不能保存。', 'Saving is disabled until the conflict is resolved.')) : null)) : null
    ,
    h('p', { className: 'dshws-ins-hint' }, tr('保存用户指令只影响本实例；修改项目原件前会列出受影响的实例并要求确认。原件在其他入口被改动时会拒绝覆盖，不会在未确认时写盘。', 'Saving user instructions affects only this instance. Editing a project original lists every affected instance and asks for confirmation. If the original changed elsewhere, the overwrite is refused and nothing is written without confirmation.'))
  )
}

/* Configuration sync / diff / backup rollback panel (embedded classic-script fragment).
 *
 * Contract: lead inlines this file inside lib/client.js factory, where React,
 * h (= React.createElement) and roleText(zh, en) already exist. Nothing is
 * imported or exported and no globals are created.
 *
 * Component: ConfigSyncPanel({ request, spaceId, spaces })
 *   POST /center-sync with center-sync.js request fields:
 *     preview:  { sourceId, targetIds, action:'preview', fields?, names?, includeData?, overwrite? }
 *     apply:    { sourceId, targetIds, action:'apply', fields?, names?, includeData?, overwrite? }
 *     rollback: { action:'rollback', backupId? }
 *   GET /resource-center is used only as a fallback to learn workspace names when
 *   spaces was not supplied. In a workspace, targetIds is always [spaceId].
 *   Diffs contain paths and change kinds only; values, secrets and raw config are
 *   never rendered. Applying and rolling back both require an explicit confirmation.
 */
function ConfigSyncPanel(props) {
  'use strict'

  props = props || {}
  var tr = roleText
  var requestRef = React.useRef(props.request)
  requestRef.current = props.request
  var aliveRef = React.useRef(true)
  var lockRef = React.useRef(false)
  var seqRef = React.useRef(0)
  var radioName = React.useId() + '-sync-mode'
  var spaceId = props.spaceId === undefined || props.spaceId === null ? '' : String(props.spaceId).trim()
  var spaceMode = !!spaceId && spaceId !== 'main'

  var serverSpacesState = React.useState([])
  var serverSpaces = serverSpacesState[0], setServerSpaces = serverSpacesState[1]
  var spacesLoadingState = React.useState(false)
  var spacesLoading = spacesLoadingState[0], setSpacesLoading = spacesLoadingState[1]
  var sourceState = React.useState('main')
  var sourceId = sourceState[0], setSourceId = sourceState[1]
  var targetsState = React.useState(function () { return spaceMode ? [spaceId] : [] })
  var targetIds = targetsState[0], setTargetIds = targetsState[1]
  var syncModeState = React.useState('selective')
  var syncMode = syncModeState[0], setSyncMode = syncModeState[1]
  var includeDataState = React.useState(false)
  var includeData = includeDataState[0], setIncludeData = includeDataState[1]
  var namesState = React.useState('')
  var namesText = namesState[0], setNamesText = namesState[1]
  var previewState = React.useState(null)
  var preview = previewState[0], setPreview = previewState[1]
  var overridesState = React.useState({})
  var overrides = overridesState[0], setOverrides = overridesState[1]
  var previewErrorState = React.useState('')
  var previewError = previewErrorState[0], setPreviewError = previewErrorState[1]
  var busyState = React.useState('')
  var busy = busyState[0], setBusy = busyState[1]
  var feedbackState = React.useState(null)
  var feedback = feedbackState[0], setFeedback = feedbackState[1]
  var confirmState = React.useState(null)
  var confirm = confirmState[0], setConfirm = confirmState[1]
  var rollbackIdState = React.useState('')
  var rollbackId = rollbackIdState[0], setRollbackId = rollbackIdState[1]
  var lastBackupState = React.useState('')
  var lastBackupId = lastBackupState[0], setLastBackupId = lastBackupState[1]

  var SYNC_CSS = [
    '.dshws-sync-root{display:grid;grid-template-columns:minmax(0,1fr);gap:14px;align-content:start}',
    '.dshws-sync-root .dshws-sync-head{gap:12px;align-items:flex-start}',
    '.dshws-sync-root .dshws-sync-head h2{font-size:22px}',
    '.dshws-sync-root .dshws-sync-head h3{font-size:13.5px;font-weight:600;margin:0;color:var(--hall-text,#f3f4f6)}',
    '.dshws-sync-root .dshws-sync-context{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}',
    '.dshws-sync-root code{font:11.5px/1.5 var(--hall-mono,Consolas,monospace);overflow-wrap:anywhere}',
    '.dshws-sync-root .dshws-sync-card,.dshws-sync-root .dshws-sync-preview{display:grid;gap:12px;padding:14px 16px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:10px;background:var(--hall-surface,#161922);min-width:0}',
    '.dshws-sync-root .dshws-sync-preview-head,.dshws-sync-root .dshws-sync-plan-head{display:flex;flex-wrap:wrap;align-items:flex-start;justify-content:space-between;gap:8px 14px}',
    '.dshws-sync-root .dshws-sync-preview-head p{margin:4px 0 0}',
    '.dshws-sync-root .dshws-sync-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));gap:10px;align-items:start}',
    '.dshws-sync-root .dshws-sync-field{display:grid;gap:4px;min-width:0;font-size:12px;font-weight:500;color:var(--hall-muted,#9ca3af)}',
    '.dshws-sync-root .dshws-sync-field .dshws-select,.dshws-sync-root .dshws-sync-field .dshws-input{width:100%;box-sizing:border-box}',
    '.dshws-sync-root .dshws-sync-fieldset{border:0;margin:0;padding:0;min-width:0}',
    '.dshws-sync-root .dshws-sync-fieldset>legend{padding:0;margin-bottom:5px;font-size:12px;font-weight:500;color:var(--hall-muted,#9ca3af)}',
    '.dshws-sync-root .dshws-sync-target-list{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,180px),1fr));gap:6px}',
    '.dshws-sync-root .dshws-sync-check{display:flex;align-items:flex-start;gap:8px;min-height:28px;padding:6px 9px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:7px;background:var(--hall-control,#1c202c);font-size:12.5px;line-height:1.5;color:var(--hall-text,#f3f4f6);cursor:pointer;overflow-wrap:anywhere}',
    '.dshws-sync-root .dshws-sync-check[data-checked="true"]{background:var(--hall-selection,rgba(59,130,246,.12));border-color:var(--hall-ring,#3b82f6)}',
    '.dshws-sync-root .dshws-sync-check input{margin-top:3px;flex:0 0 auto}',
    '.dshws-sync-root .dshws-sync-check code{color:var(--hall-muted,#9ca3af);font-size:11px}',
    '.dshws-sync-root .dshws-sync-fixed{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;padding:8px 10px;border-radius:7px;background:var(--hall-control,#1c202c);font-size:12.5px;line-height:1.55}',
    '.dshws-sync-root .dshws-sync-mode-list{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));gap:8px}',
    '.dshws-sync-root .dshws-sync-mode{display:flex;align-items:flex-start;gap:8px;padding:9px 10px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:7px;background:var(--hall-control,#1c202c);cursor:pointer;min-height:28px}',
    '.dshws-sync-root .dshws-sync-mode[data-checked="true"]{background:var(--hall-selection,rgba(59,130,246,.12));border-color:var(--hall-ring,#3b82f6)}',
    '.dshws-sync-root .dshws-sync-mode input{margin-top:3px;flex:0 0 auto}',
    '.dshws-sync-root .dshws-sync-mode>span{display:grid;gap:2px;min-width:0}',
    '.dshws-sync-root .dshws-sync-mode strong{font-size:12.5px;font-weight:600;color:var(--hall-text,#f3f4f6)}',
    '.dshws-sync-root .dshws-sync-mode span span{font-size:12px;line-height:1.5;color:var(--hall-muted,#9ca3af)}',
    '.dshws-sync-root .dshws-sync-options{display:grid;gap:8px}',
    '.dshws-sync-root .dshws-sync-details{font-size:12px;color:var(--hall-muted,#9ca3af)}',
    '.dshws-sync-root .dshws-sync-details summary{cursor:pointer;min-height:26px;display:flex;align-items:center;color:var(--hall-text,#f3f4f6)}',
    '.dshws-sync-root .dshws-sync-details[open] summary{margin-bottom:6px}',
    '.dshws-sync-root .dshws-sync-muted{font-size:12px;line-height:1.55;color:var(--hall-muted,#9ca3af)}',
    '.dshws-sync-root .dshws-sync-actions{display:flex;flex-wrap:wrap;align-items:center;gap:6px}',
    '.dshws-sync-root .dshws-sync-pill{display:inline-flex;align-items:center;max-width:100%;padding:1px 8px;border-radius:999px;border:1px solid var(--hall-line,rgba(148,163,184,.22));font-size:11.5px;font-weight:500;line-height:1.55;white-space:normal;overflow-wrap:anywhere}',
    '.dshws-sync-root .dshws-sync-pill[data-tone="ok"]{color:var(--hall-text,#f3f4f6);background:var(--hall-success,rgba(22,163,74,.12))}',
    '.dshws-sync-root .dshws-sync-pill[data-tone="accent"]{color:var(--hall-text,#f3f4f6);background:var(--hall-selection,rgba(59,130,246,.12))}',
    '.dshws-sync-root .dshws-sync-pill[data-tone="warn"]{color:var(--hall-text,#f3f4f6);background:var(--hall-attention,rgba(217,119,6,.12))}',
    '.dshws-sync-root .dshws-sync-pill[data-tone="bad"]{color:var(--hall-danger,#ef4444);background:var(--hall-error,rgba(220,38,38,.10))}',
    '.dshws-sync-root .dshws-sync-pill[data-tone="muted"]{color:var(--hall-muted,#9ca3af)}',
    '.dshws-sync-root .dshws-sync-counts{display:flex;flex-wrap:wrap;gap:6px}',
    '.dshws-sync-root .dshws-sync-toolbar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding-top:8px;border-top:1px solid var(--hall-line,rgba(148,163,184,.22))}',
    '.dshws-sync-root .dshws-sync-plan{display:grid;gap:10px;padding-top:10px;border-top:1px solid var(--hall-line,rgba(148,163,184,.22));min-width:0}',
    '.dshws-sync-root .dshws-sync-plan:first-of-type{border-top:0;padding-top:0}',
    '.dshws-sync-root .dshws-sync-plan-title{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;min-width:0}',
    '.dshws-sync-root .dshws-sync-plan-title strong{font-size:13.5px;font-weight:600;color:var(--hall-text,#f3f4f6);overflow-wrap:anywhere}',
    '.dshws-sync-root .dshws-sync-items{display:grid;gap:8px}',
    '.dshws-sync-root .dshws-sync-item{display:grid;gap:7px;padding:10px 12px;border-radius:8px;background:var(--hall-control,#1c202c);min-width:0}',
    '.dshws-sync-root .dshws-sync-item-head{display:flex;flex-wrap:wrap;align-items:center;gap:5px 8px}',
    '.dshws-sync-root .dshws-sync-item-head strong{font-size:12.5px;font-weight:600;color:var(--hall-text,#f3f4f6);overflow-wrap:anywhere}',
    '.dshws-sync-root .dshws-sync-item-head code{color:var(--hall-muted,#9ca3af)}',
    '.dshws-sync-root .dshws-sync-fields{display:grid;gap:4px}',
    '.dshws-sync-root .dshws-sync-field-row{display:flex;flex-wrap:wrap;align-items:center;gap:5px 8px;min-height:26px;font-size:12px;line-height:1.5}',
    '.dshws-sync-root .dshws-sync-field-row input[type="checkbox"]{margin:0;flex:0 0 auto}',
    '.dshws-sync-root .dshws-sync-field-row code{padding:1px 5px;border-radius:4px;background:var(--hall-surface,#161922);color:var(--hall-text,#f3f4f6)}',
    '.dshws-sync-root .dshws-sync-empty-inline{padding:10px 12px;border:1px dashed var(--hall-line,rgba(148,163,184,.24));border-radius:8px;font-size:12px;line-height:1.55;color:var(--hall-muted,#9ca3af)}',
    '.dshws-sync-root .dshws-sync-apply{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding-top:10px;border-top:1px solid var(--hall-line,rgba(148,163,184,.22))}',
    '.dshws-sync-root .dshws-sync-confirm{display:grid;gap:8px;padding:10px 12px;border-radius:8px;background:var(--hall-attention,rgba(217,119,6,.12));border:1px solid rgba(217,119,6,.28);font-size:12.5px;line-height:1.55;color:var(--hall-text,#f3f4f6)}',
    '.dshws-sync-root .dshws-sync-confirm strong{font-size:13px}',
    '.dshws-sync-root .dshws-sync-confirm p{margin:0}',
    '.dshws-sync-root .dshws-sync-alert{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;font-size:12.5px;line-height:1.55}',
    '.dshws-sync-root .dshws-sync-feedback{font-size:12.5px;line-height:1.55;overflow-wrap:anywhere}',
    '.dshws-sync-root .dshws-sync-feedback-body{display:grid;gap:6px}',
    '.dshws-sync-root .dshws-sync-outcomes{margin:0;padding-inline-start:20px;display:grid;gap:3px;font-size:12px}',
    '.dshws-sync-root .dshws-sync-rollback-row{display:flex;flex-wrap:wrap;align-items:flex-end;gap:8px}',
    '.dshws-sync-root .dshws-sync-rollback-row .dshws-sync-field{flex:1 1 280px}',
    '.dshws-sync-root .dshws-sync-hint{margin:0;font-size:12px;line-height:1.6;color:var(--hall-muted,#9ca3af)}',
    '@media (max-width:620px){.dshws-sync-root .dshws-sync-card,.dshws-sync-root .dshws-sync-preview{padding:12px}.dshws-sync-root .dshws-sync-actions .dshws-btn{flex:1 1 auto}}',
    '@media (prefers-reduced-motion:reduce){.dshws-sync-root *{transition:none!important}}',
  ].join('\n')

  React.useEffect(function () {
    aliveRef.current = true
    var req = requestRef.current
    var propHasSpaces = Array.isArray(props.spaces)
      ? props.spaces.length > 0
      : (props.spaces && typeof props.spaces === 'object' && Object.keys(props.spaces).length > 0)
    if (!propHasSpaces && typeof req === 'function') {
      setSpacesLoading(true)
      Promise.resolve().then(function () { return req('/resource-center') }).then(function (raw) {
        if (!aliveRef.current) return
        var res = normalizeResponse(raw)
        if (res && res.ok !== false && Array.isArray(res.spaces)) setServerSpaces(normalizeSpaces(res.spaces))
      }).catch(function () { /* Workspace names are optional; sync requests still validate IDs. */ }).then(function () {
        if (aliveRef.current) setSpacesLoading(false)
      })
    }
    return function () {
      aliveRef.current = false
      seqRef.current++
      lockRef.current = false
    }
  }, [])

  React.useEffect(function () {
    seqRef.current++
    lockRef.current = false
    setSourceId('main')
    setTargetIds(spaceMode ? [spaceId] : [])
    setSyncMode('selective')
    setIncludeData(false)
    setNamesText('')
    setPreview(null)
    setOverrides({})
    setPreviewError('')
    setBusy('')
    setFeedback(null)
    setConfirm(null)
    setRollbackId('')
    setLastBackupId('')
  }, [spaceId, spaceMode])

  function normalizeResponse(res) {
    if (!res || typeof res !== 'object' || Array.isArray(res)) return res
    if (res.data && typeof res.data === 'object' && !Array.isArray(res.data) &&
      res.targets === undefined && res.rows === undefined && res.spaces === undefined && res.summary === undefined) {
      var out = Object.assign({}, res.data)
      if (out.ok === undefined && typeof res.ok === 'boolean') out.ok = res.ok
      if (res.error && out.error === undefined) out.error = res.error
      return out
    }
    return res
  }

  function errorText(e, fallback) {
    if (e && typeof e === 'object' && typeof e.message === 'string' && e.message) return e.message
    if (typeof e === 'string' && e) return e
    return fallback
  }

  function normalizeSpaces(input) {
    var out = []
    var seen = {}
    function push(id, name, raw) {
      if (id === undefined || id === null) return
      var key = String(id).trim()
      if (!key || seen[key] || key === 'main' || key === 'pool' || key === 'blank' || key === 'default') return
      seen[key] = true
      var item = { id: key, name: typeof name === 'string' && name ? name : key }
      if (raw && raw.archived === true) item.archived = true
      out.push(item)
    }
    if (Array.isArray(input)) {
      for (var i = 0; i < input.length; i++) {
        var item = input[i]
        if (!item) continue
        if (typeof item === 'string') push(item, item)
        else if (typeof item === 'object') push(item.id !== undefined ? item.id : item.spaceId, item.name || item.spaceName || item.title, item)
      }
    } else if (input && typeof input === 'object') {
      var keys = Object.keys(input)
      for (var k = 0; k < keys.length; k++) {
        var key = keys[k], value = input[key]
        if (value && typeof value === 'object') push(value.id !== undefined ? value.id : key, value.name || value.spaceName || value.title || key, value)
        else if (typeof value === 'string') push(key, value)
        else push(key, key)
      }
    }
    return out
  }

  var spaceMap = new Map()
  function addSpace(item) {
    if (!item || !item.id || spaceMap.has(item.id)) return
    spaceMap.set(item.id, item)
  }
  var propSpaces = normalizeSpaces(props.spaces)
  for (var ps = 0; ps < propSpaces.length; ps++) addSpace(propSpaces[ps])
  for (var ss = 0; ss < serverSpaces.length; ss++) addSpace(serverSpaces[ss])
  if (spaceMode) addSpace({ id: spaceId, name: spaceId })

  function sourceLabel(id) {
    var key = id === undefined || id === null ? '' : String(id)
    if (key === 'main') return tr('主界面', 'Main')
    if (key === 'default' || key === 'pool' || key === 'public') return tr('公共默认', 'Public default')
    if (key === 'blank' || key === 'empty' || key === 'none') return tr('空白起点', 'Blank baseline')
    var found = spaceMap.get(key)
    return found ? found.name : (key || tr('未知来源', 'Unknown source'))
  }

  function spaceLabel(id) {
    var key = id === undefined || id === null ? '' : String(id)
    if (key === 'main') return tr('主界面', 'Main')
    var found = spaceMap.get(key)
    return found ? found.name : (key || tr('未命名空间', 'Unnamed workspace'))
  }

  var sourceOptions = [
    { id: 'main', label: tr('主界面', 'Main') },
    { id: 'default', label: tr('公共默认', 'Public default') },
    { id: 'blank', label: tr('空白起点', 'Blank baseline') },
  ]
  spaceMap.forEach(function (sp, id) {
    if (id !== spaceId && sp.archived !== true) sourceOptions.push({ id: id, label: sp.name || id })
  })
  if (!sourceOptions.some(function (o) { return o.id === sourceId })) sourceOptions.push({ id: sourceId, label: sourceLabel(sourceId) })

  var targetOptions = []
  spaceMap.forEach(function (sp, id) {
    if (id === 'main' || sp.archived === true) return
    if (id === sourceId && sourceId !== spaceId) return
    targetOptions.push({ id: id, name: sp.name || id })
  })

  var effectiveTargetIds = spaceMode
    ? [spaceId]
    : targetIds.filter(function (id) { return targetOptions.some(function (t) { return t.id === id }) })

  function parseNamesInput() {
    var out = []
    var parts = String(namesText || '').split(/[,，\n]/)
    for (var i = 0; i < parts.length; i++) {
      var v = parts[i].trim()
      if (v && out.indexOf(v) === -1) out.push(v)
    }
    return out
  }

  function fieldSelectable(field) {
    return !!field && field.protected !== true && field.change !== 'protected' && ['add', 'modify', 'remove'].indexOf(field.change) >= 0
  }

  function slugOf(item) {
    var id = item && item.id !== undefined && item.id !== null ? String(item.id) : ''
    return id + (item && item.label ? '/' + String(item.label) : '')
  }

  function selectorFor(item, field) {
    var path = field && field.path !== undefined && field.path !== null ? String(field.path) : ''
    return String(item.group) + ':' + slugOf(item) + (path ? '#' + path : '')
  }

  function isFieldChecked(item, field, ov) {
    var selector = selectorFor(item, field)
    if (Object.prototype.hasOwnProperty.call(ov, selector)) return ov[selector] === true
    return field.selected === true
  }

  function selectedSelectors(pv, ov) {
    var out = [], seen = Object.create(null)
    if (!pv || !Array.isArray(pv.targets)) return out
    for (var ti = 0; ti < pv.targets.length; ti++) {
      var plan = pv.targets[ti]
      var items = plan && Array.isArray(plan.items) ? plan.items : []
      for (var ii = 0; ii < items.length; ii++) {
        var item = items[ii]
        var fields = item && Array.isArray(item.fields) ? item.fields : []
        for (var fi = 0; fi < fields.length; fi++) {
          var field = fields[fi]
          if (!fieldSelectable(field) || !isFieldChecked(item, field, ov)) continue
          var selector = selectorFor(item, field)
          if (!seen[selector]) { seen[selector] = true; out.push(selector) }
        }
      }
    }
    return out
  }

  function allSelectableSelectors(pv) {
    var out = [], seen = Object.create(null)
    if (!pv || !Array.isArray(pv.targets)) return out
    for (var ti = 0; ti < pv.targets.length; ti++) {
      var plan = pv.targets[ti]
      var items = plan && Array.isArray(plan.items) ? plan.items : []
      for (var ii = 0; ii < items.length; ii++) {
        var item = items[ii]
        var fields = item && Array.isArray(item.fields) ? item.fields : []
        for (var fi = 0; fi < fields.length; fi++) {
          var field = fields[fi]
          if (!fieldSelectable(field)) continue
          var selector = selectorFor(item, field)
          if (!seen[selector]) { seen[selector] = true; out.push(selector) }
        }
      }
    }
    return out
  }

  function previewHasChanges(pv) {
    if (!pv) return false
    if (pv.summary && typeof pv.summary.changes === 'number') return pv.summary.changes > 0
    return Array.isArray(pv.targets) && pv.targets.some(function (t) { return t && t.status === 'ready' })
  }

  var selectedFields = preview && syncMode === 'selective' ? selectedSelectors(preview, overrides) : []
  var selectedCount = selectedFields.length
  var hasChanges = previewHasChanges(preview)
  var canApply = !!preview && hasChanges && (syncMode === 'overwrite' || selectedCount > 0)

  function clearPreviewForChange() {
    setPreview(null)
    setOverrides({})
    setPreviewError('')
    setConfirm(null)
    setFeedback(null)
  }

  function changeSource(value) {
    if (busy || value === sourceId) return
    setSourceId(value)
    if (!spaceMode) {
      setTargetIds(function (list) { return list.filter(function (id) { return id !== value }) })
    }
    clearPreviewForChange()
  }

  function toggleTarget(id, checked) {
    if (busy || spaceMode) return
    setTargetIds(function (list) {
      var has = list.indexOf(id) >= 0
      if (checked === true && !has) return list.concat([id])
      if (checked === false && has) return list.filter(function (x) { return x !== id })
      return list
    })
    clearPreviewForChange()
  }

  function changeMode(next) {
    if (busy || next === syncMode) return
    setSyncMode(next === 'overwrite' ? 'overwrite' : 'selective')
    clearPreviewForChange()
  }

  function changeIncludeData(checked) {
    if (busy) return
    setIncludeData(checked === true)
    clearPreviewForChange()
  }

  function changeNames(value) {
    if (busy) return
    setNamesText(value)
    clearPreviewForChange()
  }

  function toggleSelector(selector, checked) {
    if (busy) return
    setOverrides(function (prev) {
      var next = Object.assign({}, prev)
      next[selector] = checked === true
      return next
    })
    setConfirm(null)
    setFeedback(null)
  }

  function selectAllFields(flag) {
    if (busy || !preview || syncMode !== 'selective') return
    var all = allSelectableSelectors(preview)
    var next = {}
    for (var i = 0; i < all.length; i++) next[all[i]] = flag === true
    setOverrides(next)
    setConfirm(null)
    setFeedback(null)
  }

  function basePayload(action) {
    var payload = { sourceId: sourceId, targetIds: effectiveTargetIds.slice(), action: action }
    var names = parseNamesInput()
    if (names.length) payload.names = names
    return payload
  }

  function buildPreviewPayload() {
    var payload = basePayload('preview')
    if (syncMode === 'overwrite') {
      payload.overwrite = true
      payload.includeData = includeData === true
    } else if (preview) {
      payload.fields = selectedFields.slice()
    } else {
      payload.includeData = includeData === true
    }
    return payload
  }

  function buildApplyPayload() {
    var payload = basePayload('apply')
    if (syncMode === 'overwrite') {
      payload.overwrite = true
      payload.includeData = includeData === true
    } else {
      payload.fields = selectedFields.slice()
    }
    return payload
  }

  async function runPreview() {
    if (lockRef.current || busy) return
    setConfirm(null)
    setFeedback(null)
    setPreviewError('')
    var req = requestRef.current
    if (typeof req !== 'function') {
      setPreviewError(tr('缺少请求函数，无法读取差异。', 'Request function is unavailable; differences cannot be loaded.'))
      return
    }
    if (!sourceId) {
      setPreviewError(tr('请选择来源。', 'Choose a source.'))
      return
    }
    if (!effectiveTargetIds.length) {
      setPreviewError(tr('请先选择至少一个目标空间。', 'Select at least one target workspace first.'))
      return
    }
    var payload = buildPreviewPayload()
    lockRef.current = true
    setBusy('preview')
    try {
      var res = normalizeResponse(await req('/center-sync', payload))
      if (!aliveRef.current) return
      if (!res || res.ok !== true || !Array.isArray(res.targets) || (res.action && res.action !== 'preview')) {
        setPreview(null)
        setOverrides({})
        setPreviewError((res && typeof res.error === 'string' && res.error) || tr('生成差异失败，请重试。', 'Could not generate differences. Try again.'))
        return
      }
      setPreview(res)
      setOverrides({})
      setPreviewError('')
      setConfirm(null)
    } catch (e) {
      if (aliveRef.current) {
        setPreview(null)
        setOverrides({})
        setPreviewError(errorText(e, tr('生成差异失败，请重试。', 'Could not generate differences. Try again.')))
      }
    } finally {
      lockRef.current = false
      if (aliveRef.current) setBusy('')
    }
  }

  function askApply() {
    if (lockRef.current || busy || !preview || !canApply) return
    var payload = buildApplyPayload()
    if (!payload.targetIds.length) return
    setFeedback(null)
    setConfirm({
      kind: 'apply',
      payload: payload,
      mode: syncMode,
      targetIds: payload.targetIds.slice(),
      fieldCount: syncMode === 'selective' ? selectedCount : null,
    })
  }

  async function confirmApply() {
    if (lockRef.current || !confirm || confirm.kind !== 'apply') return
    var req = requestRef.current
    if (typeof req !== 'function') {
      setFeedback({ kind: 'error', text: tr('缺少请求函数，无法应用同步。', 'Request function is unavailable; the sync cannot be applied.') })
      return
    }
    var payload = confirm.payload
    lockRef.current = true
    setBusy('apply')
    setFeedback(null)
    try {
      var res = normalizeResponse(await req('/center-sync', payload))
      if (!aliveRef.current) return
      if (!res || res.ok !== true || (res.action && res.action !== 'apply')) {
        var failId = res && typeof res.backupId === 'string' && res.backupId ? res.backupId : ''
        if (failId) setRollbackId(failId)
        setFeedback({
          kind: 'error',
          text: ((res && typeof res.error === 'string' && res.error) || tr('同步失败，未确认完成。', 'Sync failed; completion was not confirmed.')) + (failId ? ' · ' + tr('备份编号：', 'Backup ID: ') + failId : ''),
          targets: res && Array.isArray(res.targets) ? res.targets : undefined,
        })
        setConfirm(null)
        return
      }
      var backupId = typeof res.backupId === 'string' && res.backupId ? res.backupId : ''
      if (backupId) {
        setLastBackupId(backupId)
        setRollbackId(backupId)
      }
      var applied = res.summary && typeof res.summary.applied === 'number'
        ? res.summary.applied
        : (Array.isArray(res.targets) ? res.targets.filter(function (t) { return t && t.status === 'applied' }).length : 0)
      var unchanged = res.summary && typeof res.summary.unchanged === 'number' ? res.summary.unchanged : 0
      var msg
      if (res.changed === false) msg = tr('没有需要应用的更改。', 'Nothing needed to be applied.')
      else if (backupId) msg = tr('同步完成：已应用到 ' + applied + ' 个目标，' + unchanged + ' 个未变更。备份编号：', 'Sync complete: applied to ' + applied + ' target(s), ' + unchanged + ' unchanged. Backup ID: ') + backupId
      else msg = tr('同步完成。', 'Sync complete.')
      setFeedback({ kind: 'ok', text: msg, backupId: backupId, targets: res.targets, applied: applied, unchanged: unchanged })
      setPreview(null)
      setOverrides({})
      setPreviewError('')
      setConfirm(null)
    } catch (e) {
      if (aliveRef.current) {
        setFeedback({ kind: 'error', text: errorText(e, tr('同步请求失败。', 'The sync request failed.')) })
        setConfirm(null)
      }
    } finally {
      lockRef.current = false
      if (aliveRef.current) setBusy('')
    }
  }

  function askRollback(idOverride) {
    if (lockRef.current || busy) return
    var id = idOverride !== undefined && idOverride !== null ? String(idOverride).trim() : String(rollbackId || '').trim()
    if (idOverride !== undefined && idOverride !== null) setRollbackId(id)
    setFeedback(null)
    setConfirm({ kind: 'rollback', backupId: id })
  }

  async function confirmRollback() {
    if (lockRef.current || !confirm || confirm.kind !== 'rollback') return
    var req = requestRef.current
    if (typeof req !== 'function') {
      setFeedback({ kind: 'error', text: tr('缺少请求函数，无法回滚。', 'Request function is unavailable; rollback is not possible.') })
      return
    }
    var payload = { action: 'rollback' }
    if (confirm.backupId) payload.backupId = confirm.backupId
    lockRef.current = true
    setBusy('rollback')
    setFeedback(null)
    try {
      var res = normalizeResponse(await req('/center-sync', payload))
      if (!aliveRef.current) return
      if (!res || res.ok !== true || (res.action && res.action !== 'rollback')) {
        setFeedback({
          kind: 'error',
          text: (res && typeof res.error === 'string' && res.error) || tr('回滚失败，未确认恢复。', 'Rollback failed; restoration was not confirmed.'),
          targets: res && Array.isArray(res.targets) ? res.targets : undefined,
        })
        setConfirm(null)
        return
      }
      var restored = typeof res.restoredCount === 'number' ? res.restoredCount : 0
      setFeedback({
        kind: 'ok',
        text: tr('回滚完成：已恢复 ' + restored + ' 个目标。', 'Rollback complete: restored ' + restored + ' target(s).'),
        targets: res.targets,
        rollback: true,
      })
      if (confirm.backupId && lastBackupId === confirm.backupId) setLastBackupId('')
      setPreview(null)
      setOverrides({})
      setPreviewError('')
      setConfirm(null)
    } catch (e) {
      if (aliveRef.current) {
        setFeedback({ kind: 'error', text: errorText(e, tr('回滚请求失败。', 'The rollback request failed.')) })
        setConfirm(null)
      }
    } finally {
      lockRef.current = false
      if (aliveRef.current) setBusy('')
    }
  }

  function cancelConfirm() {
    if (busy) return
    setConfirm(null)
  }

  function groupLabel(group) {
    var map = {
      appSettings: tr('通用设置', 'App settings'),
      pluginConfig: tr('插件配置', 'Plugin config'),
      pluginData: tr('插件数据', 'Plugin data'),
      presets: tr('预设文件', 'Preset files'),
      context: tr('提示词与指令', 'Prompts & instructions'),
      templates: tr('模板', 'Templates'),
      prompts: tr('提示词方案', 'Prompt palette'),
      favorites: tr('模型收藏', 'Model favorites'),
    }
    return map[group] || String(group || '')
  }

  function changeLabel(change) {
    if (change === 'add') return tr('新增', 'Add')
    if (change === 'modify') return tr('修改', 'Modify')
    if (change === 'remove') return tr('移除', 'Remove')
    if (change === 'protected') return tr('受保护（不复制）', 'Protected (not copied)')
    if (change === 'same') return tr('一致', 'Same')
    return String(change || tr('未报告', 'Not reported'))
  }

  function changeTone(change) {
    if (change === 'add') return 'ok'
    if (change === 'modify') return 'accent'
    if (change === 'remove' || change === 'protected') return change === 'protected' ? 'warn' : 'bad'
    return 'muted'
  }

  function planStatusLabel(status) {
    if (status === 'ready') return tr('有变更', 'Changes')
    if (status === 'unchanged') return tr('无变更', 'No changes')
    return String(status || tr('未报告', 'Not reported'))
  }

  function reasonText(reason) {
    if (reason === 'same-source') return tr('来源与目标相同，不执行同步。', 'Source and target are the same; nothing is synced.')
    if (reason === 'no-matching-items') return tr('没有符合名称过滤或所选字段的项。', 'No items match the name filter or selected fields.')
    return typeof reason === 'string' ? reason : ''
  }

  function outcomeLabel(status) {
    if (status === 'restored') return tr('已恢复', 'Restored')
    if (status === 'unchanged') return tr('未变化', 'Unchanged')
    if (status === 'conflict') return tr('冲突', 'Conflict')
    if (status === 'applied') return tr('已应用', 'Applied')
    if (status === 'failed') return tr('失败', 'Failed')
    return String(status || tr('未报告', 'Not reported'))
  }

  function num(value) {
    return typeof value === 'number' && isFinite(value) ? value : 0
  }

  function pill(text, tone, role) {
    return h('span', { className: 'dshws-sync-pill', 'data-tone': tone || 'muted', 'data-sync-role': role || undefined }, text)
  }

  function renderTargetOptions() {
    if (spaceMode) {
      return h('div', { className: 'dshws-sync-fixed', 'data-sync-fixed-target': spaceId },
        h('strong', null, spaceLabel(spaceId)),
        h('span', { className: 'dshws-sync-muted' }, tr('空间设置内只允许拉取到当前空间，不能选择其他目标。', 'Workspace settings can only pull into this workspace; other targets cannot be selected.')))
    }
    if (spacesLoading && targetOptions.length === 0) {
      return h('div', { role: 'status', className: 'dshws-sync-muted', 'data-sync-spaces-loading': true }, tr('正在读取工作空间列表…', 'Loading workspaces…'))
    }
    if (!targetOptions.length) {
      return h('div', { className: 'dshws-sync-empty-inline', role: 'status', 'data-sync-targets-empty': true },
        tr('暂无可作为目标的普通空间；主界面不能作为同步目标。', 'No target workspaces are available; Main cannot be a sync target.'))
    }
    return h(React.Fragment, null,
      h('div', { className: 'dshws-sync-target-list' }, targetOptions.map(function (t) {
        var checked = targetIds.indexOf(t.id) >= 0
        return h('label', { key: t.id, className: 'dshws-sync-check', 'data-checked': checked ? 'true' : 'false' },
          h('input', {
            type: 'checkbox',
            'data-sync-target': t.id,
            checked: checked,
            disabled: !!busy,
            onChange: function (e) { toggleTarget(t.id, e.target.checked) },
          }),
          h('span', null, t.name, t.name !== t.id ? h('span', null, ' ', h('code', null, t.id)) : null))
      })),
      targetIds.length === 0 ? h('p', { className: 'dshws-sync-muted', 'data-sync-target-hint': true }, tr('请选择至少一个目标空间后再预览差异。', 'Select at least one target workspace before previewing differences.')) : null)
  }

  function renderFieldRow(plan, item, field, targetName) {
    var selector = selectorFor(item, field)
    var selectable = fieldSelectable(field)
    var checked = selectable ? isFieldChecked(item, field, overrides) : false
    var itemTitle = item.name || item.label || item.id || ''
    var label = tr('同步字段：', 'Sync field: ') + targetName + ' · ' + itemTitle + ' · ' + (field.path || tr('整项', 'whole item'))
    return h('div', { key: field.path || 'whole', className: 'dshws-sync-field-row', 'data-sync-field-row': selector },
      syncMode === 'selective' && selectable ? h('input', {
        type: 'checkbox',
        'data-sync-field': selector,
        'data-sync-for': String(plan.id),
        'aria-label': label,
        checked: checked,
        disabled: !!busy,
        onChange: function (e) { toggleSelector(selector, e.target.checked) },
      }) : null,
      h('code', null, field.path || tr('整项', 'whole item')),
      pill(changeLabel(field.change), changeTone(field.change), 'field-change'),
      syncMode === 'overwrite' && selectable && field.selected === true
        ? h('span', { className: 'dshws-sync-muted' }, tr('将覆盖', 'Will overwrite'))
        : null)
  }

  function renderPlan(plan) {
    var pid = String(plan.id !== undefined && plan.id !== null ? plan.id : '')
    var name = plan.name || spaceLabel(pid)
    var items = Array.isArray(plan.items) ? plan.items : []
    var visibleItems = []
    for (var i = 0; i < items.length; i++) {
      var item = items[i]
      if (!item || typeof item !== 'object') continue
      var fields = Array.isArray(item.fields) ? item.fields : []
      var visibleFields = fields.filter(function (f) { return f && f.change !== 'same' })
      if (!visibleFields.length) continue
      visibleItems.push({ item: item, fields: visibleFields })
    }
    var c = plan.counts || {}
    return h('article', { key: pid, className: 'dshws-sync-plan', 'data-sync-plan': pid, 'data-sync-plan-status': plan.status || '' },
      h('div', { className: 'dshws-sync-plan-head' },
        h('div', { className: 'dshws-sync-plan-title' },
          h('strong', null, name),
          name !== pid ? h('code', null, pid) : null,
          pill(planStatusLabel(plan.status), plan.status === 'ready' ? 'accent' : 'muted', 'plan-status')),
        plan.counts ? h('div', { className: 'dshws-sync-muted', 'data-sync-role': 'plan-counts' },
          tr('新增 ' + num(c.add) + ' · 修改 ' + num(c.modify) + ' · 移除 ' + num(c.remove) + ' · 受保护 ' + num(c.protected),
            'Add ' + num(c.add) + ' · Modify ' + num(c.modify) + ' · Remove ' + num(c.remove) + ' · Protected ' + num(c.protected))) : null),
      visibleItems.length === 0
        ? h('div', { className: 'dshws-sync-empty-inline', role: 'status', 'data-sync-plan-empty': true },
          reasonText(plan.reason) || tr('此目标没有可显示的差异项。', 'No differences to show for this target.'))
        : h('div', { className: 'dshws-sync-items' }, visibleItems.map(function (entry, itemIndex) {
          var item = entry.item
          var title = item.name || item.label || item.id || tr('未命名项', 'Unnamed item')
          var secondary = item.label && item.label !== title ? String(item.label) : ''
          var idText = item.id !== undefined && item.id !== null && String(item.id) !== title && String(item.id) !== secondary ? String(item.id) : ''
          return h('div', {
            key: (item.group || '') + '|' + slugOf(item) + '|' + itemIndex,
            className: 'dshws-sync-item',
            'data-sync-item': pid + '|' + (item.group || '') + '|' + slugOf(item),
          },
            h('div', { className: 'dshws-sync-item-head' },
              h('strong', null, title),
              pill(groupLabel(item.group), 'muted', 'group'),
              secondary ? h('code', null, secondary) : null,
              idText ? h('code', null, idText) : null,
              pill(changeLabel(item.change), changeTone(item.change), 'item-change')),
            h('div', { className: 'dshws-sync-fields' }, entry.fields.map(function (field) {
              return renderFieldRow(plan, item, field, name)
            })))
        })))
  }

  function renderTargetNames(ids) {
    return ids.map(function (id) { return spaceLabel(id) }).join(tr('、', ', '))
  }

  function renderApplyConfirm() {
    if (!confirm || confirm.kind !== 'apply') return null
    var names = renderTargetNames(confirm.targetIds || [])
    var overwrite = confirm.mode === 'overwrite'
    var detail = overwrite
      ? tr('将用“' + sourceLabel(sourceId) + '”覆盖 ' + (confirm.targetIds || []).length + ' 个目标（' + names + '）的可迁移配置，并在写入前自动备份。端口、身份、凭据与托管块仍受保护；模板、提示词方案与收藏不包含在覆盖模式中。',
        'Overwrite migratable configuration on ' + (confirm.targetIds || []).length + ' target(s) (' + names + ') from “' + sourceLabel(sourceId) + '”, after an automatic backup. Ports, identity, credentials and managed blocks stay protected; templates, prompt palettes and favorites are not included in overwrite mode.')
      : tr('将向 ' + (confirm.targetIds || []).length + ' 个目标（' + names + '）应用 ' + num(confirm.fieldCount) + ' 个选中的字段。写入前会自动备份；未选中的本地改动、凭据、端口、身份与托管块不会复制。',
        'Apply ' + num(confirm.fieldCount) + ' selected field(s) to ' + (confirm.targetIds || []).length + ' target(s) (' + names + '). An automatic backup is taken first; unselected local changes, credentials, ports, identity and managed blocks are not copied.')
    return h('div', { className: 'dshws-sync-confirm', role: 'region', 'aria-label': tr('确认应用同步', 'Confirm applying sync'), 'data-sync-confirm': 'apply' },
      h('strong', null, overwrite ? tr('确认备份并覆盖这些目标？', 'Back up and overwrite these targets?') : tr('确认应用这些差异？', 'Apply these differences?')),
      h('p', null, detail),
      h('div', { className: 'dshws-sync-actions' },
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-sync-action': 'confirm-apply', disabled: !!busy,
          onClick: confirmApply,
        }, busy === 'apply' ? tr('正在应用…', 'Applying…') : (overwrite ? tr('确认覆盖并备份', 'Overwrite after backup') : tr('确认应用', 'Confirm apply'))),
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-sync-action': 'cancel-confirm', disabled: !!busy,
          onClick: cancelConfirm,
        }, tr('取消', 'Cancel'))))
  }

  function renderOutcomes(list) {
    if (!Array.isArray(list) || !list.length) return null
    return h('ul', { className: 'dshws-sync-outcomes', 'data-sync-outcomes': true }, list.map(function (t, index) {
      if (!t || typeof t !== 'object') return null
      var id = t.id !== undefined && t.id !== null ? String(t.id) : ('target-' + index)
      var name = t.name || spaceLabel(id)
      return h('li', { key: id + '|' + index, 'data-sync-outcome': id },
        name + ' · ' + outcomeLabel(t.status) + (t.reason ? ' · ' + String(t.reason) : ''))
    }))
  }

  function renderPreview() {
    if (!preview) return null
    var src = preview.source && typeof preview.source === 'object' ? preview.source : { id: sourceId, name: sourceLabel(sourceId) }
    var srcName = src.name || sourceLabel(src.id)
    var targetsList = Array.isArray(preview.targets) ? preview.targets : []
    var targetNames = targetsList.map(function (t) { return t.name || spaceLabel(t.id) }).join(tr('、', ', '))
    var summary = preview.summary && typeof preview.summary === 'object' ? preview.summary : {}
    var protectedFields = typeof summary.protectedFields === 'number' ? summary.protectedFields : 0
    return h('section', { className: 'dshws-sync-preview', 'data-sync-preview': true, 'aria-label': tr('差异预览', 'Difference preview') },
      h('div', { className: 'dshws-sync-preview-head' },
        h('div', null,
          h('h3', null, tr('差异预览', 'Difference preview')),
          h('p', { className: 'dshws-sync-muted', 'data-sync-role': 'summary' }, tr('来源：', 'Source: ') + srcName + ' → ' + tr('目标：', 'Targets: ') + targetNames)),
        pill(tr('只读预览 · 不回显配置值', 'Read-only preview · no values shown'), 'accent', 'preview-kind')),
      h('div', { className: 'dshws-sync-counts' },
        pill(tr('目标 ' + num(summary.targets), 'Targets ' + num(summary.targets)), 'muted', 'count-targets'),
        pill(tr('有变更 ' + num(summary.changes), 'With changes ' + num(summary.changes)), num(summary.changes) > 0 ? 'accent' : 'muted', 'count-changes'),
        pill(tr('无变更 ' + num(summary.unchanged), 'No changes ' + num(summary.unchanged)), 'muted', 'count-unchanged'),
        pill(tr('受保护字段 ' + protectedFields, 'Protected fields ' + protectedFields), protectedFields > 0 ? 'warn' : 'muted', 'count-protected')),
      syncMode === 'selective' ? h('div', { className: 'dshws-sync-toolbar' },
        h('span', { className: 'dshws-sync-muted', 'data-sync-role': 'selection-count' }, tr('已选 ' + selectedCount + ' 个字段', selectedCount + ' field(s) selected')),
        h('div', { className: 'dshws-sync-actions' },
          h('button', {
            type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-sync-action': 'select-all', disabled: !!busy,
            onClick: function () { selectAllFields(true) },
          }, tr('全选可同步项', 'Select all syncable')),
          h('button', {
            type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-sync-action': 'clear-selection', disabled: !!busy,
            onClick: function () { selectAllFields(false) },
          }, tr('清除选择', 'Clear selection')))) : h('p', { className: 'dshws-sync-muted' }, tr('覆盖模式将按来源覆盖下列可迁移项；受保护项不会写入。模板、提示词方案与收藏请切换到按字段勾选模式单独选择。', 'Overwrite mode replaces the migratable items below from the source; protected items are never written. For templates, prompt palettes or favorites, switch to Pick fields and select them explicitly.')),
      h('div', { className: 'dshws-sync-plans' }, targetsList.length > 0
        ? targetsList.map(renderPlan)
        : h('div', { className: 'dshws-sync-empty-inline', role: 'status', 'data-sync-plans-empty': true }, tr('没有目标结果。', 'No target results.'))),
      renderApplyConfirm(),
      h('div', { className: 'dshws-sync-apply' },
        h('span', { className: 'dshws-sync-muted', 'data-sync-role': 'apply-hint' },
          !canApply
            ? (hasChanges ? tr('请至少勾选一个可同步字段。', 'Select at least one syncable field.') : tr('没有可应用的变更。', 'No changes to apply.'))
            : (syncMode === 'overwrite'
              ? tr('将覆盖可迁移配置，写入前自动备份。', 'Migratable configuration will be overwritten after an automatic backup.')
              : tr('只应用勾选的字段，未选中的本地改动会保留。', 'Only checked fields are applied; unselected local changes stay.'))),
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-sync-action': 'apply',
          disabled: !!busy || !canApply || !!(confirm && confirm.kind === 'apply'), onClick: askApply,
        }, syncMode === 'overwrite' ? tr('备份并覆盖…', 'Back up and overwrite…') : tr('应用选中项…', 'Apply selected…'))))
  }

  function renderRollbackConfirm() {
    if (!confirm || confirm.kind !== 'rollback') return null
    var id = typeof confirm.backupId === 'string' ? confirm.backupId : ''
    return h('div', { className: 'dshws-sync-confirm', role: 'region', 'aria-label': tr('确认回滚', 'Confirm rollback'), 'data-sync-confirm': 'rollback' },
      h('strong', null, id ? tr('确认回滚这个备份？', 'Roll back this backup?') : tr('确认回滚最近一次备份？', 'Roll back the latest backup?')),
      id ? h('p', null, tr('备份编号：', 'Backup ID: '), h('code', null, id)) : null,
      h('p', { className: 'dshws-sync-muted' }, tr('若目标配置在同步后又被修改，服务端会报告冲突并停止回滚，不会强行覆盖或部分恢复。', 'If target configuration changed after the sync, the server reports a conflict and stops; nothing is overwritten or partially restored.')),
      h('div', { className: 'dshws-sync-actions' },
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-sync-action': 'confirm-rollback', disabled: !!busy,
          onClick: confirmRollback,
        }, busy === 'rollback' ? tr('正在回滚…', 'Rolling back…') : tr('确认回滚', 'Confirm rollback')),
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-sync-action': 'cancel-confirm', disabled: !!busy,
          onClick: cancelConfirm,
        }, tr('取消', 'Cancel'))))
  }

  return h('section', {
    className: 'dshws-next dshws-next-stack dshws-sync-root',
    'data-sync-root': true,
    'data-sync-space': spaceMode ? spaceId : '',
    'aria-busy': busy || spacesLoading ? true : undefined,
    'aria-label': tr('配置同步', 'Configuration sync'),
  },
    h('style', { key: 'sync-style' }, SYNC_CSS),
    h('div', { className: 'dshws-next-head dshws-sync-head' },
      h('div', { className: 'dshws-card-body' },
        h('h2', null, tr('配置同步', 'Configuration sync')),
        h('p', { className: 'dshws-next-muted' }, tr('比较来源与目标的可迁移配置差异，按字段勾选并保留本地未选改动；覆盖前自动备份，可回滚。差异只显示字段路径与变更类型，不回显配置值或凭据。', 'Compare migratable configuration between a source and its targets. Pick fields to keep unselected local changes; overwrites are backed up and can be rolled back. Diffs show field paths and change kinds only—never values or credentials.')),
        h('div', { className: 'dshws-sync-context' },
          h('span', { className: 'dshws-badge', 'data-sync-role': 'mode' }, spaceMode
            ? tr('当前空间：', 'Current workspace: ') + spaceLabel(spaceId) + ' · ' + tr('仅拉取到本空间', 'pull to this workspace only')
            : tr('大厅视图 · 可向多个空间推送；主界面不可作为目标', 'Hall view · push to one or more workspaces; Main cannot be a target')))))
    ,
    feedback ? h('div', {
      role: feedback.kind === 'error' ? 'alert' : 'status',
      className: (feedback.kind === 'error' ? 'dshws-next-error ' : 'dshws-next-notice ') + 'dshws-sync-feedback',
      'data-sync-feedback': feedback.kind,
    }, h('div', { className: 'dshws-sync-feedback-body' },
      h('span', { className: 'dshws-sync-feedback-text', 'data-sync-role': 'feedback-text' }, feedback.text),
      renderOutcomes(feedback.targets),
      feedback.kind === 'ok' && feedback.backupId ? h('div', { className: 'dshws-sync-actions' },
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-sync-action': 'undo-last', disabled: !!busy,
          onClick: function () { askRollback(feedback.backupId) },
        }, tr('撤销刚应用的同步…', 'Undo last sync…'))) : null)) : null
    ,
    h('section', { className: 'dshws-sync-card', 'data-sync-form': true, 'aria-label': tr('同步范围与差异', 'Sync scope and differences') },
      h('div', { className: 'dshws-sync-grid' },
        h('label', { className: 'dshws-sync-field' },
          h('span', null, tr('来源', 'Source')),
          h('select', {
            className: 'dshws-select', 'data-sync-source': true, value: sourceId, disabled: !!busy,
            'aria-label': tr('选择配置来源', 'Choose configuration source'),
            onChange: function (e) { changeSource(e.target.value) },
          }, sourceOptions.map(function (o) {
            var extra = o.id !== 'main' && o.id !== 'default' && o.id !== 'blank' && o.label !== o.id ? ' (' + o.id + ')' : ''
            return h('option', { key: o.id, value: o.id }, o.label + extra)
          })))),
      h('fieldset', { className: 'dshws-sync-fieldset' },
        h('legend', null, tr('目标空间', 'Target workspaces')),
        renderTargetOptions()),
      h('fieldset', { className: 'dshws-sync-fieldset' },
        h('legend', null, tr('同步方式', 'Sync mode')),
        h('div', { className: 'dshws-sync-mode-list' },
          h('label', { className: 'dshws-sync-mode', 'data-checked': syncMode === 'selective' ? 'true' : 'false' },
            h('input', {
              type: 'radio', name: radioName, 'data-sync-mode': 'selective', checked: syncMode === 'selective', disabled: !!busy,
              onChange: function () { changeMode('selective') },
            }),
            h('span', null,
              h('strong', null, tr('按字段勾选', 'Pick fields')),
              h('span', null, tr('只同步勾选的差异字段，保留本地未选改动；模板、方案与收藏可单独勾选。', 'Sync only checked differing fields and keep unselected local changes; templates, prompt palettes and favorites can be selected separately.')))),
          h('label', { className: 'dshws-sync-mode', 'data-checked': syncMode === 'overwrite' ? 'true' : 'false' },
            h('input', {
              type: 'radio', name: radioName, 'data-sync-mode': 'overwrite', checked: syncMode === 'overwrite', disabled: !!busy,
              onChange: function () { changeMode('overwrite') },
            }),
            h('span', null,
              h('strong', null, tr('一键覆盖可迁移配置', 'Overwrite migratable configuration')),
              h('span', null, tr('先自动备份，再按来源覆盖可迁移配置；端口、身份、凭据与托管块仍受保护。单列数据不随覆盖。', 'Take an automatic backup, then overwrite migratable configuration from the source; ports, identity, credentials and managed blocks stay protected. Separate data is excluded.')))))),
      h('div', { className: 'dshws-sync-options' },
        h('label', { className: 'dshws-sync-check', 'data-checked': includeData ? 'true' : 'false' },
          h('input', {
            type: 'checkbox', 'data-sync-option': 'includeData', checked: includeData, disabled: !!busy,
            onChange: function (e) { changeIncludeData(e.target.checked) },
          }),
          h('span', null, tr('包含插件数据（默认关闭；预览后仍可逐项取消）', 'Include plugin data (off by default; individual fields can still be unchecked after preview)'))),
        h('details', { className: 'dshws-sync-details' },
          h('summary', null, tr('高级：按名称过滤（names）', 'Advanced: filter by name (names)')),
          h('label', { className: 'dshws-sync-field' },
            h('span', null, tr('只处理名称匹配的配置项', 'Only process matching item names')),
            h('input', {
              type: 'text', className: 'dshws-input', 'data-sync-names': true, value: namesText, disabled: !!busy,
              placeholder: tr('留空为全部；逗号分隔，例如 locale, @example/hello', 'Empty means all; comma-separated, e.g. locale, @example/hello'),
              onChange: function (e) { changeNames(e.target.value) },
            })),
          h('p', { className: 'dshws-sync-hint' }, tr('过滤不会扩大所选字段；模板、方案与收藏仍需显式勾选。', 'Filtering never widens selected fields; templates, prompt palettes and favorites still require explicit selection.')))),
      h('div', { className: 'dshws-sync-actions' },
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-sync-action': 'preview',
          disabled: !!busy || effectiveTargetIds.length === 0 || !sourceId, onClick: runPreview,
        }, busy === 'preview' ? tr('正在生成差异…', 'Generating differences…') : tr('预览差异', 'Preview differences')),
        preview ? h('span', { className: 'dshws-sync-muted' }, tr('修改字段勾选后可再次预览以刷新差异；应用前请确认。', 'After changing field checkboxes you may preview again to refresh; confirm before applying.')) : null))
    ,
    previewError ? h('div', { role: 'alert', className: 'dshws-next-error dshws-sync-alert', 'data-sync-preview-error': true },
      h('span', null, previewError),
      h('button', {
        type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-sync-action': 'retry-preview', disabled: !!busy || effectiveTargetIds.length === 0, onClick: runPreview,
      }, tr('重试', 'Retry'))) : null
    ,
    renderPreview()
    ,
    h('section', { className: 'dshws-sync-card', 'data-sync-rollback-section': true, 'aria-label': tr('回滚', 'Rollback') },
      h('h3', null, tr('回滚', 'Rollback')),
      h('p', { className: 'dshws-sync-muted' }, tr('每次应用前服务端都会生成备份。应用成功后可直接点“撤销刚应用的同步”，也可输入备份编号回滚到更早的同步前状态；同步后配置若又被修改，服务端会报告冲突并停止，不会部分恢复。', 'The server creates a backup before every apply. After a successful apply, use “Undo last sync” or enter an earlier backup ID to roll back; if configuration changed after the sync, the server reports a conflict and stops without partial restoration.')),
      lastBackupId ? h('div', { className: 'dshws-sync-muted', 'data-sync-role': 'last-backup' }, tr('最近应用的备份：', 'Last applied backup: '), h('code', null, lastBackupId)) : null,
      h('div', { className: 'dshws-sync-rollback-row' },
        h('label', { className: 'dshws-sync-field' },
          h('span', null, tr('备份编号（可选）', 'Backup ID (optional)')),
          h('input', {
            type: 'text', className: 'dshws-input', 'data-sync-rollback-id': true, value: rollbackId, disabled: !!busy,
            placeholder: tr('留空回滚最新备份', 'Leave empty to roll back the latest backup'),
            'aria-label': tr('备份编号', 'Backup ID'),
            onChange: function (e) {
              setRollbackId(e.target.value)
              if (confirm && confirm.kind === 'rollback') setConfirm(null)
            },
          })),
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-sync-action': 'rollback', disabled: !!busy || !requestRef.current,
          onClick: function () { askRollback() },
        }, tr('回滚…', 'Roll back…'))),
      renderRollbackConfirm())
  )
}

      function roleText(zh, en) { return store.state.lang === 'en' ? en : zh }

      // >>> phase2 inlined panels (tools/instance-panel.inc + tools/resource-panel.inc)
// Instance policy panel and creation chooser.
// Classic client fragment: no import/export, no globals, no top-level variables.
// Inline into the lib/client.js factory, where h, React and roleText are in scope.

function _dshwsIpGateValues() { return ['off', 'builtin', 'external', 'auto'] }

function _dshwsIpFeatureDefaults(legacy) {
  if (legacy) return { guide: true, context: true, gate: 'auto', ledger: 'auto', hub: 'auto', preset: 'auto', roles: true, knowledge: true, flows: true, preferences: true }
  return { guide: true, context: false, gate: 'off', ledger: 'off', hub: 'off', preset: 'off', roles: false, knowledge: false, flows: false, preferences: false }
}

function _dshwsIpNormalizeFeatures(raw, legacy) {
  var base = _dshwsIpFeatureDefaults(legacy)
  var src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  var out = {}
  var bools = ['guide', 'context', 'roles', 'knowledge', 'flows', 'preferences']
  var gates = ['gate', 'ledger', 'hub', 'preset']
  var allowed = _dshwsIpGateValues()
  var i, key
  for (i = 0; i < bools.length; i++) {
    key = bools[i]
    out[key] = typeof src[key] === 'boolean' ? src[key] : base[key]
  }
  for (i = 0; i < gates.length; i++) {
    key = gates[i]
    out[key] = allowed.indexOf(src[key]) >= 0 ? src[key] : base[key]
  }
  // Stable, documented key order (the unified features shape).
  return {
    guide: out.guide, context: out.context, gate: out.gate, ledger: out.ledger, hub: out.hub,
    preset: out.preset, roles: out.roles, knowledge: out.knowledge, flows: out.flows, preferences: out.preferences
  }
}

function _dshwsIpNormalizePolicy(raw, main) {
  var src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  var legacy = src.legacy === true
  var features = _dshwsIpNormalizeFeatures(src.features, legacy)
  if (main) return { features: features, legacy: legacy }
  var outbound = ['self', 'collab', 'manage'].indexOf(src.outbound) >= 0 ? src.outbound : (legacy ? 'manage' : 'collab')
  var inbound = ['open', 'protected', 'hidden'].indexOf(src.inbound) >= 0 ? src.inbound : 'open'
  return { outbound: outbound, inbound: inbound, features: features, legacy: legacy }
}

// Only the unified stored field is posted / emitted. `legacy` is a read-side marker.
function _dshwsIpPolicyPayload(policy, main) {
  var features = _dshwsIpNormalizeFeatures(policy && policy.features, !!(policy && policy.legacy === true))
  if (main) return { features: features }
  return { outbound: policy.outbound, inbound: policy.inbound, features: features }
}

function _dshwsIpOutboundDefs(tr) {
  return [
    { value: 'self', title: tr('仅自己', 'Self only'),
      desc: tr('不参与跨空间管理；仍可查询公共池并把资源引入本实例。', 'No cross-workspace management. You can still browse the shared pool and bring resources into this instance.') },
    { value: 'collab', title: tr('跨空间协作', 'Collaborate across workspaces'),
      desc: tr('可读取获准内容、发起与接受委托、维护公共池；不能管理其他实例。', 'Read permitted content, send and accept delegations and maintain the shared pool; cannot manage other instances.') },
    { value: 'manage', title: tr('协作和管理', 'Collaborate and manage'),
      desc: tr('包含协作能力，并可按目标实例的权限进行跨实例管理。', 'Includes collaboration and allows cross-instance management subject to each target instance’s permissions.') }
  ]
}

function _dshwsIpInboundDefs(tr) {
  return [
    { value: 'open', title: tr('普通', 'Open'),
      desc: tr('其他实例可按其权限读取与协作。', 'Other instances can read and collaborate according to their permissions.') },
    { value: 'protected', title: tr('防改', 'Protected'),
      desc: tr('保留正常读取与协作，拒绝来自外部的改动。', 'Keeps normal reading and collaboration; rejects changes from other instances.') },
    { value: 'hidden', title: tr('隐身', 'Hidden'),
      desc: tr('其他 AI 只能看到名称和隐身标记，不能读取、改动或委托；人在本地仍可管理。', 'Other AIs see only the name and a hidden marker and cannot read, change or delegate to it. You can still manage it locally.') }
  ]
}

function _dshwsIpGateOptions(tr) {
  return [
    { value: 'off', label: tr('关闭', 'Off') },
    { value: 'builtin', label: tr('内置', 'Built-in') },
    { value: 'external', label: tr('外置', 'External plugin') },
    { value: 'auto', label: tr('自动（优先外置）', 'Auto (prefer external)') }
  ]
}

function _dshwsIpFeatureDefs(tr) {
  return [
    { key: 'guide', kind: 'boolean', title: tr('管理指南与路由提示', 'Management guide & routing hints'),
      desc: tr('按本实例实际权限精简保留；可单独关闭。', 'Kept and tailored to this instance’s actual permissions; can be turned off on its own.') },
    { key: 'context', kind: 'boolean', title: tr('空间与会话上下文', 'Workspace & session context'),
      desc: tr('向对话追加本实例的指令、来源与上下文增强。关闭后不额外注入，仍可在设置中只读查看已生效内容。', 'Adds this instance’s instructions, sources and context to chats. When off, nothing extra is injected; effective content stays available read-only in settings.') },
    { key: 'gate', kind: 'gate', title: tr('工具门控', 'Tool gate'),
      desc: tr('控制本实例可用与可见的工具组和 MCP。默认不接管。', 'Controls which tool groups and MCP servers this instance can see and use. Not attached by default.') },
    { key: 'ledger', kind: 'gate', title: tr('项目台账', 'Project ledger'),
      desc: tr('为本实例的项目维护记忆台账；没有台账的项目不会自动创建，需手动初始化。', 'Memory ledgers for this instance’s projects. Projects without a ledger are not initialized automatically.') },
    { key: 'hub', kind: 'gate', title: tr('会话中枢', 'Session hub'),
      desc: tr('内置或外置的会话中枢增强。', 'Built-in or external Session Hub enhancement.') },
    { key: 'preset', kind: 'gate', title: tr('预设切换', 'Preset switching'),
      desc: tr('按实例切换官方或自建预设。', 'Switches official or custom presets per instance.') },
    { key: 'roles', kind: 'boolean', title: tr('个人角色', 'Personal roles'),
      desc: tr('在本实例内为对话选择角色与偏好。', 'Choose roles and preferences for chats in this instance.') },
    { key: 'knowledge', kind: 'boolean', title: tr('知识库', 'Knowledge'),
      desc: tr('启用工作台的知识与资料模块。', 'Enables the workbench knowledge and reference module.') },
    { key: 'flows', kind: 'boolean', title: tr('工作流', 'Workflows'),
      desc: tr('启用工作台的流程与技能编排模块。', 'Enables the workbench flow and skill orchestration module.') },
    { key: 'preferences', kind: 'boolean', title: tr('偏好与经验', 'Preferences & experience'),
      desc: tr('启用工作台的个人偏好与经验条目。', 'Enables the workbench entries for personal preferences and experience.') }
  ]
}

function InstancePolicyPanel(props) {
  props = props || {}
  var tr = roleText
  var main = !props.spaceId || props.spaceId === 'main'
  var controlled = typeof props.onChange === 'function'
  var uid = React.useId()
  var fromProps = props.initial !== undefined && props.initial !== null ? _dshwsIpNormalizePolicy(props.initial, main) : null

  var storedHook = React.useState(function () { return fromProps })
  var stored = storedHook[0], setStored = storedHook[1]
  var statusHook = React.useState(function () {
    return { loading: !controlled && !fromProps, loadError: '', saveError: '', notice: '', saving: false }
  })
  var status = statusHook[0], setStatus = statusHook[1]
  var dirtyHook = React.useState(false)
  var dirty = dirtyHook[0], setDirty = dirtyHook[1]
  var attemptHook = React.useState(0)
  var attempt = attemptHook[0], setAttempt = attemptHook[1]

  React.useEffect(function () {
    if (controlled) return undefined
    var alive = true
    var request = props.request
    setStatus(function (prev) { return Object.assign({}, prev, { loading: true, loadError: '' }) })
    if (typeof request !== 'function') {
      setStatus(function (prev) { return Object.assign({}, prev, { loading: false, loadError: tr('策略服务不可用。', 'Policy service unavailable.') }) })
      return function () { alive = false }
    }
    Promise.resolve().then(function () { return request('/instance-policy') }).then(function (res) {
      if (!alive) return
      if (!res || res.ok === false || !res.policy || typeof res.policy !== 'object') {
        var msg = res && typeof res.error === 'string' && res.error ? res.error : tr('读取策略失败，请重试。', 'Could not load the policy. Try again.')
        setStatus(function (prev) { return Object.assign({}, prev, { loading: false, loadError: msg }) })
        return
      }
      setStored(_dshwsIpNormalizePolicy(res.policy, main))
      setDirty(false)
      setStatus(function (prev) { return Object.assign({}, prev, { loading: false, loadError: '', saveError: '', notice: '' }) })
    }, function (err) {
      if (!alive) return
      var msg = err && err.message ? String(err.message) : tr('读取策略失败，请重试。', 'Could not load the policy. Try again.')
      setStatus(function (prev) { return Object.assign({}, prev, { loading: false, loadError: msg }) })
    })
    return function () { alive = false }
  }, [controlled, main, attempt, props.spaceId])

  var policy = controlled ? (fromProps || _dshwsIpNormalizePolicy(null, main)) : stored
  var legacy = !!(policy && policy.legacy === true)
  var saving = controlled ? false : !!status.saving
  var loading = controlled ? false : !!status.loading

  function update(patch) {
    if (!policy) return
    var next = Object.assign({}, policy, patch)
    if (patch && patch.features) next.features = Object.assign({}, patch.features)
    // Controlled mode is the creation wizard: any edit produces a new policy, not a legacy marker.
    if (controlled) { props.onChange(Object.assign({}, next, { legacy: false })); return }
    setStored(next)
    setDirty(true)
    setStatus(function (prev) { return Object.assign({}, prev, { saveError: '', notice: '' }) })
  }

  function setFeature(key, value) {
    if (!policy) return
    if (key === 'guide' || key === 'context' || key === 'roles' || key === 'knowledge' || key === 'flows' || key === 'preferences') value = value === true
    else value = _dshwsIpGateValues().indexOf(value) >= 0 ? value : 'off'
    var features = Object.assign({}, policy.features)
    features[key] = value
    update({ features: features })
  }

  function setOutbound(value) {
    if (main || !policy || ['self', 'collab', 'manage'].indexOf(value) < 0) return
    update({ outbound: value })
  }

  function setInbound(value) {
    if (main || !policy || ['open', 'protected', 'hidden'].indexOf(value) < 0) return
    update({ inbound: value })
  }

  async function save() {
    if (controlled || saving || !policy) return
    var request = props.request
    if (typeof request !== 'function') {
      setStatus(function (prev) { return Object.assign({}, prev, { saving: false, saveError: tr('策略服务不可用。', 'Policy service unavailable.') }) })
      return
    }
    var payload = _dshwsIpPolicyPayload(policy, main)
    setStatus(function (prev) { return Object.assign({}, prev, { saving: true, saveError: '', notice: '' }) })
    try {
      var res = await request('/instance-policy', { instancePolicy: payload })
      if (!res || res.ok === false) {
        var fail = res && typeof res.error === 'string' && res.error ? res.error : tr('保存失败，请重试。', 'Could not save. Please try again.')
        setStatus(function (prev) { return Object.assign({}, prev, { saving: false, saveError: fail }) })
        return
      }
      var saved = res.policy && typeof res.policy === 'object' ? res.policy : payload
      setStored(_dshwsIpNormalizePolicy(saved, main))
      setDirty(false)
      var message = typeof res.message === 'string' && res.message ? res.message : tr('已保存。', 'Saved.')
      if (res.needsReload) message += ' ' + tr('部分改动需手动重载后生效。', 'Some changes take effect after you reload manually.')
      setStatus(function (prev) { return Object.assign({}, prev, { saving: false, loadError: '', saveError: '', notice: message }) })
    } catch (err) {
      var message = err && err.message ? String(err.message) : tr('保存失败，请重试。', 'Could not save. Please try again.')
      setStatus(function (prev) { return Object.assign({}, prev, { saving: false, saveError: message }) })
    }
  }

  var title = main ? tr('主端增强设置', 'Main app enhancements') : tr('实例策略', 'Instance policy')
  var subtitle = main
    ? tr('主端始终共享自己的所有资源。这里只开放增强与指南开关，对外权限与入站保护不在此修改。', 'The main app always shares everything it owns. Only enhancements and guide switches are editable here; outbound permissions and inbound protection are not changed here.')
    : tr('决定本实例能对外做什么、别人能对它做什么，以及启用哪些增强。运行模式（普通或隔离）不是隐身开关。', 'Choose what this instance can do externally, what others can do to it, and which enhancements are on. Runtime mode (normal or isolated) is not a hidden switch.')
  var legacyText = main
    ? tr('主端尚未保存新策略，增强项当前沿用旧版行为。逐项调整并保存后按新策略生效。', 'No new policy is saved for the main app; enhancements keep their legacy behavior for now. Adjust items and save to apply the new policy.')
    : tr('此空间尚未保存新策略，当前沿用旧版行为（对外：协作和管理；入站：普通；原有增强保持开启）。可逐项调整并保存。', 'This workspace has no saved policy yet and keeps its legacy behavior (outbound: collaborate and manage; inbound: open; existing enhancements stay on). Adjust any item and save to apply the new policy.')

  var header = h('header', { className: 'dshws-next-head' },
    h('div', { className: 'dshws-card-body' },
      h('h2', null, title),
      h('p', null, subtitle)),
    legacy && h('span', { className: 'dshws-badge dshws-badge-warn', 'data-legacy-badge': 'true' }, tr('旧版沿用', 'Legacy behavior')))

  var retry = status.loadError && h('div', { className: 'dshws-next-actions', 'data-action-row': 'retry-policy' },
    h('button', { type: 'button', className: 'dshws-btn', 'data-action': 'retry-policy', disabled: loading, onClick: function () { setAttempt(function (n) { return n + 1 }) } }, tr('重试', 'Retry')))
  var errors = h(React.Fragment, null,
    status.saveError && h('div', { className: 'dshws-next-error', role: 'alert', 'data-error': 'save' }, status.saveError),
    status.loadError && h('div', { className: 'dshws-next-error', role: 'alert', 'data-error': 'load' }, status.loadError),
    retry)

  if (!controlled && !policy) {
    return h('section', {
      className: 'dshws-next dshws-next-stack', 'data-panel': 'instance-policy', 'data-main': main ? 'true' : 'false',
      'data-legacy': 'false', 'aria-label': title, 'aria-busy': loading ? 'true' : 'false', style: { width: '100%' }
    },
      header,
      errors,
      loading && !status.loadError && h('div', { className: 'dshws-next-muted', role: 'status', 'data-status': 'policy-loading' }, tr('正在读取策略…', 'Loading policy…')))
  }

  var features = policy.features
  var disabled = saving || loading
  var legacyNotice = legacy && h('div', { className: 'dshws-next-notice', role: 'note', 'data-legacy-notice': 'true' }, legacyText)

  var outboundSection = !main && h('fieldset', { className: 'dshws-next-section', key: 'outbound', 'data-section': 'outbound' },
    h('legend', null, tr('对外能力', 'Outbound ability')),
    h('div', { className: 'dshws-next-muted' }, tr('本实例的 AI 能对其他实例和公共池做什么；管理本实例自身的能力始终保留。', 'What this instance’s AI can do with other instances and the shared pool. Managing this instance itself always stays available.')),
    h('div', { className: 'dshws-mode-grid', role: 'group', 'aria-label': tr('对外能力', 'Outbound ability'), style: { gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,210px),1fr))' } },
      _dshwsIpOutboundDefs(tr).map(function (opt) {
        var on = policy.outbound === opt.value
        return h('button', {
          key: opt.value, type: 'button', className: 'dshws-mode-card', 'data-policy': 'outbound', 'data-value': opt.value,
          'data-active': on ? 'true' : 'false', 'aria-pressed': on, disabled: disabled,
          onClick: function () { if (!disabled) setOutbound(opt.value) }
        },
          h('strong', { style: { fontSize: 13 } }, opt.title),
          h('span', { style: { fontSize: 12, lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, opt.desc))
      })))

  var inboundSection = !main && h('fieldset', { className: 'dshws-next-section', key: 'inbound', 'data-section': 'inbound' },
    h('legend', null, tr('入站保护', 'Inbound protection')),
    h('div', { className: 'dshws-next-muted' }, tr('其他实例的 AI 可以对它做什么。人仍可在本地管理；隐身只限制入站，不限制它主动出去或使用共享资源。', 'What other instances’ AIs can do to it. You can still manage it locally. Hidden restricts inbound only; it does not stop this instance from going out or using shared resources.')),
    h('div', { className: 'dshws-mode-grid', role: 'group', 'aria-label': tr('入站保护', 'Inbound protection'), style: { gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,210px),1fr))' } },
      _dshwsIpInboundDefs(tr).map(function (opt) {
        var on = policy.inbound === opt.value
        return h('button', {
          key: opt.value, type: 'button', className: 'dshws-mode-card', 'data-policy': 'inbound', 'data-value': opt.value,
          'data-active': on ? 'true' : 'false', 'aria-pressed': on, disabled: disabled,
          onClick: function () { if (!disabled) setInbound(opt.value) }
        },
          h('strong', { style: { fontSize: 13 } }, opt.title),
          h('span', { style: { fontSize: 12, lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, opt.desc))
      })))

  var featureSection = h('fieldset', { className: 'dshws-next-section', key: 'features', 'data-section': 'features' },
    h('legend', null, tr('增强功能', 'Enhancements')),
    h('div', { className: 'dshws-next-muted' }, tr('关闭增强不会删除已有数据。管理指南按实际权限保留；工具类增强可选内置、外置或自动优先外置。', 'Turning an enhancement off keeps its data. The management guide is tailored to actual permissions; tool-related enhancements can use the built-in, external or auto (prefer external) option.')),
    _dshwsIpFeatureDefs(tr).map(function (def) {
      var id = uid + '-f-' + def.key
      var descId = uid + '-d-' + def.key
      var control
      if (def.kind === 'boolean') {
        control = h('input', {
          key: 'control', type: 'checkbox', id: id, name: 'feature-' + def.key, 'data-feature': def.key,
          checked: features[def.key] === true, disabled: disabled, 'aria-describedby': descId,
          onChange: function (e) { if (!disabled) setFeature(def.key, !!(e && e.target && e.target.checked)) }
        })
      } else {
        control = h('select', {
          key: 'control', id: id, name: 'feature-' + def.key, 'data-feature': def.key, className: 'dshws-select',
          value: features[def.key], disabled: disabled, 'aria-describedby': descId,
          style: { width: 'auto', minWidth: 172, maxWidth: '100%', flex: '0 1 190px' },
          onChange: function (e) { if (!disabled) setFeature(def.key, e && e.target ? e.target.value : 'off') }
        }, _dshwsIpGateOptions(tr).map(function (g) {
          return h('option', { key: g.value, value: g.value }, g.label)
        }))
      }
      return h('div', { key: def.key, className: 'dshws-next-row', 'data-feature-row': def.key, 'data-kind': def.kind },
        h('div', { className: 'dshws-card-body' },
          h('label', { htmlFor: id, style: { fontWeight: 600, cursor: 'pointer' } }, def.title),
          h('div', { className: 'dshws-next-muted', id: descId }, def.desc)),
        control)
    }))

  var footer = !controlled && h('div', { className: 'dshws-next-actions', key: 'footer', style: { justifyContent: 'space-between' } },
    h('button', {
      type: 'button', className: 'dshws-btn dshws-btn-primary', 'data-action': 'save-policy',
      disabled: disabled || !dirty, onClick: function () { void save() }
    }, saving ? tr('保存中…', 'Saving…') : tr('保存策略', 'Save policy')),
    h('span', { role: 'status', 'aria-live': 'polite', 'data-status': 'policy', className: 'dshws-next-muted' }, status.notice || ''))

  return h('section', {
    className: 'dshws-next dshws-next-stack', 'data-panel': 'instance-policy', 'data-main': main ? 'true' : 'false',
    'data-legacy': legacy ? 'true' : 'false', 'aria-label': title, 'aria-busy': loading ? 'true' : undefined, style: { width: '100%' }
  },
    header,
    legacyNotice,
    errors,
    outboundSection,
    inboundSection,
    featureSection,
    footer)
}

function _dshwsCcModes(tr) {
  return [
    { id: 'quick', title: tr('快速创建', 'Quick create'),
      desc: tr('空白账号与模型，不带第三方扩展；只从主端复制一次外观、官方行为与审批偏好，此后独立。', 'Blank accounts and models, with no third-party extensions. Copy appearance, official behavior and approval preferences from the main app once, then stay independent.') },
    { id: 'custom', title: tr('详细定制', 'Custom setup'),
      desc: tr('从出厂默认开始，可混合多个来源或全量填入，再逐项微调。', 'Start from factory defaults, mix sources or fill in everything, then fine-tune each item.') },
    { id: 'template', title: tr('套模板再微调', 'Start from a template'),
      desc: tr('套用已保存的模板，所有创建项仍可编辑。', 'Apply a saved template; every creation setting stays editable.') },
    { id: 'copy', title: tr('从已有空间复制', 'Copy an existing workspace'),
      desc: tr('复制来源当前可创建的字段，不带会话、后续业务历史或私有凭据；项目目录需要重选。', 'Copy the source’s current creation fields without chats, later business history or private credentials. Choose a new project directory.') }
  ]
}

function CreationChooser(props) {
  props = props || {}
  var tr = roleText
  var uid = React.useId()
  var modes = _dshwsCcModes(tr)
  var mode = props.mode == null ? 'quick' : props.mode
  var spaces = (Array.isArray(props.spaces) ? props.spaces : []).filter(function (s) {
    return s && s.id !== undefined && s.id !== null && String(s.id) !== '' && !s.archived
  })
  var copyFrom = props.copyFrom === undefined || props.copyFrom === null ? '' : String(props.copyFrom)
  var source = null
  var i
  for (i = 0; i < spaces.length; i++) if (String(spaces[i].id) === copyFrom) source = spaces[i]
  var sourceId = uid + '-copy-source'
  var hintId = uid + '-copy-hint'
  var detailsId = uid + '-copy-details'
  var onSelect = typeof props.onSelect === 'function' ? props.onSelect : function () {}
  var onSource = typeof props.onSource === 'function' ? props.onSource : function () {}

  var cards = h('fieldset', { style: { border: 0, margin: 0, padding: 0, minInlineSize: 0 } },
    h('legend', { style: { fontWeight: 600, fontSize: 13, marginBottom: 8, padding: 0 } }, tr('选择创建方式', 'Choose how to create')),
    h('div', {
      className: 'dshws-mode-grid', role: 'group', 'aria-label': tr('创建方式', 'Creation methods'),
      style: { alignItems: 'stretch' }
    }, modes.map(function (item) {
      var active = mode === item.id
      return h('button', {
        key: item.id, type: 'button', className: 'dshws-mode-card', 'data-mode': item.id,
        'data-active': active ? 'true' : 'false', 'aria-pressed': active, 'aria-label':item.title,
        onClick: function () { onSelect(item.id) }
      },
        h('strong', { style: { fontSize: 13 } }, item.title),
        h('span', { style: { fontSize: 12, lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, item.desc))
    })))

  var hint = source
    ? tr('对外档位与入站保护按来源的现值继承；只复制当前可创建的字段，不带会话、后续业务历史或私有凭据。项目目录需重选，账号引用另行确认。', 'Outbound ability and inbound protection are inherited from the source’s current values. Only creation fields are copied, without chats, later business history or private credentials. Choose a new project directory and confirm account references separately.')
    : spaces.length
      ? tr('选择来源后，将显示要继承的对外能力与入站保护。只复制创建字段的现值，不带会话、后续业务历史或私有凭据；项目目录需重选。', 'Choose a source to see the outbound ability and inbound protection it passes on. Only current creation-field values are copied, without chats, later business history or private credentials. Choose a new project directory.')
      : tr('没有可复制的已有空间。需要先有一个未归档的已有空间，才能复制它的创建字段。', 'No existing workspace is available to copy from. An existing, non-archived workspace is needed before its creation settings can be copied.')

  var details = null
  if (source) {
    // A source without the field predates instance policy and keeps the legacy manage/open behaviour.
    var srcPolicy = source.instancePolicy && typeof source.instancePolicy === 'object' && !Array.isArray(source.instancePolicy)
      ? _dshwsIpNormalizePolicy(source.instancePolicy, false)
      : _dshwsIpNormalizePolicy({ legacy: true }, false)
    var outDefs = _dshwsIpOutboundDefs(tr)
    var inDefs = _dshwsIpInboundDefs(tr)
    var outTitle = srcPolicy.outbound
    var inTitle = srcPolicy.inbound
    for (i = 0; i < outDefs.length; i++) if (outDefs[i].value === srcPolicy.outbound) outTitle = outDefs[i].title
    for (i = 0; i < inDefs.length; i++) if (inDefs[i].value === srcPolicy.inbound) inTitle = inDefs[i].title
    details = h('div', {
      id: detailsId, role: 'note', 'aria-live': 'polite', 'data-copy-details': 'true',
      style: { display: 'flex', flexWrap: 'wrap', gap: '4px 12px', alignItems: 'center', fontSize: 12, lineHeight: 1.55 }
    },
      h('span', null, tr('继承的对外能力：', 'Inherited outbound ability: '), h('strong', null, outTitle)),
      h('span', null, tr('继承的入站保护：', 'Inherited inbound protection: '), h('strong', null, inTitle)),
      srcPolicy.legacy && h('span', { className: 'dshws-badge dshws-badge-warn', 'data-legacy-badge': 'true' }, tr('旧版沿用', 'Legacy behavior')))
  }

  var copyArea = mode === 'copy' && h('div', { className: 'dshws-cc-copy', 'data-copy-source': 'true', style: { marginTop: 12, display: 'grid', gap: 8 } },
    h('label', { htmlFor: sourceId, style: { fontWeight: 600, fontSize: 12.5 } }, tr('复制来源', 'Copy from')),
    h('select', {
      id: sourceId, name: 'copyFrom', className: 'dshws-select', 'data-copy-select': 'true',
      value: source ? copyFrom : '', disabled: spaces.length === 0,
      'aria-describedby': hintId, 'aria-controls': source ? detailsId : undefined,
      onChange: function (e) { onSource(e && e.target ? e.target.value : '') }
    },
      h('option', { value: '' }, spaces.length ? tr('请选择已有空间', 'Choose an existing workspace') : tr('没有可复制的已有空间', 'No existing workspace available')),
      spaces.map(function (s) { return h('option', { key: String(s.id), value: String(s.id) }, s.name || String(s.id)) })),
    !source && copyFrom && spaces.length > 0 && h('div', { className: 'dshws-next-notice', role: 'status' }, tr('所选来源已不可用，请重新选择。', 'The selected source is unavailable. Choose another.')),
    h('div', { id: hintId, className: 'dshws-next-muted', style: { fontSize: 12 } }, hint),
    details)

  return h('div', { className: 'dshws-next dshws-cc', 'data-component': 'creation-chooser', 'data-mode': mode },
    cards,
    copyArea)
}

// Import selections, not the source's private files, accounts or tool grants.
function CreationSources({ spaces, catalog, onMerge }) {
  const tr = roleText
  const [choice,select] = React.useState('')
  const [merged,setMerged] = React.useState([])
  const options = (spaces || []).filter(s=>s && !s.archived)
  if (!options.length) return null
  const source = options.find(s=>s.id===choice)
  const take = (values,items,key)=>{
    const available = new Set((items||[]).map(key).filter(Boolean))
    return (Array.isArray(values)?values:[]).filter(v=>typeof v==='string' && v!=='*' && available.has(v))
  }
  const items = source && {
    plugins: take(source.plugins,catalog.plugins,p=>p.id),
    skills: take(source.allowedSkills,catalog.skills,s=>s.name||s).filter(n=>n!=='computer-use'),
    tools: take(source.allowedLocalTools,catalog.localTools,t=>t.name),
    models: take(source.models?.allowed,catalog.models,m=>m.provider+'/'+m.id),
  }
  const labels = items ? Object.values(items).flat() : []
  return h('section',{className:'wsx wsx-panel','data-creation-sources':true},
    h('strong',null,tr('从多个空间合并选择','Combine selections from workspaces')),
    h('div',{className:'wsx-note'},tr('仅追加当前目录中可选的插件、技能、轻量工具与模型名称。不会带入账号、私有文件、工具权限或共享目录。可重复选择，合并后仍可逐项取消。','Adds only catalog plugin, skill, local tool and model names. No accounts, private files, tool grants or shared directories. Repeat for other sources, then adjust below.')),
    h('div',{className:'wsx-row'},h('select',{className:'dshws-select','aria-label':tr('选择要合并的空间','Source for selections'),value:choice,onChange:e=>select(e.target.value)},
      h('option',{value:''},tr('选择来源空间','Choose a workspace')),options.map(s=>h('option',{key:s.id,value:s.id},s.name||s.id))),
      h('button',{type:'button',className:'dshws-btn',disabled:!labels.length,onClick:()=>{onMerge(items);setMerged(prev=>Array.from(new Set([...prev,source.name||choice])));select('')}},tr('合并选择','Merge selections')+' ('+labels.length+')')),
    source && h('div',{style:{overflowWrap:'anywhere'}},labels.join(' · ')||tr('没有匹配的目录项','No matching catalog entries')),
    merged.length>0 && h('div',{role:'status'},tr('已合并：','Merged: ')+merged.join(' · ')))
}

/* Resource Center panel (embedded classic-script fragment).
 *
 * Contract: lead inlines this file inside lib/client.js factory, where React,
 * h (= React.createElement) and roleText(zh, en) already exist. Nothing is
 * imported or exported and no globals are created. The fragment declares one
 * factory-scoped function, ResourceCenterPanel.
 *
 * Component: ResourceCenterPanel({ request, spaceId, spaces, onChanged? })
 *   request(route, body?) -> Promise<{ ok, ... }>; GET calls pass only the route.
 *   GET  /resource-center -> { ok, rows, spaces, connectors? }
 *     rows may carry pool release history: versions:[{archiveId,version,archivedAt}]
 *     and a queued pending release switch { kind, fromVersion, version, ... }.
 *     connectors carries live service facts
 *     [{ server, sourceId, rowId, state, code, reason, mode, host, recoverable, notify }].
 *     A pool-owned MCP row only advertises modes including "scoped" after the
 *     backend has verified the server's dsh/instance-scope declaration.
 *   POST /resource-center -> { ok, error?, needsReload?, message?, deferred? }
 *     Hall-only release operations: restoreVersion / deleteVersion / cancelUpdate
 *     with { action, id, archiveId?, confirmed:true }. Row sync is never posted
 *     here: the Configuration sync panel on the same page handles preview/apply.
 *     Binding a verified pool MCP with mode:"scoped" may add an optional flat
 *     scopeConfig object; omitting it leaves any stored setting untouched.
 *     Publishing a standalone MCP may add scopedProtocol:true only when the
 *     person explicitly opts in; ordinary unmarked MCP publishing is unchanged.
 * Every successful POST is followed by a fresh GET; rows are never invented or
 * optimistically rewritten here.
 */
function ResourceCenterPanel(props) {
  'use strict'

  var MODES = ['shared', 'scoped', 'independent']
  var KINDS = ['plugin', 'mcp', 'skill', 'tool', 'model', 'preset', 'prompt']
  // Honest base tiers. A pool-owned MCP may add scoped only when its row
  // explicitly advertises it after backend protocol verification. Plugin
  // allowlists are compatibility imports, never same-runtime isolation.
  var KIND_MODES = {
    plugin: ['shared', 'independent'],
    mcp: ['shared', 'independent'],
    skill: ['shared', 'independent'],
    tool: ['shared', 'independent'],
    model: ['shared', 'independent'],
    preset: ['shared', 'independent'],
    prompt: ['shared', 'independent'],
  }

  var RC_CSS = [
    '.rc-root{display:grid;grid-template-columns:minmax(0,1fr);gap:14px;align-content:start}',
    '.rc-root .rc-head{gap:12px;align-items:flex-start}',
    '.rc-root .rc-head h2{font-size:22px}',
    '.rc-root .rc-context{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}',
    '.rc-root .rc-tabs{display:flex;flex-wrap:wrap;gap:6px;padding-bottom:8px;border-bottom:1px solid var(--hall-line,rgba(148,163,184,.2))}',
    '.rc-root .rc-tabs button{border-radius:7px}',
    '.rc-root .rc-filters{display:flex;flex-wrap:wrap;align-items:flex-end;gap:10px}',
    '.rc-root .rc-field{display:grid;gap:4px;flex:1 1 170px;min-width:0;font-size:12px;font-weight:500;color:var(--hall-muted,#9ca3af)}',
    '.rc-root .rc-search{flex:2 1 240px}',
    '.rc-root .rc-filters .dshws-input,.rc-root .rc-filters .dshws-select{width:100%;box-sizing:border-box}',
    '.rc-root .rc-summary{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;font-size:12px}',
    '.rc-root .rc-feedback{display:flex;flex-wrap:wrap;gap:4px 8px;align-items:baseline}',
    '.rc-root .rc-reload{font-weight:600}',
    '.rc-root .rc-load-error{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px}',
    '.rc-root .rc-list{display:grid;gap:10px}',
    '.rc-root .rc-list-inner{display:grid;gap:10px}',
    '.rc-root .rc-group{display:grid;gap:8px}',
    '.rc-root .rc-group-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px 10px}',
    '.rc-root .rc-group-title{font-size:13.5px;font-weight:600;margin:2px 0 0;color:var(--hall-text,#f3f4f6)}',
    '.rc-root .rc-item{display:grid;gap:10px;padding:14px 16px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:10px;background:var(--hall-surface,#161922);min-width:0}',
    '.rc-root .rc-item-head{display:flex;flex-wrap:wrap;align-items:flex-start;justify-content:space-between;gap:10px 16px}',
    '.rc-root .rc-item-title{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;flex:1 1 280px;min-width:0}',
    '.rc-root .rc-item-title h3{font-size:14.5px;font-weight:600;margin:0;overflow-wrap:anywhere}',
    '.rc-root .rc-meta{display:flex;flex-wrap:wrap;gap:4px 12px;font-size:12px;color:var(--hall-muted,#9ca3af)}',
    '.rc-root .rc-meta code{font:11.5px/1.5 var(--hall-mono,Consolas,monospace);overflow-wrap:anywhere}',
    '.rc-root .rc-desc{margin:0;font-size:12.5px;line-height:1.55;color:var(--hall-muted,#9ca3af);overflow-wrap:anywhere}',
    '.rc-root .rc-pill{display:inline-flex;align-items:center;max-width:100%;padding:1px 8px;border-radius:999px;border:1px solid var(--hall-line,rgba(148,163,184,.22));font-size:11.5px;font-weight:500;line-height:1.55;white-space:normal;overflow-wrap:anywhere}',
    '.rc-root .rc-pill[data-tone="ok"]{color:var(--hall-text,#f3f4f6);background:var(--hall-success,rgba(22,163,74,.12))}',
    '.rc-root .rc-pill[data-tone="accent"]{color:var(--hall-text,#f3f4f6);background:var(--hall-selection,rgba(59,130,246,.12))}',
    '.rc-root .rc-pill[data-tone="warn"]{color:var(--hall-text,#f3f4f6);background:var(--hall-attention,rgba(217,119,6,.12))}',
    '.rc-root .rc-pill[data-tone="bad"]{color:var(--hall-danger,#ef4444);background:var(--hall-error,rgba(220,38,38,.10))}',
    '.rc-root .rc-pill[data-tone="muted"]{color:var(--hall-muted,#9ca3af)}',
    '.rc-root .rc-actions{display:flex;flex-wrap:wrap;align-items:center;gap:6px}',
    '.rc-root .rc-row-actions{flex:1 1 100%}',
    '.rc-root .rc-bindings{display:grid;gap:8px;padding-top:10px;border-top:1px solid var(--hall-line,rgba(148,163,184,.22))}',
    '.rc-root .rc-bindings-head{display:flex;align-items:center;gap:6px;font-size:12.5px;font-weight:600}',
    '.rc-root .rc-binding{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px;padding:8px 10px;border-radius:8px;background:var(--hall-control,#1c202c)}',
    '.rc-root .rc-binding-info{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;flex:1 1 280px;min-width:0;font-size:12.5px}',
    '.rc-root .rc-bind-mode{color:var(--hall-muted,#9ca3af)}',
    '.rc-root .rc-editor{display:grid;gap:10px;padding:12px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:8px;background:var(--hall-control,#1c202c)}',
    '.rc-root .rc-editor h3{font-size:13.5px;font-weight:600;margin:0}',
    '.rc-root .rc-editor-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,200px),1fr));gap:10px;align-items:end}',
    '.rc-root .rc-editor label.rc-field{display:grid;color:var(--hall-muted,#9ca3af)}',
    '.rc-root .rc-mode-field{border:0;margin:0;padding:0;min-width:0}',
    '.rc-root .rc-mode-field legend{padding:0;margin-bottom:6px;font-size:12px;font-weight:500;color:var(--hall-muted,#9ca3af)}',
    '.rc-root .rc-mode-list{display:grid;gap:6px}',
    '.rc-root .rc-editor label.rc-mode{display:flex;align-items:flex-start;gap:8px;min-height:0;padding:8px 10px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:7px;background:var(--hall-surface,#161922);cursor:pointer;flex-wrap:nowrap}',
    '.rc-root .rc-editor label.rc-mode[data-checked="true"]{border-color:var(--hall-ring,#3b82f6);background:var(--hall-selection,rgba(59,130,246,.12))}',
    '.rc-root .rc-editor label.rc-mode[data-disabled="true"]{opacity:.6;cursor:not-allowed}',
    '.rc-root .rc-editor label.rc-mode input{margin-top:3px}',
    '.rc-root .rc-mode-body{display:grid;gap:2px;min-width:0}',
    '.rc-root .rc-mode-body strong{font-size:12.5px;font-weight:600}',
    '.rc-root .rc-mode-body span{font-size:12px;line-height:1.5}',
    '.rc-root .rc-impact{display:grid;gap:3px;font-size:12px;line-height:1.5;padding:8px 10px;border-radius:7px;background:var(--hall-selection,rgba(59,130,246,.12));color:var(--hall-text,#f3f4f6)}',
    '.rc-root .rc-confirm{display:grid;gap:8px;padding:10px 12px;border-radius:8px;background:var(--hall-attention,rgba(217,119,6,.12));font-size:12.5px;line-height:1.55}',
    '.rc-root .rc-confirm p{margin:0}',
    '.rc-root .rc-warn{display:block;font-size:12px;line-height:1.5;color:var(--hall-text,#f3f4f6);padding:4px 8px;border-radius:6px;background:var(--hall-attention,rgba(217,119,6,.12))}',
    '.rc-root .rc-form{display:grid;gap:10px;padding:14px 16px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:10px;background:var(--hall-surface,#161922)}',
    '.rc-root .rc-form h3{font-size:13.5px;font-weight:600;margin:0}',
    '.rc-root .rc-form-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,160px),1fr));gap:10px}',
    '.rc-root .rc-help{font-size:12px;color:var(--hall-muted,#9ca3af)}',
    '.rc-root .rc-help ul{margin:4px 0 0;padding-inline-start:20px;display:grid;gap:4px}',
    '.rc-root .rc-help strong{color:var(--hall-text,#f3f4f6)}',
    '.rc-root .rc-empty{padding:18px;border:1px dashed var(--hall-line,rgba(148,163,184,.24));border-radius:10px;font-size:12.5px;color:var(--hall-muted,#9ca3af);text-align:center}',
    '.rc-root .rc-connectors{display:grid;gap:8px;padding:12px 14px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:10px;background:var(--hall-surface,#161922)}',
    '.rc-root .rc-connectors h3{font-size:13.5px;font-weight:600;margin:0}',
    '.rc-root .rc-connector{display:grid;gap:6px;padding:8px 10px;border-radius:8px;background:var(--hall-control,#1c202c)}',
    '.rc-root .rc-connector-head{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px}',
    '.rc-root .rc-versions{display:grid;gap:8px;padding-top:10px;border-top:1px solid var(--hall-line,rgba(148,163,184,.22))}',
    '.rc-root .rc-versions-head{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;font-size:12.5px;font-weight:600}',
    '.rc-root .rc-version{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px;padding:8px 10px;border-radius:8px;background:var(--hall-control,#1c202c)}',
    '.rc-root .rc-version-info{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;flex:1 1 260px;min-width:0;font-size:12.5px}',
    '.rc-root .rc-pending{display:grid;gap:6px;padding:8px 10px;border-radius:8px;background:var(--hall-attention,rgba(217,119,6,.12));font-size:12.5px}',
    '.rc-root .rc-migration{display:grid;gap:6px;padding:8px 10px;border-radius:8px;background:var(--hall-surface,#161922);border:1px dashed var(--hall-line,rgba(148,163,184,.28))}',
    '.rc-root .rc-migration-item{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px 10px;font-size:12.5px}',
    '.rc-root .rc-ack{display:flex;align-items:flex-start;gap:8px;font-size:12.5px;line-height:1.5;color:var(--hall-text,#f3f4f6)}',
    '.rc-root .rc-ack input{margin-top:3px}',
    '.rc-root textarea.rc-args{width:100%;box-sizing:border-box;min-height:64px;resize:vertical;font:12px/1.5 var(--hall-mono,Consolas,monospace)}',
    '.rc-root .rc-note{font-size:12px;line-height:1.5;color:var(--hall-muted,#9ca3af);margin:0}',
    '.rc-root .rc-sync-guide{font-size:12px;line-height:1.5;color:var(--hall-muted,#9ca3af)}',
    '.rc-root .rc-toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:6px}',
    '@media (max-width:620px){.rc-root .rc-item{padding:12px}.rc-root .rc-row-actions .dshws-btn{flex:1 1 auto}.rc-root .rc-editor{padding:10px}}',
    '@media (prefers-reduced-motion:reduce){.rc-root *{transition:none!important}}',
  ].join('\n')

  function listSpaces(input) {
    var out = []
    function push(id, name, source) {
      if (id === undefined || id === null) return
      var key = String(id)
      if (!key) return
      var item = { id: key, name: typeof name === 'string' && name ? name : key }
      if (source && source.archived === true) item.archived = true
      if (source && (source.isolationMode === 'isolated' || source.isolationMode === 'normal')) item.isolationMode = source.isolationMode
      out.push(item)
    }
    if (Array.isArray(input)) {
      for (var i = 0; i < input.length; i++) {
        var item = input[i]
        if (!item) continue
        if (typeof item === 'string') push(item, item)
        else if (typeof item === 'object') push(item.id !== undefined ? item.id : item.spaceId, item.name || item.spaceName || item.title, item)
      }
    } else if (input && typeof input === 'object') {
      var keys = Object.keys(input)
      for (var k = 0; k < keys.length; k++) {
        var key = keys[k], value = input[key]
        if (value && typeof value === 'object') push(value.id !== undefined ? value.id : key, value.name || value.spaceName || value.title || key, value)
        else if (typeof value === 'string') push(key, value)
        else push(key, key)
      }
    }
    return out
  }

  function initialDraft() {
    return {
      transport: 'stdio', name: '', version: '', description: '', visibility: 'private',
      command: '', args: '', url: '', ack: false, scopedProtocol: false,
    }
  }

    var safeProps = props || {}
    var requestRef = React.useRef(safeProps.request)
    requestRef.current = safeProps.request
    var onChangedRef = React.useRef(safeProps.onChanged)
    onChangedRef.current = safeProps.onChanged
    var spaceId = safeProps.spaceId ? String(safeProps.spaceId) : ''
    var tr = roleText

    var rowsState = React.useState([]), rows = rowsState[0], setRows = rowsState[1]
    var connectorsState = React.useState([]), connectors = connectorsState[0], setConnectors = connectorsState[1]
    var serverSpacesState = React.useState([]), serverSpaces = serverSpacesState[0], setServerSpaces = serverSpacesState[1]
    var loadedState = React.useState(false), loaded = loadedState[0], setLoaded = loadedState[1]
    var loadingState = React.useState(true), loading = loadingState[0], setLoading = loadingState[1]
    var loadErrorState = React.useState(''), loadError = loadErrorState[0], setLoadError = loadErrorState[1]
    var viewState = React.useState('all'), view = viewState[0], setView = viewState[1]
    var queryState = React.useState(''), query = queryState[0], setQuery = queryState[1]
    var sourceFilterState = React.useState('all'), sourceFilter = sourceFilterState[0], setSourceFilter = sourceFilterState[1]
    var kindFilterState = React.useState('all'), kindFilter = kindFilterState[0], setKindFilter = kindFilterState[1]
    var busyState = React.useState(''), busy = busyState[0], setBusy = busyState[1]
    var feedbackState = React.useState(null), feedback = feedbackState[0], setFeedback = feedbackState[1]
    var editorState = React.useState(null), editor = editorState[0], setEditor = editorState[1]
    var confirmState = React.useState(null), confirm = confirmState[0], setConfirm = confirmState[1]
    var addingState = React.useState(false), adding = addingState[0], setAdding = addingState[1]
    var addDraftState = React.useState(initialDraft), addDraft = addDraftState[0], setAddDraft = addDraftState[1]
    var addErrorState = React.useState(''), addError = addErrorState[0], setAddError = addErrorState[1]
    var poolOpenState = React.useState(false), poolOpen = poolOpenState[0], setPoolOpen = poolOpenState[1]
    var poolTabState = React.useState('online'), poolTab = poolTabState[0], setPoolTab = poolTabState[1]
    var poolKindState = React.useState('mcp'), poolKind = poolKindState[0], setPoolKind = poolKindState[1]
    var poolSourceState = React.useState(''), poolSource = poolSourceState[0], setPoolSource = poolSourceState[1]
    var poolQueryState = React.useState(''), poolQuery = poolQueryState[0], setPoolQuery = poolQueryState[1]
    var poolPathState = React.useState(''), poolPath = poolPathState[0], setPoolPath = poolPathState[1]
    var poolNameState = React.useState(''), poolName = poolNameState[0], setPoolName = poolNameState[1]
    var poolVersionState = React.useState(''), poolVersion = poolVersionState[0], setPoolVersion = poolVersionState[1]
    var poolDescState = React.useState(''), poolDesc = poolDescState[0], setPoolDesc = poolDescState[1]
    var poolBinState = React.useState(''), poolBin = poolBinState[0], setPoolBin = poolBinState[1]
    var poolArgsState = React.useState(''), poolArgs = poolArgsState[0], setPoolArgs = poolArgsState[1]
    var poolCwdState = React.useState(''), poolCwd = poolCwdState[0], setPoolCwd = poolCwdState[1]
    var poolModeState = React.useState('copy'), poolMode = poolModeState[0], setPoolMode = poolModeState[1]
    var poolLocalPathState = React.useState(''), poolLocalPath = poolLocalPathState[0], setPoolLocalPath = poolLocalPathState[1]
    var poolPasteState = React.useState(''), poolPaste = poolPasteState[0], setPoolPaste = poolPasteState[1]
    var poolInstallDepsState = React.useState(false), poolInstallDeps = poolInstallDepsState[0], setPoolInstallDeps = poolInstallDepsState[1]
    var poolTransportState = React.useState('stdio'), poolTransport = poolTransportState[0], setPoolTransport = poolTransportState[1]
    var poolCmdState = React.useState(''), poolCmd = poolCmdState[0], setPoolCmd = poolCmdState[1]
    var poolUrlState = React.useState(''), poolUrl = poolUrlState[0], setPoolUrl = poolUrlState[1]
    var poolScopedState = React.useState(false), poolScoped = poolScopedState[0], setPoolScoped = poolScopedState[1]
    var poolOAuthOnState = React.useState(false), poolOAuthOn = poolOAuthOnState[0], setPoolOAuthOn = poolOAuthOnState[1]
    var poolOAuthClientIdState = React.useState(''), poolOAuthClientId = poolOAuthClientIdState[0], setPoolOAuthClientId = poolOAuthClientIdState[1]
    var poolOAuthScopeState = React.useState(''), poolOAuthScope = poolOAuthScopeState[0], setPoolOAuthScope = poolOAuthScopeState[1]
    var poolOAuthPortState = React.useState(''), poolOAuthPort = poolOAuthPortState[0], setPoolOAuthPort = poolOAuthPortState[1]
    var poolSearchRowsState = React.useState([]), poolSearchRows = poolSearchRowsState[0], setPoolSearchRows = poolSearchRowsState[1]
    var poolPreviewState = React.useState(null), poolPreview = poolPreviewState[0], setPoolPreview = poolPreviewState[1]
    var poolMsgState = React.useState(null), poolMsg = poolMsgState[0], setPoolMsg = poolMsgState[1]
    var poolConflictState = React.useState(null), poolConflict = poolConflictState[0], setPoolConflict = poolConflictState[1]
    var poolBusyState = React.useState(''), poolBusy = poolBusyState[0], setPoolBusy = poolBusyState[1]
    var secretRowState = React.useState(null), secretRow = secretRowState[0], setSecretRow = secretRowState[1]
    var secretTypeState = React.useState('env'), secretType = secretTypeState[0], setSecretType = secretTypeState[1]
    var secretKeyState = React.useState(''), secretKey = secretKeyState[0], setSecretKey = secretKeyState[1]
    var secretValState = React.useState(''), secretVal = secretValState[0], setSecretVal = secretValState[1]
    var manifestJsonState = React.useState(''), manifestJson = manifestJsonState[0], setManifestJson = manifestJsonState[1]

    var alive = React.useRef(true)
    var sequence = React.useRef(0)
    var lock = React.useRef(false)

    React.useEffect(function () {
      alive.current = true
      return function () { alive.current = false; sequence.current++ }
    }, [])

    var load = React.useCallback(async function (options) {
      var quiet = !!(options && options.quiet)
      var token = ++sequence.current
      if (!quiet) setLoading(true)
      var req = requestRef.current
      if (typeof req !== 'function') {
        if (alive.current) {
          setLoadError(roleText('缺少请求函数，无法读取资源清单。', 'Request function is unavailable. The resource list cannot be loaded.'))
          setLoading(false)
        }
        return false
      }
      try {
        var res = await req('/resource-center')
        if (!alive.current || token !== sequence.current) return false
        if (!res || res.ok === false || !Array.isArray(res.rows)) {
          setLoadError((res && typeof res.error === 'string' && res.error) || roleText('资源清单响应无效，请重试。', 'The resource list response was invalid. Try again.'))
          setLoading(false)
          return false
        }
        setRows(res.rows.filter(function (row) { return row && typeof row === 'object' }))
        setConnectors(Array.isArray(res.connectors) ? res.connectors.filter(function (item) {
          return item && typeof item === 'object' && !Array.isArray(item)
        }) : [])
        setServerSpaces(listSpaces(res.spaces))
        setLoaded(true)
        setLoadError('')
        setLoading(false)
        return true
      } catch (e) {
        if (!alive.current || token !== sequence.current) return false
        setLoadError((e && typeof e.message === 'string' && e.message) || roleText('无法读取资源清单，请重试。', 'Could not load the resource list. Try again.'))
        setLoading(false)
        return false
      }
    }, [])

    React.useEffect(function () {
      setEditor(null)
      setConfirm(null)
      setFeedback(null)
      setLoaded(false)
      setLoadError('')
      setLoading(true)
      setConnectors([])
      void load()
    }, [load, spaceId])

    function errorText(e, fallback) {
      if (e && typeof e === 'object' && typeof e.message === 'string' && e.message) return e.message
      if (typeof e === 'string' && e) return e
      return fallback
    }

    async function manualRefresh() {
      if (lock.current) return
      lock.current = true
      setBusy('refresh')
      setConfirm(null)
      setEditor(null)
      setFeedback(null)
      try { await load() }
      finally {
        lock.current = false
        if (alive.current) setBusy('')
      }
    }

    async function runAction(payload, options) {
      if (lock.current) return
      lock.current = true
      setBusy(payload.action)
      setFeedback(null)
      var opts = options || {}
      try {
        var req = requestRef.current
        if (typeof req !== 'function') throw new Error(tr('缺少请求函数。', 'Request function is unavailable.'))
        var res = await req('/resource-center', payload)
        if (!alive.current) return
        if (!res || res.ok !== true) {
          setFeedback({ kind: 'error', text: (res && typeof res.error === 'string' && res.error) || opts.fail || tr('操作未完成，请重试。', 'The operation did not complete. Try again.') })
          return
        }
        var needsReload = res.needsReload === true
        var message = (typeof res.message === 'string' && res.message) || opts.done || tr('操作已提交。', 'Submitted.')
        if (res.deferred === true) message += tr(' 已排队，将在引用它的实例空闲后生效。', ' Queued; it applies once attached instances are idle.')
        setFeedback({
          kind: 'status', text: message, needsReload: needsReload,
          degraded: res.degraded === true || opts.degraded === true,
        })
        if (opts.resetAdd) {
          setAdding(false)
          setAddDraft(initialDraft())
          setAddError('')
        }
        setEditor(null)
        var changed = onChangedRef.current
        if (typeof changed === 'function') changed(res)
        await load({ quiet: true })
      } catch (e) {
        if (alive.current) setFeedback({ kind: 'error', text: errorText(e, tr('请求失败，请重试。', 'The request failed. Try again.')) })
      } finally {
        lock.current = false
        if (alive.current) { setBusy(''); setConfirm(null) }
      }
    }

    function askConfirm(anchor, payload, text, options) {
      if (lock.current) return
      setConfirm({ anchor: anchor, payload: payload, text: text, opts: options || {} })
    }

    function srcOf(row) {
      return typeof row.sourceId === 'string' && row.sourceId ? row.sourceId : 'unknown'
    }

    function kindLabel(kind) {
      var labels = {
        plugin: tr('插件', 'Plugin'), mcp: tr('MCP 连接器', 'MCP server'), skill: tr('技能', 'Skill'),
        tool: tr('轻量工具', 'JavaScript tool'), model: tr('模型', 'Model'), preset: tr('预设', 'Preset'),
        prompt: tr('提示词方案', 'Prompt'),
      }
      return Object.prototype.hasOwnProperty.call(labels, kind) ? labels[kind] : String(kind || tr('未知类型', 'Unknown kind'))
    }

    function isCompatibilityWhitelist(row, mode) {
      return !!(row && row.kind === 'plugin' && (mode === 'shared' || mode === 'scoped'))
    }

    function modeLabel(mode, row) {
      if (mode === 'shared') {
        if (isCompatibilityWhitelist(row, mode)) return tr('兼容引入（目标实例白名单）', 'Compatibility import (target allowlist)')
        return tr('完全共享', 'Full sharing')
      }
      if (mode === 'scoped') {
        if (isCompatibilityWhitelist(row, mode)) return tr('兼容引入（目标实例白名单）', 'Compatibility import (target allowlist)')
        if (row && !isPoolScopedMcp(row)) return tr('旧版 scoped（未验证）', 'Legacy scoped (unverified)')
        return tr('实例共享（配置分开）', 'Instance sharing (separate config)')
      }
      if (mode === 'independent') return tr('独立副本', 'Separate copy')
      return String(mode || tr('未选择档位', 'No mode selected'))
    }

    function modeDescription(mode, row) {
      if (mode === 'shared') {
        if (isCompatibilityWhitelist(row, mode)) return tr('兼容引入：只把插件名写入目标实例白名单，由目标实例自己的进程加载；不是同进程完全共享，也不复制来源配置、凭据或业务记录。', 'Compatibility import: only adds the plugin name to the target instance allowlist; the target instance loads it in its own runtime. It is not same-runtime full sharing and copies no source configuration, credentials or records.')
        return tr('完全共享：同一进程共用缓存、登录身份与额度、配置及插件内业务记录；配置修改同时生效。', 'Full sharing: one runtime shares cache, signed-in identity and quota, configuration and in-plugin records; configuration edits apply to all.')
      }
      if (mode === 'scoped') {
        if (isCompatibilityWhitelist(row, mode)) return tr('兼容引入：旧版 scoped 只把插件名写入目标实例白名单，由目标实例自己的进程加载，不复制来源配置；这不是同进程配置隔离。', 'Compatibility import: legacy scoped only adds the plugin name to the target instance allowlist; the target instance loads it in its own runtime. It copies no source configuration and is not same-runtime configuration isolation.')
        if (row && !isPoolScopedMcp(row)) return tr('此档只适用于公共池自有、经协议验证并显式声明支持的 MCP；当前资源不能作为同进程分实例档。', 'This tier is only for pool-owned MCP servers with verified protocol support; this resource cannot use same-runtime per-instance sharing.')
        return tr('实例共享（同进程、配置与身份分开）：仅对公共池自有且经协议验证声明支持的 MCP 可用；每个实例使用自己的身份与可选配置，实际隔离范围由该 MCP 服务端决定。', 'Instance sharing (same runtime, separate config and identity): only for pool-owned MCP servers with verified protocol support. Each instance uses its own identity and optional configuration; the MCP server decides what is isolated.')
      }
      if (mode === 'independent') return tr('独立副本：仅复制版本，配置与数据空白起步；不复制现有配置、凭据或业务记录。', 'Separate copy: version only; configuration and data start empty. Existing configuration, credentials and records are not copied.')
      return ''
    }

    function modeWarningText(row, mode) {
      if (isCompatibilityWhitelist(row, mode)) return tr('兼容引入警告：插件白名单只把名称写入目标实例，由目标实例自己的进程加载；这不是同进程完全共享或配置隔离，也不会复制来源配置、凭据或业务记录。', 'Compatibility import warning: a plugin allowlist only adds the name to the target instance, which loads it in its own runtime. This is not same-runtime full sharing or isolated configuration, and source configuration, credentials or records are not copied.')
      if (mode === 'scoped' && row && !isPoolScopedMcp(row)) return tr('旧版 scoped 未经验证，不能当作同进程分实例档；仅按兼容记录展示。', 'Legacy scoped is unverified and is not the same-runtime per-instance tier; it is shown only as a legacy record.')
      return ''
    }

    function statusInfo(status) {
      if (status === undefined || status === null || status === '') return { text: tr('状态未报告', 'Status not reported'), tone: 'muted' }
      if (typeof status === 'object') {
        if (typeof status.label === 'string' && status.label.trim()) {
          return { text: status.label, tone: status.online === true ? 'ok' : status.online === false ? 'warn' : 'muted' }
        }
        if (typeof status.online === 'boolean') {
          return { text: status.online ? tr('在线', 'Online') : tr('离线', 'Offline'), tone: status.online ? 'ok' : 'warn' }
        }
        status = status.state !== undefined ? status.state : (status.status !== undefined ? status.status : status.code)
        if (status === undefined || status === null || status === '') return { text: tr('状态未报告', 'Status not reported'), tone: 'muted' }
      }
      var raw = String(status)
      var key = raw.toLowerCase()
      if (key === 'available') return { text: tr('可用', 'Available'), tone: 'ok' }
      if (key === 'active') return { text: tr('生效中', 'Active'), tone: 'ok' }
      if (key === 'online' || key === 'connected') return { text: tr('在线', 'Online'), tone: 'ok' }
      if (key === 'ready') return { text: tr('就绪', 'Ready'), tone: 'ok' }
      if (key === 'running') return { text: tr('运行中', 'Running'), tone: 'ok' }
      if (key === 'ok') return { text: tr('正常', 'OK'), tone: 'ok' }
      if (key === 'offline' || key === 'disconnected' || key === 'stopped') return { text: tr('离线', 'Offline'), tone: 'warn' }
      if (key === 'paused' || key === 'suspended') return { text: tr('已暂停', 'Paused'), tone: 'warn' }
      if (key === 'pending' || key === 'connecting' || key === 'starting') return { text: tr('连接中', 'Connecting'), tone: 'warn' }
      if (key === 'disabled') return { text: tr('已停用', 'Disabled'), tone: 'muted' }
      if (key === 'off' || key === 'closed') return { text: tr('已关闭', 'Off'), tone: 'warn' }
      if (key === 'manual' || key === 'manual-recovery') return { text: tr('需手动恢复', 'Manual recovery needed'), tone: 'warn' }
      if (key === 'conflict') return { text: tr('名称冲突', 'Name conflict'), tone: 'bad' }
      if (key === 'unsupported') return { text: tr('能力不支持', 'Unsupported'), tone: 'bad' }
      if (key === 'blocked') return { text: tr('被阻止', 'Blocked'), tone: 'warn' }
      if (['error', 'failed', 'fault', 'unhealthy'].indexOf(key) !== -1) return { text: tr('异常', 'Error'), tone: 'bad' }
      if (['degraded', 'limited', 'partial'].indexOf(key) !== -1) return { text: tr('受限', 'Degraded'), tone: 'warn' }
      if (['unknown', 'unreported'].indexOf(key) !== -1) return { text: tr('未知', 'Unknown'), tone: 'muted' }
      return { text: raw, tone: 'muted' }
    }

    var spaceMap = new Map()
    function addSpace(space) {
      if (!space || !space.id) return
      var id = String(space.id)
      if (!spaceMap.has(id)) {
        var item = { id: id, name: space.name || id }
        if (space.archived === true) item.archived = true
        if (space.isolationMode === 'isolated' || space.isolationMode === 'normal') item.isolationMode = space.isolationMode
        spaceMap.set(id, item)
      }
    }
    addSpace({ id: 'main', name: tr('主界面', 'Main') })
    var propSpaces = listSpaces(safeProps.spaces)
    for (var ps = 0; ps < propSpaces.length; ps++) addSpace(propSpaces[ps])
    for (var ss = 0; ss < serverSpaces.length; ss++) addSpace(serverSpaces[ss])
    if (spaceId) addSpace({ id: spaceId, name: spaceId })

    var targetOptions = []
    spaceMap.forEach(function (space) { if (space.id !== 'pool' && space.archived !== true) targetOptions.push(space) })
    if (!targetOptions.length) targetOptions.push({ id: 'main', name: tr('主界面', 'Main') })

    function targetName(id) {
      var key = String(id === undefined || id === null ? '' : id)
      var found = spaceMap.get(key)
      if (found) return found.name
      if (key === 'main') return tr('主界面', 'Main')
      if (key === 'pool') return tr('公共池', 'Public pool')
      return key || tr('未知实例', 'Unknown instance')
    }

    function sourceLabel(id) {
      var key = id === undefined || id === null ? '' : String(id)
      if (key === 'main') return tr('主界面', 'Main')
      if (key === 'pool') return tr('公共池', 'Public pool')
      if (!key || key === 'unknown') return tr('未知来源', 'Unknown source')
      var found = spaceMap.get(key)
      return found ? found.name : key
    }

    var sourceOptions = [
      { id: 'all', label: tr('全部来源', 'All sources') },
      { id: 'pool', label: sourceLabel('pool') },
      { id: 'main', label: sourceLabel('main') },
    ]
    var knownSources = { all: true, pool: true, main: true }
    spaceMap.forEach(function (space, id) {
      if (space.archived === true) return
      if (!knownSources[id] && id !== 'pool') {
        knownSources[id] = true
        sourceOptions.push({ id: id, label: space.name })
      }
    })
    for (var sr = 0; sr < rows.length; sr++) {
      var sid = srcOf(rows[sr])
      if (sid !== 'unknown' && !knownSources[sid]) {
        knownSources[sid] = true
        sourceOptions.push({ id: sid, label: sourceLabel(sid) })
      }
    }
    var filterSources = view === 'spaces' ? sourceOptions.filter(function (o) { return o.id !== 'pool' }) : sourceOptions
    if (sourceFilter !== 'all' && !filterSources.some(function (o) { return o.id === sourceFilter })) {
      filterSources = filterSources.concat([{ id: sourceFilter, label: sourceLabel(sourceFilter) }])
    }

    function bindingsOf(row) {
      return Array.isArray(row.bindings) ? row.bindings.filter(function (b) { return b && typeof b === 'object' }) : []
    }
    function isPoolScopedMcp(row) {
      return !!(row && row.kind === 'mcp' && srcOf(row) === 'pool' &&
        Array.isArray(row.modes) && row.modes.indexOf('scoped') !== -1)
    }
    function realModesFor(row) {
      var kind = row && row.kind
      if (kind === 'mcp' && isPoolScopedMcp(row)) return ['shared', 'scoped', 'independent']
      return Object.prototype.hasOwnProperty.call(KIND_MODES, kind) ? KIND_MODES[kind] : ['shared', 'independent']
    }
    function rowModes(row) {
      // Only a pool-owned MCP whose row explicitly advertises scoped after
      // backend protocol verification gets that choice. Legacy plugin scoped
      // bindings stay visible as compatibility imports, never as true isolation.
      var real = realModesFor(row)
      var raw = Array.isArray(row && row.modes) ? row.modes : real
      return MODES.filter(function (m) { return real.indexOf(m) !== -1 && raw.indexOf(m) !== -1 })
    }
    function modeUnsupportedReason(row, mode) {
      var kind = row && row.kind
      if (mode === 'scoped' && kind === 'mcp' && srcOf(row) !== 'pool') {
        return tr('仅公共池自有的 MCP 可声明此档；此来源不支持，不能伪造同进程配置隔离。', 'Only pool-owned MCP servers can declare this tier; this source does not support it and no in-runtime isolation is simulated.')
      }
      if (mode === 'scoped' && kind === 'mcp') {
        return tr('该 MCP 未声明经协议验证的 scoped 支持；此资源不支持此档位，不能伪造同进程配置隔离。', 'This MCP server has not declared verified scoped support; it does not support this tier and no in-runtime isolation is simulated.')
      }
      if (mode === 'scoped' && kind === 'plugin') {
        return tr('插件白名单只能作为兼容引入，由目标实例自己的进程加载，不是同进程配置隔离；此档位不适用。', 'Plugin allowlists are compatibility imports loaded by the target instance in its own runtime, not same-runtime configuration isolation; this tier does not apply.')
      }
      return realModesFor(row).indexOf(mode) === -1
        ? tr('此类型不支持此档位，不能伪造同进程配置隔离。', 'This resource kind does not support this tier; no simulated in-runtime isolation.')
        : tr('该资源未报告支持此档位', 'This resource does not report support for this mode')
    }
    function isHall() {
      return !spaceId
    }
    function versionsOf(row) {
      if (!Array.isArray(row.versions)) return []
      return row.versions.filter(function (v) {
        return v && typeof v === 'object' && typeof v.archiveId === 'string' && v.archiveId
      })
    }
    function pendingOf(row) {
      var p = row.pending
      if (!p || typeof p !== 'object' || Array.isArray(p)) return null
      if (typeof p.kind !== 'string' && typeof p.version !== 'string' && typeof p.fromVersion !== 'string') return null
      return p
    }
    function connectorsFor(row) {
      var out = []
      var rid = String(row.id)
      for (var i = 0; i < connectors.length; i++) {
        var c = connectors[i]
        if (!c || typeof c !== 'object') continue
        if (typeof c.rowId === 'string' && c.rowId === rid) { out.push(c); continue }
        if (row.kind === 'mcp' && typeof c.server === 'string' && c.server === row.name &&
            (c.sourceId === undefined || c.sourceId === null || c.sourceId === srcOf(row))) out.push(c)
      }
      return out
    }
    function versionLabel(value) {
      return (value === undefined || value === null || value === '') ? tr('未标注', 'unversioned') : String(value)
    }
    function timeLabel(value) {
      if (value === undefined || value === null || value === '') return ''
      var date = new Date(value)
      if (isNaN(date.getTime())) return ''
      try { return date.toISOString().replace('T', ' ').slice(0, 16) + ' UTC' } catch (_e) { return '' }
    }
    function bindingFor(row, targetId) {
      var list = bindingsOf(row)
      for (var i = 0; i < list.length; i++) if (String(list[i].spaceId) === String(targetId)) return list[i]
      return null
    }
    function preferredModeFor(row, targetId) {
      var existing = bindingFor(row, targetId)
      if (existing && typeof existing.mode === 'string' && existing.mode) return existing.mode
      var supported = rowModes(row)
      var pref = ['scoped', 'independent', 'shared']
      for (var i = 0; i < pref.length; i++) if (supported.indexOf(pref[i]) !== -1) return pref[i]
      return ''
    }
    function targetsFor(row) {
      var own = srcOf(row)
      return targetOptions.filter(function (t) {
        // The backend rejects binding a non-pool row to its own source space.
        return own === 'pool' || t.id !== own
      })
    }
    function defaultTargetFor(row) {
      var list = targetsFor(row)
      if (spaceId && list.some(function (t) { return t.id === spaceId })) return spaceId
      return list.length ? list[0].id : ''
    }
    var viewCounts = {
      all: rows.length,
      pool: rows.filter(function (r) { return r.visibility === 'public' }).length,
      spaces: rows.filter(function (r) { return srcOf(r) !== 'pool' }).length,
    }
    var viewDefs = [
      ['all', tr('全部资源', 'All resources')],
      ['pool', tr('公共池', 'Public pool')],
      ['spaces', tr('各实例资源', 'Instance resources')],
    ]

    var inView = rows.filter(function (row) {
      if (view === 'pool') return row.visibility === 'public'
      if (view === 'spaces') return srcOf(row) !== 'pool'
      return true
    })
    var trimmedQuery = query.trim().toLowerCase()
    var visibleRows = inView.filter(function (row) {
      if (sourceFilter !== 'all' && srcOf(row) !== sourceFilter) return false
      if (kindFilter !== 'all' && row.kind !== kindFilter) return false
      if (!trimmedQuery) return true
      var hay = [row.name, row.description, row.id, row.version, row.kind, kindLabel(row.kind), sourceLabel(srcOf(row))].filter(function (v) { return v !== undefined && v !== null }).join(' ').toLowerCase()
      return hay.indexOf(trimmedQuery) !== -1
    })
    var hasFilters = !!trimmedQuery || sourceFilter !== 'all' || kindFilter !== 'all'

    function clearFilters() {
      if (busy) return
      setQuery('')
      setSourceFilter('all')
      setKindFilter('all')
      setEditor(null)
      setConfirm(null)
    }

    function switchView(next) {
      if (busy || next === view) return
      setView(next)
      setEditor(null)
      setConfirm(null)
      if (next === 'spaces' && sourceFilter === 'pool') setSourceFilter('all')
    }

    function openBind(row) {
      if (busy) return
      var rid = String(row.id)
      if (editor && String(editor.id) === rid && editor.kind === 'bind') { setEditor(null); return }
      var targetId = defaultTargetFor(row)
      setConfirm(null)
      setEditor({
        kind: 'bind', id: row.id, rid: rid, targetId: targetId,
        mode: preferredModeFor(row, targetId),
        scopeText: '', scopeError: '',
      })
    }

    function openEdit(row, binding) {
      if (busy) return
      var rid = String(row.id)
      var targetId = String(binding.spaceId)
      if (editor && editor.kind === 'edit' && String(editor.id) === rid && String(editor.targetId) === targetId) { setEditor(null); return }
      setConfirm(null)
      setEditor({
        kind: 'edit', id: row.id, rid: rid, targetId: targetId,
        mode: typeof binding.mode === 'string' ? binding.mode : '',
        scopeText: '', scopeError: '',
      })
    }

    function changeEditorTarget(row, targetId) {
      var existing = bindingFor(row, targetId)
      setEditor(Object.assign({}, editor, {
        targetId: targetId,
        mode: existing ? (typeof existing.mode === 'string' ? existing.mode : preferredModeFor(row, targetId)) : preferredModeFor(row, targetId),
        scopeText: '', scopeError: '',
      }))
      if (confirm) setConfirm(null)
    }

    function toggleVisibility(row) {
      if (busy || lock.current) return
      var next = row.visibility === 'public' ? 'private' : 'public'
      var payload = { action: 'visibility', id: row.id, visibility: next, confirmed: true }
      var text = next === 'public'
        ? tr('将“' + row.name + '”设为公开？其他实例可在资源中心看到并入池接入。公开不会直接发布凭据或历史，但共享档位仍可能共用账号与插件内记录。', 'Make "' + row.name + '" public? Other instances can discover and attach it from the Resource Center. Credentials and history are not published directly, but shared modes can still share accounts and in-plugin records.')
        : tr('将“' + row.name + '”设为私有？其他实例将不再能从公共池发现或接入它；已有接入的后续可用性由服务端按来源保护核对。', 'Make "' + row.name + '" private? Other instances will no longer discover or attach it from the public pool. The server checks source protection for existing attachments.')
      return askConfirm(String(row.id), payload, text, { done: tr('共享范围已更新。', 'Visibility updated.') })
    }

    function toggleRowEnabled(row) {
      if (busy || lock.current) return
      var next = !(row.enabled === true)
      var payload = { action: 'enable', id: row.id, enabled: next }
      if (next) { return runAction(payload, { done: tr('已启用。', 'Enabled.') }) }
      var list = bindingsOf(row)
      if (list.length) {
        return askConfirm(String(row.id), Object.assign({}, payload, { confirmed: true }),
          tr('停用“' + row.name + '”？当前有 ' + list.length + ' 个实例接入此资源，停用后它们可能无法继续使用。', 'Disable "' + row.name + '"? ' + list.length + ' instance(s) are attached to this resource and may lose access.'),
          { done: tr('已停用。', 'Disabled.') })
      } else {
        return runAction(payload, { done: tr('已停用。', 'Disabled.') })
      }
    }

    function toggleBindingEnabled(row, binding) {
      if (busy || lock.current) return
      var next = !(binding.enabled === true)
      var target = targetName(binding.spaceId)
      var payload = { action: 'enable', id: row.id, targetId: String(binding.spaceId), enabled: next }
      if (next) { return runAction(payload, { done: tr('接入已启用。', 'Attachment enabled.') }) }
      return askConfirm(String(row.id), Object.assign({}, payload, { confirmed: true }),
        tr('停用“' + target + '”对“' + row.name + '”的接入？正在使用该资源的任务可能受影响。', 'Disable "' + row.name + '" for "' + target + '"? Running tasks using this resource may be affected.'),
        { done: tr('接入已停用。', 'Attachment disabled.') })
    }

    function askRemove(row) {
      if (busy || lock.current) return
      return askConfirm(String(row.id), { action: 'remove', id: row.id, confirmed: true },
        tr('从公共池移除独立条目“' + row.name + '”？仅移除池内登记、共享范围和绑定记录，不会卸载或改写任何来源空间中的资源；仍有绑定时不能移除。', 'Remove standalone pool entry "' + row.name + '"? Only the pool registration, visibility and binding records are removed; nothing in source workspaces is uninstalled or rewritten. Entries with attachments cannot be removed.'),
        { done: tr('已从公共池移除。', 'Removed from the public pool.') })
    }

    function askPublish(row) {
      if (busy || lock.current) return
      return askConfirm(String(row.id), { action: 'publish', id: row.id, confirmed: true },
        tr('将“' + row.name + '”发布到公共池？会按来源当前版本与来源保护规则登记为池条目，其他实例可发现并接入；不会自动安装到任何实例，也不会复制凭据或历史。', 'Publish "' + row.name + '" to the public pool? A pool entry is registered from the source\'s current version under its source protection rules. Other instances can discover and attach it; nothing is installed automatically, and credentials or history are not copied.'),
        { done: tr('已发布到公共池。', 'Published to the public pool.') })
    }

    function toggleSourceEnabled(sourceId, enabled) {
      if (busy || lock.current) return
      if (!sourceId || sourceId === 'unknown' || sourceId === 'pool') return
      if (enabled) {
        return runAction({ action: 'source', sourceId: sourceId, enabled: true },
          { done: tr('来源级开关已恢复；单独停用的资源仍需逐个启用。', 'The source-level switch is restored; individually disabled resources still need enabling.') })
      }
      return askConfirm('source:' + sourceId, { action: 'source', sourceId: sourceId, enabled: false, confirmed: true },
        tr('停用来源“' + sourceLabel(sourceId) + '”？该来源下的资源会全部离线，相关绑定可能暂停；不会卸载、删除或改写任何资源。', 'Disable source "' + sourceLabel(sourceId) + '"? All resources from this source go offline and related attachments may pause. Nothing is uninstalled, deleted or rewritten.'),
        { done: tr('来源已停用。', 'Source disabled.') })
    }

    function askUnbind(row, binding) {
      if (busy || lock.current) return
      var target = targetName(binding.spaceId)
      return askConfirm(String(row.id), { action: 'unbind', id: row.id, targetId: String(binding.spaceId), confirmed: true },
        tr('断开“' + target + '”对“' + row.name + '”的接入？该实例将无法继续使用此资源；来源副本与本地数据不会被删除。', 'Disconnect "' + row.name + '" from "' + target + '"? The instance will no longer be able to use this resource. The source copy and local data will not be deleted.'),
        { done: tr('已断开接入。', 'Attachment removed.') })
    }

    function guideSync(row, binding) {
      if (busy || lock.current) return
      var target = targetName(binding.spaceId)
      setConfirm(null)
      setFeedback({
        kind: 'status', syncGuide: true,
        text: tr('“' + row.name + '”→“' + target + '”的可迁移配置请在本页下方的「配置同步」面板（Configuration sync）中预览并应用：先选来源与目标，再按字段勾选或回滚。资源行不会直接提交覆盖，也不会复制凭据或历史。', 'Migratable configuration for "' + row.name + '" → "' + target + '" is previewed and applied in the Configuration sync panel on this page: pick a source and targets, then select fields or roll back. Resource rows never submit overwrites or copy credentials or history.'),
      })
    }

    function askRestoreVersion(row, record) {
      if (!isHall() || busy || lock.current) return
      var target = versionLabel(record && record.version)
      var current = versionLabel(row.version)
      return askConfirm(String(row.id), { action: 'restoreVersion', id: row.id, archiveId: String(record.archiveId), confirmed: true },
        tr('将“' + row.name + '”恢复到归档版本 v' + target + '？当前版本 v' + current + ' 会先归档且可再恢复；若被已接入实例引用，会排队等待这些实例空闲后切换，不会中断正在运行的任务。', 'Restore "' + row.name + '" to archived version v' + target + '? Current version v' + current + ' is archived first and can be restored again. When attached instances reference it, the switch queues until they are idle and does not interrupt running work.'),
        { done: tr('版本恢复已提交。', 'Version restore submitted.') })
    }

    function askDeleteVersion(row, record) {
      if (!isHall() || busy || lock.current) return
      var target = versionLabel(record && record.version)
      return askConfirm(String(row.id), { action: 'deleteVersion', id: row.id, archiveId: String(record.archiveId), confirmed: true },
        tr('永久删除“' + row.name + '”的归档版本 v' + target + '？此操作不可撤销，不会卸载当前版本；若该版本仍被引用或被待生效迁移引用，服务端会拒绝并列出引用者。', 'Permanently delete archived version v' + target + ' of "' + row.name + '"? This cannot be undone; the active version is not uninstalled. If the release is still referenced or targeted by a pending switch, the server refuses and lists the references.'),
        { done: tr('归档版本已删除。', 'Archived version deleted.') })
    }

    function askCancelUpdate(row, pending) {
      if (!isHall() || busy || lock.current) return
      return askConfirm(String(row.id), { action: 'cancelUpdate', id: row.id, confirmed: true },
        tr('取消“' + row.name + '”排队中的版本迁移（v' + versionLabel(pending.fromVersion) + ' → v' + versionLabel(pending.version) + '）？当前版本保持不变，之后可重新发起。', 'Cancel the queued version switch for "' + row.name + '" (v' + versionLabel(pending.fromVersion) + ' → v' + versionLabel(pending.version) + ')? The current version stays unchanged and you can request it again later.'),
        { done: tr('排队迁移已取消。', 'Queued switch cancelled.') })
    }

    function modeImpact(mode, row, targetId) {
      var target = targetName(targetId)
      var others = bindingsOf(row).filter(function (b) { return String(b.spaceId) !== String(targetId) }).length
      var suffix = others > 0 ? tr(' 目前另有 ' + others + ' 个实例接入此资源。', ' ' + others + ' other instance(s) are already attached to this resource.') : ''
      if (mode === 'shared') {
        if (isCompatibilityWhitelist(row, mode)) {
          return tr('影响范围：仅“' + target + '”的目标实例白名单；由该实例自己的进程加载插件，不是同进程完全共享，不复制来源配置、凭据或业务记录。', 'Impact: only the target instance allowlist of "' + target + '"; the target instance loads the plugin in its own runtime. This is not same-runtime full sharing and copies no source configuration, credentials or records.') + suffix
        }
        return tr('影响范围：目标“' + target + '”及所有共享同一进程身份与配置的实例；配置修改对全部使用者同时生效。首次使用共享账号、额度或历史前需确认。', 'Impact: "' + target + '" and every instance sharing this runtime identity and configuration; edits apply to all users at once. Confirm scope before first use of shared accounts, quota or history.') + suffix
      }
      if (mode === 'scoped') {
        if (isCompatibilityWhitelist(row, mode)) {
          return tr('影响范围：这是旧版 scoped 的兼容引入路径，仅写入“' + target + '”的目标实例白名单，由该实例自己的进程加载，不是同进程分实例配置隔离，也不复制来源配置。', 'Impact: this is the compatibility-import path for legacy scoped; it only updates the target instance allowlist of "' + target + '", loaded by that instance in its own runtime. It is not same-runtime per-instance configuration isolation and copies no source configuration.') + suffix
        }
        if (!isPoolScopedMcp(row)) {
          return tr('当前资源未声明经验证的 scoped 支持，不能作为同进程分实例档接入。', 'This resource has not declared verified scoped support and cannot use the same-runtime per-instance tier.') + suffix
        }
        return tr('影响范围：仅“' + target + '”使用此绑定自己的身份与可选 scopeConfig；与同一公共池 MCP 服务的其他实例共用 owner 进程，隔离范围由服务端声明决定。scopeConfig 仅保存于本绑定、不在公有清单披露；这不是独立进程副本。', 'Impact: only "' + target + '" uses its own identity and optional scopeConfig for this attachment. It shares the owner runtime of this pool MCP server with other attached instances, with isolation determined by the server declaration. scopeConfig is stored only on this attachment and is not disclosed in the public catalog; this is not a separate runtime copy.') + suffix
      }
      if (mode === 'independent') {
        return tr('影响范围：仅“' + target + '”的独立副本；切换到此档不会复制现有配置，安装、授权与数据从各自起点开始。', 'Impact: only the separate copy in "' + target + '". Switching to this mode does not copy existing configuration; installation, authorization and data start fresh.') + suffix
      }
      return tr('此资源未报告支持任何共享档位，无法接入。', 'This resource reports no supported sharing mode and cannot be attached.')
    }

    function parseScopeConfig(text) {
      var raw = typeof text === 'string' ? text.trim() : ''
      if (!raw) return { ok: true, empty: true }
      var parsed
      try { parsed = JSON.parse(raw) } catch (_e) {
        return { ok: false, error: tr('作用域配置必须是有效的 JSON 对象文本。', 'Scope config must be valid JSON object text.') }
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, error: tr('作用域配置必须是平面 JSON 对象，不能是数组或 null。', 'Scope config must be a flat JSON object, not an array or null.') }
      }
      var keys = Object.keys(parsed)
      if (keys.length > 32) return { ok: false, error: tr('作用域配置最多包含 32 个字段。', 'Scope config may contain at most 32 fields.') }
      var out = {}
      var keyPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/
      var secretKey = /(?:secret|token|password|passwd|pwd|credential|authorization|cookie|private[_-]?key|api[_-]?key|access[_-]?key|bearer|session)/i
      var pathKey = /(?:^|[_-])(?:path|file|filepath|dir|directory|cwd|url|uri|command|cmd|env|headers|args)(?:$|[_-])/i
      var stringPattern = /^[A-Za-z0-9][A-Za-z0-9._:@+-]*$/
      var sensitiveValue = /(?:-----BEGIN|bearer\s+\S|(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,}|(?:AKIA|ASIA)[0-9A-Z]{12,}|xox[baprs]-[A-Za-z0-9-]{8,}|AIza[0-9A-Za-z_-]{10,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}|(?:api[-_]?key|apikey|password|passwd|pwd|secret|token|authorization|cookie|credential|access[-_]?key|secret[-_]?key)\s*[:=：]\s*\S)/i
      for (var i = 0; i < keys.length; i++) {
        var key = keys[i]
        var normalizedKey = key.replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        if (!keyPattern.test(key) || key === 'constructor' || key === 'prototype' || secretKey.test(key) || pathKey.test(normalizedKey)) {
          return { ok: false, error: tr('作用域配置字段名必须是简短字母数字标识，且不得指向凭据、路径、命令或环境数据。', 'Scope config field names must be short alphanumeric identifiers and must not refer to credentials, paths, commands or environment data.') }
        }
        var value = parsed[key]
        if (typeof value === 'string') {
          if (value.length > 128 || /[\u0000-\u001f\u007f]/.test(value) || /[\\/]/.test(value) || value.indexOf('..') !== -1 || value.indexOf('://') !== -1 || /^[A-Za-z]:/.test(value) || value.charAt(0) === '~' || !stringPattern.test(value) || sensitiveValue.test(value)) {
            return { ok: false, error: tr('作用域配置的字符串值必须是简短标识，且不得像凭据或路径（最长 128 个字符）。', 'Scope config string values must be short labels and must not look like credentials or paths (at most 128 characters).') }
          }
          out[key] = value
        } else if (typeof value === 'number') {
          if (!isFinite(value)) return { ok: false, error: tr('作用域配置的数值必须是有限数字。', 'Scope config numbers must be finite.') }
          out[key] = value
        } else if (typeof value === 'boolean' || value === null) {
          out[key] = value
        } else {
          return { ok: false, error: tr('作用域配置的值只能是字符串、有限数字、布尔值或 null；不允许嵌套对象或数组。', 'Scope config values must be strings, finite numbers, booleans or null; nested objects and arrays are not allowed.') }
        }
      }
      var serialized = ''
      try { serialized = JSON.stringify(out) } catch (_e) { serialized = '' }
      if (!serialized) return { ok: false, error: tr('作用域配置无法序列化。', 'Scope config could not be serialized.') }
      if (serialized.length > 2048) return { ok: false, error: tr('作用域配置过大：序列化后最多 2048 个字符。', 'Scope config is too large: serialized JSON may be at most 2048 characters.') }
      return { ok: true, value: out }
    }

    function submitEditor(row) {
      if (!editor || busy || lock.current) return
      var supported = rowModes(row)
      var existing = bindingFor(row, editor.targetId)
      var allowed = supported.indexOf(editor.mode) !== -1 || !!(existing && existing.mode === editor.mode)
      if (!editor.targetId || !editor.mode || !allowed || row.visibility !== 'public') return
      var compatibility = isCompatibilityWhitelist(row, editor.mode)
      // Submitting the editor is the explicit confirmation required when the
      // target is an isolated workspace. Shared mode still gets its own step.
      var payload = { action: 'bind', id: row.id, targetId: String(editor.targetId), mode: editor.mode, confirmed: true }
      if (editor.mode === 'scoped' && isPoolScopedMcp(row)) {
        var scopeResult = parseScopeConfig(editor.scopeText)
        if (!scopeResult.ok) {
          setFeedback(null)
          setEditor(Object.assign({}, editor, { scopeError: scopeResult.error }))
          return
        }
        if (!scopeResult.empty) payload.scopeConfig = scopeResult.value
      }
      var opts = { done: tr('接入已保存。', 'Attachment saved.'), degraded: compatibility }
      if (editor.mode === 'shared' || compatibility) {
        var confirmText = compatibility
          ? tr('兼容引入：将插件“' + row.name + '”接入“' + targetName(editor.targetId) + '”？只会写入目标实例白名单，由目标实例自己的进程加载，不是同进程完全共享或配置隔离，也不会复制来源配置、凭据或业务记录。', 'Compatibility import: attach plugin "' + row.name + '" to "' + targetName(editor.targetId) + '"? Only the target instance allowlist is updated and the target instance loads it in its own runtime; this is not same-runtime full sharing or isolated configuration, and source configuration, credentials or records are not copied.')
          : tr('完全共享“' + row.name + '”到“' + targetName(editor.targetId) + '”？将共用进程缓存、登录身份与额度、配置及插件内业务记录，影响所有共享此配置的实例；配置修改会同时生效。', 'Fully share "' + row.name + '" with "' + targetName(editor.targetId) + '"? This shares the runtime cache, signed-in identity and quota, configuration and in-plugin records with every instance using this configuration; edits apply to all of them.')
        return askConfirm(String(row.id), payload, confirmText, opts)
      } else {
        return runAction(payload, opts)
      }
    }

    function updateDraft(field, value) {
      var patch = {}
      patch[field] = value
      setAddDraft(Object.assign({}, addDraft, patch))
      setAddError('')
      if (confirm && confirm.anchor === 'add') setConfirm(null)
    }

    function toggleAdd() {
      if (busy) return
      if (adding) {
        setAdding(false); setAddError('')
        if (confirm && confirm.anchor === 'add') setConfirm(null)
      } else {
        setAdding(true); setAddError('')
        setEditor(null)
        if (confirm) setConfirm(null)
      }
    }

    function closeAdd() {
      if (busy) return
      setAdding(false); setAddError('')
      if (confirm && confirm.anchor === 'add') setConfirm(null)
    }

    function parseArgs(text) {
      return String(text || '').split(/\r?\n/).map(function (line) { return line.trim() }).filter(function (line) { return line.length > 0 })
    }

    function validHttpUrl(value) {
      return /^https?:\/\/\S+$/i.test(String(value || ''))
    }

    function submitAdd() {
      if (!isHall() || busy || lock.current) return
      var name = addDraft.name.trim()
      var version = addDraft.version.trim()
      var description = addDraft.description.trim()
      var transport = addDraft.transport === 'url' ? 'url' : 'stdio'
      if (!name) { setAddError(tr('请填写资源名称。', 'Enter a resource name.')); return }
      if (!version) { setAddError(tr('请填写版本号。', 'Enter a version.')); return }
      var mcpConfig
      if (transport === 'url') {
        var url = addDraft.url.trim()
        if (!validHttpUrl(url)) { setAddError(tr('请填写有效的 HTTP(S) 地址（url）。', 'Enter a valid HTTP(S) URL (url).')); return }
        mcpConfig = { url: url }
      } else {
        var command = addDraft.command.trim()
        if (!command) { setAddError(tr('请填写启动命令（command）。', 'Enter the startup command.')); return }
        mcpConfig = { command: command, args: parseArgs(addDraft.args) }
      }
      if (addDraft.ack !== true) {
        setAddError(tr('请先勾选确认：不支持 env、headers、账号或凭据等字段，只提交受支持的 command/args 或 url。', 'Confirm first: env, headers, accounts and credentials are not supported; only the supported command/args or url are submitted.'))
        return
      }
      var visibility = addDraft.visibility === 'public' ? 'public' : 'private'
      var resource = { kind: 'mcp', name: name, version: version, visibility: visibility, mcpConfig: mcpConfig }
      if (description) resource.description = description
      var scopedRequested = addDraft.scopedProtocol === true
      if (scopedRequested) resource.scopedProtocol = true
      var payload = { action: 'publish', resource: resource }
      var done = visibility === 'public'
        ? tr('MCP 连接器已发布到公共池。', 'MCP server published to the public pool.')
        : tr('MCP 连接器已添加到资源中心。', 'MCP server added to the Resource Center.')
      var configLabel = transport === 'url' ? 'URL' : 'stdio: ' + mcpConfig.command
      var scopedNote = scopedRequested
        ? tr(' 已请求 scoped 同进程分实例档：发布前会真实连接核验服务端协议声明，未声明则拒绝发布该档。', ' Scoped same-runtime sharing was requested: publishing first performs a real connection probe to verify the server declaration; an undeclared server is rejected for this tier.')
        : ''
      setAddError('')
      if (visibility === 'public') {
        return askConfirm('add', Object.assign({}, payload, { confirmed: true }),
          tr('将独立 MCP 连接器“' + name + ' v' + version + '”（' + configLabel + '）公开到公共池？其他实例可以发现并接入；公开不等于授权任何账号或凭据。仅支持 command/args 或 url，不支持 env、headers、账号、凭据等字段。', 'Publish standalone MCP server "' + name + ' v' + version + '" (' + configLabel + ') to the public pool? Other instances can discover and attach it; visibility does not grant accounts or credentials. Only command/args or url are supported; env, headers, accounts and credentials are not.') + scopedNote,
          { done: done, resetAdd: true })
      } else {
        return runAction(payload, { done: done, resetAdd: true })
      }
    }

    function renderConfirmBlock(anchor) {
      if (!confirm || confirm.anchor !== anchor) return null
      return h('div', { className: 'rc-confirm', role: 'group', 'aria-label': tr('确认操作', 'Confirm action'), 'data-rc-confirm': anchor },
        h('p', null, confirm.text),
        h('div', { className: 'rc-actions' },
          h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'confirm', 'data-rc-id': anchor, disabled: !!busy, onClick: function () { if (lock.current) return; return runAction(confirm.payload, confirm.opts) } }, tr('确认', 'Confirm')),
          h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-action': 'cancel-confirm', 'data-rc-id': anchor, disabled: !!busy, onClick: function () { if (lock.current) return; setConfirm(null) } }, tr('取消', 'Cancel'))))
    }

    function pill(text, tone, role, extra) {
      var props = { className: 'rc-pill', 'data-tone': tone || 'muted', 'data-rc-role': role }
      if (extra) Object.assign(props, extra)
      return h('span', props, text)
    }

    function rowButton(action, text, id, target, extra, variant) {
      var props = {
        type: 'button',
        className: 'dshws-btn dshws-btn-sm' + (variant === 'primary' ? ' dshws-btn-primary' : '') + (variant === 'danger' ? ' dshws-btn-danger' : ''),
        'data-rc-action': action,
        'data-rc-id': String(id),
        disabled: !!busy,
        onClick: extra,
      }
      if (target !== undefined && target !== null) props['data-rc-target'] = String(target)
      return h('button', props, text)
    }

    function renderEditor(row, rid, supported, existing) {
      if (!editor || String(editor.id) !== rid) return null
      var editing = editor.kind === 'edit'
      var targets = targetsFor(row)
      if (editing && editor.targetId && !targets.some(function (t) { return t.id === String(editor.targetId) })) targets.push({ id: String(editor.targetId), name: targetName(editor.targetId) })
      var isAllowed = supported.indexOf(editor.mode) !== -1 || !!(existing && existing.mode === editor.mode)
      var isPublic = row.visibility === 'public'
      var warning = modeWarningText(row, editor.mode)
      var showScope = isPoolScopedMcp(row) && editor.mode === 'scoped'
      return h('div', { className: 'rc-editor', 'data-rc-editor': rid },
        h('h3', null, editing ? tr('编辑接入：', 'Edit attachment: ') + row.name : tr('接入到实例：', 'Attach resource: ') + row.name),
        h('div', { className: 'rc-editor-grid' },
          h('label', { className: 'rc-field' },
            h('span', null, tr('目标实例', 'Target instance')),
            h('select', { className: 'dshws-select', 'data-rc-editor-target': rid, value: String(editor.targetId || ''), disabled: !!busy || editing, 'aria-label': tr('目标实例', 'Target instance'), onChange: function (e) { changeEditorTarget(row, e.target.value) } },
              targets.map(function (t) { return h('option', { key: t.id, value: t.id }, t.name + (t.id === spaceId ? ' · ' + tr('当前空间', 'This workspace') : '')) })))),
        h('fieldset', { className: 'rc-mode-field' },
          h('legend', null, tr('共享档位', 'Sharing mode')),
          h('div', { className: 'rc-mode-list' },
            MODES.map(function (m) {
              var supportedMode = supported.indexOf(m) !== -1
              var keepExisting = !!(existing && existing.mode === m)
              var allowed = supportedMode || keepExisting
              return h('label', { key: m, className: 'rc-mode', 'data-checked': editor.mode === m, 'data-disabled': !allowed, 'data-rc-mode-option': m, title: allowed ? undefined : modeUnsupportedReason(row, m) },
                h('input', { type: 'radio', name: 'rc-mode-' + rid, value: m, checked: editor.mode === m, disabled: !!busy || !allowed, 'data-rc-mode-input': m, onChange: function () { setEditor(Object.assign({}, editor, { mode: m, scopeError: '' })); setConfirm(null) } }),
                h('span', { className: 'rc-mode-body' }, h('strong', null, modeLabel(m, row)), h('span', { className: 'dshws-next-muted' }, modeDescription(m, row))))
            }))),
        warning ? h('div', { className: 'rc-confirm', role: 'note', 'data-rc-mode-warning': rid, 'data-rc-warning-mode': editor.mode },
          h('span', null, warning)) : null,
        showScope ? h('label', { className: 'rc-field', 'data-rc-scope-field': rid },
          h('span', null, tr('实例配置（可选 JSON 对象）', 'Instance scope config (optional JSON object)')),
          h('textarea', {
            className: 'dshws-input rc-args', 'data-rc-scope-config': rid, 'data-rc-role': 'scope-config',
            rows: 3, value: editor.scopeText || '', disabled: !!busy,
            'aria-label': tr('实例配置 JSON 对象', 'Instance scope config JSON object'),
            'aria-invalid': editor.scopeError ? true : undefined,
            placeholder: '{ "tenant": "blue", "shard": 1 }',
            onChange: function (e) { setEditor(Object.assign({}, editor, { scopeText: e.target.value, scopeError: '' })); if (confirm) setConfirm(null) },
          }),
          h('span', { className: 'rc-note', 'data-rc-role': 'scope-config-note' }, tr('可选。仅保存到本绑定，不在公有清单披露；留空则不提交、不覆盖已有配置。仅限平面 JSON 对象：短字母数字字段、字符串/数字/布尔/null 原始标量，禁止凭据和路径，最多 32 个字段、2 KB。', 'Optional. Saved only on this attachment and never disclosed in the public catalog. Leave blank to omit it and keep any existing setting unchanged. Flat JSON object only: short alphanumeric field names, string/number/boolean/null scalars, no credentials or paths, at most 32 fields and 2 KB.'))) : null,
        editor.scopeError ? h('p', { role: 'alert', className: 'dshws-next-error', 'data-rc-scope-error': rid }, editor.scopeError) : null,
        h('div', { className: 'rc-impact', role: 'note', 'data-rc-impact': rid },
          h('strong', null, tr('授权与影响', 'Authorization and impact')),
          h('span', null, !isPublic ? tr('当前资源为私有，需先开放共享后才能接入。', 'This resource is private. Share it publicly before attaching.')
            : !editor.targetId ? tr('没有可接入的目标实例；该资源属于当前来源，不能接回自己。', 'No eligible target instance is available. A row cannot be attached back to its own source.')
            : modeImpact(isAllowed ? editor.mode : '', row, editor.targetId)),
          h('span', { className: 'dshws-next-muted' }, tr('保存绑定会启用该接入；要暂停请使用绑定行的「停用」。服务端仍会核对权限、来源保护和待审批，提交不会自动批准。', 'Saving an attachment enables it; use Disable on the binding row to pause it. The server still checks permissions, source protection and approvals; submitting never auto-approves.'))),
        h('div', { className: 'rc-actions' },
          h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'submit-bind', 'data-rc-id': rid, disabled: !!busy || !editor.targetId || !editor.mode || !isAllowed || !isPublic, onClick: function () { return submitEditor(row) } }, editing ? tr('保存绑定', 'Save binding') : tr('确认接入', 'Confirm attach')),
          h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-action': 'close-editor', 'data-rc-id': rid, disabled: !!busy, onClick: function () { setEditor(null); setConfirm(null) } }, tr('取消', 'Cancel'))))
    }

    function renderEditorSection(row, rid) {
      var list = bindingsOf(row)
      var supported = rowModes(row)
      var existing = editor && String(editor.id) === rid ? bindingFor(row, editor.targetId) : null
      return h(React.Fragment, null,
        list.length > 0 && h('div', { className: 'rc-bindings', 'data-rc-bindings': rid },
          h('div', { className: 'rc-bindings-head' }, h('span', null, tr('已接入实例', 'Attached instances')), h('span', { className: 'dshws-badge' }, String(list.length))),
          list.map(function (b, index) {
            var targetId = String(b.spaceId === undefined || b.spaceId === null ? '' : b.spaceId)
            var st = statusInfo(b.status)
            var bindingWarning = modeWarningText(row, b.mode)
            return h('div', { key: targetId || ('binding-' + index), className: 'rc-binding', 'data-rc-binding': targetId, 'data-rc-binding-id': rid },
              h('div', { className: 'rc-binding-info' },
                h('strong', null, targetName(b.spaceId)),
                targetId === spaceId && spaceId ? pill(tr('本空间', 'This workspace'), 'accent', 'current-target') : null,
                h('span', { className: 'rc-bind-mode', 'data-rc-role': 'binding-mode', title: bindingWarning || undefined }, modeLabel(b.mode, row)),
                bindingWarning ? pill(isCompatibilityWhitelist(row, b.mode) ? tr('非真实同进程', 'Not same-runtime') : tr('未验证', 'Unverified'), 'warn', 'binding-mode-warning', { title: bindingWarning }) : null,
                pill(b.enabled === true ? tr('已启用', 'Enabled') : b.enabled === false ? tr('已停用', 'Disabled') : tr('启用未报告', 'Enablement not reported'), b.enabled === true ? 'ok' : 'muted', 'binding-enabled'),
                pill(st.text, st.tone, 'binding-status')),
              h('div', { className: 'rc-actions' },
                rowButton('edit-binding', tr('编辑', 'Edit'), row.id, targetId, function () { openEdit(row, b) }),
                srcOf(row) !== 'pool' ? rowButton('sync', tr('同步配置', 'Sync config'), row.id, targetId, function () { return guideSync(row, b) }) : null,
                rowButton('binding-enable', b.enabled === true ? tr('停用', 'Disable') : tr('启用', 'Enable'), row.id, targetId, function () { return toggleBindingEnabled(row, b) }),
                rowButton('unbind', tr('断开', 'Disconnect'), row.id, targetId, function () { return askUnbind(row, b) }, 'danger')))
          })),
        list.length === 0 && h('p', { className: 'dshws-next-muted', 'data-rc-bindings-empty': rid }, tr('尚未接入任何实例。', 'Not attached to any instance.')),
        renderEditor(row, rid, supported, existing),
        renderConfirmBlock(rid))
    }

    function archiveButton(action, text, rid, archiveId, onClick, variant) {
      return h('button', {
        type: 'button',
        className: 'dshws-btn dshws-btn-sm' + (variant === 'primary' ? ' dshws-btn-primary' : '') + (variant === 'danger' ? ' dshws-btn-danger' : ''),
        'data-rc-action': action,
        'data-rc-id': String(rid),
        'data-rc-archive-id': String(archiveId),
        disabled: !!busy,
        onClick: onClick,
      }, text)
    }

    function renderVersionSection(row, rid) {
      if (srcOf(row) !== 'pool') return null
      var pending = pendingOf(row)
      var versions = versionsOf(row)
      var hall = isHall()
      if (!hall && !pending && !versions.length) return null
      var pendingTitle = pending
        ? (pending.kind === 'restore'
          ? tr('待生效恢复：v' + versionLabel(pending.fromVersion) + ' → v' + versionLabel(pending.version), 'Queued restore: v' + versionLabel(pending.fromVersion) + ' → v' + versionLabel(pending.version))
          : tr('待生效迁移：v' + versionLabel(pending.fromVersion) + ' → v' + versionLabel(pending.version), 'Queued switch: v' + versionLabel(pending.fromVersion) + ' → v' + versionLabel(pending.version)))
        : ''
      return h('div', { className: 'rc-versions', 'data-rc-versions': rid },
        h('div', { className: 'rc-versions-head' },
          h('strong', null, tr('版本与迁移', 'Versions and migration')),
          hall
            ? h('span', { className: 'dshws-next-muted' }, tr('仅大厅可恢复、删除或取消排队', 'Restore, delete and cancel are hall-only'))
            : h('span', { className: 'dshws-next-muted' }, tr('只读：变更请到大厅', 'Read-only: make changes in the Hall'))),
        pending ? h('div', { className: 'rc-pending', 'data-rc-pending': rid },
          h('strong', null, pendingTitle),
          pending.requestedAt && timeLabel(pending.requestedAt)
            ? h('span', { className: 'rc-meta', 'data-rc-role': 'pending-requested' }, tr('请求时间：', 'Requested: ') + timeLabel(pending.requestedAt))
            : null,
          typeof pending.archiveId === 'string' && pending.archiveId
            ? h('span', { className: 'rc-meta', 'data-rc-role': 'pending-archive' }, tr('归档引用：', 'Archive: ') + pending.archiveId)
            : null,
          h('span', { className: 'dshws-next-muted' }, tr('等待引用此资源的现有实例空闲后切换，不会自动中断任务。', 'Applies once attached instances are idle; running work is never interrupted automatically.')),
          hall ? h('div', { className: 'rc-actions' },
            rowButton('cancel-update', tr('取消排队', 'Cancel queued switch'), row.id, null, function () { return askCancelUpdate(row, pending) }, 'danger')) : null) : null,
        versions.length ? h('div', { 'data-rc-version-list': rid }, versions.map(function (v, index) {
          var stamp = timeLabel(v.archivedAt)
          return h('div', { key: String(v.archiveId) + '-' + index, className: 'rc-version', 'data-rc-version': String(v.archiveId) },
            h('div', { className: 'rc-version-info' },
              h('strong', null, 'v' + versionLabel(v.version)),
              pill(tr('归档版本', 'Archived release'), 'muted', 'version-state'),
              stamp ? h('span', { className: 'rc-meta', 'data-rc-role': 'version-archived-at' }, tr('归档时间：', 'Archived: ') + stamp) : null),
            hall ? h('div', { className: 'rc-actions' },
              archiveButton('restore-version', tr('恢复此版本', 'Restore version'), row.id, v.archiveId, function () { return askRestoreVersion(row, v) }, 'primary'),
              archiveButton('delete-version', tr('删除此版本', 'Delete version'), row.id, v.archiveId, function () { return askDeleteVersion(row, v) }, 'danger')) : null)
        })) : (hall ? h('p', { className: 'rc-note', 'data-rc-versions-empty': rid }, tr('尚无归档版本。', 'No archived versions yet.')) : null))
    }

    function renderMigrationPreview(row, rid, list) {
      if (!isHall() || row.kind !== 'plugin') return null
      // Bound plugins only: first pass is a list derived from the current
      // attachments with per-item operations. Never invent same-runtime
      // isolation for a resource kind that cannot provide it.
      if (srcOf(row) !== 'pool' && !list.length) return null
      return h('div', { className: 'rc-migration', 'data-rc-migration': rid },
        h('strong', null, tr('迁移预览', 'Migration preview')),
        h('p', { className: 'rc-note' }, tr('基于当前已接入的实例（现有绑定）列出；可逐项编辑档位、停用或断开以释放引用。只有公共池自有且经协议验证声明支持的 MCP 可使用 scoped 同进程分实例档；插件白名单只是兼容引入，由目标实例自己的进程加载，不冒充同进程。', 'Derived from the currently attached instances (existing bindings). Edit a tier, disable or disconnect each item to release references. Only pool-owned MCP servers with verified scoped protocol support may use the same-runtime per-instance tier; plugin allowlists are compatibility imports loaded by the target instance in its own runtime, never presented as same-runtime sharing.')),
        list.length ? h('div', { 'data-rc-migration-list': rid }, list.map(function (b, index) {
          var targetId = String(b.spaceId === undefined || b.spaceId === null ? '' : b.spaceId)
          var bst = statusInfo(b.status)
          var migrationWarning = modeWarningText(row, b.mode)
          return h('div', { key: 'mig-' + targetId + '-' + index, className: 'rc-migration-item', 'data-rc-migration-item': targetId },
            h('div', { className: 'rc-binding-info' },
              h('strong', null, targetName(b.spaceId)),
              h('span', { className: 'rc-bind-mode', title: migrationWarning || undefined }, modeLabel(b.mode, row)),
              migrationWarning ? pill(isCompatibilityWhitelist(row, b.mode) ? tr('非真实同进程', 'Not same-runtime') : tr('未验证', 'Unverified'), 'warn', 'migration-mode-warning', { title: migrationWarning }) : null,
              pill(b.enabled === true ? tr('已启用', 'Enabled') : b.enabled === false ? tr('已停用', 'Disabled') : tr('启用未报告', 'Enablement not reported'), b.enabled === true ? 'ok' : 'muted', 'migration-enabled'),
              pill(bst.text, bst.tone, 'migration-status')),
            h('div', { className: 'rc-actions' },
              rowButton('migration-edit', tr('改档', 'Edit tier'), row.id, targetId, function () { openEdit(row, b) }),
              rowButton('migration-enable', b.enabled === true ? tr('停用', 'Disable') : tr('启用', 'Enable'), row.id, targetId, function () { return toggleBindingEnabled(row, b) }),
              rowButton('migration-unbind', tr('断开', 'Disconnect'), row.id, targetId, function () { return askUnbind(row, b) }, 'danger')))
        })) : h('p', { className: 'rc-note', 'data-rc-migration-empty': rid }, tr('目前没有已接入的实例，迁移无需等待。', 'Nothing is attached, so a migration does not wait.')))
    }

    function renderConnectors() {
      if (!loaded || !connectors.length) return null
      return h('section', { className: 'rc-connectors', 'data-rc-connectors': true, 'aria-label': tr('真实连接状态', 'Live connector status') },
        h('h3', null, tr('真实连接状态（' + connectors.length + '）', 'Live connector status (' + connectors.length + ')')),
        h('p', { className: 'rc-note' }, tr('来自实际服务报告的连接器状态，与是否启用、开放或已接入无关；离线时不会自动重载宿主，可按需手动重连。', 'Reported by the live service, separate from enabled, public or attached state. Offline connectors never reload a host automatically; reconnect manually when needed.')),
        connectors.map(function (c, index) {
          var server = typeof c.server === 'string' && c.server ? c.server : '?'
          var cst = statusInfo(c.state)
          var host = typeof c.host === 'string' && c.host ? c.host : ''
          var code = typeof c.code === 'string' && c.code ? c.code : ''
          var reason = typeof c.reason === 'string' && c.reason ? c.reason : ''
          var source = typeof c.sourceId === 'string' && c.sourceId ? sourceLabel(c.sourceId) : tr('未报告', 'Not reported')
          var rowId = typeof c.rowId === 'string' && c.rowId ? c.rowId : ''
          var canReconnect = c.recoverable === true && rowId !== ''
          return h('div', { key: String(server) + '-' + index, className: 'rc-connector', 'data-rc-connector': server, 'data-rc-connector-index': String(index) },
            h('div', { className: 'rc-connector-head' },
              h('strong', null, server),
              pill(cst.text, cst.tone, 'connector-state'),
              typeof c.mode === 'string' && c.mode ? pill(modeLabel(c.mode, c.mode === 'scoped' ? { kind: 'mcp', sourceId: 'pool', modes: ['scoped'] } : null), 'muted', 'connector-mode') : null,
              host ? h('span', { className: 'rc-meta', 'data-rc-role': 'connector-host' }, tr('宿主：', 'Host: ') + host) : null,
              c.recoverable === true ? pill(tr('可手动重连', 'Recoverable'), 'warn', 'connector-recoverable') : null,
              c.notify === true ? pill(tr('需要提醒', 'Needs attention'), 'warn', 'connector-notify') : null),
            h('div', { className: 'rc-meta' },
              h('span', { 'data-rc-role': 'connector-source' }, tr('来源：', 'Source: ') + source),
              rowId ? h('span', null, 'ID ', h('code', null, rowId)) : null,
              code ? h('span', { 'data-rc-role': 'connector-code' }, tr('代码：', 'Code: ') + code) : null),
            reason ? h('p', { className: 'rc-desc', 'data-rc-role': 'connector-reason' }, reason) : null,
            canReconnect ? h('div', { className: 'rc-actions' },
              rowButton('connector-reconnect', tr('手动重连', 'Reconnect'), rowId, null, function () {
                return runAction({ action: 'reconnect', id: rowId }, { done: tr('重连请求已提交。', 'Reconnect requested.') })
              })) : null)
        }))
    }

    function renderRow(row) {
      var id = row.id
      var rid = String(id)
      var src = srcOf(row)
      var st = statusInfo(row.status)
      var pending = pendingOf(row)
      var live = connectorsFor(row)
      var isPublic = row.visibility === 'public'
      var visibilityText = row.visibility === 'public' ? tr('公开', 'Public') : row.visibility === 'private' ? tr('私有', 'Private') : tr('共享范围未报告', 'Visibility not reported')
      var enabledText = row.enabled === true ? tr('已启用', 'Enabled') : row.enabled === false ? tr('已停用', 'Disabled') : tr('启用未报告', 'Enablement not reported')
      var list = bindingsOf(row)
      var hasEditor = !!(editor && String(editor.id) === rid)
      var canRemove = src === 'pool' && row.removable !== false
      var removeBlocked = list.length > 0
      return h('article', { key: rid, className: 'rc-item', 'data-rc-row': rid, 'data-rc-kind': row.kind || '', 'data-rc-source': src },
        h('div', { className: 'rc-item-head' },
          h('div', { className: 'rc-item-title' },
            h('h3', null, row.name || rid),
            pill(kindLabel(row.kind), 'accent', 'kind'),
            pill(visibilityText, isPublic ? 'ok' : 'muted', 'visibility', src === 'main' ? { title: tr('主端资源始终共享，不能设为私有。', 'Main resources are always shared and cannot be made private.') } : null),
            pill(enabledText, row.enabled === true ? 'ok' : 'muted', 'enabled'),
            pill(st.text, st.tone, 'status'),
            pending ? pill(pending.kind === 'restore'
              ? tr('待恢复：v' + versionLabel(pending.version), 'Queued restore: v' + versionLabel(pending.version))
              : tr('待生效：v' + versionLabel(pending.version), 'Queued: v' + versionLabel(pending.version)), 'warn', 'pending') : null,
            live.map(function (c, index) {
              var ci = statusInfo(c.state)
              var host = typeof c.host === 'string' && c.host ? ' · ' + c.host : ''
              return pill(tr('连接：', 'Live: ') + ci.text + host, ci.tone, 'connector', {
                key: 'live-connector-' + index,
                'data-rc-server': typeof c.server === 'string' ? c.server : '',
              })
            }))),
        h('div', { className: 'rc-meta' },
          h('span', { 'data-rc-role': 'source' }, tr('来源：', 'Source: ') + sourceLabel(src)),
          h('span', { 'data-rc-role': 'version' }, tr('版本：', 'Version: ') + (row.version === undefined || row.version === null || row.version === '' ? tr('未报告', 'Not reported') : String(row.version))),
          row.managedBy === 'pool-install' ? pill(row.devLink ? tr('开发联接（非自包含）', 'Dev link (external)') : tr('池独立托管', 'Pool-hosted'), row.devLink ? 'warn' : 'ok', 'pool-managed') : null,
          row.lineageSummary ? h('span', { 'data-rc-role': 'lineage' }, tr('血统：', 'Lineage: ') + String(row.lineageSummary)) : null,
          row.secretSummary && row.secretSummary.count > 0 ? pill(tr('隔离凭据：', 'Secrets: ') + row.secretSummary.count, 'accent', 'secrets-count') : null,
          row.oauthStatus && row.oauthStatus.enabled ? pill(row.oauthStatus.authorized ? tr('OAuth 已授权', 'OAuth authorized') : tr('OAuth 待登录', 'OAuth sign-in needed'), row.oauthStatus.authorized ? 'ok' : 'warn', 'oauth-status') : null,
          h('span', null, 'ID ', h('code', null, rid))),
        row.description ? h('p', { className: 'rc-desc', 'data-rc-role': 'description' }, String(row.description)) : null,
        h('div', { className: 'rc-actions rc-row-actions' },
          rowButton('open-bind', hasEditor ? tr('收起接入', 'Close attachment form') : (list.length ? tr('管理接入', 'Manage attachments') : tr('接入到实例', 'Attach to instance')), id, null, function () { openBind(row) }, hasEditor ? undefined : 'primary'),
          src !== 'pool' && isPublic ? rowButton('publish-to-pool', tr('发布到公共池', 'Publish to pool'), id, null, function () { return askPublish(row) }) : null,
          row.kind === 'mcp' ? rowButton('test', tr('测试', 'Test'), id, null, function () { return runAction({ action: 'test', id: row.id }, { done: tr('测试请求已提交。', 'Test request submitted.') }) }) : null,
          row.kind === 'mcp' ? rowButton('reconnect', tr('重连', 'Reconnect'), id, null, function () { return runAction({ action: 'reconnect', id: row.id }, { done: tr('重连请求已提交。', 'Reconnect requested.') }) }) : null,
          isHall() && src === 'pool' && row.kind === 'mcp' ? rowButton('open-pool-secrets', secretRow === rid ? tr('收起凭据/OAuth', 'Close secrets/OAuth') : tr('凭据 / OAuth', 'Secrets / OAuth'), id, null, function () { setSecretRow(secretRow === rid ? null : rid); setSecretKey(''); setSecretVal('') }) : null,
          src !== 'main' && row.managedBy !== 'pool-install' ? rowButton('visibility', isPublic ? tr('设为私有', 'Make private') : tr('开放共享', 'Share publicly'), id, null, function () { return toggleVisibility(row) }) : null,
          rowButton('row-enable', row.enabled === true ? tr('停用', 'Disable') : tr('启用', 'Enable'), id, null, function () { return toggleRowEnabled(row) }),
          canRemove ? h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-danger', 'data-rc-action': 'remove', 'data-rc-id': String(id), disabled: !!busy || removeBlocked, title: removeBlocked ? tr('请先解除全部接入', 'Unbind all attachments first') : undefined, onClick: function () { if (removeBlocked) return; return askRemove(row) } }, tr('移除', 'Remove')) : null),
        secretRow === rid && isHall() && src === 'pool' && row.kind === 'mcp' ? renderPoolSecretsDrawer(row) : null,
        renderMigrationPreview(row, rid, list),
        renderVersionSection(row, rid),
        renderEditorSection(row, rid))
    }

    function renderList() {
      if (!visibleRows.length) {
        var emptyText
        if (!rows.length) emptyText = tr('资源中心尚未收录任何资源。', 'No resources are registered in the Resource Center yet.')
        else if (view === 'pool' && !rows.some(function (r) { return r.visibility === 'public' })) emptyText = tr('公共池中还没有公开的资源。可将资源设为公开，或发布一个 MCP 连接器。', 'The public pool has no shared resources yet. Make a resource public or publish an MCP server.')
        else if (hasFilters) emptyText = tr('没有符合筛选条件的资源。', 'No resources match these filters.')
        else if (view === 'spaces') emptyText = tr('尚无实例来源的资源。', 'No instance-owned resources yet.')
        else emptyText = tr('没有可显示的资源。', 'No resources to display.')
        return h('div', { className: 'rc-empty', role: 'status', 'data-rc-empty': true }, emptyText)
      }
      if (view !== 'spaces') return h('div', { className: 'rc-list' }, visibleRows.map(renderRow))
      var order = []
      var groups = new Map()
      for (var i = 0; i < visibleRows.length; i++) {
        var key = srcOf(visibleRows[i])
        if (!groups.has(key)) { groups.set(key, []); order.push(key) }
        groups.get(key).push(visibleRows[i])
      }
      var ordered = []
      for (var o = 0; o < sourceOptions.length; o++) {
        var optId = sourceOptions[o].id
        if (optId !== 'all' && optId !== 'pool' && groups.has(optId)) ordered.push(optId)
      }
      for (var j = 0; j < order.length; j++) if (ordered.indexOf(order[j]) === -1) ordered.push(order[j])
      return h('div', { className: 'rc-list' }, ordered.map(function (groupId) {
        var items = groups.get(groupId)
        var sourceRows = rows.filter(function (r) { return srcOf(r) === groupId })
        var allDisabled = sourceRows.length > 0 && sourceRows.every(function (r) { return r.enabled === false })
        var sourceControl = groupId !== 'unknown' && groupId !== 'pool' ? h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm',
          'data-rc-action': 'source-toggle', 'data-rc-source': groupId, 'data-rc-enabled': allDisabled ? 'true' : 'false',
          disabled: !!busy,
          onClick: function () { return toggleSourceEnabled(groupId, allDisabled) },
        }, allDisabled ? tr('恢复来源', 'Allow source') : tr('停用来源', 'Disable source')) : null
        return h('section', { key: 'group-' + groupId, className: 'rc-group', 'data-rc-group': groupId },
          h('div', { className: 'rc-group-head' },
            h('h3', { className: 'rc-group-title' }, sourceLabel(groupId) + ' · ' + items.length + tr(' 项', ' items')),
            sourceControl),
          sourceControl ? renderConfirmBlock('source:' + groupId) : null,
          h('div', { className: 'rc-list-inner' }, items.map(renderRow)))
      }))
    }

    async function callPoolInstall(payload) {
      var req = requestRef.current
      if (typeof req !== 'function') return { ok: false, error: tr('请求函数不可用', 'Request unavailable') }
      setPoolBusy(String(payload.action || 'busy'))
      setPoolMsg(null)
      setPoolConflict(null)
      try {
        var res = await req('/pool-install', payload)
        if (!alive.current) return res
        if (!res || res.ok === false) {
          if (res && res.code === 'LINEAGE_CONFLICT') setPoolConflict(res)
          setPoolMsg({ kind: 'error', text: (res && res.error) || tr('池安装操作失败', 'Pool install failed') })
          return res
        }
        return res
      } catch (e) {
        if (alive.current) setPoolMsg({ kind: 'error', text: (e && e.message) || tr('请求失败', 'Request failed') })
        return { ok: false, error: (e && e.message) || 'failed' }
      } finally {
        if (alive.current) setPoolBusy('')
      }
    }

    function renderPoolSecretsDrawer(row) {
      var sum = row.secretSummary || { envKeys: [], headerKeys: [], hasOAuthClientSecret: false }
      var oauth = row.oauthStatus || null
      return h('div', { className: 'rc-editor', 'data-rc-pool-secrets': row.id },
        h('h4', null, tr('池自有 MCP 隔离凭据与 OAuth（0600 独立存储 · 永不回显明文）', 'Pool MCP Isolated Secrets & OAuth (0600 store · write-only)')),
        h('div', { className: 'rc-meta' },
          h('span', null, tr('已存环境变量键：', 'Env keys: ') + ((sum.envKeys && sum.envKeys.length) ? sum.envKeys.join(', ') : tr('无', 'None'))),
          h('span', null, tr('已存请求头键：', 'Header keys: ') + ((sum.headerKeys && sum.headerKeys.length) ? sum.headerKeys.join(', ') : tr('无', 'None')))),
        h('div', { className: 'rc-form-grid' },
          h('label', { className: 'rc-field' }, h('span', null, tr('凭据类型', 'Secret type')),
            h('select', { className: 'dshws-select', 'data-rc-secret-type': row.id, value: secretType, onChange: function (e) { setSecretType(e.target.value) } },
              h('option', { value: 'env' }, tr('环境变量 (env)', 'Environment variable (env)')),
              h('option', { value: 'header' }, tr('HTTP 请求头 (headers)', 'HTTP header (headers)')),
              h('option', { value: 'oauthClientSecret' }, tr('OAuth clientSecret', 'OAuth clientSecret')))),
          secretType !== 'oauthClientSecret' ? h('label', { className: 'rc-field' }, h('span', null, tr('键名', 'Key')),
            h('input', { type: 'text', className: 'dshws-input', 'data-rc-secret-key': row.id, value: secretKey, placeholder: secretType === 'env' ? 'MY_ENV_VAR' : 'Authorization', onChange: function (e) { setSecretKey(e.target.value) } })) : null,
          h('label', { className: 'rc-field' }, h('span', null, tr('密钥值（掩码输入）', 'Secret value (masked)')),
            h('input', { type: 'password', className: 'dshws-input', 'data-rc-secret-val': row.id, value: secretVal, autoComplete: 'new-password', onChange: function (e) { setSecretVal(e.target.value) } }))),
        h('div', { className: 'rc-actions' },
          h('button', {
            type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'save-pool-secret', disabled: !!poolBusy,
            onClick: async function () {
              var body = { action: 'set_mcp_secrets', id: row.id }
              if (secretType === 'env') body.env = Object.fromEntries([[secretKey.trim(), secretVal]])
              else if (secretType === 'header') body.headers = Object.fromEntries([[secretKey.trim(), secretVal]])
              else body.oauthClientSecret = secretVal
              var res = await callPoolInstall(body)
              if (res && res.ok) {
                setSecretKey(''); setSecretVal('')
                setFeedback({ kind: 'ok', text: tr('池 MCP 凭据已安全保存（独立副本不会复制凭据）。', 'Pool MCP secret saved safely.') })
                await load({ quiet: true })
              }
            },
          }, tr('保存凭据', 'Save secret')),
          h('button', {
            type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-action': 'clear-pool-secrets', disabled: !!poolBusy,
            onClick: async function () {
              var res = await callPoolInstall({ action: 'clear_mcp_secrets', id: row.id, all: true })
              if (res && res.ok) {
                setFeedback({ kind: 'ok', text: tr('已清空该池 MCP 全部隔离凭据。', 'Cleared all pool MCP secrets.') })
                await load({ quiet: true })
              }
            },
          }, tr('清空全部凭据', 'Clear all secrets')),
          oauth && oauth.enabled ? h('button', {
            type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'pool-oauth-login', disabled: !!poolBusy,
            onClick: async function () {
              var res = await callPoolInstall({ action: 'oauth_login', id: row.id })
              if (res && res.ok) {
                setFeedback({ kind: 'ok', text: tr('OAuth 授权已完成并独立保存至资源池。', 'OAuth authorization saved to pool.') })
                await load({ quiet: true })
              }
            },
          }, oauth.authorized ? tr('重新 OAuth 授权', 'Re-authorize OAuth') : tr('打开浏览器 OAuth 登录', 'Sign in with OAuth')) : null,
          oauth && oauth.authorized ? h('button', {
            type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-danger', 'data-rc-action': 'pool-oauth-revoke', disabled: !!poolBusy,
            onClick: async function () {
              var res = await callPoolInstall({ action: 'oauth_revoke', id: row.id })
              if (res && res.ok) {
                setFeedback({ kind: 'ok', text: tr('已撤回并销毁池 OAuth 授权令牌。', 'Revoked pool OAuth token.') })
                await load({ quiet: true })
              }
            },
          }, tr('撤回 OAuth 授权', 'Revoke OAuth')) : null))
    }

    function renderPoolInstallPanel() {
      if (!poolOpen || !isHall()) return null
      var buildOAuth = function () {
        if (!poolOAuthOn) return undefined
        var out = { enabled: true }
        if (poolOAuthClientId.trim()) out.clientId = poolOAuthClientId.trim()
        if (poolOAuthScope.trim()) out.scope = poolOAuthScope.trim()
        if (poolOAuthPort.trim()) out.redirectPort = Number(poolOAuthPort.trim())
        return out
      }
      return h('section', { className: 'rc-form', 'data-rc-pool-install': true, 'aria-label': tr('安装到公共资源池', 'Install directly to Resource Pool') },
        h('h3', null, tr('安装到公共资源池（完全独立托管 · 不挂靠任何空间）', 'Install directly into Public Resource Pool (standalone · zero workspace required)')),
        h('p', { className: 'dshws-next-muted' }, tr('资源池与主界面同构：装入资源始终公开共享在池中，0 绑定待命或懒启动；同名同源走版本升级，同名异物强制拦截不覆盖。', 'Pool-installed resources stay public in the pool with zero workspace attachments; same lineage upgrades cleanly while conflicting same-name assets are refused.')),
        h('div', { className: 'dshws-next-steps rc-tabs', role: 'group' },
          [['online', tr('在线安装', 'Online')], ['local', tr('本地导入 / 开发联接', 'Local / Dev link')], ['manual', tr('手动定义（MCP / 提示词）', 'Manual (MCP / Prompt)')], ['manifest', tr('脱敏清单导出', 'Export manifest')]].map(function (pair) {
            return h('button', { key: pair[0], type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-pool-tab': pair[0], 'aria-pressed': poolTab === pair[0], onClick: function () { setPoolTab(pair[0]); setPoolMsg(null); setPoolConflict(null) } }, pair[1])
          })),
        poolTab === 'online' ? h('div', { className: 'dshws-next-stack' },
          h('div', { className: 'rc-form-grid' },
            h('label', { className: 'rc-field' }, h('span', null, tr('资源类型', 'Kind')),
              h('select', { className: 'dshws-select', 'data-rc-pool-field': 'kind', value: poolKind, onChange: function (e) { setPoolKind(e.target.value); setPoolPreview(null); setPoolSearchRows([]) } },
                h('option', { value: 'mcp' }, tr('MCP 连接器（Registry / npm / HTTPS）', 'MCP server')),
                h('option', { value: 'plugin' }, tr('插件（社区市场 / npm）', 'Plugin (market / npm)')),
                h('option', { value: 'skill' }, tr('技能（GitHub）', 'Skill (GitHub)')),
                h('option', { value: 'tool' }, tr('轻量 JS 工具（GitHub）', 'JS tool (GitHub)')))),
            h('label', { className: 'rc-field' }, h('span', null, tr('搜索词', 'Search query')),
              h('input', { type: 'text', className: 'dshws-input', 'data-rc-pool-field': 'query', value: poolQuery, placeholder: tr('输入关键字搜索市场 / GitHub', 'Search keyword'), onChange: function (e) { setPoolQuery(e.target.value) } })),
            h('label', { className: 'rc-field' }, h('span', null, tr('或直接填写来源（包名 / 仓库 / URL）', 'Or enter source (npm / repo / URL)')),
              h('input', { type: 'text', className: 'dshws-input', 'data-rc-pool-field': 'source', value: poolSource, placeholder: poolKind === 'skill' ? 'anthropics/skills' : 'package-name or https://...', onChange: function (e) { setPoolSource(e.target.value); setPoolPreview(null) } })),
            h('label', { className: 'rc-field' }, h('span', null, tr('版本 / 分支（可选）', 'Version / ref (optional)')),
              h('input', { type: 'text', className: 'dshws-input', 'data-rc-pool-field': 'version', value: poolVersion, placeholder: 'latest', onChange: function (e) { setPoolVersion(e.target.value); setPoolPreview(null) } })),
            (poolKind === 'skill' || poolKind === 'tool') ? h('label', { className: 'rc-field' }, h('span', null, tr('仓库内路径', 'Repo path')),
              h('input', { type: 'text', className: 'dshws-input', 'data-rc-pool-field': 'path', value: poolPath, placeholder: 'skills/my-skill', onChange: function (e) { setPoolPath(e.target.value); setPoolPreview(null) } })) : null,
            poolKind === 'mcp' ? h('label', { className: 'rc-field' }, h('span', null, tr('MCP 名称（可选）', 'MCP name (optional)')),
              h('input', { type: 'text', className: 'dshws-input', 'data-rc-pool-field': 'name', value: poolName, placeholder: 'my-mcp', onChange: function (e) { setPoolName(e.target.value) } })) : null,
            poolKind === 'mcp' ? h('label', { className: 'rc-field' }, h('span', null, tr('启动入口 bin（多入口包可选）', 'Bin (optional)')),
              h('input', { type: 'text', className: 'dshws-input', 'data-rc-pool-field': 'bin', value: poolBin, onChange: function (e) { setPoolBin(e.target.value) } })) : null),
          h('div', { className: 'rc-actions' },
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-action': 'pool-search', disabled: !!poolBusy, onClick: async function () {
              var res = await callPoolInstall({ action: 'search', kind: poolKind, source: poolSource || undefined, query: poolQuery, path: poolPath || undefined })
              if (res && Array.isArray(res.items)) setPoolSearchRows(res.items)
            } }, poolBusy === 'search' ? tr('搜索中…', 'Searching…') : tr('在线搜索', 'Search')),
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'pool-preview', disabled: !!poolBusy || !poolSource.trim(), onClick: async function () {
              var res = await callPoolInstall({ action: 'preview', kind: poolKind, source: poolSource.trim(), version: poolVersion.trim() || undefined, path: poolPath.trim() || undefined, name: poolName.trim() || undefined, bin: poolBin.trim() || undefined, args: poolArgs.trim() ? parseArgs(poolArgs) : undefined, oauth: buildOAuth() })
              if (res && res.ok) setPoolPreview(res)
            } }, poolBusy === 'preview' ? tr('预览中…', 'Previewing…') : tr('预览校验', 'Preview & verify'))),
          poolSearchRows.length ? h('div', { className: 'rc-list' }, poolSearchRows.slice(0, 8).map(function (it, idx) {
            return h('div', { key: idx, className: 'rc-item' },
              h('div', { className: 'rc-meta' }, h('strong', null, it.title || it.name || it.source), h('span', null, it.version || ''), h('span', null, it.description || '')),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { setPoolSource(it.source || it.name || ''); if (it.path) setPoolPath(it.path); if (it.version) setPoolVersion(it.version); if (it.name) setPoolName(it.name) } }, tr('选用此来源', 'Select')))
          })) : null,
          poolPreview && poolPreview.preview ? h('div', { className: 'rc-confirm', 'data-rc-pool-preview': true },
            h('p', null, tr('预览通过：', 'Verified preview: ') + poolPreview.preview.name + ' v' + poolPreview.preview.version + ' · ' + (poolPreview.preview.lineageSummary || '')),
            poolPreview.token ? h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'pool-confirm-install', disabled: !!poolBusy, onClick: async function () {
              var res = await callPoolInstall({ action: poolPreview.isUpdate ? 'update' : 'install', token: poolPreview.token })
              if (res && res.ok) {
                setPoolPreview(null)
                setFeedback({ kind: 'ok', text: tr('已安装到公共资源池（始终公开 · 0 绑定独立托管）。', 'Installed into Public Resource Pool.') })
                await load({ quiet: true })
              }
            } }, poolBusy === 'install' || poolBusy === 'update' ? tr('安装中…', 'Installing…') : (poolPreview.isUpdate ? tr('确认升级池版本', 'Confirm pool update') : tr('确认安装到公共池', 'Confirm install to pool'))) : h('p', null, tr('此包有多个 bin 入口，请填写 bin 后重新预览：', 'Multiple bins available; pick one: ') + (poolPreview.preview.bins || []).join(', '))) : null) : null,
        poolTab === 'local' ? h('div', { className: 'dshws-next-stack' },
          h('div', { className: 'rc-form-grid' },
            h('label', { className: 'rc-field' }, h('span', null, tr('资源类型', 'Kind')),
              h('select', { className: 'dshws-select', 'data-rc-pool-local': 'kind', value: poolKind, onChange: function (e) { setPoolKind(e.target.value) } },
                h('option', { value: 'plugin' }, tr('插件（目录 / .tgz / .zip）', 'Plugin (dir / .tgz / .zip)')),
                h('option', { value: 'mcp' }, tr('MCP（目录 / .tgz / mcpServers JSON）', 'MCP (dir / .tgz / JSON)')),
                h('option', { value: 'skill' }, tr('技能（目录 / .zip / SKILL.md）', 'Skill')),
                h('option', { value: 'tool' }, tr('轻量 JS 工具（.mjs / 粘贴）', 'JS tool')),
                h('option', { value: 'preset' }, tr('预设（文件 / 目录 / .zip）', 'Preset')),
                h('option', { value: 'prompt' }, tr('提示词（prompts.json / 正文）', 'Prompt')))),
            h('label', { className: 'rc-field' }, h('span', null, tr('托管模式', 'Hosting mode')),
              h('select', { className: 'dshws-select', 'data-rc-pool-local': 'mode', value: poolMode, onChange: function (e) { setPoolMode(e.target.value) } },
                h('option', { value: 'copy' }, tr('物理拷贝进池（推荐 · 自包含脱离原目录）', 'Copy into pool (self-contained)')),
                h('option', { value: 'devLink' }, tr('本地开发只读联接 devLink（依赖本机目录）', 'Dev link read-only (external dir)')))),
            h('label', { className: 'rc-field' }, h('span', null, tr('本机绝对路径（目录 / .tgz / .zip / 文件）', 'Local absolute path')),
              h('input', { type: 'text', className: 'dshws-input', 'data-rc-pool-local': 'localPath', value: poolLocalPath, placeholder: 'D:\\path\\to\\asset', onChange: function (e) { setPoolLocalPath(e.target.value) } })),
            h('label', { className: 'rc-field' }, h('span', null, tr('名称（可选覆盖）', 'Name (optional)')),
              h('input', { type: 'text', className: 'dshws-input', 'data-rc-pool-local': 'name', value: poolName, onChange: function (e) { setPoolName(e.target.value) } }))),
          h('label', { className: 'rc-field' }, h('span', null, tr('或直接粘贴内容（SKILL.md / JS 代码 / 预设 / 提示词 / mcpServers JSON）', 'Or paste content directly')),
            h('textarea', { className: 'dshws-input rc-args', 'data-rc-pool-local': 'paste', rows: 4, value: poolPaste, onChange: function (e) { setPoolPaste(e.target.value) } })),
          poolMode === 'copy' && (poolKind === 'plugin' || poolKind === 'mcp') ? h('label', { className: 'rc-ack' },
            h('input', { type: 'checkbox', checked: poolInstallDeps, onChange: function (e) { setPoolInstallDeps(Boolean(e.target.checked)) } }),
            h('span', null, tr('若缺少 node_modules，允许池联网执行 npm install --ignore-scripts 补齐第三方依赖', 'Allow npm install --ignore-scripts if dependencies are missing'))) : null,
          h('div', { className: 'rc-actions' },
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'pool-import-local', disabled: !!poolBusy, onClick: async function () {
              var res = await callPoolInstall({ action: 'import_local', kind: poolKind, mode: poolMode, localPath: poolLocalPath.trim() || undefined, paste: poolPaste.trim() || undefined, name: poolName.trim() || undefined, installDeps: poolInstallDeps })
              if (res && res.ok) {
                setPoolLocalPath(''); setPoolPaste('')
                setFeedback({ kind: 'ok', text: res.secretNotice || tr('本地资源已导入公共资源池。', 'Imported local asset into Public Resource Pool.') })
                await load({ quiet: true })
              }
            } }, poolBusy === 'import_local' ? tr('导入中…', 'Importing…') : tr('导入到公共池', 'Import to pool')))) : null,
        poolTab === 'manual' ? h('div', { className: 'dshws-next-stack' },
          h('div', { className: 'rc-form-grid' },
            h('label', { className: 'rc-field' }, h('span', null, tr('定义类型', 'Type')),
              h('select', { className: 'dshws-select', 'data-rc-pool-manual': 'kind', value: poolKind === 'prompt' ? 'prompt' : 'mcp', onChange: function (e) { setPoolKind(e.target.value) } },
                h('option', { value: 'mcp' }, tr('池自有 MCP（stdio / HTTPS / OAuth）', 'Pool MCP (stdio / HTTPS / OAuth)')),
                h('option', { value: 'prompt' }, tr('池自有提示词', 'Pool Prompt')))),
            h('label', { className: 'rc-field' }, h('span', null, tr('名称', 'Name')),
              h('input', { type: 'text', className: 'dshws-input', 'data-rc-pool-manual': 'name', value: poolName, onChange: function (e) { setPoolName(e.target.value) } })),
            poolKind !== 'prompt' ? h('label', { className: 'rc-field' }, h('span', null, tr('传输方式', 'Transport')),
              h('select', { className: 'dshws-select', value: poolTransport, onChange: function (e) { setPoolTransport(e.target.value) } },
                h('option', { value: 'stdio' }, 'stdio (command + args)'),
                h('option', { value: 'streamable-http' }, 'streamable-http (HTTPS / OAuth)'))) : null),
          poolKind === 'prompt'
            ? h('label', { className: 'rc-field' }, h('span', null, tr('提示词正文', 'Prompt text')),
              h('textarea', { className: 'dshws-input rc-args', 'data-rc-pool-manual': 'promptText', rows: 5, value: poolPaste, onChange: function (e) { setPoolPaste(e.target.value) } }))
            : (poolTransport === 'streamable-http'
              ? h('div', { className: 'dshws-next-stack' },
                h('label', { className: 'rc-field' }, h('span', null, tr('远程 HTTPS 端点', 'HTTPS endpoint')),
                  h('input', { type: 'url', className: 'dshws-input', value: poolUrl, placeholder: 'https://example.com/mcp', onChange: function (e) { setPoolUrl(e.target.value) } })),
                h('label', { className: 'rc-ack' },
                  h('input', { type: 'checkbox', checked: poolOAuthOn, onChange: function (e) { setPoolOAuthOn(Boolean(e.target.checked)) } }),
                  h('span', null, tr('启用池托管交互式 OAuth 2.1（入池后在资源行点击「打开浏览器 OAuth 登录」完成授权）', 'Enable pool-hosted interactive OAuth 2.1'))),
                poolOAuthOn ? h('div', { className: 'rc-form-grid' },
                  h('label', { className: 'rc-field' }, h('span', null, tr('自定义 clientId（可选）', 'Custom clientId (optional)')),
                    h('input', { type: 'text', className: 'dshws-input', value: poolOAuthClientId, onChange: function (e) { setPoolOAuthClientId(e.target.value) } })),
                  h('label', { className: 'rc-field' }, h('span', null, tr('scope（可选）', 'Scope (optional)')),
                    h('input', { type: 'text', className: 'dshws-input', value: poolOAuthScope, onChange: function (e) { setPoolOAuthScope(e.target.value) } })),
                  h('label', { className: 'rc-field' }, h('span', null, tr('固定回调端口 redirectPort（可选）', 'Fixed redirectPort (optional)')),
                    h('input', { type: 'number', className: 'dshws-input', value: poolOAuthPort, placeholder: '1024-65535', onChange: function (e) { setPoolOAuthPort(e.target.value) } }))) : null)
              : h('div', { className: 'dshws-next-stack' },
                h('div', { className: 'rc-form-grid' },
                  h('label', { className: 'rc-field' }, h('span', null, tr('启动命令（node / python / uvx 等）', 'Command')),
                    h('input', { type: 'text', className: 'dshws-input', value: poolCmd, placeholder: 'uvx', onChange: function (e) { setPoolCmd(e.target.value) } })),
                  h('label', { className: 'rc-field' }, h('span', null, tr('工作目录 cwd（留空则自动隔离到 resource-pool/runtime/<name>）', 'cwd (defaults to isolated pool runtime dir)')),
                    h('input', { type: 'text', className: 'dshws-input', value: poolCwd, onChange: function (e) { setPoolCwd(e.target.value) } }))),
                h('label', { className: 'rc-field' }, h('span', null, tr('参数（每行一个，勿含凭据；敏感值请在入池后点「凭据 / OAuth」单独录入）', 'Args (one per line, credential-free)')),
                  h('textarea', { className: 'dshws-input rc-args', rows: 3, value: poolArgs, onChange: function (e) { setPoolArgs(e.target.value) } })))),
          poolKind !== 'prompt' ? h('label', { className: 'rc-ack' },
            h('input', { type: 'checkbox', checked: poolScoped, onChange: function (e) { setPoolScoped(Boolean(e.target.checked)) } }),
            h('span', null, tr('验证并启用 scoped（同进程分实例）档', 'Verify & enable scoped tier'))) : null,
          h('div', { className: 'rc-actions' },
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'pool-define-submit', disabled: !!poolBusy, onClick: async function () {
              var res = poolKind === 'prompt'
                ? await callPoolInstall({ action: 'define_prompt', name: poolName.trim(), text: poolPaste, description: poolDesc.trim() || undefined })
                : await callPoolInstall({ action: 'define_mcp', name: poolName.trim(), version: poolVersion.trim() || '1.0.0', description: poolDesc.trim() || undefined, transport: poolTransport, command: poolCmd.trim() || undefined, args: parseArgs(poolArgs), url: poolUrl.trim() || undefined, cwd: poolCwd.trim() || undefined, scopedProtocol: poolScoped, oauth: buildOAuth() })
              if (res && res.ok) {
                setFeedback({ kind: 'ok', text: res.oauthRequired ? tr('已加入公共池；请点击该行的「凭据 / OAuth」完成浏览器登录授权。', 'Added to pool; open Secrets/OAuth on the row to sign in.') : tr('已保存到公共资源池。', 'Saved to Public Resource Pool.') })
                await load({ quiet: true })
              }
            } }, tr('保存到公共池', 'Save to pool')))) : null,
        poolTab === 'manifest' ? h('div', { className: 'dshws-next-stack' },
          h('p', { className: 'dshws-next-muted' }, tr('导出脱敏资源池清单 JSON（绝不含 mcp-secrets.json、mcp-oauth.json 或 devLink 本机路径），便于跨机重建在线资源。', 'Export a redacted pool manifest JSON (no secrets, OAuth tokens, or devLink host paths).')),
          h('div', { className: 'rc-actions' },
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'pool-export-manifest', disabled: !!poolBusy, onClick: async function () {
              var res = await callPoolInstall({ action: 'export_manifest' })
              if (res && res.ok && res.manifest) setManifestJson(JSON.stringify(res.manifest, null, 2))
            } }, tr('生成脱敏清单', 'Generate redacted manifest'))),
          manifestJson ? h('textarea', { className: 'dshws-input rc-args', 'data-rc-pool-manifest': true, rows: 8, readOnly: true, value: manifestJson }) : null) : null,
        poolConflict ? h('div', { role: 'alert', className: 'dshws-next-error', 'data-rc-lineage-conflict': true },
          h('strong', null, tr('同名异物冲突（已拒绝覆盖）', 'Lineage conflict (overwrite refused)')),
          h('p', null, tr('现有条目血统：', 'Existing: ') + (poolConflict.existing && poolConflict.existing.summary || '—') + ' ｜ ' + tr('新装资源血统：', 'Incoming: ') + (poolConflict.incoming && poolConflict.incoming.summary || '—')),
          h('p', null, tr('请更换新名称另存，或先解除旧条目全部绑定并移除后再安装。', 'Rename the new entry, or unbind and remove the existing entry first.'))) : null,
        poolMsg && !poolConflict ? h('p', { role: poolMsg.kind === 'error' ? 'alert' : 'status', className: poolMsg.kind === 'error' ? 'dshws-next-error' : 'dshws-next-notice' }, poolMsg.text) : null)
    }

    function renderAddForm() {
      if (!adding || !isHall()) return null
      var isUrl = addDraft.transport === 'url'
      return h('section', { className: 'rc-form', 'data-rc-add-form': true, 'aria-label': tr('发布共享 MCP 连接器', 'Publish a shared MCP server') },
        h('h3', null, tr('发布共享 MCP 连接器（独立条目）', 'Publish a shared MCP server (standalone entry)')),
        h('p', { className: 'dshws-next-muted' }, tr('在公共池新建可直接运行的 MCP 连接器：仅支持 stdio 的 command/args，或 HTTP 的 url。不支持 env、headers、账号或凭据等字段，请勿填写。', 'Create a runnable MCP server in the public pool: only stdio command/args or an HTTP url are supported. env, headers, accounts and credentials are not supported—do not include them.')),
        h('p', { className: 'dshws-next-muted', 'data-rc-add-note': 'other-kinds' }, tr('其他独立资源（插件、技能、轻量工具、模型、预设、提示词）不能在此凭空创建；请先在来源实例安装并开放共享，再在该资源行点「发布到公共池」。', 'Other standalone resources (plugins, skills, JS tools, models, presets, prompts) cannot be created from a name here; install and share them in a source workspace, then use "Publish to pool" on that row.')),
        h('div', { className: 'rc-form-grid' },
          h('label', { className: 'rc-field' }, h('span', null, tr('名称', 'Name')),
            h('input', { type: 'text', className: 'dshws-input', 'data-rc-add': 'name', value: addDraft.name, disabled: !!busy, placeholder: 'my-mcp-server', 'aria-invalid': addError && !addDraft.name.trim() ? true : undefined, onChange: function (e) { updateDraft('name', e.target.value) } })),
          h('label', { className: 'rc-field' }, h('span', null, tr('版本', 'Version')),
            h('input', { type: 'text', className: 'dshws-input', 'data-rc-add': 'version', value: addDraft.version, disabled: !!busy, placeholder: '1.0.0', 'aria-invalid': addError && !addDraft.version.trim() ? true : undefined, onChange: function (e) { updateDraft('version', e.target.value) } })),
          h('label', { className: 'rc-field' }, h('span', null, tr('可见范围', 'Visibility')),
            h('select', { className: 'dshws-select', 'data-rc-add': 'visibility', value: addDraft.visibility, disabled: !!busy, onChange: function (e) { updateDraft('visibility', e.target.value) } },
              h('option', { value: 'private' }, tr('私有（仅登记）', 'Private (registered only)')),
              h('option', { value: 'public' }, tr('公开（进入公共池）', 'Public (listed in public pool)')))),
          h('label', { className: 'rc-field' }, h('span', null, tr('传输方式', 'Transport')),
            h('select', { className: 'dshws-select', 'data-rc-add': 'transport', value: isUrl ? 'url' : 'stdio', disabled: !!busy, onChange: function (e) { updateDraft('transport', e.target.value === 'url' ? 'url' : 'stdio') } },
              h('option', { value: 'stdio' }, tr('stdio：command + args', 'stdio: command + args')),
              h('option', { value: 'url' }, tr('HTTP：url', 'HTTP: url'))))),
        isUrl
          ? h('label', { className: 'rc-field' }, h('span', null, tr('地址（url）', 'URL (url)')),
            h('input', { type: 'url', className: 'dshws-input', 'data-rc-add': 'url', value: addDraft.url, disabled: !!busy, placeholder: 'https://example.com/mcp', 'aria-invalid': addError && !validHttpUrl(addDraft.url.trim()) ? true : undefined, onChange: function (e) { updateDraft('url', e.target.value) } }))
          : h(React.Fragment, null,
            h('label', { className: 'rc-field' }, h('span', null, tr('启动命令（command）', 'Command')),
              h('input', { type: 'text', className: 'dshws-input', 'data-rc-add': 'command', value: addDraft.command, disabled: !!busy, placeholder: 'node', 'aria-invalid': addError && !addDraft.command.trim() ? true : undefined, onChange: function (e) { updateDraft('command', e.target.value) } })),
            h('label', { className: 'rc-field' }, h('span', null, tr('参数（args，每行一个）', 'Arguments (args, one per line)')),
              h('textarea', { className: 'dshws-input rc-args', 'data-rc-add': 'args', value: addDraft.args, disabled: !!busy, rows: 3, placeholder: 'server.js\n--stdio', onChange: function (e) { updateDraft('args', e.target.value) } }))),
        h('label', { className: 'rc-field' }, h('span', null, tr('说明（可选）', 'Description (optional)')),
          h('input', { type: 'text', className: 'dshws-input', 'data-rc-add': 'description', value: addDraft.description, disabled: !!busy, onChange: function (e) { updateDraft('description', e.target.value) } })),
        h('label', { className: 'rc-ack' },
          h('input', { type: 'checkbox', 'data-rc-add': 'scopedProtocol', 'data-rc-role': 'scoped-protocol', checked: addDraft.scopedProtocol === true, disabled: !!busy, onChange: function (e) { updateDraft('scopedProtocol', !!(e && e.target && (e.target.checked !== undefined ? e.target.checked : e.target.value))) } }),
          h('span', null, tr('请求“同进程分实例”档（scoped）：仅当该 MCP 服务端声明 dsh/instance-scope 协议版本 1，并在发布前通过真实连接验证时才可用；不勾选则按普通 MCP 发布，不启用该档。', 'Request the same-runtime per-instance tier (scoped): available only when this MCP server declares dsh/instance-scope protocol version 1 and a real connection probe verifies it before publishing. Leave unchecked to publish an ordinary MCP without this tier.'))),
        h('label', { className: 'rc-ack' },
          h('input', { type: 'checkbox', 'data-rc-add': 'ack', checked: addDraft.ack === true, disabled: !!busy, 'aria-invalid': addError && addDraft.ack !== true ? true : undefined, onChange: function (e) { updateDraft('ack', !!(e && e.target && (e.target.checked !== undefined ? e.target.checked : e.target.value))) } }),
          h('span', null, tr('我确认此连接器只包含受支持的 command/args 或 url，不包含 env、headers、账号或凭据等不受支持的字段。', 'I confirm this server contains only supported command/args or url and no unsupported env, headers, accounts, credentials or similar fields.'))),
        addError ? h('p', { role: 'alert', className: 'dshws-next-error', 'data-rc-add-error': true }, addError) : null,
        h('div', { className: 'rc-actions' },
          h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'add-submit', disabled: !!busy, onClick: submitAdd }, busy === 'publish' ? tr('提交中…', 'Submitting…') : tr('发布 MCP 连接器', 'Publish MCP server')),
          h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-action': 'add-cancel', disabled: !!busy, onClick: closeAdd }, tr('取消', 'Cancel'))),
        renderConfirmBlock('add'))
    }

    var countText = tr('当前显示 ' + visibleRows.length + ' 项 · 全部 ' + rows.length + ' 项', 'Showing ' + visibleRows.length + ' of ' + rows.length + ' resources')

    return h('section', { className: 'dshws-next dshws-next-stack rc-root', 'data-rc-root': true, 'data-view': view, 'aria-busy': busy || loading ? true : undefined, 'aria-label': tr('资源中心', 'Resource Center') },
      h('style', { key: 'rc-style' }, RC_CSS),
      h('div', { className: 'dshws-next-head rc-head' },
        h('div', { className: 'dshws-card-body' },
          h('h2', null, tr('资源中心', 'Resource Center')),
          h('p', { className: 'dshws-next-muted' }, tr('目录登记、共享范围、接入档位、启用状态与实际在线情况分别显示；公开不等于已接入，启用不等于在线。', 'Discovery, sharing scope, attachment mode, enablement and live status are shown separately. Public does not mean attached; enabled does not mean online.')),
          h('div', { className: 'rc-context' },
            h('span', { className: 'dshws-badge', 'data-rc-role': 'current-space' }, spaceId ? tr('当前空间：', 'Current workspace: ') + targetName(spaceId) : tr('大厅视图', 'Hall view')),
            h('span', { className: 'dshws-badge' }, tr('给主端分配资源：公共池 → 接入“主界面”', 'Assign to Main: Public pool → attach to "Main"')))),
        h('div', { className: 'dshws-next-actions' },
          h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-action': 'refresh', disabled: !!busy || (loading && !loaded), onClick: manualRefresh }, busy === 'refresh' ? tr('刷新中…', 'Refreshing…') : tr('刷新', 'Refresh')),
          isHall() ? h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'open-pool-install', 'aria-expanded': poolOpen, disabled: !!busy, onClick: function () { setPoolOpen(!poolOpen); if (!poolOpen) setAdding(false) } }, poolOpen ? tr('收起池安装面板', 'Close pool installer') : tr('安装到公共资源池', 'Install to pool')) : null,
          isHall() ? h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-action': 'open-add', 'aria-expanded': adding, disabled: !!busy, onClick: function () { if (!adding) setPoolOpen(false); toggleAdd() } }, adding ? tr('收起发布表单', 'Close publish form') : tr('发布 MCP 连接器', 'Publish MCP server')) : null)),
      feedback ? h('div', { role: feedback.kind === 'error' ? 'alert' : 'status', className: (feedback.kind === 'error' ? 'dshws-next-error ' : 'dshws-next-notice ') + 'rc-feedback', 'data-rc-feedback': feedback.kind, 'data-rc-needs-reload': feedback.needsReload ? 'true' : undefined },
        h('span', null, feedback.text),
        feedback.degraded ? h('span', { className: 'rc-warn', 'data-rc-role': 'degraded-warning' }, tr('实际为兼容引入：目标实例白名单由该实例自己的进程加载，不是同进程共享或配置隔离。', 'Actual mechanism: compatibility import through the target instance allowlist, loaded by that instance in its own runtime; not same-runtime sharing or isolated configuration.')) : null,
        feedback.needsReload ? h('span', { className: 'rc-reload' }, tr('部分更改需重载对应空间或主界面后生效。', 'Some changes take effect after reloading the affected workspace or Main.')) : null) : null,
      loadError ? h('div', { role: 'alert', className: 'dshws-next-error rc-load-error', 'data-rc-load-error': true },
        h('span', null, loadError),
        h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-action': 'refresh', disabled: !!busy, onClick: manualRefresh }, tr('重试', 'Retry'))) : null,
      h('div', { className: 'dshws-next-steps rc-tabs', role: 'group', 'aria-label': tr('资源视图', 'Resource views') },
        viewDefs.map(function (entry) {
          var key = entry[0], label = entry[1]
          return h('button', { key: key, type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-view': key, 'aria-pressed': view === key, disabled: !!busy || !loaded, onClick: function () { switchView(key) } }, label + ' (' + viewCounts[key] + ')')
        })),
      renderPoolInstallPanel(),
      renderAddForm(),
      h('div', { className: 'rc-filters' },
        h('label', { className: 'rc-field rc-search' }, h('span', null, tr('搜索', 'Search')),
          h('input', { type: 'search', className: 'dshws-input', 'data-rc-search': true, value: query, placeholder: tr('名称、说明、来源或 ID', 'Name, description, source or ID'), 'aria-label': tr('搜索资源', 'Search resources'), onChange: function (e) { setQuery(e.target.value); if (confirm) setConfirm(null); if (editor) setEditor(null) } })),
        h('label', { className: 'rc-field' }, h('span', null, tr('来源', 'Source')),
          h('select', { className: 'dshws-select', 'data-rc-filter': 'source', value: sourceFilter, 'aria-label': tr('按来源筛选', 'Filter by source'), onChange: function (e) { setSourceFilter(e.target.value); setConfirm(null); setEditor(null) } },
            filterSources.map(function (o) { return h('option', { key: o.id, value: o.id }, o.label) }))),
        h('label', { className: 'rc-field' }, h('span', null, tr('类型', 'Kind')),
          h('select', { className: 'dshws-select', 'data-rc-filter': 'kind', value: kindFilter, 'aria-label': tr('按类型筛选', 'Filter by kind'), onChange: function (e) { setKindFilter(e.target.value); setConfirm(null); setEditor(null) } },
            h('option', { key: 'all', value: 'all' }, tr('全部类型', 'All kinds')),
            KINDS.map(function (k) { return h('option', { key: k, value: k }, kindLabel(k)) })))),
      h('div', { className: 'rc-summary' },
        h('span', { className: 'dshws-next-muted', 'data-rc-role': 'count' }, loading && !loaded ? tr('正在读取资源…', 'Loading resources…') : countText),
        hasFilters ? h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-action': 'clear-filters', disabled: !!busy, onClick: clearFilters }, tr('清除筛选', 'Clear filters')) : null),
      renderConnectors(),
      !loaded && loading ? h('div', { role: 'status', className: 'dshws-next-muted', 'data-rc-loading': true }, tr('正在读取资源中心…', 'Loading the Resource Center…')) : null,
      loaded ? renderList() : null,
      h('details', { className: 'rc-help' },
        h('summary', null, tr('档位与授权影响说明', 'Sharing modes and authorization impact')),
        h('ul', null,
          h('li', null, h('strong', null, tr('完全共享：', 'Full sharing: ')), tr('同一进程共用缓存、登录身份与额度、配置及插件内业务记录；配置修改会影响所有绑定此档的实例。插件白名单不属于此档，只是由目标实例自己的进程加载的兼容引入。', 'The same runtime shares cache, signed-in identity and quota, configuration and in-plugin records; configuration edits affect every instance attached with this mode. Plugin allowlists are not this tier; they are compatibility imports loaded by the target instance in its own runtime.')),
          h('li', null, h('strong', null, tr('实例共享（配置分开）：', 'Instance sharing (separate config): ')), tr('仅公共池自有、服务端显式声明并通过协议验证的 MCP 可使用此档；同一 owner 进程按实例身份与可选 scopeConfig 调用，实际隔离由服务端决定。普通未标记的 MCP 不变，仍只有完全共享与独立副本。', 'Only pool-owned MCP servers whose protocol explicitly declares and passes verification for scoped support may use this tier. The same owner runtime serves each instance with its own identity and optional scopeConfig; the server decides actual isolation. Ordinary unmarked MCP servers stay unchanged with sharing and separate copies only.')),
          h('li', null, h('strong', null, tr('独立副本：', 'Separate copy: ')), tr('仅复制版本，配置与数据空白起步；切换至此档不会复制现有配置、凭据或业务记录。', 'Version only; configuration and data start empty. Switching to this mode does not copy existing configuration, credentials or records.')),
          h('li', null, h('strong', null, tr('来源与保护：', 'Sources and protection: ')), tr('同名不同来源分别登记；隐身来源的私有清单不显示，已独立发布的条目匿名保留，但依赖该来源在线的直供连接会暂停。', 'Same-name resources from different sources stay separate. Hidden sources omit their private inventory; independently published entries stay anonymous, but live feeds that depend on the hidden source pause.')),
          h('li', null, h('strong', null, tr('主端与公共池：', 'Main and the public pool: ')), tr('主端资源始终共享，不能设为私有；可将公开的来源资源发布到公共池。池内独立条目移除前须先解除全部接入，移除只影响池登记，不会卸载来源资源。', 'Main resources are always shared and cannot be made private; public source resources can be published to the pool. A standalone pool entry must be unbound before removal, and removal only affects the pool registration, not source resources.')),
          h('li', null, h('strong', null, tr('新建独立条目：', 'New standalone entries: ')), tr('大厅仅可新建带真实启动配置的共享 MCP 连接器（stdio 的 command/args 或 HTTP 的 url）；不支持 env、headers、账号或凭据等字段。要请求 scoped 档，必须显式勾选 scopedProtocol（默认关闭），只有真实连接探测验证服务端声明后才会被接受；不勾选则按旧版普通 MCP 发布。插件、技能、轻量工具、模型、预设、提示词等必须先在来源实例存在并开放共享，再从来源行发布，不创建只有名称的空壳占位条目。', 'Only shared MCP servers with a real launch configuration (stdio command/args or HTTP url) can be created in the Hall; env, headers, accounts and credentials are not supported. To request scoped, explicitly tick scopedProtocol (off by default); it is accepted only after a real connection probe verifies the server declaration. Leave it unchecked to publish an ordinary MCP as before. Plugins, skills, JS tools, models, presets and prompts must exist in a source workspace and be shared, then published from that row; name-only placeholder entries are not created.')),
          h('li', null, h('strong', null, tr('版本与迁移：', 'Versions and migration: ')), tr('公共池条目在更新版本时归档旧版。仅大厅可恢复归档版本、删除旧版或取消排队迁移；版本切换与恢复会等待引用它的现有接入空闲，不中断正在运行的任务。迁移预览只列出当前已接入实例并逐项提供改档、停用、断开；只有经验证声明支持的池自有 MCP 可使用 scoped，插件白名单只是兼容引入，不冒充同进程隔离。', 'Pool entries archive old releases on update. Only the Hall can restore archived releases, delete old releases or cancel a queued switch; version switches and restores wait for referencing attachments to be idle and never interrupt running work. Migration preview lists current attachments with per-item edit, disable and disconnect actions; only verified pool-owned MCP servers may use scoped, while plugin allowlists are compatibility imports and never presented as in-runtime isolation.')),
          h('li', null, h('strong', null, tr('真实连接：', 'Live connections: ')), tr('连接器状态来自实际服务报告，与启用、公开或已接入不同；已启用不等于在线。离线时不会自动重载宿主，可手动重连；只有 MCP 连接器提供测试与重连，其他资源类型不显示这两个按钮。需要时请到大厅的配置同步面板处理配置差异。', 'Connector state is reported by the live service and is separate from enabled, public or attached state; enabled does not mean online. Offline connectors never reload a host automatically and can be reconnected manually. Only MCP servers have test and reconnect controls; other resource kinds do not show those buttons. Use the Configuration sync panel in the Hall for configuration differences.')),
          h('li', null, h('strong', null, tr('配置同步：', 'Configuration sync: ')), tr('资源行不直接提交配置覆盖或同步请求；请使用同页的「配置同步」面板预览差异、按字段应用或回滚。', 'Resource rows never submit configuration overwrites or sync requests; use the Configuration sync panel on this page to preview differences, apply selected fields or roll back.')),
          h('li', null, h('strong', null, tr('授权：', 'Authorization: ')), tr('所有变更由服务端核对权限、来源保护与待审批；按钮提交不会自动批准。', 'The server checks permissions, source protection and approvals for every change; submitting never auto-approves.')))))
}

/* Legacy explicit shared-plugin migration panel (classic script fragment).
 *
 * Inlined inside the lib/client.js factory where React, h and roleText exist.
 * No imports, exports, globals or top-level variables are created.
 *
 * Contract: POST /instance-migration (hall only)
 *   preview:  { action: 'preview' }
 *   apply:    { action: 'apply', confirmed: true, items: [{ spaceId, plugin }] }
 *   rollback: { action: 'rollback', confirmed: true, migrationId }
 *
 * This UI only requests data/configuration separation. It never claims a
 * same-process tier, never sends an auto-reload flag and never calls a reload
 * or restart route. Previously applied migrations can be rolled back after an
 * explicit confirmation; server-side checks keep conflicts untouched.
 */
function MigrationPanel(props) {
  'use strict'

  props = props || {}
  var tr = roleText
  var requestRef = React.useRef(props.request)
  requestRef.current = props.request
  var aliveRef = React.useRef(true)
  var lockRef = React.useRef(false)

  var previewState = React.useState(null)
  var preview = previewState[0], setPreview = previewState[1]
  var selectedState = React.useState({})
  var selected = selectedState[0], setSelected = selectedState[1]
  var previewErrorState = React.useState('')
  var previewError = previewErrorState[0], setPreviewError = previewErrorState[1]
  var busyState = React.useState('')
  var busy = busyState[0], setBusy = busyState[1]
  var staleState = React.useState(false)
  var stale = staleState[0], setStale = staleState[1]
  var confirmState = React.useState(null)
  var confirm = confirmState[0], setConfirm = confirmState[1]
  var feedbackState = React.useState(null)
  var feedback = feedbackState[0], setFeedback = feedbackState[1]
  var rollbackState = React.useState(function () {
    return props.initialRollbackId === undefined || props.initialRollbackId === null ? '' : String(props.initialRollbackId).trim()
  })
  var rollbackId = rollbackState[0], setRollbackId = rollbackState[1]

  var MIGRATION_CSS = [
    '.dshws-migration-root{display:grid;gap:14px;align-content:start;min-width:0}',
    '.dshws-migration-root .dshws-migration-head p{margin:4px 0 0}',
    '.dshws-migration-root .dshws-migration-note{display:grid;gap:4px;padding:11px 13px;border:1px solid var(--hall-attention,rgba(217,119,6,.28));border-radius:9px;background:var(--hall-attention,rgba(217,119,6,.10));font-size:12.5px;line-height:1.6}',
    '.dshws-migration-root .dshws-migration-card{display:grid;gap:11px;padding:14px 16px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:10px;background:var(--hall-surface,#161922);min-width:0}',
    '.dshws-migration-root .dshws-migration-toolbar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px}',
    '.dshws-migration-root .dshws-migration-pills{display:flex;flex-wrap:wrap;gap:6px}',
    '.dshws-migration-root .dshws-migration-pill{display:inline-flex;align-items:center;padding:2px 8px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:999px;font-size:11.5px;line-height:1.55}',
    '.dshws-migration-root .dshws-migration-pill[data-tone="ok"]{background:var(--hall-success,rgba(22,163,74,.12))}',
    '.dshws-migration-root .dshws-migration-pill[data-tone="warn"]{background:var(--hall-attention,rgba(217,119,6,.12))}',
    '.dshws-migration-root .dshws-migration-pill[data-tone="accent"]{background:var(--hall-selection,rgba(59,130,246,.12))}',
    '.dshws-migration-root .dshws-migration-pill[data-tone="bad"]{color:var(--hall-danger,#ef4444);background:var(--hall-error,rgba(220,38,38,.10))}',
    '.dshws-migration-root .dshws-migration-spaces{display:grid;gap:10px}',
    '.dshws-migration-root .dshws-migration-space{display:grid;gap:9px;padding:11px 12px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:9px;background:var(--hall-control,#1c202c);min-width:0}',
    '.dshws-migration-root .dshws-migration-space-head{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px}',
    '.dshws-migration-root .dshws-migration-items{display:grid;gap:7px}',
    '.dshws-migration-root .dshws-migration-item{display:flex;align-items:flex-start;gap:8px;padding:8px 10px;border:1px solid var(--hall-line,rgba(148,163,184,.18));border-radius:7px;background:var(--hall-surface,#161922);min-width:0}',
    '.dshws-migration-root .dshws-migration-item[data-migration-eligible="false"]{opacity:.86}',
    '.dshws-migration-root .dshws-migration-item input{margin-top:3px;flex:0 0 auto}',
    '.dshws-migration-root .dshws-migration-item-body{display:grid;gap:4px;min-width:0;flex:1 1 auto}',
    '.dshws-migration-root .dshws-migration-item-line{display:flex;flex-wrap:wrap;align-items:center;gap:5px 8px}',
    '.dshws-migration-root .dshws-migration-item strong{font-size:12.5px;font-weight:600;overflow-wrap:anywhere}',
    '.dshws-migration-root .dshws-migration-item code{font:11.5px/1.5 var(--hall-mono,Consolas,monospace);color:var(--hall-muted,#9ca3af);overflow-wrap:anywhere}',
    '.dshws-migration-root .dshws-migration-detail,.dshws-migration-root .dshws-migration-muted{font-size:12px;line-height:1.55;color:var(--hall-muted,#9ca3af)}',
    '.dshws-migration-root .dshws-migration-actions{display:flex;flex-wrap:wrap;align-items:center;gap:7px}',
    '.dshws-migration-root .dshws-migration-confirm{display:grid;gap:8px;padding:11px 12px;border:1px solid rgba(217,119,6,.34);border-radius:8px;background:var(--hall-attention,rgba(217,119,6,.12));font-size:12.5px;line-height:1.6}',
    '.dshws-migration-root .dshws-migration-confirm p{margin:0}',
    '.dshws-migration-root .dshws-migration-feedback{padding:10px 12px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:8px;font-size:12.5px;line-height:1.6;overflow-wrap:anywhere}',
    '.dshws-migration-root .dshws-migration-feedback[data-kind="ok"]{background:var(--hall-success,rgba(22,163,74,.12))}',
    '.dshws-migration-root .dshws-migration-feedback[data-kind="error"]{color:var(--hall-danger,#ef4444);background:var(--hall-error,rgba(220,38,38,.10))}',
    '.dshws-migration-root .dshws-migration-rollback-row{display:flex;flex-wrap:wrap;align-items:flex-end;gap:8px}',
    '.dshws-migration-root .dshws-migration-rollback-row label{display:grid;gap:4px;flex:1 1 280px;font-size:12px;color:var(--hall-muted,#9ca3af)}',
    '.dshws-migration-root .dshws-migration-rollback-row input{width:100%;box-sizing:border-box}',
    '@media (max-width:620px){.dshws-migration-root .dshws-migration-card{padding:12px}.dshws-migration-root .dshws-migration-actions .dshws-btn{flex:1 1 auto}}',
    '@media (prefers-reduced-motion:reduce){.dshws-migration-root *{transition:none!important}}',
  ].join('\n')

  function normalizeRes(res) {
    if (!res || typeof res !== 'object' || Array.isArray(res)) return res
    if (res.data && typeof res.data === 'object' && !Array.isArray(res.data) &&
      res.spaces === undefined && res.items === undefined && res.summary === undefined) {
      var out = Object.assign({}, res.data)
      if (out.ok === undefined && typeof res.ok === 'boolean') out.ok = res.ok
      if (res.error && out.error === undefined) out.error = res.error
      if (res.code && out.code === undefined) out.code = res.code
      return out
    }
    return res
  }

  function errorText(e, fallback) {
    if (e && typeof e === 'object' && typeof e.message === 'string' && e.message) return e.message
    if (typeof e === 'string' && e) return e
    return fallback
  }

  function responseError(res, fallback) {
    var text = res && typeof res.error === 'string' && res.error ? res.error : fallback
    if (res && typeof res.code === 'string' && res.code) text += ' [' + res.code + ']'
    return text
  }

  function selectionKey(spaceId, plugin) {
    return String(spaceId) + '|' + String(plugin)
  }

  function eligibleKeys(pv) {
    var keys = [], seen = {}
    if (!pv) return keys
    var source = Array.isArray(pv.items) ? pv.items : []
    for (var i = 0; i < source.length; i++) {
      var it = source[i]
      if (!it || it.spaceId === undefined || it.plugin === undefined) continue
      var key = selectionKey(it.spaceId, it.plugin)
      if (!seen[key]) { seen[key] = true; keys.push(key) }
    }
    if (!keys.length && Array.isArray(pv.spaces)) {
      for (var s = 0; s < pv.spaces.length; s++) {
        var sp = pv.spaces[s]
        var items = sp && Array.isArray(sp.items) ? sp.items : []
        for (var j = 0; j < items.length; j++) {
          var item = items[j]
          if (!item || item.eligible !== true) continue
          var k = selectionKey(sp.id, item.plugin)
          if (!seen[k]) { seen[k] = true; keys.push(k) }
        }
      }
    }
    return keys
  }

  function selectedItemsFrom(pv, map) {
    var out = []
    if (!pv || !Array.isArray(pv.spaces)) return out
    for (var s = 0; s < pv.spaces.length; s++) {
      var sp = pv.spaces[s]
      if (!sp || !Array.isArray(sp.items)) continue
      for (var i = 0; i < sp.items.length; i++) {
        var item = sp.items[i]
        if (!item || item.eligible !== true) continue
        var key = selectionKey(sp.id, item.plugin)
        if (map && map[key] === true) out.push({ spaceId: String(sp.id), plugin: String(item.plugin) })
      }
    }
    return out
  }

  async function loadPreview() {
    if (lockRef.current) return
    var req = requestRef.current
    if (typeof req !== 'function') {
      setPreview(null)
      setPreviewError(tr('请求函数不可用，无法读取迁移清单。', 'Request function is unavailable; the migration list cannot be loaded.'))
      return
    }
    lockRef.current = true
    setBusy('preview')
    setPreviewError('')
    setConfirm(null)
    try {
      var res = normalizeRes(await req('/instance-migration', { action: 'preview' }))
      if (!aliveRef.current) return
      if (!res || res.ok !== true || !Array.isArray(res.spaces)) {
        setPreview(null)
        setSelected({})
        setPreviewError(responseError(res, tr('读取迁移清单失败，请重试。', 'Could not load the migration list. Try again.')))
        return
      }
      setPreview(res)
      var next = {}
      var keys = eligibleKeys(res)
      for (var i = 0; i < keys.length; i++) next[keys[i]] = true
      setSelected(next)
      setStale(false)
      var rollbacks = Array.isArray(res.rollbacks) ? res.rollbacks : []
      if (rollbacks.length && rollbacks[0] && rollbacks[0].migrationId) {
        var firstId = String(rollbacks[0].migrationId)
        setRollbackId(function (prev) { return prev ? prev : firstId })
      }
    } catch (e) {
      if (!aliveRef.current) return
      setPreview(null)
      setSelected({})
      setPreviewError(errorText(e, tr('读取迁移清单失败，请重试。', 'Could not load the migration list. Try again.')))
    } finally {
      lockRef.current = false
      if (aliveRef.current) setBusy('')
    }
  }

  React.useEffect(function () {
    aliveRef.current = true
    void loadPreview()
    return function () {
      aliveRef.current = false
      lockRef.current = false
    }
  }, [])

  var selectedItems = selectedItemsFrom(preview, selected)
  var allKeys = eligibleKeys(preview)
  var allChecked = allKeys.length > 0 && allKeys.every(function (key) { return selected[key] === true })
  var canAskApply = !!preview && !stale && !busy && selectedItems.length > 0 && !previewError
  var summary = preview && preview.summary && typeof preview.summary === 'object' ? preview.summary : {}
  var eligibleCount = typeof summary.eligible === 'number' ? summary.eligible : allKeys.length
  var blockedCount = typeof summary.blocked === 'number' ? summary.blocked : 0
  var pluginCount = typeof summary.plugins === 'number' ? summary.plugins : (eligibleCount + blockedCount)
  var spaceCount = typeof summary.spaces === 'number' ? summary.spaces : (preview && Array.isArray(preview.spaces) ? preview.spaces.length : 0)

  function toggleItem(spaceId, plugin, checked) {
    if (lockRef.current || busy || stale || !preview) return
    var key = selectionKey(spaceId, plugin)
    setSelected(function (prev) {
      var next = Object.assign({}, prev)
      if (checked === true) next[key] = true
      else delete next[key]
      return next
    })
    setConfirm(null)
    setFeedback(null)
  }

  function setAll(flag) {
    if (lockRef.current || busy || stale || !preview) return
    var next = {}
    if (flag === true) for (var i = 0; i < allKeys.length; i++) next[allKeys[i]] = true
    setSelected(next)
    setConfirm(null)
    setFeedback(null)
  }

  function askApply() {
    if (lockRef.current || busy || !canAskApply) return
    setFeedback(null)
    setConfirm({ kind: 'apply', items: selectedItems.map(function (item) { return { spaceId: item.spaceId, plugin: item.plugin } }) })
  }

  async function confirmApply() {
    if (lockRef.current || !confirm || confirm.kind !== 'apply') return
    var req = requestRef.current
    if (typeof req !== 'function') {
      setFeedback({ kind: 'error', text: tr('请求函数不可用，无法执行迁移。', 'Request function is unavailable; migration cannot run.') })
      return
    }
    var items = confirm.items
    lockRef.current = true
    setBusy('apply')
    setFeedback(null)
    try {
      var res = normalizeRes(await req('/instance-migration', { action: 'apply', confirmed: true, items: items }))
      if (!aliveRef.current) return
      if (!res || res.ok !== true) {
        setFeedback({ kind: 'error', text: responseError(res, tr('迁移未完成，请刷新后重试。', 'Migration did not complete; refresh and try again.')) })
        setConfirm(null)
        if (res && (res.code === 'NOT_ELIGIBLE' || res.code === 'CONFLICT' || res.code === 'STATE_CHANGED')) setStale(true)
        return
      }
      var migrationId = typeof res.migrationId === 'string' ? res.migrationId : (typeof res.backupId === 'string' ? res.backupId : '')
      if (migrationId) setRollbackId(migrationId)
      var copied = res.summary && typeof res.summary.plugins === 'number'
        ? res.summary.plugins
        : (Array.isArray(res.items) ? res.items.length : items.length)
      var msg = tr('已为 ' + copied + ' 个插件建立空间本地的数据/配置副本。实际效果仅为数据与配置分离，非同进程隔离；不会自动重载，请稍后手动重载相关空间。',
        'Created space-local data/config copies for ' + copied + ' plugin(s). This is data/configuration separation only, not same-process isolation. Nothing was reloaded automatically; reload the affected spaces manually.')
      if (migrationId) msg += ' ' + tr('迁移编号：', 'Migration ID: ') + migrationId
      setFeedback({ kind: 'ok', text: msg, migrationId: migrationId })
      setPreview(null)
      setSelected({})
      setConfirm(null)
      setStale(true)
    } catch (e) {
      if (aliveRef.current) {
        setFeedback({ kind: 'error', text: errorText(e, tr('迁移请求失败。', 'The migration request failed.')) })
        setConfirm(null)
      }
    } finally {
      lockRef.current = false
      if (aliveRef.current) setBusy('')
    }
  }

  function askRollback(idOverride) {
    if (lockRef.current || busy) return
    var id = idOverride === undefined || idOverride === null ? String(rollbackId || '').trim() : String(idOverride).trim()
    if (!id) {
      setFeedback({ kind: 'error', text: tr('请先填写迁移编号。', 'Enter a migration ID first.') })
      return
    }
    if (idOverride !== undefined && idOverride !== null) setRollbackId(id)
    setFeedback(null)
    setConfirm({ kind: 'rollback', migrationId: id })
  }

  async function confirmRollback() {
    if (lockRef.current || !confirm || confirm.kind !== 'rollback') return
    var req = requestRef.current
    if (typeof req !== 'function') {
      setFeedback({ kind: 'error', text: tr('请求函数不可用，无法回退。', 'Request function is unavailable; rollback cannot run.') })
      return
    }
    var migrationId = confirm.migrationId
    lockRef.current = true
    setBusy('rollback')
    setFeedback(null)
    try {
      var res = normalizeRes(await req('/instance-migration', { action: 'rollback', confirmed: true, migrationId: migrationId }))
      if (!aliveRef.current) return
      if (!res || res.ok !== true) {
        setFeedback({ kind: 'error', text: responseError(res, tr('回退未完成，配置或数据可能已经变化。', 'Rollback did not complete; data or configuration may have changed.')) })
        setConfirm(null)
        return
      }
      var text = res.changed === false
        ? tr('该迁移已回退，无需重复操作。', 'This migration is already rolled back; nothing else was changed.')
        : tr('回退完成，共享目录联接和原共享设置已恢复。不会自动重载，请稍后手动重载相关空间。', 'Rollback complete; shared links and original sharing settings were restored. Nothing was reloaded automatically.')
      if (res.changed !== false) text += ' ' + tr('迁移编号：', 'Migration ID: ') + migrationId
      setFeedback({ kind: 'ok', text: text })
      setPreview(null)
      setSelected({})
      setConfirm(null)
      setStale(true)
    } catch (e) {
      if (aliveRef.current) {
        setFeedback({ kind: 'error', text: errorText(e, tr('回退请求失败。', 'The rollback request failed.')) })
        setConfirm(null)
      }
    } finally {
      lockRef.current = false
      if (aliveRef.current) setBusy('')
    }
  }

  function cancelConfirm() {
    if (busy) return
    setConfirm(null)
  }

  function reasonLabel(reason) {
    var labels = {
      'unsupported-plugin': tr('不在可安全拆分的插件范围内', 'Not an allowlisted safely separable plugin'),
      'isolated-space': tr('隔离空间中的旧记录，保持不动', 'Legacy entry in an isolated space; left untouched'),
      'source-missing': tr('主端共享目录不存在，保持不动', 'Shared main directory is missing; left untouched'),
      'linked-source': tr('共享目录或其中项目是链接，保持不动', 'Shared directory or an entry inside it is linked; left untouched'),
      'source-not-directory': tr('共享路径不是普通目录，保持不动', 'Shared path is not a regular directory; left untouched'),
      'linked-destination-path': tr('空间数据路径包含链接，保持不动', 'Space data path contains a link; left untouched'),
      'dest-parent-missing': tr('空间本地数据目录不存在，保持不动', 'Space-local data directory is missing; left untouched'),
      'link-missing': tr('未找到旧共享联接，保持不动', 'Legacy shared link is missing; left untouched'),
      'already-local': tr('已是本地目录，保持不动', 'Already a local directory; left untouched'),
      'foreign-link': tr('联接指向别处，保持不动', 'Link points elsewhere; left untouched'),
      'link-unreadable': tr('联接无法读取，保持不动', 'Link is unreadable; left untouched'),
      'unsupported-data': tr('含无法安全拆分的数据，保持不动', 'Contains state that cannot be split safely; left untouched'),
      'hardlink-source': tr('含硬链接文件，保持不动', 'Contains a hard-linked file; left untouched'),
      'too-large': tr('配置数据过大，保持不动', 'Configuration data is too large; left untouched'),
      'invalid-or-nonportable-data': tr('配置无效或不可移植，保持不动', 'Settings are invalid or non-portable; left untouched'),
      'nonportable-data': tr('含历史、账号或凭据类字段，保持不动', 'Contains history/account/credential-like fields; left untouched'),
      'config-preview-unavailable': tr('无法核对配置复制，保持不动', 'Portable configuration could not be checked; left untouched'),
      'no-migratable-config': tr('没有可复制的配置，保持不动', 'No portable configuration to copy; left untouched'),
    }
    return labels[reason] || String(reason || tr('不符合安全迁移条件', 'Not eligible for safe migration'))
  }

  function spaceStatusLabel(status) {
    if (status === 'eligible') return tr('可迁移', 'Eligible')
    if (status === 'mixed') return tr('部分可迁移', 'Partly eligible')
    return tr('全部保持不动', 'All left untouched')
  }

  function spaceTone(status) {
    if (status === 'eligible') return 'ok'
    if (status === 'mixed') return 'warn'
    return 'bad'
  }

  function pill(text, tone, role) {
    return h('span', { className: 'dshws-migration-pill', 'data-tone': tone || 'accent', 'data-migration-role': role || undefined }, text)
  }

  function renderConfirmApply() {
    if (!confirm || confirm.kind !== 'apply') return null
    var spaceIds = []
    for (var i = 0; i < confirm.items.length; i++) if (spaceIds.indexOf(confirm.items[i].spaceId) < 0) spaceIds.push(confirm.items[i].spaceId)
    return h('div', { className: 'dshws-migration-confirm', role: 'region', 'data-migration-confirm': 'apply', 'aria-label': tr('确认批量迁移', 'Confirm batch migration') },
      h('strong', null, tr('确认备份并批量迁移？', 'Back up and migrate these plugins?')),
      h('p', null, tr('将为 ' + spaceIds.length + ' 个空间中的 ' + confirm.items.length + ' 个明确共享的插件复制限定范围内的可迁移配置与数据文件，并从共享白名单中移除这些插件、解除对应旧联接。其他插件和主端原数据保持不动；写入前自动备份，出现冲突会停止。',
        'For ' + confirm.items.length + ' explicitly shared plugin(s) in ' + spaceIds.length + ' space(s), copy allowlisted portable configuration and data files, remove them from the shared list and detach their old links. Other plugins and shared main data stay untouched; backups are taken first and conflicts stop the operation.')),
      h('p', null, tr('实际效果只是数据/配置分离，不是同进程隔离或独立进程；主端插件代码进程不变。不会自动重载，需稍后手动重载对应空间。',
        'The actual effect is data/configuration separation only—not same-process or separate-process isolation. The main plugin runtime is unchanged. Nothing will be reloaded automatically; reload affected spaces manually later.')),
      h('div', { className: 'dshws-migration-actions' },
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-migration-action': 'confirm-apply', disabled: !!busy,
          onClick: confirmApply,
        }, busy === 'apply' ? tr('正在迁移…', 'Migrating…') : tr('确认迁移并备份', 'Confirm and back up')),
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-migration-action': 'cancel-confirm', disabled: !!busy,
          onClick: cancelConfirm,
        }, tr('取消', 'Cancel'))))
  }

  function renderConfirmRollback() {
    if (!confirm || confirm.kind !== 'rollback') return null
    return h('div', { className: 'dshws-migration-confirm', role: 'region', 'data-migration-confirm': 'rollback', 'aria-label': tr('确认回退迁移', 'Confirm migration rollback') },
      h('strong', null, tr('确认回退这次迁移？', 'Roll back this migration?')),
      h('p', null, tr('迁移编号：', 'Migration ID: '), h('code', null, confirm.migrationId)),
      h('p', { className: 'dshws-migration-muted' }, tr('只会恢复本次迁移涉及的本地副本、旧共享联接和原共享设置。若迁移后的数据或配置已被修改，服务端会报告冲突并且不回退任何项目。不会自动重载。',
        'Only this migration’s local copies, old shared links and original sharing settings are restored. If migrated data or configuration changed, the server reports a conflict and restores nothing. Nothing reloads automatically.')),
      h('div', { className: 'dshws-migration-actions' },
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-migration-action': 'confirm-rollback', disabled: !!busy,
          onClick: confirmRollback,
        }, busy === 'rollback' ? tr('正在回退…', 'Rolling back…') : tr('确认回退', 'Confirm rollback')),
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-migration-action': 'cancel-confirm', disabled: !!busy,
          onClick: cancelConfirm,
        }, tr('取消', 'Cancel'))))
  }

  function renderPreview() {
    if (!preview) return null
    var spaces = Array.isArray(preview.spaces) ? preview.spaces : []
    return h('div', { className: 'dshws-migration-card', 'data-migration-preview': 'true' },
      h('div', { className: 'dshws-migration-toolbar' },
        h('div', { className: 'dshws-migration-pills' },
          pill(tr('涉及空间 ' + spaceCount, 'Spaces ' + spaceCount), 'muted', 'count-spaces'),
          pill(tr('旧共享插件 ' + pluginCount, 'Legacy shared plugins ' + pluginCount), 'muted', 'count-plugins'),
          pill(tr('可迁移 ' + eligibleCount, 'Eligible ' + eligibleCount), eligibleCount ? 'accent' : 'muted', 'count-eligible'),
          pill(tr('保持不动 ' + blockedCount, 'Left untouched ' + blockedCount), blockedCount ? 'warn' : 'muted', 'count-blocked')),
        h('div', { className: 'dshws-migration-actions' },
          h('button', {
            type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-migration-action': 'select-all',
            disabled: !!busy || stale || !allKeys.length || allChecked, onClick: function () { setAll(true) },
          }, tr('全选可迁移项', 'Select all eligible')),
          h('button', {
            type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-migration-action': 'clear-selection',
            disabled: !!busy || stale || selectedItems.length === 0, onClick: function () { setAll(false) },
          }, tr('清除选择', 'Clear selection')),
          h('button', {
            type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-migration-action': 'refresh',
            disabled: !!busy, onClick: function () { setFeedback(null); void loadPreview() },
          }, busy === 'preview' ? tr('正在读取…', 'Loading…') : tr('刷新清单', 'Refresh list')))),
      spaces.length === 0
        ? h('div', { className: 'dshws-migration-note', role: 'status', 'data-migration-empty': 'true' },
          tr('没有发现旧版明确共享 plugin-data 的普通空间。', 'No ordinary spaces with legacy explicitly shared plugin-data were found.'))
        : h('div', { className: 'dshws-migration-spaces' }, spaces.map(function (space) {
          var items = Array.isArray(space.items) ? space.items : []
          return h('article', { key: space.id, className: 'dshws-migration-space', 'data-migration-space': space.id, 'data-migration-status': space.status || '' },
            h('div', { className: 'dshws-migration-space-head' },
              h('strong', null, space.name || space.id),
              space.name && space.name !== space.id ? h('code', null, space.id) : null,
              pill(spaceStatusLabel(space.status), spaceTone(space.status), 'space-status')),
            h('div', { className: 'dshws-migration-items' }, items.map(function (item) {
              var key = selectionKey(space.id, item.plugin)
              var checked = item.eligible === true && selected[key] === true
              var details = item.eligible === true
                ? tr('可迁移数据文件 ' + (typeof item.dataFiles === 'number' ? item.dataFiles : 0) + ' 个；' +
                    (item.config === 'copy' ? '可迁移 Cordis 配置将安全复制（不含凭据/地址/身份等受保护字段）。' : '没有额外 Cordis 配置差异。'),
                    (typeof item.dataFiles === 'number' ? item.dataFiles : 0) + ' portable data file(s); ' +
                    (item.config === 'copy' ? 'portable Cordis configuration will be copied with protected fields kept out.' : 'no extra Cordis configuration difference.'))
                : reasonLabel(item.reason)
              return h('div', {
                key: item.plugin, className: 'dshws-migration-item', 'data-migration-item': key, 'data-migration-eligible': item.eligible === true ? 'true' : 'false',
              },
                item.eligible === true ? h('input', {
                  type: 'checkbox', 'data-migration-select': key, checked: checked, disabled: !!busy || stale,
                  'aria-label': tr('选择迁移插件 ', 'Select plugin ') + item.plugin,
                  onChange: function (e) { toggleItem(space.id, item.plugin, e && e.target ? e.target.checked : false) },
                }) : null,
                h('div', { className: 'dshws-migration-item-body' },
                  h('div', { className: 'dshws-migration-item-line' },
                    h('strong', null, item.plugin),
                    pill(item.eligible === true ? tr('可迁移', 'Eligible') : tr('保持不动', 'Left untouched'),
                      item.eligible === true ? (checked ? 'ok' : 'accent') : 'warn', item.eligible === true ? 'item-status' : 'item-blocked')),
                  h('div', { className: 'dshws-migration-detail', 'data-migration-detail': item.reason || 'eligible' }, details)))
            }))
          )
        })),
      renderConfirmApply(),
      h('div', { className: 'dshws-migration-toolbar' },
        h('span', { className: 'dshws-migration-muted', 'data-migration-role': 'selection-count' },
          selectedItems.length
            ? tr('已选择 ' + selectedItems.length + ' 个插件；确认前不会改动任何文件。', selectedItems.length + ' plugin(s) selected; nothing changes before confirmation.')
            : tr('请选择至少一个可迁移插件。', 'Select at least one eligible plugin.')),
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-migration-action': 'apply',
          disabled: !!busy || !canAskApply || !!(confirm && confirm.kind === 'apply'), onClick: askApply,
        }, tr('预览确认后的批量迁移…', 'Review and migrate selected…'))))
  }

  var rootChildren = [
    h('style', { key: 'migration-style' }, MIGRATION_CSS),
    h('div', { key: 'head', className: 'dshws-next-head dshws-migration-head' },
      h('div', { className: 'dshws-card-body' },
        h('h2', null, tr('旧共享插件迁移', 'Legacy shared-plugin migration')),
        h('p', { className: 'dshws-next-muted' }, tr(
          '识别旧版明确列入 sharedPluginData、且确实指向主端 plugin-data 的普通插件。只复制白名单内的可迁移配置/数据并解除旧联接；无法安全拆分、目录含链接或不明状态的项目保持不动，主端原目录和历史不改。',
          'Finds legacy ordinary plugins explicitly listed in sharedPluginData whose links really point at main plugin-data. Only allowlisted portable configuration/data is copied before detaching those links. Unsplittable items, linked trees and unknown state stay untouched; main data and history are never modified.')))),
    h('div', { key: 'separation', className: 'dshws-migration-note', 'data-migration-separation': 'true' },
      h('strong', null, tr('实际能力边界：数据与配置分离，非同进程隔离', 'Actual boundary: data/configuration separation, not same-process isolation')),
      h('span', null, tr('这不创建同进程按空间隔离的插件运行时，也不是独立进程；不会自动重载或重启任何实例。', 'This creates no same-process per-space plugin runtime and no separate process. It never reloads or restarts an instance.'))),
  ]

  if (feedback) {
    rootChildren.push(h('div', {
      key: 'feedback', className: 'dshws-migration-feedback', role: feedback.kind === 'error' ? 'alert' : 'status',
      'data-migration-feedback': feedback.kind || 'status',
    }, h('div', null, feedback.text),
      feedback.kind === 'ok' && feedback.migrationId ? h('div', { className: 'dshws-migration-actions', style: { marginTop: 7 } },
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-migration-action': 'undo-last', disabled: !!busy,
          onClick: function () { askRollback(feedback.migrationId) },
        }, tr('回退这次迁移…', 'Roll back this migration…'))) : null))
  }

  if (previewError) {
    rootChildren.push(h('div', { key: 'preview-error', className: 'dshws-next-error', role: 'alert', 'data-migration-error': 'preview' },
      h('div', { className: 'dshws-migration-toolbar' },
        h('span', null, previewError),
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-migration-action': 'retry-preview', disabled: !!busy,
          onClick: function () { void loadPreview() },
        }, tr('重试', 'Retry')))))
  }

  if (!preview && !previewError && !stale) {
    rootChildren.push(h('div', { key: 'loading', className: 'dshws-migration-card', role: 'status', 'data-migration-loading': 'true' },
      busy === 'preview' || busy === '' ? tr('正在读取旧共享插件的迁移条件…', 'Checking legacy shared plugins…') : ''))
  }
  if (stale && !preview) {
    rootChildren.push(h('div', { key: 'stale', className: 'dshws-migration-card', 'data-migration-stale': 'true' },
      h('span', { className: 'dshws-migration-muted' }, tr('当前迁移清单已过期，请刷新后再操作。', 'This migration list is stale; refresh before making another change.')),
      h('button', {
        type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-migration-action': 'refresh', disabled: !!busy,
        onClick: function () { setFeedback(null); void loadPreview() },
      }, busy === 'preview' ? tr('正在读取…', 'Loading…') : tr('刷新清单', 'Refresh list'))))
  }
  if (preview) rootChildren.push(h('div', { key: 'preview', className: 'dshws-migration-preview' }, renderPreview()))

  rootChildren.push(h('section', {
    key: 'rollback', className: 'dshws-migration-card', 'data-migration-rollback-section': 'true',
    'aria-label': tr('回退旧共享插件迁移', 'Roll back legacy shared-plugin migration'),
  },
    h('h3', null, tr('回退已应用的迁移', 'Roll back an applied migration')),
    h('p', { className: 'dshws-migration-muted' }, tr(
      '只回退本模块创建的副本和配置备份。回退前会核对迁移后的目录、共享列表、空间记录和配置；有任何改动就整体停止并返回冲突，不会覆盖用户后来的修改。回退同样不会自动重载。',
      'Only copies and configuration backups created by this module are rolled back. Before restoring anything, it verifies migrated directories, share lists, space records and configuration. Any later change stops the whole rollback with a conflict instead of overwriting it. Rollback never reloads automatically.')),
    h('div', { className: 'dshws-migration-rollback-row' },
      h('label', null,
        h('span', null, tr('迁移编号', 'Migration ID')),
        h('input', {
          type: 'text', className: 'dshws-input', 'data-migration-rollback-id': true, value: rollbackId, disabled: !!busy,
          placeholder: 'mig-…', autoComplete: 'off', spellCheck: false,
          onChange: function (e) {
            setRollbackId(e && e.target ? e.target.value : '')
            if (confirm && confirm.kind === 'rollback') setConfirm(null)
          },
        })),
      h('button', {
        type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-migration-action': 'rollback',
        disabled: !!busy || !String(rollbackId || '').trim() || !requestRef.current,
        onClick: function () { askRollback() },
      }, tr('回退…', 'Roll back…'))),
    renderConfirmRollback()))

  return h('section', {
    className: 'dshws-next dshws-next-stack dshws-migration-root',
    'data-migration-root': 'true', 'data-migration-reload': 'manual',
    'aria-label': tr('旧共享插件迁移', 'Legacy shared-plugin migration'),
    'aria-busy': busy ? true : undefined,
  }, rootChildren)
}

      // <<< phase2 inlined panels
      function roleButton(text, click, disabled, primary) {
        return h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm' + (primary ? ' dshws-btn-primary' : ''), disabled: !!disabled, onClick: click }, text)
      }
      function roleNote(text) { return h('div', { className: 'dshws-role-note' }, text) }
      function roleNotice(text) { return text && h('div', { className: 'dshws-role-notice', role: 'alert' }, text) }
      function rolePriority() {
        return roleNote(roleText('角色预设和模型偏好仅用于新对话，手动选择优先。已有对话切换角色只影响下一轮起的角色指令，不改模型、预设、工具权限或历史。',
          'Role preset and model preferences apply to new chats only. Explicit choices take priority. Switching roles changes instructions from the next turn, not the model, preset, tool permissions or history.'))
      }
      function roleName(role) { return role.name + ' v' + role.version }
      function roleSpaceName(data, id) { return data.spaces.find(s => s.id === id)?.name || id }
      function roleConflicts(items) {
        if (!items?.length) return null
        return roleNotice(h(React.Fragment, null, h('strong', null, roleText('需要处理的冲突', 'Conflicts to resolve')),
          h('ul', { style: { margin: 0, paddingInlineStart: 20 } }, items.map((msg, i) => h('li', { key: i }, msg))),
          roleNote(roleText('不会自动安装组件或放宽空间权限。', 'Nothing is installed and permissions are not expanded automatically.'))))
      }
      function roleModel(result) {
        var source = result.modelSource || '—'
        if (store.state.lang === 'en') {
          var names = { '当前对话': 'Conversation', '空间确定值': 'Workspace setting', '角色偏好': 'Role preference', '官方默认': 'Official default', '未指定空间，仅预览角色本体': 'Base role only, no workspace selected' }
          source = Object.hasOwn(names, source) ? names[source] : source.replace(/^路由：/, 'Route: ')
        }
        return h('div', null, h('strong', null, roleText('实际模型：', 'Effective model: ')), result.effectiveModel || roleText('未确定', 'Not resolved'),
          roleNote(roleText('来源：', 'Source: ') + source))
      }
      function roleFields() {
        return {
          name: roleText('角色名称', 'Role name'), description: roleText('职责说明', 'Description'),
          presetId: roleText('角色预设', 'Role preset'), modelPreference: roleText('模型偏好', 'Preferred model'),
          requiredGroups: roleText('必需工具组', 'Required groups'), skills: roleText('技能', 'Skills'),
          routes: roleText('模型路由', 'Model routes'), prompt: roleText('角色指令', 'Role instructions'),
          avatar:roleText('头像标识','Avatar'), expertise:roleText('擅长任务','Expertise'),behavior:roleText('行为约定','Behavior'),
          method:roleText('工作方法','Method'),outputStyle:roleText('输出风格','Output style'),examples:roleText('示例','Examples'),
          reasoningEffort:roleText('思考偏好','Reasoning'),budget:roleText('预算偏好','Budget'),experience:roleText('通用经验','Experience'),
          references:roleText('参考资料','References'),presetDraft:roleText('预设补充','Preset notes'),tools:roleText('工具','Tools'),flows:roleText('流程','Flows'),
        }
      }
      function roleValue(role, key) {
        if (key === 'routes') return (role.routes || []).map(r => r.from + ' → ' + r.to).join('\n')
        return Array.isArray(role[key]) ? role[key].join(', ') : role[key] || ''
      }
      function RoleDetails({ role, previous }) {
        var fields = roleFields()
        var keys = Object.keys(fields).filter(k => previous ? roleValue(previous, k) !== roleValue(role, k) : roleValue(role, k))
        if (!keys.length) return roleNote(roleText('配置内容一致', 'No configuration differences'))
        return h('dl', { className: previous ? 'dshws-role-diff' : '' },
          previous && h(React.Fragment, null, h('dt', null, roleText('变更项', 'Changes')),
            h('dd', null, roleText('当前', 'Current')), h('dd', null, roleText('切换后', 'Proposed'))),
          keys.map(k => h(React.Fragment, { key: k }, h('dt', null, fields[k]),
            previous && h('dd', null, roleValue(previous, k) || '—'), h('dd', null, roleValue(role, k) || '—'))))
      }
      function RolePage({ title, close, locked, dirty, backLabel, children }) {
        const tr = roleText, heading = React.useRef(null)
        const [discard, ask] = React.useState(false)
        React.useLayoutEffect(() => {
          const root = heading.current?.closest('.dshws-root')
          if (root) root.scrollTop = 0
          heading.current?.focus({preventScroll:true})
        }, [title,discard])
        function back() {
          if (locked) return
          if (dirty) ask(!discard)
          else close()
        }
        return h('section', { className:'dshws-role-page dshws-next dshws-roles dshws-role-stack', 'data-role-detail':true, 'aria-label':title,
          onKeyDown:e=>{if(e.key==='Escape' && !e.isComposing && !e.defaultPrevented){e.preventDefault();back()}} },
          h('header',{className:'dshws-role-actions'}, roleButton(backLabel || tr('返回','Back'),back,locked),h('h2',{ref:heading,tabIndex:-1},title)),
          discard && h('div', { className: 'dshws-role-row dshws-role-notice', role: 'alert' }, tr('放弃未保存的修改？', 'Discard unsaved changes?'),
            h('div', { className: 'dshws-role-actions' }, roleButton(tr('继续编辑', 'Keep editing'), () => ask(false)), roleButton(tr('放弃修改', 'Discard'), close))),
          h('div',{className:'dshws-role-stack',style:discard?{display:'none'}:undefined},children))
      }
      function useRoleResources(enabled=true) {
        const [catalog,update] = React.useState({loading:enabled})
        const generation = React.useRef(0)
        const reload = React.useCallback(async () => {
          if (!enabled) return
          const token = ++generation.current
          update(prev=>({...prev,loading:true,error:''}))
          const r = await requestJson('/hall/role-catalog',{method:'GET',cache:'no-store'})
          if (token !== generation.current) return
          if (!r.ok || !Array.isArray(r.data.models)) {
            update(prev=>({...prev,loading:false,error:r.error || roleText('资源清单不可用，请重试。','Resources unavailable. Try again.')}))
          } else update({...r.data,loading:false,error:''})
        },[enabled])
        React.useEffect(()=>{void reload();return ()=>{generation.current++}},[reload])
        return {...catalog,reload}
      }
      function useRoleCatalog(local, sessionId) {
        var st = useWsStore()
        var [state, setState] = React.useState({ loading: true })
        var generation = React.useRef(0)
        var refresh = React.useCallback(async function () {
          var token = ++generation.current
          setState(prev => ({ data: prev.data, loading: true }))
          var result = await postJson('/roles', sessionId ? { action: 'list', sessionId } : { action: 'list' })
          if (token !== generation.current) return
          var data = result.data
          if (!result.ok || !Array.isArray(data.roles) || !Array.isArray(data.spaces) || !!data.spaceId !== local) {
            setState({ error: result.error || roleText('角色库不可用，请重试。', 'Role library unavailable. Try again.') })
          } else setState({ data })
        }, [local, sessionId])
        React.useEffect(function () {
          void refresh()
          return function () { generation.current++ }
        }, [refresh, st.roleRefresh])
        return { ...state, refresh }
      }
      function RolePreview({ roleId, spaceId, sessionId, previous, onConfirm, locked }) {
        var [result, setResult] = React.useState(null)
        var [attempt, retry] = React.useReducer(n => n + 1, 0)
        React.useEffect(function () {
          var active = true
          setResult(null)
          var body = { action: 'preview', roleId, spaceId }
          if (sessionId) body.sessionId = sessionId
          void postJson('/roles', body).then(r => { if (active) setResult(r) })
          return function () { active = false }
        }, [roleId, spaceId, sessionId, attempt])
        if (!result) return h('div', { role: 'status' }, roleText('正在核对配置…', 'Checking configuration…'))
        if (!result.ok || !result.data?.role) return h('div', { className: 'dshws-role-row' },
          roleNotice(result.error || roleText('预览不可用', 'Preview unavailable')), roleButton(roleText('重试', 'Retry'), retry))
        var data = result.data
        return h(React.Fragment, null,
          h('strong', null, (previous ? roleName(previous) + ' → ' : '') + roleName(data.role)),
          onConfirm && roleNote(roleText('下方对比的是角色配置，本对话仍用当前模型和预设。', 'These are role settings. This chat keeps its current model and preset.')),
          roleModel(data), roleConflicts(data.conflicts), h(RoleDetails, { role: data.role, previous }),
          data.blocked && !data.conflicts?.includes(data.blocked) && roleNotice(data.blocked),
          onConfirm && roleButton(roleText('确认切换', 'Confirm switch'), () => onConfirm(roleId, data.revision), locked || data.blocked, true))
      }

      // Role exchange never includes space IDs, local overrides, bindings, or model credentials.
      function portableRole(input) {
        const fields = ['name','description','prompt','presetId','modelPreference',...Object.keys(roleFields()).filter(k=>!['name','description','prompt','presetId','modelPreference','requiredGroups','skills','routes','tools','flows'].includes(k) && input?.[k])]
        const role = Object.fromEntries(fields.map(k=>[k,input?.[k] ?? '']))
        const invalid = ()=>{throw Error(roleText('角色包字段无效或疑似含凭据。','Invalid role fields or possible credentials.'))}
        if (!fields.every(k=>typeof role[k]==='string') || !role.name.trim()) invalid()
        for (const k of ['requiredGroups','skills','tools','flows']) {
          if ((k==='tools'||k==='flows') && !input?.[k]) continue
          const values=input[k] || []
          if (!Array.isArray(values) || values.length>256 || !values.every(v=>typeof v==='string' && v.length<=256)) invalid()
          role[k]=values
        }
        if (!Array.isArray(input.routes || []) || (input.routes?.length || 0)>64) invalid()
        role.routes=(input.routes || []).map(r=>{if (typeof r?.from!=='string' || typeof r.to!=='string') invalid();return {from:r.from,to:r.to}})
        const serialized=JSON.stringify(role)
        if (serialized.length>96000 || /(?:-----BEGIN [^\n]*PRIVATE KEY|\b(?:sk-|gh[pousr]_|github_pat_|sec_|AKIA)[\w-]{8,}|\bBearer\s+\S+|(?:api[_-]?key|password|secret|authorization|cookie|token|密码|密钥|令牌)\s*[:=：]\s*\S+|:\/\/[^/\s]+@)/i.test(serialized)) invalid()
        return {format:'workspace-role/1',role}
      }
      function RoleExchange({data,source,initial,close,review}) {
        const tr=roleText
        const [raw,setRaw]=React.useState(source || initial || '')
        const [error,fail]=React.useState('')
        const [busy,wait]=React.useState(false)
        async function load() {
          wait(true);fail('')
          try {
            const doc=JSON.parse(raw)
            if (doc?.format!=='workspace-role/1' || raw.length>150000) throw Error(tr('不支持的角色格式','Unsupported format'))
            const {role}=portableRole(doc.role)
            review({data,seed:role},raw)
          } catch (e) {fail(e instanceof SyntaxError ? tr('请检查 JSON。','Check JSON.') : e.message)} finally {wait(false)}
        }
        return h(RolePage,{title:source ? tr('导出角色本体','Export base role') : tr('导入角色副本','Import a copy'),close,locked:busy,dirty:!source && !!raw},
          roleNote(tr('仅含本体文字和依赖名称，不含空间绑定、局部配置或账号。分享前核对全文；导入时请审查指令和模型路由。','Only the base text and dependency names travel. Check all content, instructions and model routes.')),
          h('textarea',{className:'dshws-textarea',name:'rolePackage',rows:12,'aria-label':tr('角色 JSON','Role JSON'),value:raw,readOnly:!!source,onChange:e=>setRaw(e.target.value)}),
          roleNotice(error),source ? roleButton(tr('复制已核对的 JSON','Copy reviewed JSON'),async()=>{
            try { await navigator.clipboard.writeText(raw);store.toast(tr('已复制','Copied'));close() } catch {fail(tr('请手动全选复制。','Select and copy the text manually.'))}
          }) : roleButton(tr('检查并编辑副本','Review and edit copy'),load,busy||!raw.trim(),true))
      }
      function RoleResources({ data, draft, change, override = false, role, part = 'all', catalog }) {
        const tr = roleText, cat = catalog || {}
        const [query, setQuery] = React.useState({})
        const [source, selectSource] = React.useState('')
        const [choices, choose] = React.useState({})
        const [message, report] = React.useState('')
        const spaces = (data.spaces || []).filter(s => !s.archived && (!data.spaceId || data.spaceId === s.id))
        const space = spaces.find(s => s.id === source)
        const keys = { requiredGroups: 'groups', skills: 'skills', tools: 'tools', flows: 'flows' }
        const labels = { modelPreference: tr('模型偏好', 'Preferred model'), reasoningEffort: tr('思考偏好', 'Reasoning'), presetId: tr('角色预设', 'Role preset'),
          requiredGroups: tr('工具组与 MCP', 'Tool groups & MCP'), skills: tr('技能', 'Skills'), tools: tr('工具', 'Tools'), flows: tr('流程', 'Flows') }
        const split = value => [...new Set((value || '').split(/[,，\n]/).map(x => x.trim()).filter(Boolean))]
        // Catalog names and grades take precedence; IDs from older hosts and saved drafts stay selectable.
        function options(...sets) {
          const map = new Map()
          for (const rows of sets) for (const item of Array.isArray(rows) ? rows : []) {
            const entry = typeof item === 'string' ? { id: item } : item
            if (entry?.id && entry.id !== '*' && !map.has(entry.id)) map.set(entry.id, entry)
          }
          return [...map.values()]
        }
        const available = key => options(cat[key], data[key], ...spaces.map(s => s[key]))
        const models = available('models'), presets = available('presets')
        const display = row => row.name && row.name !== row.id ? row.name + ' (' + row.id + ')' : row.id
        const button = (text, onClick, disabled = false, attrs) => h('button', { type:'button', className:'dshws-btn dshws-btn-sm', onClick, disabled, ...attrs }, text)
        const note = text => h('div', { className:'dshws-role-note' }, text)
        const field = (title, control) => h('label', { className:'dshws-role-field' }, title, control)
        const check = (name, id, text, checked, toggle, disabled = false, title) => h('label', { key:id, className:'dshws-role-check', title },
          h('input', { name, type:'checkbox', value:id, checked, disabled, onChange:e => toggle(e.target.checked) }), h('span', null, text))
        const matches = (row, name) => (display(row) + ' ' + (row.description || '')).toLowerCase().includes((query[name] || '').trim().toLowerCase())
        const search = (name, title) => field(tr('搜索', 'Search ') + title, h('input', { type:'search', name:name+':search', className:'dshws-input',
          value:query[name] || '', onChange:e => setQuery({ ...query, [name]:e.target.value }) }))
        function select(name, title, rows, value, update, blank) {
          const found = rows.filter(row => row.id === value || matches(row, name))
          const missing = value && !found.some(row => row.id === value)
          return h('div', { className:'dshws-role-field' }, (rows.length > 12 || query[name]) && search(name, title),
            field(title, h('select', { name, value:value || '', className:'dshws-select', onChange:e => update(e.target.value) },
              h('option', { value:'' }, blank || tr('请选择', 'Choose…')),
              missing && h('option', { value }, value + tr('（清单外）', ' (not listed)')),
              found.map(row => h('option', { key:row.id, value:row.id }, display(row))))),
            query[name] && !rows.some(row => matches(row,name)) && note(tr('没有匹配项，请换个关键词。', 'No matches. Try another search.')))
        }
        function manual(name, title, value, update, disabled = false, lines = false) {
          return h('details', {className:'dshws-role-extra'}, h('summary', null, tr('补录清单外的', 'Add unlisted: ') + title),
            field(title, h(lines ? 'textarea' : 'input', { name, className:lines ? 'dshws-textarea' : 'dshws-input', value:value || '',
              disabled, onChange:e => update(e.target.value) })))
        }
        function single(key, rows) {
          const empty = override ? tr('继承本体', 'Inherit') + (role?.[key] ? ': ' + role[key] : '') : tr('跟随空间默认', 'Use workspace default')
          return h('div', { className:'dshws-role-field' }, select(key, labels[key], rows, draft[key], v => change(key,v), empty),
            manual(key+':manual', labels[key], draft[key], v => change(key,v)))
        }
        function start() {
          const defaults = space ? { modelPreference:space.defaultModel, reasoningEffort:space.reasoningEffort, presetId:space.defaultPreset } : cat.defaults || {}
          // Hall editing an override has data.spaceId too; the catalog, not the target, identifies the host.
          const local = cat.source === 'space'
          const origin = local ? tr('本空间', 'This workspace') : cat.source === 'snapshot' ? tr('主界面快照', 'Main app snapshot') :
            cat.source === 'live' ? tr('主界面实时配置', 'Live main app settings') : tr('主界面本地配置（离线）', 'Main app settings (offline)')
          const fields = ['modelPreference','reasoningEffort','presetId']
          const proposed = fields.map(key => [key, choices[key] ?? defaults[key]]).filter(([,v]) => v && v !== '*')
          const replaces = proposed.filter(([key,v]) => draft[key] && draft[key] !== v)
          const bundles = space ? Object.keys(keys).map(key => [key,options(space[keys[key]]).map(row => row.id)]).filter(([,ids]) => ids.length) : []
          const additions = bundles.filter(([key]) => choices[key]).map(([key,ids]) => {
            const old = override && draft[key] === undefined ? role?.[key] || [] : split(draft[key])
            return [key,[...new Set([...old,...ids])]]
          })
          const excessive = additions.filter(([,ids]) => ids.length > 256).map(([key]) => labels[key])
          const apply = () => {
            for (const [key,v] of proposed) if (draft[key] !== v) change(key,v)
            for (const [key,ids] of additions) change(key,ids.join(', '))
            report(tr('已带入草稿，未更改空间分配。','Applied to this draft. Assignments are unchanged.'))
          }
          const busy = !space && !!cat.loading
          return h('div', { className:'dshws-role-stack' },
            h('div', { className:'dshws-role-row' }, h('strong', { role:'status' }, cat.loading ? tr('正在读取配置…','Loading settings…') : tr('配置来源：','Settings source: ') + origin),
              cat.reload && button(tr('刷新清单','Refresh list'), () => { report(''); cat.reload() }, !!cat.loading)),
            !local && (spaces.length > 0 || source) && select('resourceSource',tr('从哪里带入','Copy settings from'),spaces,source,v => { selectSource(v); choose({}); report('') },tr('主界面默认值','Main app defaults')),
            space ? h('div', { className:'dshws-role-grid' }, fields.map(key => {
              const model = choices.modelPreference ?? defaults.modelPreference
              const rows = key === 'modelPreference' ? options(space.models) : key === 'presetId' ? options(space.presets) : options(models.find(m => m.id === model)?.reasoningEfforts)
              return h(React.Fragment, { key }, select('resourceSource:'+key,labels[key],rows,choices[key] ?? defaults[key],v => {
                choose({ ...choices, [key]:v, ...(key === 'modelPreference' ? {reasoningEffort:v === defaults.modelPreference ? defaults.reasoningEffort : ''} : {}) }); report('')
              },tr('不带入','Skip')))
            })) : proposed.length > 0 ? h('div', { className:'dshws-role-grid' }, proposed.map(([key,v]) => h('div',{key},labels[key]+tr('：',': '),h('strong',null,v)))) :
              !busy && note(tr('没有可带入的默认值，可跟随空间默认或自行选择。','No defaults available. Inherit workspace settings or choose your own.')),
            bundles.length > 0 && h('fieldset',null,h('legend',null,tr('同时追加依赖（可选）','Also append requirements (optional)')),
              h('div',{className:'dshws-role-actions'},bundles.map(([key,ids]) => check('resourceSource:include',key,labels[key]+' ('+ids.length+')',!!choices[key],on => { choose({...choices,[key]:on}); report('') })))),
            excessive.length > 0 && h('div',{className:'dshws-role-notice',role:'alert'},excessive.join(', ')+tr('超过 256 项，请取消整组追加，改为逐项选择。',' exceeds 256 entries. Uncheck the group and select individual entries.')),
            replaces.length > 0 && h('div',{className:'dshws-role-notice'},tr('带入将替换以下设置：','Applying will replace: '),replaces.map(([key,v]) => labels[key]+': '+draft[key]+' → '+v).join('; ')),
            h('div',{className:'dshws-role-actions'},button(space || local ? tr('带入空间配置','Apply workspace settings') : tr('带入主界面默认值','Apply main app defaults'), apply,
              busy || excessive.length > 0 || !!source && !space || !proposed.length && !additions.length,space || local ? {'data-use-space':''} : {'data-use-main':''}),message && h('span',{role:'status'},message)))
        }
        function dependencies(key) {
          const inherited = override && draft[key] === undefined
          const selected = new Set(inherited ? role?.[key] || [] : split(draft[key]))
          const rows = available(keys[key]), known = new Set(rows.map(row => row.id))
          const visible = options(rows,[...selected]).filter(row => matches(row,key))
          return h('fieldset', { key, className:'dshws-role-field' }, h('legend',null,h('strong',null,labels[key]),tr('，已选 ',' selected: ')+selected.size),
            override && check(key+':inherit',key,tr('继承本体：','Inherit: ')+labels[key],inherited,on => change(key,on ? undefined : (role?.[key] || []).join(', '))),
            selected.size >= 256 && note(tr('已达 256 项上限。取消一项后再添加。','256 entry limit reached. Remove an entry to add another.')),
            search(key,labels[key]),
            visible.length ? h('div',{className:'dshws-role-options dshws-role-field'},visible.map(row => check(key+':pick',row.id,
              display(row) + (known.has(row.id) ? '' : tr('（清单外）',' (not listed)')),selected.has(row.id),on => {
                const next = new Set(selected)
                if (on) next.add(row.id); else next.delete(row.id)
                change(key,[...next].join(', '))
              },inherited || selected.size >= 256 && !selected.has(row.id),row.description))) : note(query[key] ? tr('没有匹配项，请换个关键词。','No matches. Try another search.') : tr('清单为空，可手动填写。','No entries. Enter IDs manually.')),
            manual(key,labels[key]+tr('（逗号分隔）',' (comma-separated)'),inherited ? [...selected].join(', ') : draft[key],v => change(key,v),inherited))
        }
        function routes() {
          const lines = (draft.routes || '').split('\n').filter(line => line.trim())
          const write = rows => change('routes',rows.join('\n'))
          return h('fieldset',{className:'dshws-role-stack'},h('legend',null,h('strong',null,tr('备用路由','Fallback routes'))),
            note(tr('只按来源模型精确匹配。来源不能重复，目标应与来源不同。','Only exact source models match. Use unique sources and different destinations.')),
            lines.map((line,i) => {
              const pair = line.split(/→|->/).map(x => x.trim())
              return h('div',{key:i,className:'dshws-role-grid dshws-role-route'},pair.length === 2 ? ['from','to'].map((side,j) => h(React.Fragment,{key:side},
                select('routes:'+i+':'+side,(j ? tr('目标模型','Destination') : tr('来源模型','Source'))+' '+(i+1),models,pair[j],v => {
                  const next = pair.slice(); next[j] = v
                  write(lines.map((s,n) => n === i ? next.join(' → ') : s))
                }))) : note(tr('请在下方手动修正：','Correct this below: ')+line),
                button(tr('移除路由 ','Remove route ')+(i+1),() => write(lines.filter((_,n) => n !== i))))
            }),
            h('div',{className:'dshws-role-actions'},button(tr('添加备用路由','Add fallback route'),() => write([...lines,' → ']),lines.length >= 64)),
            manual('routes',tr('模型路由（每行：来源 → 目标）','Model routes (one source → destination per line)'),draft.routes,v => change('routes',v),false,true))
        }
        const current = draft.modelPreference || (override && role?.modelPreference) || cat.defaults?.modelPreference
        const grades = options(models.find(row => row.id === current)?.reasoningEfforts)
        const showStart = part === 'all' || part === 'start'
        return h('div',{className:'dshws-role-resources dshws-role-stack','data-role-resources':part},
          !showStart && cat.loading && h('div',{role:'status'},tr('正在读取配置…','Loading settings…')),
          cat.error && h('div',{className:'dshws-role-notice',role:'alert'},tr('配置读取失败，已保留草稿和上次的清单。','Settings could not be loaded. Your draft and any previous list are preserved.'),
            !showStart && cat.reload && button(tr('刷新清单','Refresh list'),() => cat.reload(),!!cat.loading)),
          showStart && start(),
          (part === 'all' || part === 'models') && h(React.Fragment,null,
            h('div',{className:'dshws-role-grid'},single('modelPreference',models),single('reasoningEffort',grades)),
            draft.reasoningEffort && grades.length > 0 && !grades.some(row => row.id === draft.reasoningEffort) && note(tr('当前模型未列出此档位，已保留原偏好。','This grade is not listed for the current model. Your preference is preserved.')),
            !override && routes()),
          (part === 'all' || part === 'deps') && h(React.Fragment,null,single('presetId',presets),
            note(tr('依赖仅声明工作需要，不会自动安装或扩大权限。','Requirements do not install resources or grant access.')),
            h('div',{className:'dshws-role-grid'},Object.keys(keys).map(dependencies))))
      }
      function RoleEditor({ data, role, seed, close, saved }) {
        var tr = roleText, fields = roleFields(), spaceId = data.spaceId
        var override = !!(spaceId && role)
        var original = override ? role.overrides?.[spaceId] || {} : role || { ...seed,spaceIds: spaceId ? [spaceId] : [] }
        var [draft, setDraft] = React.useState(() => ({ ...original,
          requiredGroups: original.requiredGroups?.join(', '), skills: original.skills?.join(', '),
          tools: original.tools?.join(', '), flows: original.flows?.join(', '),
          routes: roleValue(original, 'routes') }))
        var [dirty, setDirty] = React.useState(false)
        var [saving, setSaving] = React.useState(false)
        var [error, setError] = React.useState('')
        var [reviewed,review] = React.useState(null)
        const catalog = useRoleResources()
        function change(key, value) {
          review(null)
          setDraft(prev => ({ ...prev, [key]: value })); setDirty(true); setError('')
        }
        function field(key, label, opts, multiline) {
          return h('label', { className: 'dshws-role-field' }, label || fields[key],
            h(multiline ? 'textarea' : 'input', { name: key, value: draft[key] ?? '',
              className: multiline ? 'dshws-textarea' : 'dshws-input', onChange: e => change(key, e.target.value), ...opts }))
        }
        async function save() {
          if (saving) return
          var config = {}
          for (var key of ['prompt', 'presetId', 'modelPreference']) {
            var value = (draft[key] || '').trim()
            if (value || !override) config[key] = value
          }
          for (var list of ['requiredGroups', 'skills','tools','flows']) {
            if ((override || list==='tools' || list==='flows') && draft[list] === undefined) continue
            config[list] = Array.from(new Set((draft[list] || '').split(/[,，\n]/).map(x => x.trim()).filter(Boolean)))
          }
          if (override) for (const k of ['avatar','expertise','behavior','method','outputStyle','examples','reasoningEffort','budget','experience','references','presetDraft']) {
            if(draft[k]?.trim())config[k]=draft[k].trim()
          }
          var body = { revision: data.revision }
          if (override) {
            Object.assign(body, { action: 'override', roleId: role.id, spaceId, patch: config })
          } else {
            var name = (draft.name || '').trim()
            if (!name) return setError(tr('请填写角色名称。', 'Enter a role name.'))
            var routes = []
            for (var line of draft.routes.split('\n')) {
              if (!line.trim()) continue
              var pair = line.split(/→|->/).map(v => v.trim())
              if (pair.length !== 2 || !pair[0] || !pair[1]) return setError(tr('路由格式应为「来源 → 目标」：', 'Expected source → destination: ') + line)
              routes.push({ from: pair[0], to: pair[1] })
            }
            body.action = 'save'
            body.role = { ...draft, ...config, name, description: (draft.description || '').trim(), routes, spaceIds: spaceId ? [spaceId] : draft.spaceIds }
            if (seed && !reviewed) {
              setSaving(true)
              const r = await postJson('/roles',{action:'check-import',role:body.role,spaceIds:body.role.spaceIds})
              setSaving(false)
              if (!r.ok) return setError(r.error)
              review(r.data.rows);return
            }
          }
          setSaving(true); setError('')
          var response = await postJson('/roles', body)
          if (!response.ok) { setSaving(false); setError(response.error); return }
          saved(response.data)
        }
        var title = override ? tr('编辑本空间配置', 'Edit workspace overrides') : role ? tr('编辑角色本体', 'Edit base role') : tr('新建角色', 'New role')
        var withdrawn = role && !spaceId ? role.spaceIds.filter(id => !draft.spaceIds.includes(id)) : []
        var ids = !spaceId ? Array.from(new Set(data.spaces.map(s => s.id).concat(role?.spaceIds || []))) : []
        return h(RolePage, { title, close, dirty, locked: saving },
          h('fieldset', { className: 'dshws-role-stack', disabled: saving, onKeyDown: e => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); void save() }
          } },
            override ? h(React.Fragment, null,
              h('details', null, h('summary', null, tr('查看角色本体：', 'View base role: ') + roleName(role)), h(RoleDetails, { role })),
              roleNote(tr('仅修改本空间。附加指令接在本体之后；预设和模型留空即继承。取消列表继承后，留空表示清空。',
                'Only this workspace changes. Instructions are appended. Blank preset and model inherit. Uncheck inheritance to replace a list or leave it empty to clear it.')))
              : h('div',{className:'dshws-role-grid'},field('name', fields.name + ' *', { required: true }), field('description')),
            h('details',null,h('summary',null,tr('职责、方法与资料','Profile, approach and references')),
              h('div',{className:'dshws-role-grid'},['avatar','expertise','behavior','method','outputStyle','examples','budget','experience','references','presetDraft'].map(key=>h(React.Fragment,{key},field(key,null,{},!['avatar','budget'].includes(key)))))),
            field('prompt', override ? tr('附加指令', 'Additional instructions') : fields.prompt,
              { placeholder: tr('说明身份和工作方法，不要填写凭据或聊天记录。', 'Describe the role and approach. Leave out credentials and chat history.') }, true),
            h(RoleResources,{data,draft,change,override,role,catalog}),
            rolePriority(),
            !spaceId && h('fieldset', null, h('legend', null, tr('可见空间', 'Visible in') + ' (' + draft.spaceIds.length + ')'),
              h('div', { className: 'dshws-role-actions' }, ids.map(id => h('label', { key: id, className: 'dshws-role-check' },
                h('input', { type: 'checkbox', value: id, checked: draft.spaceIds.includes(id),
                  onChange: e => change('spaceIds', e.target.checked ? draft.spaceIds.concat(id) : draft.spaceIds.filter(s => s !== id)) }), roleSpaceName(data, id)))),
              !draft.spaceIds.length && roleNote(tr('仅保存在大厅，不对空间开放。', 'Saved in the hall only. No workspace has access.'))),
            withdrawn.length > 0 && roleNotice(tr('将撤下角色并移除这些空间的本地配置：', 'Withdraw role and remove local overrides in: ') + withdrawn.map(id => roleSpaceName(data, id)).join(', ')),
            roleNote((spaceId ? tr('仅写入：', 'Only in: ') + roleSpaceName(data, spaceId) : tr('写入个人角色库', 'Save to personal library')) + tr('。已有对话保留原版本。', '. Existing conversations keep their version.')),
            roleNotice(error),
            seed && roleNote(tr('将另存为新角色，不安装依赖，不改已有角色。大厅只核对声明，运行时可用性请在目标空间验证。','Saves a new role without installing dependencies. Verify live availability in the target workspace.')),
            reviewed && reviewed.map(row=>h('div',{key:row.spaceId},roleSpaceName(data,row.spaceId),row.conflicts.length?roleConflicts(row.conflicts):roleNote(tr('未见声明冲突','No declared conflicts')))),
            h('div', { className: 'dshws-role-row' },
              override ? roleButton(tr('全部恢复继承', 'Inherit all'), () => { setDraft({}); setDirty(true); setError('') }) : h('span'),
              roleButton(saving ? tr('保存中…', 'Saving…') : seed && !reviewed ? tr('核对依赖','Check dependencies') : override ? tr('保存本空间配置', 'Save overrides') : tr('保存角色', 'Save role'), save, saving, true))))
      }

      function RoleLibrary({ local = false, onBack }) {
        var tr = roleText
        var { data, loading, error, refresh } = useRoleCatalog(local)
        const [exchange,setExchange]=React.useState(null)
        const [stars,setStars]=React.useState(()=>{
          try { const ids=JSON.parse(window.localStorage.getItem('dshws:starred') || '[]');return Array.isArray(ids)?ids:[] } catch { return [] }
        })
        function star(id) {
          const next=stars.includes(id)?stars.filter(i=>i!==id):[id,...stars].slice(0,256)
          setStars(next);try {window.localStorage.setItem('dshws:starred',JSON.stringify(next))} catch {}
        }
        var [editor, edit] = React.useState(null)
        var [preview, inspect] = React.useState(null)
        var [query, search] = React.useState(local ? '' : store.state.roleQuery || '')
        var [saving, setSaving] = React.useState(false)
        var [failure, setFailure] = React.useState('')
        const [archive,confirmArchive]=React.useState(null)
        const [pending,setPending]=React.useState([])
        const library = React.useRef(null), scroll = React.useRef(0)
        function leaveFor(page,id='') { goHall(page,{roleEditId:id,roleQuery:query}) }
        const detail = !!(editor || preview || exchange || archive)
        React.useLayoutEffect(()=>{
          if (detail) return
          const root = library.current?.closest('.dshws-root')
          if (!root) return
          root.scrollTop = scroll.current
          return ()=>{scroll.current=root.scrollTop}
        },[detail])
        async function changeRole(action,roleId) {
          setSaving(true);setFailure('')
          const r=await postJson('/roles',{action,roleId,revision:data.revision})
          setSaving(false);confirmArchive(null)
          if(!r.ok) return setFailure(r.error)
          setPending(r.data.pending || [])
          completed(action==='copy'?tr('已复制，未分配空间。','Copied without assignments.'):action==='archive'?tr('已归档','Archived'):tr('已恢复','Restored'))
        }
        function completed(text) {
          edit(null); inspect(null); setExchange(null); setFailure(''); store.toast(text)
          store.set(s => ({ roleRefresh: s.roleRefresh + 1 }))
        }
        async function toggle() {
          setSaving(true); setFailure('')
          var r = await postJson('/roles', { action: 'enable', enabled: !data.enabled, revision: data.revision })
          setSaving(false)
          if (!r.ok) { setFailure(r.error); return }
          completed(data.enabled ? tr('已停用角色增强', 'Roles disabled') : tr('已启用角色增强', 'Roles enabled'))
        }
        var roles = data?.roles.filter(r => [r.name, r.description, r.id].join(' ').toLowerCase().includes(query.trim().replace(/^@/,'').toLowerCase())) || []
        roles.sort((a,b)=>Number(stars.includes(b.id))-Number(stars.includes(a.id)))
        var locked = loading || saving
        // A single page owns the content area; backing out of an override or import returns to its source.
        if (editor) return h(RoleEditor,{...editor, close:()=>edit(null), saved:result=>{
          setPending(result.pending||[]);completed(tr('角色配置已保存','Role settings saved'))
        }})
        if (exchange) return h(RoleExchange,{...exchange,close:()=>setExchange(null),review:(params,raw)=>{
          setExchange({...exchange,initial:raw});edit(params)
        }})
        if (preview) return h(RolePage, { title: tr('预览生效配置', 'Preview settings'), close: () => inspect(null) },
          !local && !!preview.spaceId && h('label', { className: 'dshws-role-field' }, tr('目标空间', 'Workspace'),
            h('select', { className: 'dshws-select', value: preview.spaceId, onChange: e => inspect({ ...preview, spaceId: e.target.value }) },
              preview.role.spaceIds.map(id => h('option', { key: id, value: id }, roleSpaceName(preview.data, id))))),
          h(RolePreview, { key: preview.spaceId, roleId: preview.role.id, spaceId: preview.spaceId }), rolePriority(),
          !local && !!preview.spaceId && roleButton(tr('编辑此空间配置', 'Edit overrides here'), () => {
            edit({ data: { ...preview.data, spaceId: preview.spaceId }, role: preview.role })
          }))
        if (archive) return h(RolePage,{title:tr('归档角色','Archive role'),close:()=>confirmArchive(null),locked:saving},
          h('p',null,roleName(archive),tr(' 将不再供新对话选择。已有对话保留历史和版本。',' will no longer be available for new chats. Existing versions are kept.')),
          roleNotice(error),roleButton(tr('确认归档','Confirm archive'),()=>changeRole('archive',archive.id),locked || !data,true))
        return h('section', { ref:library, className: 'dshws-role-page dshws-next dshws-roles dshws-role-stack' + (local ? ' dshws-panel' : '') },
          h('div', { className: 'dshws-role-row' }, h('div', { className: 'dshws-role-actions' },
            onBack && roleButton(tr('返回大厅', 'Back to Workspace Hall'), onBack), h('h2', null, tr('个人角色库', 'Personal roles'))),
            h('div', { className: 'dshws-role-actions' },
              roleButton(tr('刷新', 'Refresh'), () => { setFailure(''); void refresh() }, locked),
              data && roleButton(tr('导入角色','Import role'),()=>setExchange({data}),locked),
              data && roleButton(tr('新建角色', 'New role'), () => local?edit({ data }):leaveFor('role-create'), locked, true))),
          local && data ? h('div', { className: 'dshws-role-row' }, h('div', { className: 'dshws-role-summary' },
            h('strong', null, roleSpaceName(data, data.spaceId)),
            data.hubMode && roleNote(tr('会话中枢：', 'Session Hub: ') + ({builtin: tr('随空间内置', 'Built in'), external: tr('本空间独立安装', 'Installed in this workspace'), off: tr('未启用', 'Off'), error: tr('加载失败', 'Unavailable')}[data.hubMode] || data.hubMode)),
            roleNote(tr('这里新建的角色仅本空间可见。停用后使用官方体验，保留角色配置和历史。', 'New roles are private to this workspace. Turning roles off keeps settings and history and restores the standard experience.'))),
            roleButton(saving ? tr('处理中…', 'Working…') : data.enabled ? tr('停用角色增强', 'Disable roles') : tr('启用角色增强', 'Enable roles'), toggle, locked))
            : !local && roleNote(tr('在这里编辑共享本体和可见空间。每个空间可以另设本地配置，对话独立选择版本。', 'Edit base roles and their visibility here. Each workspace can override settings; each conversation keeps its own version.')),
          loading && h('div', { role: 'status' }, tr('正在读取角色库…', 'Loading roles…')), roleNotice(error || failure),
          data && pending.length>0 && roleNotice(pending.map(row=>roleSpaceName(data,row.spaceId)+roleText('：', ': ')+row.reason).join(roleText('；', '; '))),
          data && data.roles.length > 0 && h('input', { type: 'search', className: 'dshws-input', value: query, onChange: e => search(e.target.value),
            'aria-label': tr('搜索角色', 'Search roles'), placeholder: tr('按角色名、职责或 ID 搜索', 'Search by name, description or ID') }),
          data && !roles.length && roleNote(data.roles.length ? tr('没有匹配的角色，请更换关键词。', 'No matching roles. Try another search.') : tr('还没有可用的角色。选择「新建角色」开始。', 'No roles yet. Select New role to start.')),
          !!roles.length && h('div', {className:'dshws-next-section'}, roles.map(r => h('div', { className: 'dshws-next-row', key: r.id },
            h('span',{className:'dshws-card-icon','aria-hidden':true},[...(r.avatar||r.name)].slice(0,1).join('')),
            h('div', { className: 'dshws-role-summary' }, h('strong', null, roleName(r)), r.description && h('div', null, r.description),
              roleNote(local ? Object.keys(r.overrides?.[data.spaceId] || {}).length ? tr('有本地配置', 'Local overrides') : tr('继承本体', 'Inherited')
                : r.spaceIds.map(id => roleSpaceName(data, id)).join(', ') || tr('仅大厅', 'Hall only'))),
            h('div', { className: 'dshws-role-actions' },
              roleButton(stars.includes(r.id)?tr('★ 已收藏','★ Starred'):tr('☆ 收藏','☆ Star'),()=>star(r.id)),
              roleButton(tr('预览生效配置', 'Preview settings'), () => inspect({ data, role: r, spaceId: data.spaceId || r.spaceIds[0] || '' }), locked),
              roleButton(local ? tr('编辑本空间配置', 'Edit workspace overrides') : tr('编辑角色本体', 'Edit base role'), () => edit({ role: r, data }), locked),
              !local && roleButton(tr('向导续编','Edit in wizard'),()=>leaveFor('role-create',r.id),locked),
              !local && roleButton(tr('偏好与经验','Preferences & experience'),()=>leaveFor('role-preferences',r.id),locked),
              h('details',null,h('summary',null,tr('更多操作','More actions')),
                h('div',{className:'dshws-role-actions'},
                  !local && roleButton(tr('复制角色','Copy role'),()=>changeRole('copy',r.id),locked),
                  roleButton(tr('导出本体','Export base'),()=>{try {setExchange({data,source:JSON.stringify(portableRole(r),null,2)})}catch(e){setFailure(e.message)}},locked),
                  !local && roleButton(tr('归档角色','Archive role'),()=>confirmArchive(r),locked)),roleNote(r.id)))))),
          !local && !!data?.archivedRoles?.length && h('details',null,h('summary',null,tr('已归档','Archived')+' ('+data.archivedRoles.length+')'),
            data.archivedRoles.map(r=>h('div',{key:r.id,className:'dshws-next-row'},roleName(r),roleButton(tr('恢复角色','Restore role'),()=>changeRole('restore',r.id),locked)))))
      }

      // ── 组件 5：工作空间大厅主面板（Fluent 2 桌面级控制台） ──────────────────
      // Desktop commands accept IDs, never a renderer-provided URL or executable.
      // Electron wraps rejections in transport text. Keep only known phase IDs;
      // the hall's language can differ from the desktop process locale.
      function shellError(err) {
        const tr=roleText, code=err?.code || String(err?.message || err?.error || err).match(/\[((?:MAIN|SPACE|HALL)_[A-Z_]+)\]/)?.[1]
        const messages={
          MAIN_START:tr('主端启动失败，请重试或使用官方入口。','The main app failed to start. Retry or use the official startup option.'),
          MAIN_HOST:tr('主端进程异常退出，请重新启动。','The main app host exited unexpectedly. Restart it.'),
          MAIN_RENDERER:tr('主端渲染进程异常，请重新打开主界面。','The main app renderer failed. Reopen the main app.'),
          MAIN_WEB_BOOT:tr('主端页面加载失败，请重新打开主界面。','The main app failed to load. Reopen it.'),
          MAIN_STOP:tr('主端退出未确认，请刷新运行状态。','The main app may still be running. Refresh its status.'),
          MAIN_ABORTED:tr('主端启动已中止，请刷新状态。','Main app startup was canceled. Refresh its status.'),
          SPACE_LIST:tr('未能核对空间状态，请刷新大厅列表。','Could not verify workspace status. Refresh the hall list.'),
          SPACE_LINK:tr('空间插件目录联接失败，请核对目录权限、占用和旧联接，勿删除项目目录。','Plugin junction failed. Check permissions, locks and old links. Do not delete the project.'),
          SPACE_BUSY:tr('旧空间可能仍在运行，请先核对状态。','The old workspace may still be running. Check its status first.'),
          SPACE_TIMEOUT:tr('空间启动超时，请刷新状态并查看体检记录。','Workspace startup timed out. Refresh and check diagnostics.'),
          SPACE_EXIT:tr('空间进程在启动时退出，请查看体检记录或尝试安全模式。','The workspace exited during startup. Check diagnostics or try safe mode.'),
          SPACE_START:tr('空间启动失败，请查看空间详情与体检记录。','Workspace startup failed. Check workspace details and diagnostics.'),
          SPACE_ORIGIN:tr('空间地址与状态不匹配，请刷新大厅列表。','Workspace address and state differ. Refresh the hall list.'),
          SPACE_PAGE:tr('空间页面未载入，请核对状态后重新打开。','Workspace page failed to load. Check status before reopening.'),
          HALL_LOAD:tr('独立大厅未载入，请从托盘重试。','The independent hall failed to load. Retry from the tray.'),
        }
        return Object.hasOwn(messages,code)?`[${code}] ${messages[code]}`:tr('桌面操作未完成，请刷新状态或从托盘重新打开大厅。','Desktop request failed. Refresh the status or reopen the hall from the tray.')
      }
      async function shellAction(run) {
        try {
          const result=await run(window.dshHallShell)
          if (result?.ok===false) throw result
          if (store.state.mode==='main') void refreshSpaces(false)
          return result || {ok:true}
        } catch (err) {
          const error=shellError(err)
          store.toast(error,'error')
          return {ok:false,error}
        }
      }
      function LaunchBar({side=false,popup=false,hideMain=false}) {
        const st=useWsStore(), tr=roleText, shell=window.dshHallShell
        const [main,setMain]=React.useState(null), [rows,setRows]=React.useState(null)
        const [busy,setBusy]=React.useState(''), [failure,fail]=React.useState('')
        const [confirm,ask]=React.useState('')
        const owner=st.spaceInfo?.spaceId || st.hallOwner
        React.useEffect(()=>{
          if (!shell) return
          let seq=0
          function sync() {
            const n=++seq
            Promise.resolve().then(()=>shell.main('status')).then(r=>{
              if (n===seq) setMain(r)
            }).catch(e=>{if(n===seq)setMain({error:e?.message || true})})
            if (popup) Promise.resolve().then(()=>shell.list()).then(s=>{
              if(n===seq && Array.isArray(s)) setRows(s)
            }).catch(e=>{if(n===seq)fail(shellError(e))})
          }
          sync()
          const off=shell.onChange?.(sync)
          window.addEventListener?.('focus',sync)
          return ()=>{seq++;off?.();window.removeEventListener?.('focus',sync)}
        },[shell,popup])
        async function command(action) {
          if (busy) return
          ask('');fail('');setBusy(action)
          const r=await shellAction(s=>s.main(action))
          setBusy('')
          if (r?.ok===false) return fail(r.error)
          setMain(r);store.set({switcherOpen:false})
        }
        const state=shell?main?.state:st.mode==='main'&&!window.__DSH_INDEPENDENT_HALL__?'running':'unknown'
        const status=state==='running'?t('running'):state==='stopped'?tr('已停止','Stopped'):state==='starting'?tr('启动中…','Starting…'):state==='stopping'?tr('退出中…','Stopping…'):tr('状态未知','Unknown')
        const spaces=(rows || st.spaces).filter(s=>!s.archived)
        const canMain=!hideMain && (!!shell || !window.__DSH_INDEPENDENT_HALL__ && (st.mode!=='space'||hasNativeTabsBridge()||isSpaceProxyLocation()))
        const active=owner || (popup && st.activeTabId!=='main'?st.activeTabId:null)
        const hasLaunchItems=canMain || spaces.length>0
        function chooseMain(){
          if (!shell || shell.kind==='main')return activateTab('main')
          return command('start')
        }
        return h(React.Fragment,null,
          hasLaunchItems && h('nav',{className:'dshws-launch'+(side?' dshws-launch-side':''),'aria-label':tr('切换工作空间','Switch workspace')},
            canMain && h('button',{type:'button','data-main':'true',disabled:!!busy,onClick:chooseMain},
              h('span',null,t('mainView')),h('small',null,busy?tr('处理中…','Working…'):status)),
            spaces.map(sp=>{
              const runtime=sp.state || sp.runtime?.state || 'stopped'
              return h('button',{type:'button',key:sp.id,'data-active':sp.id===active,'data-launch-id':sp.id,disabled:!!busy,
                onContextMenu:popup && st.mode==='main'?e=>{e.preventDefault();store.set({contextMenu:{x:e.clientX,y:e.clientY,spaceId:sp.id}})}:undefined,
                onClick:async()=>{
                  if (sp.dirHealth?.ok===false && st.mode==='main') {
                    store.set({selectedDetailId:sp.id,switcherOpen:false});return openHallView('details')
                  }
                  if (popup && sp.id===active) {
                    store.set({switcherOpen:false})
                    if (!(shell && st.hallOwner===sp.id && st.mode!=='space')) return
                  }
                  fail('');setBusy(sp.id)
                  try {const r=await openSpaceTab(sp.id);if(r?.error)fail(r.error)} finally {setBusy('')}
                }},h('span',null,sp.name),h('small',null,sp.id===active?tr('返回当前空间','Back to workspace'):busy===sp.id?tr('打开中…','Opening…'):sp.dirHealth?.ok===false?t('dirMissing'):t(runtime)))
            })),
          (failure || main?.error || main?.ok===false) && h('div',{role:'alert',className:'dshws-role-notice'},failure || shellError(main),
            roleButton(t('refresh'),()=>command('status'),!!busy)),
          shell && !side && state==='running' && h('div',{className:'dshws-role-actions',style:{marginBlock:8}},
            confirm ? h(React.Fragment,null,roleNote(tr('主端会立即退出，进行中的主端任务和借用连接可能中断。空间保持运行。','The main app will quit immediately. Its running tasks and shared connections may be interrupted. Workspaces will keep running.')),
              roleButton(tr('取消','Cancel'),()=>ask('')),roleButton(confirm==='stop'?tr('确认退出主界面','Confirm stop'):tr('确认重启主界面','Confirm restart'),()=>command(confirm),!!busy)) :
              h(React.Fragment,null,roleButton(tr('只退出主界面','Stop main app only'),()=>ask('stop'),!!busy),roleButton(tr('重启主界面','Restart main app'),()=>ask('restart'),!!busy))))
      }
      const roleRoutes=['create','manage','assign','teams']
      function goHall(page,extra={}) {
        store.set({hallSubView:page,roleEditId:'',...(!page.startsWith('role-')?{roleQuery:''}:{}),...(!['team','teams'].includes(page)?{teamTemplate:null}:{}),...extra})
        if (page==='home'||page==='details'||page==='events') void refreshMainData()
      }
      function HallPanel({page,onChanged}) {
        const st=useWsStore(), tr=roleText
        const moduleName=page.startsWith('role-')?'roles':page
        const resourceCatalog=useRoleResources(moduleName==='roles')
        const [entry,loaded]=React.useState(null), [attempt,retry]=React.useReducer(n=>n+1,0)
        const api=React.useCallback(async args=>{
          const route=moduleName==='roles'?'/roles':'/hall/'+moduleName
          const r=moduleName==='settings' && args===undefined ? await requestJson(route,{cache:'no-store'}) : await postJson(route,args)
          if (!r.ok) { const err=Error(r.error);err.data=r.data;err.status=r.status;throw err }
          return r.data
        },[moduleName])
        const notify=React.useCallback((text,kind)=>store.toast(text,kind),[])
        React.useEffect(()=>{
          let live=true
          importWorkspaceModule('/hall/'+moduleName+'.mjs').then(m=>{
            if (typeof m.default!=='function') throw Error('Invalid panel')
            if (live) loaded({Panel:m.default})
          }).catch(e=>{if (live) loaded({error:moduleName==='settings'?tr('总设置面板未能加载。请核对大厅和插件版本，重新打开大厅后重试。','Settings could not load. Check that the hall and plugin versions match, then reopen the hall.'):e.message})})
          return ()=>{live=false}
        },[moduleName,attempt])
        return h('div',{className:'dshws-next dshws-next-stack'+(moduleName==='roles'?' dshws-role-page':'')},
          moduleName!=='capabilities' && (moduleName!=='roles'||!entry?.Panel) && h('div',{className:'dshws-next-actions'},roleButton(tr('返回大厅','Back to Workspace Hall'),()=>goHall('home'))),
          !entry?h('div',{role:'status'},tr('正在加载…','Loading…')):entry.error?h('div',{role:'alert',className:'dshws-next-error'},entry.error,roleButton(tr('重试','Retry'),()=>{loaded(null);retry()})):
          h(PanelBoundary,{panelKey:page},h(entry.Panel,{React,h,api,lang:st.lang,notify,navigate:goHall,spaceId:'',page:page.slice(5),
            activeId:st.activeSessionId,onChanged,editId:st.roleEditId,catalog:st.catalog,RoleEditor,RolePreview,resourceCatalog,RoleResources,portableRole,GearIcon})))
      }
      function studioEnabled(info) {
        return info?.record?.experienceMode === 'studio' && !info.safeMode && info.studio?.active === true
      }
      function rolePickerEnabled(info) {
        return studioEnabled(info) && info?.record?.instancePolicy?.features?.roles !== false
      }
      function StudioContent({local=false,onBack,section,spaceId}) {
        const st = useWsStore(), tr = roleText, sid = local ? st.activeSessionId : '', info = st.spaceInfo
        const [page,setPage] = React.useState(local ? '' : section)
        const [config,setConfig] = React.useState({})
        const [entry,setEntry] = React.useState(null)
        const [attempt,retry] = React.useState(0)
        const labels = {dashboard:tr('我的首页','Home'),roles:tr('个人角色库','Personal roles'),presets:tr('预设与工具箱','Presets'),
          flows:tr('流程与技能','Flows & skills'),knowledge:tr('上下文与知识','Knowledge'),teams:tr('分工与评审','Team review'),
          subscriptions:tr('设置订阅','Settings sync'),portable:tr('独立运行与迁移','Standalone workspaces & migration')}
        const disabled = local ? [...(info?.studio?.disabled || []), ...(!rolePickerEnabled(info)?['roles']:[])] : []
        const disabledKey = disabled.join(',')
        const keys = local ? ['dashboard','presets','flows','knowledge','roles'].filter(k=>!disabled.includes(k)) : [section]
        const allowed = !local || studioEnabled(info)
        const navigate = React.useCallback(key=>{
          if (!local && ['events','team','details','subscriptions','portable','teams','home'].includes(key)) return goHall(key)
          if (keys.includes(key)) setPage(key)
          else store.toast(tr('模块已停用，可在空间详情重新启用。','Module disabled. Enable it in Workspace details.'),'error')
        },[local,disabledKey,section])
        const notify = React.useCallback((text,kind)=>store.toast(text,kind),[])
        React.useEffect(()=>{
          if (!allowed || !local) return
          if (!keys.includes('dashboard')) { setConfig({});setPage(p=>keys.includes(p)?p:keys[0]);return }
          let alive = true
          postJson('/studio/dashboard',{action:'layout'}).then(r=>{
            if (!alive) return
            const layout = r.data?.config || {}
            setConfig(layout)
            setPage(p=>keys.includes(p)?p:(keys.includes(layout.home) ? layout.home : 'dashboard'))
          })
          return ()=>{alive=false}
        },[local,allowed,disabledKey])
        const api = React.useCallback(async args=>{
          if (!allowed || !keys.includes(page) || page === 'roles') throw Error(tr('空间增强未启用','Studio is disabled'))
          const r = await postJson('/studio/'+page,local ? {sessionId:sid,...args} : args)
          if (!r.ok) { const e = new Error(r.error); e.data = r.data; throw e }
          if (page === 'dashboard' && ['save','undo'].includes(args.action) && r.data.config) setConfig(r.data.config)
          return r.data
        },[page,allowed,local,sid,disabledKey])
        React.useEffect(()=>{
          if (!allowed || !page || page === 'roles' || !keys.includes(page)) return
          let alive = true
          importWorkspaceModule('/studio/'+page+'.mjs').then(m=>{
            if (typeof m.default !== 'function') throw Error('Invalid panel')
            if (alive) setEntry({page,Panel:m.default})
          }).catch(e=>{if (alive) setEntry({page,error:String(e.message || e)})})
          return ()=>{alive=false}
        },[page,allowed,attempt,disabledKey])
        const root = React.useRef(null)
        React.useEffect(()=>{
          if (!allowed || !local || !config.shortcuts || typeof window === 'undefined') return
          const hotkey = e=>{
            if (!root.current?.getClientRects().length || root.current.querySelector('[data-role-detail]') || e.defaultPrevented || e.repeat || e.isComposing || e.ctrlKey || e.metaKey || !e.altKey || !e.shiftKey ||
              e.target?.closest?.('input,textarea,select,[contenteditable=true],[role=textbox],dialog') || document.querySelector('dialog[open]')) return
            const key = keys.find(k=>config.shortcuts[k] === 'Alt+Shift+'+e.code?.replace(/^Digit/,''))
            if (key) {e.preventDefault();navigate(key)}
          }
          window.addEventListener('keydown',hotkey)
          return ()=>window.removeEventListener('keydown',hotkey)
        },[allowed,local,config.shortcuts,navigate])
        if (!allowed) return h('div',{role:'status'},tr('空间增强未启用。请在空间详情切换并重载。','Studio is off. Enable it in workspace details and reload.'))
        const primary = local && keys.includes('dashboard') && Array.isArray(config.sidebar) ? [...new Set(['dashboard',...config.sidebar.filter(k=>keys.includes(k))])] : keys
        const more = keys.filter(k=>!primary.includes(k))
        const item = k=>h('button',{type:'button',key:k,'data-studio':k,'aria-current':page===k?'page':undefined,title:config.shortcuts?.[k],onClick:()=>navigate(k)},labels[k])
        return h('section',{className:'wsx wsx-stack dshws-next dshws-next-studio',ref:root,style:{'--wsx-accent':config.color}},
          h('div',{className:'wsx-row'},onBack && roleButton(section==='teams'?tr('返回团队看板','Back to team board'):tr('返回空间详情','Back to details'),onBack),
            local && page !== 'dashboard' && h('span',{className:'wsx-brand'},config.icon || [...(config.name || info.spaceName || '◫')][0]),
            local && h('h2',null,page !== 'dashboard' ? config.name || info.spaceName : tr('首页与增强','Home & tools')),
            local && page !== 'dashboard' && h('span',{className:'wsx-note'},info.spaceId)),
          local && h('nav',{className:'wsx-row wsx-nav','aria-label':tr('空间增强','Studio')},primary.map(item),
            more.length>0 && h('details',null,h('summary',null,tr('更多','More')+(more.includes(page)?' · '+labels[page]:'')),more.map(item))),
          page === 'roles' ? h(RoleLibrary,{local}) : entry?.page !== page ? h('div',{role:'status'},tr('正在加载…','Loading…')) : entry.error ?
            h('div',{role:'alert',className:'wsx-error'},entry.error,' ',h('button',{type:'button',onClick:()=>{setEntry(null);retry(n=>n+1)}},tr('重试','Retry'))) :
            h(PanelBoundary,{key:page,panelKey:page},h(entry.Panel,{React,h,api,sessionId:sid,spaceId:local?info.spaceId:spaceId || '',lang:st.lang,notify,navigate,teamTemplate:page==='teams'?st.teamTemplate || null:null})))
      }
      function WorkspaceHallMain() {
        var st = useWsStore()
        const tr=roleText, page=st.hallSubView
        const homeScroll=React.useRef(0), lastPage=React.useRef(page), root=React.useRef(null)
        const attrs={className:'dshws-root',ref:root,tabIndex:-1,onScroll:e=>{if(page==='home')homeScroll.current=e.currentTarget.scrollTop}}
        React.useLayoutEffect(()=>{
          const content=root.current
          if (!content)return
          if(lastPage.current!==page){
            content.scrollTop=page==='home'?homeScroll.current:0
            content.focus({preventScroll:true})
          }
          lastPage.current=page
        },[page])
        React.useEffect(function () {
          void refreshMainData()
          const shell=window.dshHallShell
          if (!shell) return
          const refresh=()=>void refreshSpaces(false)
          window.addEventListener?.('focus',refresh)
          const off=shell.onChange?.(refresh)
          return ()=>{window.removeEventListener?.('focus',refresh);off?.()}
        }, [])

        function doImportTemplate() {
          void store.prompt({
            owner: 'hall',
            title: roleText('导入工作空间模板 (JSON / YAML / Markdown)', 'Import workspace template (JSON / YAML / Markdown)'),
            description: roleText('粘贴脱敏模板（JSON / YAML / 带 frontmatter 的 Markdown .md），或使用模板管理中的文件上传（支持 .json/.yaml/.yml/.md）。', 'Paste a sanitized template (JSON / YAML / Markdown .md with frontmatter), or use file upload (.json/.yaml/.yml/.md) in Template Settings.'),
            placeholder: 'schemaVersion: 1\nid: my-scenario\n...',
            multiline: true,
            confirmText: roleText('导入模板', 'Import template'),
          }).then(function (raw) {
            if (!raw || !raw.trim()) return
            void postJson('/spaces/import-template', {
              content: raw,
              format: 'auto',
              createOpts: null,
            }).then(function (r) {
              store.toast(r.ok ? roleText('模板已导入并保存', 'Template imported and saved') : (r.error || roleText('导入失败', 'Import failed')), r.ok ? 'info' : 'error')
              void refreshMainData()
            })
          })
        }

        if (['teams','subscriptions','portable'].includes(page)) {
          return h('div', attrs, h('div', { className: 'dshws-hall' },
            h(StudioContent, {key:page,section:page,spaceId:page==='teams'?'':st.selectedDetailId,onBack:()=>goHall(page==='teams'?'team':'details')})))
        }
        if (page === 'resources') {
          return h('div', attrs, h('div', { className: 'dshws-hall' },
            h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginBottom: 14 } },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
                h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { goHall('home') } }, tr('← 返回大厅', '← Back to Workspace Hall')),
                h('span', { className:'dshws-next-muted' }, tr('大厅管理', 'Hall settings'))
              ),
              languageButton(st.lang)
            ),
            h(ResourceCenterPanel, {
              request: panelRequest,
              spaceId: '',
              spaces: st.spaces || [],
              onChanged: function () { void refreshMainData() },
            }),
            typeof ConfigSyncPanel === 'function' && h('div', { className: 'dshws-panel', style: { marginTop: 14 } },
              h(ConfigSyncPanel, { request: panelRequest, spaceId: '', spaces: st.spaces || [] })
            ),
            h('div', { className: 'dshws-panel', style: { marginTop: 16 } },
              h(MigrationPanel, { request: panelRequest })
            )
          ), h(PromptModal, { owner: 'hall' }))
        }
        if (['role-manage','roles','studio'].includes(page)) {
          return h('div',attrs,h('div',{className:'dshws-hall'},h(RoleLibrary,{onBack:()=>goHall('home')})))
        }
        if (['doctor','updates','settings','role-create','role-assign','role-teams','role-preferences'].includes(page)) {
          return h('div',attrs,h('div',{className:'dshws-hall'},h(HallPanel,{key:page,page})))
        }
        const views={create:CreateWorkspaceView,'create-template':CreateWorkspaceView,select:SelectWorkspaceView,details:DetailsWorkspaceView,events:EventsCenterView,team:TeamBoardView}
        if (Object.hasOwn(views,page)) {
          return h('div',attrs,h(views[page],{key:page,templateMode:page==='create-template',onBack:()=>goHall('home')}),h(PromptModal,{owner:'hall'}))
        }

        var activeSpaces = st.spaces.filter(function (s) { return !s.archived })
        var runningCount = activeSpaces.filter(function (s) { return s.runtime && (s.runtime.state === 'running' || s.runtime.state === 'keepalive') }).length
        var tplCount = (st.catalog && st.catalog.templates && st.catalog.templates.length) || 0
        var evtCount = (st.events && st.events.length) || 0

        return h('div', attrs,
          h(PromptModal, { owner: 'hall' }),
          h('div', { className: 'dshws-hall' },
            h('div', { className: 'dshws-topbar' },
              h('div', { className: 'dshws-stat-strip' },
                h('span', { className: 'dshws-badge' }, window.__DSH_INDEPENDENT_HALL__ ? tr('独立大厅','Standalone Workspace Hall') : t('workspaces')),
                h('span', { className: 'dshws-badge' }, roleText('运行中 ', 'Running: ') + runningCount + roleText(' / 共 ', ' / ') + activeSpaces.length),
                h('span', { className: 'dshws-badge' }, roleText('模板 ', 'Templates: ') + tplCount)
              ),
              h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
                h('button', {
                  type: 'button',
                  className: 'dshws-btn dshws-btn-sm',
                  'data-hall-resources': true,
                  onClick: function () { goHall('resources') },
                }, tr('资源中心', 'Resource Center')),
                h('button', {
                  type: 'button',
                  className: 'dshws-btn dshws-btn-sm',
                  onClick: function () { goHall('updates') },
                }, tr('检查更新','Check for updates')),
                h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: doImportTemplate }, t('importTpl')),
                languageButton(st.lang)
              )
            ),

            h('div', { className: 'dshws-hero' },
              h('div', { className: 'dshws-whale' }, isCloudWebSurface() ? h(XWorkmateHallLogoSvg) : h(WhaleLogoSvg)),
              h('div', { style: { minWidth: 0, flex: 1 } },
                h('h1', { className: 'dshws-hero-title' }, t('workspaces')),
                h('p', { className: 'dshws-hero-sub' }, isCloudWebSurface()
                  ? roleText('每个工作空间都是独立的 XWorkmate 运行环境：既可复用主界面插件与共享池，也支持独立安装独占插件、直连 MCP、分层凭据与长期常驻。', 'Each workspace runs as an isolated XWorkmate environment. Reuse plugins and the MCP pool from the main app, or install workspace-only plugins, connect directly to MCP servers, layer credentials and keep the workspace running.')
                  : roleText('每个工作空间都是近似独立的 DeepSeek Harness：既可复用主界面插件与共享池，也支持独立安装独占插件、直连未启用 MCP、分层凭据与长期常驻。', 'Each workspace runs like a separate instance of DeepSeek Harness. Reuse plugins and the MCP pool from the main app, or install workspace-only plugins, connect directly to disabled MCP servers, layer credentials and keep the workspace running.'))
              )
            ),

            h(LaunchBar),

            h('div', { className: 'dshws-cards' },
              h('button', { type: 'button', className: 'dshws-card', onClick: function () { store.set({ hallSubView: 'create' }) } },
                h('div', { className: 'dshws-card-icon' }, '＋'),
                h('div', { className: 'dshws-card-body' },
                  h('div', { className: 'dshws-card-title' }, t('cardCreate')),
                  h('div', { className: 'dshws-card-desc' }, t('cardCreateDesc'))
                )
              ),
              h('button', { type: 'button', className: 'dshws-card', onClick: function () { store.set({ hallSubView: 'select' }) } },
                h('div', { className: 'dshws-card-icon' }, '⚡'),
                h('div', { className: 'dshws-card-body' },
                  h('div', { className: 'dshws-card-title' },
                    t('cardSelect'),
                    h('span', { className: 'dshws-badge' }, activeSpaces.length + roleText(' 个', ''))
                  ),
                  h('div', { className: 'dshws-card-desc' }, t('cardSelectDesc'))
                )
              ),
              h('button', { type: 'button', className: 'dshws-card', onClick: function () { store.set({ hallSubView: 'details' }) } },
                h('div', { className: 'dshws-card-icon' }, '☰'),
                h('div', { className: 'dshws-card-body' },
                  h('div', { className: 'dshws-card-title' }, t('cardDetails')),
                  h('div', { className: 'dshws-card-desc' }, t('cardDetailsDesc'))
                )
              ),
              h('button', { type: 'button', className: 'dshws-card', onClick: function () { store.set({ hallSubView: 'create-template' }) } },
                h('div', { className: 'dshws-card-icon' }, '◫'),
                h('div', { className: 'dshws-card-body' },
                  h('div', { className: 'dshws-card-title' },
                    roleText('创建工作空间模板', 'Create Workspace Template'),
                    h('span', { className: 'dshws-badge' }, tplCount + roleText(' 个', ''))
                  ),
                  h('div', { className: 'dshws-card-desc' }, roleText('直接走一遍完整配置向导并保存为通用模板，无需先建空间；新建空间第一步即可整套套用并微调。', 'Save the full setup wizard as a reusable template without creating a workspace. Apply it in the first step of workspace creation, then adjust the settings.'))
                )
              ),
              h('button', {
                type: 'button',
                className: 'dshws-card',
                onClick: function () { store.set({ hallSubView: 'events' }) },
              },
                h('div', { className: 'dshws-card-icon' }, '✓'),
                h('div', { className: 'dshws-card-body' },
                  h('div', { className: 'dshws-card-title' },
                    roleText('监测中心', 'Monitoring Center'),
                    evtCount > 0
                      ? h('span', { className: 'dshws-badge ' + ((st.events || []).some(function (e) { return e && e.category === 'main-runtime' }) ? 'dshws-badge-danger' : 'dshws-badge-warn') }, evtCount + roleText(' 条待处理', ' pending'))
                      : h('span', { className: 'dshws-badge' }, roleText('0 待处理', '0 pending')),
                    h('span', { className: 'dshws-badge' }, roleText('历史 ', 'History: ') + ((st.eventHistory && st.eventHistory.length) || 0) + roleText(' 条', ''))
                  ),
                  h('div', { className: 'dshws-card-desc',style:{overflowWrap:'anywhere'} }, evtCount ? feedback(st.events[0].title) : roleText('监测主界面报错与崩溃救援，处理跨空间插件、MCP、常驻与目录变更事件。', 'Monitor main app failures and rescue tools, and review cross-workspace plugin, MCP, keep-alive and directory events.'))
                )
              ),
              h('button', {
                type: 'button',
                className: 'dshws-card',
                onClick: function () { store.set({ hallSubView: 'doctor' }) },
              },
                h('div', { className: 'dshws-card-icon' }, '✚'),
                h('div', { className: 'dshws-card-body' },
                  h('div', { className: 'dshws-card-title' },
                    roleText('空间体检医生', 'Workspace Diagnostics'),
                    (st.doctorReports && st.doctorReports[0])
                      ? h('span', {
                          className: 'dshws-badge ' + (st.doctorReports[0].overallHealth === 'unhealthy' ? 'dshws-badge-danger' : (st.doctorReports[0].overallHealth === 'warning' ? 'dshws-badge-warn' : 'dshws-tag-main')),
                        }, st.doctorReports[0].overallHealth === 'unhealthy' ? roleText('上次有异常', 'Last check: issues found') : (st.doctorReports[0].overallHealth === 'warning' ? roleText('上次有警告', 'Last check: warnings') : roleText('查看检查范围', 'View check coverage')))
                      : null,
                    h('span', { className: 'dshws-badge' }, roleText('报告 ', 'Reports: ') + ((st.doctorReports && st.doctorReports.length) || 0) + roleText(' 份', ''))
                  ),
                  h('div', { className: 'dshws-card-desc' }, roleText('查看异常事实与未检测项，按故障编号追踪原始证据，复制或导出脱敏报告。', 'Review issues and skipped checks, trace evidence by fault ID, and copy or export sanitized reports.'))
                )
              ),
              h('button', {
                type: 'button',
                className: 'dshws-card',
                onClick: function () { store.set({ hallSubView: 'team' }) },
              },
                h('div', { className: 'dshws-card-icon' }, '❖'),
                h('div', { className: 'dshws-card-body' },
                  h('div', { className: 'dshws-card-title' },
                    tr('跨空间团队看板','Cross-workspace team board'),
                    h('span', { className: 'dshws-badge dshws-badge-isolated' }, tr('协作与策略','Team policies'))
                  ),
                  h('div', { className: 'dshws-card-desc' }, tr('查看活跃委托、分工与评审和共享任务，配置团队路由、选模与授权策略。','Review delegations and shared tasks. Set team routing, model and permission policies.'))
                )
              ),
              h('button',{type:'button',className:'dshws-card','data-hall-settings':true,onClick:()=>goHall('settings')},
                h('span',{className:'dshws-card-icon','aria-hidden':true},h(GearIcon,{size:22})),
                h('span',{className:'dshws-card-body'},
                  h('span',{className:'dshws-card-title'},tr('工作空间总设置','Workspace plugin settings')),
                  h('span',{className:'dshws-card-desc'},tr('选择启动时先打开主界面还是独立大厅，检查桌面补丁状态。','Choose whether to open the main app or Workspace Hall first, and check the desktop patch.')))
              )
            ),
            h('h2',{style:{fontSize:17,margin:'28px 0 4px'}},tr('角色创建与管理','Create and manage roles')),
            roleNote(tr('简洁模式暂停角色。允许选择角色后，可按空间分配和设定默认角色。','Classic mode pauses roles. Switch to Studio to assign roles to workspaces and set defaults.')),
            h('div',{className:'dshws-cards'},[
              [tr('创建向导','Create a role'),tr('填名称即可创建，也可带入现有配置、选择模板或继续编辑草稿。','Start with a name, use existing settings, choose a template or resume a draft.'),'M12 5v14M5 12h14'],
              [tr('管理角色','Manage roles'),tr('查找、收藏、编辑、复制和归档角色，查看不同空间的生效配置。','Search, star, edit, copy and archive roles. Review effective settings.'),'M15 7a3 3 0 1 1-6 0 3 3 0 1 1 6 0M5 20v-2a7 5 0 0 1 14 0v2'],
              [tr('空间分配与配置','Assign to workspaces'),tr('一次选择多个空间，单独设置本地指令与依赖，核对待处理项。','Choose multiple workspaces, configure local instructions and dependencies, and review pending items.'),'M4 4h16v5H4zM4 15h6v5H4zM14 15h6v5h-6zM12 9v3M7 15v-3h10v3'],
              [tr('默认角色与团队','Defaults & teams'),tr('安排空间角色顺序、新对话默认角色，以及跨空间团队的分工和交接。','Order workspace roles, set defaults for new chats, and assign team duties and handoffs across workspaces.'),'M13 7a3 3 0 1 1-6 0 3 3 0 1 1 6 0M3 20v-2a7 5 0 0 1 14 0v2M17 4a3 3 0 0 1 0 6M18 13q4 1 4 6']
            ].map(([title,desc,path],i)=>h('button',{type:'button',key:roleRoutes[i],className:'dshws-card','data-hall-role':roleRoutes[i],onClick:()=>goHall('role-'+roleRoutes[i])},
              h('span',{className:'dshws-card-icon'},h('svg',{width:22,height:22,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.8,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},h('path',{d:path}))),
              h('span',{className:'dshws-card-body'},h('span',{className:'dshws-card-title'},title),h('span',{className:'dshws-card-desc'},desc)))))
          )
        )
      }

      // ── 组件 6：社区级两层可编辑上下文管理面板（借鉴 dsh-int-context-viewer：彩色预算条 + 无卡滚轮 + 内联编辑零 prompt） ──
      function ContextEditorPanel(props) {
        var _tab = React.useState(props.initialSessionId ? 'session' : 'space')
        var tab = _tab[0], setTab = _tab[1]
        var _sid = React.useState(props.initialSessionId || '')
        var sid = _sid[0], setSid = _sid[1]
        var _preview = React.useState(null)
        var preview = _preview[0], setPreview = _preview[1]
        var _spacePrompt = React.useState('')
        var spacePrompt = _spacePrompt[0], setSpacePrompt = _spacePrompt[1]
        var _expanded = React.useState({}) // sourceId -> boolean (全文展开)
        var expanded = _expanded[0], setExpanded = _expanded[1]
        var _collapsedCat = React.useState({ tools: true }) // 默认折叠工具明细保持清爽
        var collapsedCat = _collapsedCat[0], setCollapsedCat = _collapsedCat[1]
        var _editingId = React.useState(null) // 当前内联编辑中的 sourceId
        var editingId = _editingId[0], setEditingId = _editingId[1]
        var _editingText = React.useState('')
        var editingText = _editingText[0], setEditingText = _editingText[1]
        var _addingCustom = React.useState(false)
        var addingCustom = _addingCustom[0], setAddingCustom = _addingCustom[1]
        var _newTitle = React.useState('')
        var newTitle = _newTitle[0], setNewTitle = _newTitle[1]
        var _newText = React.useState('')
        var newText = _newText[0], setNewText = _newText[1]
        var _policySessions = React.useState(function () { return Array.isArray(props.sessions) ? props.sessions : [] })
        var policySessions = _policySessions[0], setPolicySessions = _policySessions[1]

        var revision = React.useRef(0)
        var pendingSave = React.useRef(false)
        var missingSession = tab === 'session' && !sid.trim()
        var readOnly = Boolean(preview && preview.readOnly === true)
        React.useEffect(function () {
          if (Array.isArray(props.sessions)) {
            setPolicySessions(props.sessions)
            return undefined
          }
          if (store.state.mode === 'space') return undefined
          var alive = true
          void panelRequest('/instance-policy').then(function (res) {
            if (alive && res && res.ok && Array.isArray(res.sessions)) setPolicySessions(res.sessions)
          })
          return function () { alive = false }
        }, [props.sessions, store.state.mode])
        function loadPreview(targetSid) {
          var seq = ++revision.current
          var q = targetSid ? ('?sessionId=' + encodeURIComponent(targetSid)) : ''
          return requestJson('/context/preview' + q).then(function (r) {
            if (revision.current !== seq) return
            if (r.ok && r.data) {
              setPreview(r.data)
              setSpacePrompt((r.data.spaceContext && r.data.spaceContext.spacePrompt) || '')
              if (r.data.readOnly === true) {
                setEditingId(null)
                setAddingCustom(false)
              }
            } else store.toast(r.error, 'error')
          })
        }

        React.useEffect(function () {
          setPreview(null)
          setEditingId(null)
          setAddingCustom(false)
          setNewTitle(''); setNewText('')
          void loadPreview(tab === 'session' ? sid : '')
          return function () { revision.current++ }
        }, [tab, sid])

        async function saveContext(body, message, reset) {
          if (readOnly || missingSession || !preview || pendingSave.current) return
          var seq = revision.current
          var route = reset ? 'reset' : tab
          pendingSave.current = true
          try {
            var result = await postJson('/context/' + route, tab === 'session' ? Object.assign({}, body, { sessionId: sid }) : body)
            if (!result.ok) return store.toast(result.error, 'error')
            if (revision.current !== seq) return
            setEditingId(null)
            if (body.customBlocks || body.mandatoryBlocks) {
              setNewTitle(''); setNewText(''); setAddingCustom(false)
            }
            store.toast(message || t('saved'))
            await loadPreview(tab === 'session' ? sid : '')
          } finally { pendingSave.current = false }
        }

        function saveOverride(sourceId, nextOv) {
          if (readOnly || !preview || missingSession) return
          var context = tab === 'session' ? preview.sessionContext : preview.spaceContext
          var overrides = Object.assign({}, context && context.sourceOverrides)
          if (nextOv === null) delete overrides[sourceId]
          else overrides[sourceId] = nextOv
          void saveContext({ sourceOverrides: overrides })
        }

        function addCustomBlock() {
          if (readOnly || !newText.trim() || !preview || missingSession) return
          var item = { id: 'blk-' + Date.now(), title: newTitle.trim() || roleText('自定义注入块', 'Custom context block'), text: newText, enabled: true, order: 10 }
          if (tab === 'session' && sid) {
            var arr = ((preview.sessionContext && preview.sessionContext.customBlocks) || []).concat([item])
            void saveContext({ customBlocks: arr })
          } else {
            var spArr = ((preview.spaceContext && preview.spaceContext.mandatoryBlocks) || []).concat([item])
            void saveContext({ mandatoryBlocks: spArr })
          }
        }

        function deleteCustomBlock(blockSourceId, layer) {
          if (readOnly || !preview || missingSession || layer !== tab) return
          var rawId = blockSourceId.replace(/^(space-block:|session-block:)/, '')
          if (layer === 'session' && sid) {
            var arr = ((preview.sessionContext && preview.sessionContext.customBlocks) || []).filter(function (b) { return b.id !== rawId })
            void saveContext({ customBlocks: arr }, roleText('已删除自定义块', 'Custom block deleted.'))
          } else {
            var spArr = ((preview.spaceContext && preview.spaceContext.mandatoryBlocks) || []).filter(function (b) { return b.id !== rawId })
            void saveContext({ mandatoryBlocks: spArr }, roleText('已删除空间必注块', 'Required workspace block deleted.'))
          }
        }

        function resetLayerOverrides() {
          if (readOnly || missingSession || !preview) return
          if (!window.confirm(tab === 'session' ? roleText('确定撤销当前对话的全部上下文覆写与自定义块？', 'Remove all context overrides and custom blocks for this session?') : roleText('确定撤销本空间必注层的全部覆写与自定义块？', 'Remove all overrides and custom blocks from the required context for this workspace?'))) return
          void saveContext({ scope: tab }, roleText('已恢复默认上下文', 'Default context restored.'), true)
        }

        // Localize generated headings only. Keep user titles, file names and the actual prompt text intact.
        function contextBlockTitle(blk) {
          var id = blk.sourceId || ''
          var title = blk.title || ''
          if (blk.editableKind === 'custom-space' || blk.editableKind === 'custom-session') return blk.title
          var generated = {
            'workspace:identity': 'Workspace identity (always included)',
            'workspace:space-prompt': 'Workspace system instructions',
            'workspace:session-prompt': 'Session system instructions',
            'workspace:role': 'Session role (added to requests only, not saved in history)',
            'workspace:directories': 'Workspace folders (primary and additional)',
            'instructions:primary-agents-md': 'Core instructions (AGENTS.md)',
          }
          if (Object.prototype.hasOwnProperty.call(generated, id)) return roleText(blk.title, generated[id])
          if (id === 'ledger:active') {
            var detail = title.match(/\(V([^·]+) · (\d+) 行\)$/)
            return roleText(blk.title, 'Active project ledger' + (detail ? ' (V' + detail[1] + ' · ' + detail[2] + (detail[2] === '1' ? ' line)' : ' lines)') : ''))
          }
          if (id.startsWith('section:')) return roleText(blk.title, 'System section · ' + id.slice(8))
          if (id.startsWith('context:')) return roleText(blk.title, 'Runtime context · ' + id.slice(8))
          if (id.startsWith('agents-md:')) return roleText(blk.title, title.replace(/^主目录 /, 'Primary folder · ').replace(/^附加目录 /, 'Additional folder · '))
          return blk.title
        }

        function renderBlockItem(blk) {
          var isEditing = editingId === blk.sourceId && !readOnly
          var isExp = Boolean(expanded[blk.sourceId])
          var textBody = blk.effectiveText || ''
          var lines = textBody ? textBody.split(/\r?\n/) : []
          var isLong = lines.length > 5 || textBody.length > 320
          var shownText = (!isLong || isExp) ? textBody : (lines.slice(0, 5).join('\n').slice(0, 320) + '\n...')
          var isCustom = blk.editableKind === 'custom-space' || blk.editableKind === 'custom-session'

          return h('div', {
            key: blk.sourceId,
            style: {
              border: '1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.1))',
              borderRadius: 8,
              padding: '9px 11px',
              background: 'var(--dsw-alias-bg-base,#111318)',
              opacity: blk.enabled ? 1 : 0.56,
            },
          },
            h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginBottom: 6 } },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
                h('strong', { style: { fontSize: 12.5 } }, contextBlockTitle(blk)),
                h('span', { className: 'dshws-badge', style: { fontSize: 11 } }, blk.layer === 'session' ? roleText('单对话', 'Session') : (blk.layer === 'runtime' ? roleText('内核/插件', 'Core/plugin') : roleText('空间必注', 'Required by workspace'))),
                !readOnly && Number.isFinite(blk.estimatedTokens) && h('span', { className: 'dshws-badge', style: { fontSize: 11 } }, '~' + blk.estimatedTokens + ' tok'),
                blk.overridden && h('span', { className: 'dshws-badge', style: { fontSize: 11, borderColor: '#3b82f6', color: '#60a5fa' } }, blk.overriddenBy === 'session' ? roleText('本对话已覆写', 'Session override') : roleText('空间已覆写', 'Workspace override')),
                !blk.enabled && h('span', { className: 'dshws-badge', style: { fontSize: 11, borderColor: '#ef4444', color: '#ef4444' } }, roleText('已禁用', 'Disabled'))
              ),
              h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                h('button', {
                  type: 'button',
                  className: 'dshws-btn dshws-btn-sm',
                  disabled: readOnly,
                  onClick: function () { saveOverride(blk.sourceId, { disabled: blk.enabled, overrideText: blk.overridden ? blk.effectiveText : null }) },
                }, blk.enabled ? roleText('禁用', 'Disable') : roleText('启用', 'Enable')),
                !isEditing && h('button', {
                  type: 'button',
                  className: 'dshws-btn dshws-btn-sm',
                  disabled: readOnly,
                  onClick: function () {
                    if (readOnly) return
                    setEditingId(blk.sourceId)
                    setEditingText(blk.effectiveText || blk.originalText || '')
                  },
                }, roleText('编辑/覆写', 'Edit / override')),
                blk.overridden && h('button', {
                  type: 'button',
                  className: 'dshws-btn dshws-btn-sm',
                  disabled: readOnly,
                  onClick: function () { saveOverride(blk.sourceId, null) },
                }, roleText('恢复原文', 'Restore original')),
                isCustom && blk.layer === tab && h('button', {
                  type: 'button',
                  className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
                  disabled: readOnly,
                  onClick: function () { deleteCustomBlock(blk.sourceId, blk.layer) },
                }, roleText('删除', 'Delete'))
              )
            ),
            blk.originPath && h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-tertiary,#6b7280)', marginBottom: 6, wordBreak: 'break-all' } }, roleText('来源文件：', 'Source file: ') + blk.originPath),
            isEditing
              ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8, marginTop: 6 } },
                  h('textarea', {
                    className: 'dshws-textarea',
                    style: { minHeight: 160 },
                    value: editingText,
                    onChange: function (e) { setEditingText(e.target.value) },
                  }),
                  h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                    h('span', null, roleText('仅内存覆写，绝不改动磁盘原文件 · ', 'In-memory override only. The original file stays unchanged. · ') + editingText.length + roleText(' 字符', editingText.length === 1 ? ' character' : ' characters')),
                    h('div', { style: { display: 'flex', gap: 6 } },
                      h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { setEditingId(null) } }, roleText('取消', 'Cancel')),
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                        onClick: function () {
                          if (blk.sourceId === 'workspace:space-prompt' && tab === 'space') {
                            void saveContext({ spacePrompt: editingText })
                          } else {
                            saveOverride(blk.sourceId, { disabled: false, overrideText: editingText })
                          }
                        },
                      }, roleText('保存（下一轮生效）', 'Save for next turn'))
                    )
                  )
                )
              : h('div', null,
                  h('pre', { className: 'dshws-ctx-pre' }, shownText || roleText('(空 / 已禁用)', '(Empty / disabled)')),
                  isLong && h('button', {
                    type: 'button',
                    className: 'dshws-ctx-more',
                    onClick: function () {
                      var next = Object.assign({}, expanded)
                      next[blk.sourceId] = !isExp
                      setExpanded(next)
                    },
                  }, isExp ? roleText('收起内容 ▲', 'Show less ▲') : (roleText('展开全文（共 ', 'Show all (') + lines.length + roleText(' 行 / ', lines.length === 1 ? ' line / ' : ' lines / ') + textBody.length + roleText(' 字）▼', textBody.length === 1 ? ' character) ▼' : ' characters) ▼')))
                )
          )
        }

        var budgetLabels = { system: 'System prompt', tools: 'Tool definitions', rules: 'Rules and folders', ledger: 'Ledger memory', session: 'Custom session blocks' }
        var segments = ((preview && preview.budgetSegments) || []).map(function (seg) {
          return Object.assign({}, seg, { label: roleText(seg.label, budgetLabels[seg.id] || seg.label) })
        })
        var grandTotal = (preview && preview.grandTotalTokens) || 0
        var blocks = (!missingSession && preview && preview.blocks) || []
        var categories = [
          { id: 'system', title: roleText('① 系统提示词与空间指令', '① System prompt and workspace instructions'), color: '#a855f7', tag: roleText('持久 · 下步生效', 'Saved · Applies next step'), items: blocks.filter(function (b) { return b.category === 'system' }) },
          { id: 'rules', title: roleText('③ 规则与多目录注入（AGENTS.md / 运行时上下文）', '③ Rules and directories (AGENTS.md / runtime context)'), color: '#3b82f6', tag: roleText('支持内存覆写，不改原文件', 'In-memory overrides only'), items: blocks.filter(function (b) { return b.category === 'rules' }) },
          { id: 'ledger', title: roleText('④ 项目台账记忆注入', '④ Project ledger memory'), color: '#10b981', tag: roleText('空间独立台账', 'Workspace ledger'), items: blocks.filter(function (b) { return b.category === 'ledger' }) },
          { id: 'session', title: roleText('⑤ 当前对话独立自定义块', '⑤ Custom session blocks'), color: '#ec4899', tag: roleText('仅作用于本对话', 'This session only'), items: blocks.filter(function (b) { return b.category === 'session' }) },
        ]
        var sessionOptions = []
        var seenSessions = {}
        function addSessionOption(id, label) {
          var key = String(id || '')
          if (!key || seenSessions[key]) return
          seenSessions[key] = true
          sessionOptions.push({ id: key, label: label || key })
        }
        ;((preview && Array.isArray(preview.knownSessions)) ? preview.knownSessions : []).forEach(function (s) {
          if (typeof s === 'string') addSessionOption(s, s)
          else if (s && s.id !== undefined) addSessionOption(s.id, s.title ? (s.title + ' · ' + s.id) : String(s.id))
        })
        ;(Array.isArray(policySessions) ? policySessions : []).forEach(function (s) {
          if (s && s.id !== undefined) addSessionOption(s.id, s.title ? (s.title + ' · ' + s.id) : String(s.id))
        })

        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 }, 'data-context-readonly': readOnly ? 'true' : undefined },
          // 顶部操作条：层级切换 + 对话选择 + 新增 + 刷新 + 撤销
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 } },
            h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm ' + (tab === 'space' ? 'dshws-btn-primary' : ''), onClick: function () { setTab('space') } }, roleText('空间必注层（全对话）', 'Workspace (all sessions)')),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm ' + (tab === 'session' ? 'dshws-btn-primary' : ''), onClick: function () { setTab('session') } }, roleText('单对话层（仅本对话）', 'Session (this session only)')),
              tab === 'session' && sessionOptions.length > 0 && h('select', {
                className: 'dshws-select',
                style: { width: 230, height: 28, padding: '2px 8px', fontSize: 12 },
                value: sid,
                onChange: function (e) { setSid(e.target.value) },
              },
                h('option', { value: '' }, roleText('-- 选择对话 --', '-- Select a session --')),
                sessionOptions.map(function (s) { return h('option', { key: s.id, value: s.id }, s.label) })
              )
            ),
            h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
              h('button', { type: 'button', disabled: readOnly || missingSession || !preview, className: 'dshws-btn dshws-btn-sm dshws-btn-primary', onClick: function () { if (!readOnly) setAddingCustom(!addingCustom) } }, roleText('＋ 新增注入块', '＋ Add context block')),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { void loadPreview(tab === 'session' ? sid : '') } }, roleText('刷新', 'Refresh')),
              h('button', { type: 'button', disabled: readOnly || missingSession || !preview, className: 'dshws-btn dshws-btn-sm dshws-btn-danger', onClick: resetLayerOverrides }, roleText('撤销本层覆写', 'Reset this layer'))
            )
          ),

          readOnly && h('div', { className: 'dshws-next-notice', role: 'note', 'data-context-readonly-notice': 'true' }, roleText('上下文增强已关闭：这里只读展示已观察到的生效内容与来源，不额外注入，也不提供编辑。启用上下文增强后可编辑。', 'Context enhancement is off: this view is read-only and shows only observed effective content and sources. Nothing extra is injected and editing is disabled. Enable context enhancement to edit.')),
          missingSession && h('p', { role: 'status' }, roleText('请先选择对话，或从目标对话的上下文按钮进入。', 'Select a session first or open Context from the session you want to edit.')),
          // 顶部彩色分段预算进度条（一眼看出谁最占上下文 Token）
          preview && !readOnly && h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 8, padding: '12px 14px' } },
            h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', fontSize: 12.5 } },
              h('strong', null, roleText('上下文预算构成（估算总计 ~', 'Context budget (~') + grandTotal + roleText(' tokens）', ' tokens total)')),
              h('span', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                roleText('文本注入 ~', 'Text ~') + preview.totalTokens + roleText(' tok · 工具定义 ~', ' tok · Tool definitions ~') + ((preview.toolsBudget && preview.toolsBudget.estimatedTokens) || 0) + ' tok')
            ),
            h('div', { className: 'dshws-budget-bar' },
              segments.map(function (seg) {
                var pct = grandTotal > 0 ? Math.max(seg.tokens > 0 ? 1.5 : 0, (seg.tokens / grandTotal) * 100) : 0
                return h('span', { key: seg.id, style: { width: pct + '%', background: seg.color }, title: seg.label + ': ~' + seg.tokens + ' tokens' })
              })
            ),
            h('div', { className: 'dshws-budget-legend' },
              segments.map(function (seg) {
                return h('span', { key: seg.id }, h('i', { style: { background: seg.color } }), seg.label + ' ~' + seg.tokens + ' tok')
              })
            )
          ),

          // 内联新增自定义块表单（点击「＋ 新增注入块」展开，不占默认视觉空间）
          addingCustom && !readOnly && h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 8, borderColor: '#3b82f6' } },
            h('strong', { style: { fontSize: 13 } }, tab === 'session' ? roleText('新增单对话自定义注入块（仅对当前对话生效）', 'Add a custom block for this session only') : roleText('新增空间必注自定义块（对本空间每个对话生效）', 'Add a required block for every session in this workspace')),
            h('input', { className: 'dshws-input', placeholder: roleText('块标题（如：架构红线 / 本轮重点）', 'Block title (e.g. Architecture rules or Current focus)'), value: newTitle, onChange: function (e) { setNewTitle(e.target.value) } }),
            h('textarea', { className: 'dshws-textarea', style: { minHeight: 110 }, placeholder: roleText('输入要注入给模型的指令内容...', 'Enter the instructions to include in the model context…'), value: newText, onChange: function (e) { setNewText(e.target.value) } }),
            h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8 } },
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { setAddingCustom(false) } }, roleText('取消', 'Cancel')),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', onClick: addCustomBlock }, roleText('确认添加（下轮生效）', 'Add for next turn'))
            )
          ),

          // ② 工具定义预算折叠卡（对应 dsh-int-context-viewer 第 2 块）
          preview && preview.toolsBudget && h('div', { className: 'dshws-ctx-card' },
            h('div', {
              className: 'dshws-ctx-card-head',
              onClick: function () {
                var next = Object.assign({}, collapsedCat)
                next.tools = !collapsedCat.tools
                setCollapsedCat(next)
              },
            },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
                h('span', { style: { width: 8, height: 8, borderRadius: '50%', background: '#f59e0b', display: 'inline-block' } }),
                h('strong', { style: { fontSize: 13 } }, roleText('② 工具定义预算（共 ', '② Tool definitions (') + preview.toolsBudget.totalTools + roleText(' 个工具 · ~', preview.toolsBudget.totalTools === 1 ? ' tool · ~' : ' tools · ~') + preview.toolsBudget.estimatedTokens + roleText(' tok）', ' tok)')),
                h('span', { className: 'dshws-badge', style: { fontSize: 11 } }, roleText('在工具门控/L2 白名单中调整', 'Adjust in Tool access / L2 allowlist'))
              ),
              h('span', { style: { fontSize: 12, opacity: 0.7 } }, collapsedCat.tools ? roleText('▸ 展开', '▸ Expand') : roleText('▾ 收起', '▾ Collapse'))
            ),
            !collapsedCat.tools && h('div', { className: 'dshws-ctx-card-body' },
              (preview.toolsBudget.groups || []).map(function (g) {
                return h('div', { key: g.groupId, style: { display: 'flex', justifyContent: 'space-between', fontSize: 12, padding: '4px 8px', borderRadius: 6, background: 'var(--dsw-alias-bg-base,#111318)' } },
                  h('span', null, g.groupId + ' (' + g.count + roleText(' 个工具)', g.count === 1 ? ' tool)' : ' tools)')),
                  h('span', { style: { color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, '~' + g.tokens + ' tok (' + formatBytes(g.bytes) + ')')
                )
              })
            )
          ),

          // 其余四大内容分区折叠卡（无内层滚轮陷阱）
          categories.map(function (cat) {
            if (cat.id === 'session' && tab !== 'session' && cat.items.length === 0) return null
            var isCollapsed = Boolean(collapsedCat[cat.id])
            var catTokens = cat.items.reduce(function (s, b) { return s + (b.enabled ? b.estimatedTokens : 0) }, 0)
            return h('div', { key: cat.id, className: 'dshws-ctx-card' },
              h('div', {
                className: 'dshws-ctx-card-head',
                onClick: function () {
                  var next = Object.assign({}, collapsedCat)
                  next[cat.id] = !isCollapsed
                  setCollapsedCat(next)
                },
              },
                h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                  h('span', { style: { width: 8, height: 8, borderRadius: '50%', background: cat.color, display: 'inline-block' } }),
                  h('strong', { style: { fontSize: 13 } }, readOnly ? cat.title+' ('+cat.items.length+')' : cat.title + roleText('（', ' (') + cat.items.length + roleText(' 项 · ~', cat.items.length === 1 ? ' item · ~' : ' items · ~') + catTokens + roleText(' tok）', ' tok)')),
                  h('span', { className: 'dshws-badge', style: { fontSize: 11 } }, cat.tag)
                ),
                h('span', { style: { fontSize: 12, opacity: 0.7 } }, isCollapsed ? roleText('▸ 展开', '▸ Expand') : roleText('▾ 收起', '▾ Collapse'))
              ),
              !isCollapsed && h('div', { className: 'dshws-ctx-card-body' },
                cat.items.length === 0
                  ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)', padding: '6px 4px' } }, roleText('本分区暂无条目', 'No items in this section.'))
                  : cat.items.map(renderBlockItem)
              )
            )
          }),
          typeof InstructionsPanel === 'function' && h('div', { className: 'dshws-panel', 'data-instructions-panel': true, style: { display: 'flex', flexDirection: 'column', gap: 10 } },
            h(InstructionsPanel, { request: panelRequest, readOnly: !preview || readOnly })
          )
        )
      }

      // ── 组件 7：空间侧栏「设置」面板（全名单复选框化，零手敲！） ────────
      // Space settings separate the origin of an asset from its access policy.
      function AssetChoices({items,selected,onChange,title,empty,actions,readOnly=false}) {
        const tr=roleText,[query,filter]=React.useState(''),[chosen,showChosen]=React.useState(false)
        const q=query.trim().toLowerCase(),set=new Set(selected)
        const rows=items.filter(x=>(!chosen||set.has(x.id))&&[x.label,x.desc,x.id,x.tag].join(' ').toLowerCase().includes(q))
        const enabled=rows.filter(x=>!x.disabled).map(x=>x.id)
        function change(ids,yes){const next=new Set(selected);for(const id of ids)yes?next.add(id):next.delete(id);onChange([...next])}
        const count=items.filter(x=>!x.disabled&&set.has(x.id)).length
        const text=title+tr('（已选 ',' (selected: ')+count+tr(' / 共 ',' / ')+items.filter(x=>!x.disabled).length+tr('）',')')
        return h('div',{className:'wsa-choices'},
          h('div',{className:'wsa-row'},h('strong',{className:'wsa-body'},text),actions),
          h('div',{className:'wsa-row'},
            h('input',{type:'search',className:'dshws-input','aria-label':tr('搜索清单','Search list'),placeholder:tr('搜索名称或说明','Search names or descriptions'),value:query,onChange:e=>filter(e.target.value)}),
            h('button',{type:'button',className:'dshws-btn','aria-pressed':chosen,onClick:()=>showChosen(!chosen)},tr('只看已选','Selected only')),
            !readOnly && h('button',{type:'button',className:'dshws-btn',disabled:!enabled.length,onClick:()=>change(enabled,true)},tr('全选当前','Select visible')),
            !readOnly && h('button',{type:'button',className:'dshws-btn',disabled:!enabled.some(id=>set.has(id)),onClick:()=>change(enabled,false)},tr('清空当前','Clear visible'))),
          h('div',{className:'wsa-list'},rows.length?rows.map(x=>h('label',{key:x.id,className:'wsa-row','data-selected':set.has(x.id)},
            h('input',{type:'checkbox',checked:set.has(x.id),disabled:readOnly||!!x.disabled,onChange:e=>change([x.id],e.target.checked)}),
            h('span',{className:'wsa-body'},h('strong',null,x.label||x.id),h('span',{className:'wsa-desc'},x.desc||tr('没有提供说明','No description supplied'))),
            x.tag&&h('span',{className:'wsa-tag'},x.tag))):h('p',{role:'status'},items.length?tr('没有符合条件的项目','No matching entries'):empty)))
      }

      function PrivatePanel({kind,lang,onChanged,renderAccess,safe}){
        const [content,show]=React.useState(null),[n,retry]=React.useReducer(x=>x+1,0)
        React.useEffect(()=>{
          let alive=true
          Promise.all([importWorkspaceModule('/hall/private-editor.mjs'),importWorkspaceModule('/hall/online-editor.mjs').catch(()=>null)]).then(([m,o])=>{if(alive)show({Panel:m.default,Online:o?.default})},()=>{if(alive)show({error:true})})
          return ()=>{alive=false}
        },[n])
        const api=React.useCallback(async args=>{
          const r=await postJson('/private-assets',args)
          if(!r.ok){const parts=String(r.error).split(' / ');throw Error(lang==='en'?parts.at(-1):parts[0])}
          return r.data
        },[lang])
        const web=React.useCallback(async args=>{
          const r=await postJson('/online-assets',{...args,lang})
          if(!r.ok)throw Error(String(r.error))
          return r.data
        },[lang])
        if(!content)return h('section',{className:'wsa-block',role:'status'},roleText('正在读取专属扩展…','Loading workspace extensions…'))
        if(content.error)return h('section',{className:'wsa-block',role:'alert'},roleText('无法加载专属管理界面。','Could not load the extension editor.'),roleButton(roleText('重试','Retry'),()=>{show(null);retry()}))
        const shared={React,h,lang,kind,readOnly:!!safe,renderAccess:safe?null:renderAccess}
        const online=content.Online?h(PanelBoundary,{panelKey:'online-'+kind},h(content.Online,{...shared,api:web,onChanged:r=>onChanged({...r,online:true})})):
          h('button',{type:'button',className:'dshws-btn',onClick:retry},roleText('重新加载在线目录','Retry online catalog'))
        return h(PanelBoundary,{panelKey:kind},h(content.Panel,{...shared,api,onChanged,online}))
      }

      function GroupList({rows,renderRow}){
        const [query,search]=React.useState('')
        const match=rows.filter(g=>[g.groupId,g.description,...(g.tools||[])].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
        return h('div',{className:'wsa-choices'},h('div',{className:'wsa-row'},
          h('input',{type:'search',className:'dshws-input','aria-label':roleText('查找工具或服务','Find a tool or service'),placeholder:roleText('搜索名称、工具或说明','Search by name, tool or description'),value:query,onChange:e=>search(e.target.value)}),
          h('span',{className:'wsa-desc'},roleText('已放行 ','Allowed: ')+match.filter(g=>g.l2Allowed).length+' / '+match.length)),
          h('div',{className:'wsa-list'},match.length?match.map(renderRow):h('p',null,roleText('没有匹配的项目。','No matching entries.'))))
      }

      function SpaceSettingsPanel() {
        var st = useWsStore()
        var _sec = React.useState('context')
        var sec = _sec[0], setSec = _sec[1]
        var _tri = React.useState(null)
        var tri = _tri[0], setTri = _tri[1]
        var _spaceProviders = React.useState([])
        var spaceProviders = _spaceProviders[0], setSpaceProviders = _spaceProviders[1]
        var _provForm = React.useState(null) // null | { isNew, id, displayName, api, baseURL, apiKey, showKey, modelsText, modelMetaById }
        var provForm = _provForm[0], setProvForm = _provForm[1]
        var _provBusy = React.useState(false)
        var provBusy = _provBusy[0], setProvBusy = _provBusy[1]
        var _discoverState = React.useState({ loading: false, open: false, candidates: [], selectedIds: [], query: '', error: '' })
        var discoverState = _discoverState[0], setDiscoverState = _discoverState[1]
        var _mainCat = React.useState({ plugins: [], models: [], skills: [], localTools: [], bridgeManagedPlugins: [], mcp: { servers: [], tools: [] } })
        var mainCat = _mainCat[0], setMainCat = _mainCat[1]
        var _modelsCfg = React.useState({ allowed: [], defaultModel: null, allowSubagentOtherModels: false, subagentAllowedModels: [] })
        var modelsCfg = _modelsCfg[0], setModelsCfg = _modelsCfg[1]
        var _selPlugins = React.useState([])
        var selPlugins = _selPlugins[0], setSelPlugins = _selPlugins[1]
        var _selSharedData = React.useState([])
        var selSharedData = _selSharedData[0], setSelSharedData = _selSharedData[1]
        var _selSkills = React.useState([])
        var selSkills = _selSkills[0], setSelSkills = _selSkills[1]
        var _selLocalTools = React.useState([])
        var selLocalTools = _selLocalTools[0], setSelLocalTools = _selLocalTools[1]
        var _guideSkill = React.useState({ markdown: '', extra: '' })
        var guideSkill = _guideSkill[0], setGuideSkill = _guideSkill[1]
        var _guideExtraDraft = React.useState('')
        var guideExtraDraft = _guideExtraDraft[0], setGuideExtraDraft = _guideExtraDraft[1]
        var _showGuideFull = React.useState(false)
        var showGuideFull = _showGuideFull[0], setShowGuideFull = _showGuideFull[1]
        var _envRows = React.useState([]) // [{ key, value }]
        var envRows = _envRows[0], setEnvRows = _envRows[1]
        var _editExtraDirs = React.useState([])
        var editExtraDirs = _editExtraDirs[0], setEditExtraDirs = _editExtraDirs[1]
        var _spIsoMode = React.useState('normal')
        var spIsoMode = _spIsoMode[0], setSpIsoMode = _spIsoMode[1]
        var _spIsoOpts = React.useState(function () { return Object.assign({}, DEFAULT_ISO_OPTS) })
        var spIsoOpts = _spIsoOpts[0], setSpIsoOpts = _spIsoOpts[1]
        var _spIsoBusy = React.useState(false)
        var spIsoBusy = _spIsoBusy[0], setSpIsoBusy = _spIsoBusy[1]
        var _spSyncPlugModal = React.useState(false)
        var spSyncPlugModal = _spSyncPlugModal[0], setSpSyncPlugModal = _spSyncPlugModal[1]
        var _spApplyTplModal = React.useState(false)
        var spApplyTplModal = _spApplyTplModal[0], setSpApplyTplModal = _spApplyTplModal[1]

        function loadSpaceProviders() {
          return requestJson('/space-providers').then(function (r) {
            if (r.ok && r.data && Array.isArray(r.data.providers)) setSpaceProviders(r.data.providers)
          })
        }

        const catalogRequest=React.useRef(0)
        async function refreshSpaceData(){
          const seq=++catalogRequest.current
          const [matrix,catalog]=await Promise.all([requestJson('/tools/tristate'),requestJson('/main-catalog'),refreshSpaceInfo()])
          if(seq!==catalogRequest.current)return
          if(matrix.ok)setTri(matrix.data)
          if(catalog.ok){
            const next={...catalog.data}
            next.hasMainMcpCatalog=Array.isArray(next.mainMcps)
            for(const key of ['models','plugins','skills','localTools','exclusivePlugins','mainMcps','bridgeManagedPlugins'])next[key]=Array.isArray(next[key])?next[key].filter(Boolean):[]
            setMainCat(next)
          }
          if(!matrix.ok||!catalog.ok)store.toast(matrix.error||catalog.error,'error')
        }

        React.useEffect(function () {
          void refreshSpaceData()
          void loadSpaceProviders()
          void requestJson('/guide-skill').then(function (r) {
            if (r.ok && r.data) {
              setGuideSkill({ markdown: r.data.markdown || '', extra: r.data.extra || '' })
              setGuideExtraDraft(r.data.extra || '')
            }
          })
        }, [])

        var lastRecord = React.useRef(null)
        React.useEffect(function () {
          var rec = st.spaceInfo && st.spaceInfo.record
          if (!rec) return
          // A save in one section must not clear drafts in unrelated sections.
          var prev = lastRecord.current
          lastRecord.current = rec
          function changed(key) { return !prev || JSON.stringify(prev[key]) !== JSON.stringify(rec[key]) }
          var m = rec.models || {}
          if (changed('models')) setModelsCfg({
            allowed: Array.isArray(m.allowed) ? m.allowed.slice() : [],
            defaultModel: m.defaultModel || null,
            allowSubagentOtherModels: Boolean(m.allowSubagentOtherModels),
            subagentAllowedModels: Array.isArray(m.subagentAllowedModels) ? m.subagentAllowedModels.slice() : [],
          })
          if (changed('plugins')) setSelPlugins(Array.isArray(rec.plugins) ? rec.plugins.slice() : [])
          if (changed('sharedPluginData')) setSelSharedData(Array.isArray(rec.sharedPluginData) ? rec.sharedPluginData.slice() : [])
          if (changed('allowedSkills')) setSelSkills(Array.isArray(rec.allowedSkills) ? rec.allowedSkills.slice() : [])
          if (changed('allowedLocalTools')) setSelLocalTools(Array.isArray(rec.allowedLocalTools) ? rec.allowedLocalTools.slice() : [])
          if (changed('extraDirs')) setEditExtraDirs(Array.isArray(rec.extraDirs) ? rec.extraDirs.slice() : [])
          if (changed('isolationMode')) setSpIsoMode(rec.isolationMode === 'isolated' ? 'isolated' : 'normal')
          if (changed('isolationOptions')) setSpIsoOpts(normalizeClientIsoOpts(rec.isolationOptions))
          if (!changed('env')) return
          var rows = []
          for (var k in (rec.env || {})) {
            if (Object.prototype.hasOwnProperty.call(rec.env, k)) rows.push({ key: k, value: String(rec.env[k]) })
          }
          setEnvRows(rows)
        }, [st.spaceInfo])

        function savePatch(patch) {
          if (!lastRecord.current) return store.toast(roleText('请等待空间配置加载完成', 'Wait for the workspace settings to load.'), 'error')
          if(savingNow.current)return
          savingNow.current=true;markSaving(true)
          void postJson('/space-settings', { patch, ...(patch.allowedGroups?{expectedGroups:allowed}:{}) }).then(async function (r) {
            if (!r.ok) { store.toast(r.error, 'error'); await refreshSpaceData(); return }
            if (r.data.needsReload) {
              store.set({ needsReload: true })
            } else {
              store.toast(t('saved'))
            }
            await refreshSpaceData()
          }).finally(()=>{savingNow.current=false;markSaving(false)})
        }

        function toggleL2Group(groupId, currentAllowed) {
          var rec = st.spaceInfo && st.spaceInfo.record
          var arr = (rec && rec.allowedGroups) ? rec.allowedGroups.slice() : []
          if (groupId === 'plugin:dsh-isolated-workspaces') return
          if (groupId === 'plugin:*') {
            arr = arr.filter(g=>g!=='policy:explicit-plugins')
            if (currentAllowed) arr.push('policy:explicit-plugins')
          }
          if (groupId.startsWith('plugin:') && groupId !== 'plugin:*') {
            arr = arr.filter(function (g) { return g !== 'deny:' + groupId })
            if (currentAllowed) arr.push('deny:' + groupId)
          }
          if (currentAllowed) arr = arr.filter(function (g) { return g !== groupId })
          else if (arr.indexOf(groupId) < 0) arr.push(groupId)
          savePatch({ allowedGroups: arr })
        }

        const tr=roleText
        const rootEl=React.useRef(null)
        const [saving,markSaving]=React.useState(false),savingNow=React.useRef(false)
        const [inventory,setInventory]=React.useState({})
        const sections=[
          {id:'context',label:tr('上下文管理','Context')},
          {id:'policy',label:tr('实例策略','Instance policy')},
          {id:'resources',label:tr('资源中心','Resource Center')},
          {id:'capabilities',label:tr('对话能力与设置对照','Session capabilities')},
          ...(studioEnabled(st.spaceInfo)?[{id:'studio',label:tr('首页与增强','Home & tools')}]:[]),
          ...(rolePickerEnabled(st.spaceInfo)?[{id:'roles',label:tr('个人角色库','Personal roles')}]:[]),
          {id:'plugins',label:tr('插件','Plugins')},{id:'mcp',label:tr('MCP 服务器','MCP servers')},
          {id:'skills',label:tr('技能','Skills')},{id:'local',label:tr('轻量工具','JavaScript tools')},
          {id:'models',label:tr('模型与提供商','Models & providers')},
          {id:'tools',label:tr('工具门控','Tool access')},{id:'data',label:tr('插件配置与数据','Plugin data & sync')},
          {id:'dirs',label:tr('工作目录','Folders')},{id:'environment',label:tr('环境变量','Environment')},
          {id:'about',label:tr('空间详情与状态','Details & status')},
        ]
        const rec=st.spaceInfo?.record,allowed=rec?.allowedGroups||[]
        const privateNames=new Set((mainCat.exclusivePlugins||[]).map(x=>x.name))
        const allPluginItems=(mainCat.plugins||[]).filter(x=>!privateNames.has(x.id||x))
        const selectedSkills=selSkills.filter(n=>!['computer-use','deny:computer-use'].includes(n))
        const toChoice=(row,defaultDesc)=>{
          const id=typeof row==='string'?row:row.name
          return {id,label:id,desc:row.description||defaultDesc,tag:row.source==='runtime'?tr('运行时','Runtime'):''}
        }
        function choices(pool,selected,description){
          const map=new Map(pool.filter(Boolean).map(row=>{const x=toChoice(row,description);return [x.id,x]}))
          for(const id of selected)if(!map.has(id))map.set(id,{id,label:id,desc:id==='*'?tr('全部可选技能，包括以后新增的技能。','All optional skills, including future additions.'):tr('保留的历史选择，当前主端目录中未找到。','Saved selection missing from the current main catalog.')})
          return [...map.values()]
        }
        const allSkillItems=choices((mainCat.skills||[]).filter(x=>!['computer-use','deny:computer-use','dsh-workspace-guide'].includes(x.name||x)),selectedSkills,tr('按需读取的操作说明。','Instructions loaded on demand.'))
        const header=(title,description,action)=>h('div',{className:'wsa-head'},h('div',{className:'wsa-body'},h('h3',null,title),description&&h('p',null,description)),action)
        const save=(patch,label=t('save'))=>h('button',{type:'button',className:'dshws-btn dshws-btn-primary',disabled:saving||!rec,onClick:()=>savePatch(patch)},label)
        function access(id,label){
          const on=allowed.includes(id),wild=allowed.includes('*')||id.startsWith('mcp:')&&allowed.includes('mcp:*')
          return h('label',{className:'wsa-access'},h('input',{type:'checkbox',disabled:!rec||saving||wild,checked:on||wild,onChange:()=>toggleL2Group(id,on)}),wild?tr('通配放行','Wildcard access'):label)
        }
        function privatePanel(kind){
          return h(PrivatePanel,{key:(st.spaceInfo?.spaceId||'')+':'+kind,kind,lang:st.lang,safe:st.spaceInfo?.safeMode,
            renderAccess:item=>kind==='mcp'?access('mcp:'+item.name,tr('允许对话使用','Allow in chats')):kind==='local_tool'?access('tool:'+item.name,tr('点名放行','Allow by name')):null,
            onChanged:r=>{
              if(kind==='mcp'||kind==='local_tool')setInventory(old=>({...old,[kind]:{...old[kind],[r.online?'online':'local']:r.items.map(x=>x.name)}}))
              if(r.needsReload)store.set({needsReload:true})
              if(r.action!=='list')void refreshSpaceData()
            }})
        }
        function leftoverGrants(kind){
          const parts=inventory[kind],isMcp=kind==='mcp'
          if(!parts?.online||!parts.local||st.spaceInfo?.safeMode)return null
          const seen=new Set([...parts.online,...parts.local])
          const ids=allowed.filter(id=>isMcp?id.startsWith('mcp:')&&id!=='mcp:*'&&!mcps.has(id)&&!seen.has(id.slice(4)):id.startsWith('tool:spacejs_')&&!seen.has(id.slice(5)))
          if(!ids.length)return null
          return h('section',{className:'wsa-block','data-saved-access':kind},
            header(tr('清单外的授权','Permissions outside the catalog'),tr('撤下扩展不会清除授权。同名扩展再次加入时可沿用，若不再需要请撤销。','Removing an extension keeps its grant. Revoke it here to prevent reuse by a future extension of the same name.')),
            ids.map(id=>h('div',{className:'wsa-row',key:id},h('code',{className:'wsa-body'},id),h('button',{type:'button',className:'dshws-btn',disabled:saving,onClick:()=>toggleL2Group(id,true)},tr('撤销授权','Revoke access')))))
        }
        const privateProviderIds=new Set([...spaceProviders,...(rec?.models?.customProviders||[])].map(p=>p.id))
        const mainModels=(mainCat.models||[]).filter(m=>!privateProviderIds.has(m.provider||m.key?.split('/')[0]))
        const groupMap={
          'builtin:core':tr('核心内置工具','Core tools'),'builtin:filesystem':tr('文件读写与检索','Files and search'),
          'builtin:shell':tr('终端与命令','Terminal and shell'),'builtin:subagent':tr('子智能体与团队','Subagents and teams'),
          'builtin:skills':tr('技能读取','Skill reader'),'plugin:dsh-isolated-workspaces':tr('工作空间管理','Workspace management'),
          'plugin:dsh-ledger-memory':tr('项目台账','Project ledger'),'plugin:ungrouped':tr('未归类扩展','Unclassified extensions'),
        }
        const sourceLabel={main:tr('主界面共享','Shared · main'),owner:tr('大厅共享','Shared · hall'),direct:tr('本空间直连','Direct'),blocked:tr('空间未放行','Not allowed'),offline:tr('未连接','Offline')}
        function groupRow(g){
          const id=g.groupId,isMcp=g.kind==='mcp', name=g.server||id.slice(4), src=tri?.routes?.find(r=>r.server===name)
          const count=g.tools?.length||g.toolCount||0,listed=(g.tools||[]).slice(0,4).map(n=>isMcp?n.slice(('mcp__'+name+'__').length):n).filter(Boolean)
          const underWildcard=allowed.includes('*')||allowed.includes(g.kind+':*')
          const desc=[g.description,listed.join(' · ')||(isMcp?g.mainDisabled?tr('主界面未启用。需要独立启动时请检查本空间连接器。','Disabled in the main app. Review local connectors to start independently.'):tr('已配置，尚未取得工具清单。','Configured. Tool inventory not available yet.'):tr('尚未取得已注册工具。','Registered tools not available yet.'))].filter(Boolean).join(' · ')
          const label=isMcp?name:groupMap[id]||id.replace(/^plugin:/,'')
          const byName=g.tools?.some(n=>allowed.includes('tool:'+n)||allowed.includes(n))
          const locked=id==='plugin:dsh-isolated-workspaces'||(underWildcard&&g.kind!=='plugin')
          const origin=sourceLabel[src?.route]||(g.connected?(isIsolatedSpace?sourceLabel.direct:tr('已连接','Connected')):sourceLabel.offline)
          const canImport=isMcp&&!isIsolatedSpace&&!g.connected&&g.hasConfig&&g.l2Allowed&&!mainCat.directMcpServers?.[name]
          return h('div',{className:'wsa-row',key:id,'data-group':id,'data-selected':g.l2Allowed},
            h('label',{className:'wsa-access wsa-body'},h('input',{type:'checkbox',disabled:!rec||saving||locked,checked:!!g.l2Allowed,onChange:()=>toggleL2Group(id,g.l2Allowed)}),
              h('span',{className:'wsa-body'},h('strong',null,label),!isMcp&&h('span',{className:'wsa-id'},id),h('span',{className:'wsa-desc',title:desc},desc))),
            h('span',{className:'wsa-tag'},locked?tr('固定或通配','Fixed or wildcard'):byName&&!g.l2Allowed?tr('仅点名放行','By name only'):isMcp?origin:g.l2Allowed?tr('已放行','Allowed'):tr('未放行','Not allowed')),
            h('span',{className:'wsa-count'},count+tr(' 个工具',' tools')),
            canImport&&h('button',{type:'button',className:'dshws-btn',onClick:async()=>{
              const r=await postJson('/direct-mcp/add',{serverName:name})
              if(!r.ok)return store.toast(r.error,'error')
              store.set({needsReload:true});void refreshSpaceData()
            }},tr('导入直连','Import direct')))
        }
        const groups=tri?.groups||[]
        const mcps=new Map()
        for(const x of [...(mainCat.mainMcps||[]),...(mainCat.mcp?.servers||[])]){
          const server=x.server||x.name
          if(!server||server==='*')continue
          const id='mcp:'+server
          mcps.set(id,{...mcps.get(id),...x,groupId:id,server,kind:'mcp',l2Allowed:allowed.some(k=>k==='*'||k==='mcp:*'||k===id)})
        }
        for(const g of groups)if(g.kind==='mcp'&&g.groupId!=='mcp:*'){
          if(!mcps.has(g.groupId)&&(mainCat.hasMainMcpCatalog||mainCat.directMcpServers?.[g.server||g.groupId.slice(4)]))continue
          mcps.set(g.groupId,{...mcps.get(g.groupId),...g})
        }
        const refreshPool=async()=>{
          const r=await postJson('/mcp/sync',{})
          if (!r.ok||!r.data?.synced?.ok)return store.toast(r.error||r.data?.synced?.error||tr('MCP 同步失败','MCP sync failed.'),'error')
          await refreshSpaceData();store.toast(tr('共享池已刷新','Shared pool refreshed.'))
        }

        var curRecNow = (st.spaceInfo && st.spaceInfo.record) || null
        var isIsolatedSpace = Boolean(curRecNow && curRecNow.isolationMode === 'isolated')
        var spaceRecordId = (st.spaceInfo && (st.spaceInfo.spaceId || (st.spaceInfo.record && st.spaceInfo.record.id))) || (curRecNow && curRecNow.id) || ''
        function spacePolicyRequest(route, body) {
          return panelRequest(route, body).then(function (res) {
            if (body && res && res.ok) {
              if (res.needsReload) store.set({ needsReload: true })
              void refreshSpaceInfo()
              void refreshSpaceData()
            }
            return res
          })
        }
        // 已保存的共享意向、编辑中的勾选和已建立的目录联接是三种不同状态。
        const sharing = st.spaceInfo?.sharing
        const linked = new Set(sharing?.linked || [])
        const blocked = new Map((sharing?.blocked || []).map(it => [it.id, it.reason]))
        function linkStatus(id) {
          if (linked.has(id)) return roleText('已联接', 'Linked')
          switch (blocked.get(id)) {
            case 'private': return roleText('保留本地目录', 'Local folder kept')
            case 'other-link': return roleText('非本空间受管联接', 'Unmanaged link')
            case 'missing': return roleText('未联接', 'Not linked')
            case 'unsupported': return roleText('不适用', 'Not applicable')
            case 'failed': return roleText('联接失败', 'Link failed')
            default: return blocked.has(id) ? roleText('未联接', 'Not linked') : ''
          }
        }

        return h('div', { className: 'dshws-root wsa-root',ref:rootEl },
          h('div', { className: 'dshws-settings-grid' },
            h('div', { className:'dshws-settings-nav' },
              h('div', { style: { fontWeight: 700, fontSize: 15, padding: '4px 10px 6px', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
                h('span', null, (st.spaceInfo && st.spaceInfo.spaceName) || t('spaceSettings')),
                renderIsolationBadge(isIsolatedSpace ? 'isolated' : 'normal', true), languageButton(st.lang)
              ),
              sections.map(function (s) {
                return h('button', {
                  key: s.id,
                  type: 'button',
                  className: 'dshws-nav-item',
                  'data-active': sec === s.id ? 'true' : 'false',
                  'aria-current':sec===s.id?'page':undefined,'data-section':s.id,
                  onClick: function () { setSec(s.id); if(rootEl.current)rootEl.current.scrollTop=0; if(['tools','mcp'].includes(s.id))void refreshSpaceData() },
                }, s.label)
              })
            ),

            h('div', {style:{minWidth:0}},
              st.needsReload&&reloadNotice(true),
              sec === 'context' && h(ContextEditorPanel, { initialSessionId: st.activeSessionId }),
              sec === 'policy' && h(InstancePolicyPanel, { request: spacePolicyRequest, spaceId: spaceRecordId || 'current-space' }),
              sec === 'resources' && h('div', { className: 'dshws-next dshws-next-stack' },
                !spaceRecordId
                  ? h('div', { role: 'status' }, tr('正在读取空间标识…', 'Loading workspace identifier…'))
                  : h(React.Fragment, null,
                      h(ResourceCenterPanel, {
                        request: panelRequest,
                        spaceId: spaceRecordId,
                        spaces: st.spaces || [],
                        onChanged: function () { void refreshSpaceData() },
                      }),
                      typeof ConfigSyncPanel === 'function' && h(ConfigSyncPanel, {
                        request: panelRequest,
                        spaceId: spaceRecordId,
                        spaces: (st.spaces && st.spaces.length) ? st.spaces : [{ id: spaceRecordId, name: (st.spaceInfo && st.spaceInfo.spaceName) || spaceRecordId }],
                      })
                    )
              ),
              sec === 'capabilities' && h(HallPanel,{page:'capabilities',onChanged:r=>{
                if(r.needsReload) store.set({needsReload:true})
                void refreshSpaceInfo()
                void requestJson('/tools/tristate').then(tr=>{if(tr.ok)setTri(tr.data)})
              }}),
              sec === 'studio' && h(StudioContent,{local:true}),
              sec === 'roles' && rolePickerEnabled(st.spaceInfo) && h(RoleLibrary, { local: true }),
              sec === 'roles' && !rolePickerEnabled(st.spaceInfo) && h('p',null,roleText('已停用角色，请重载空间。','Roles disabled. Reload the workspace.')),

              ['plugins','skills','mcp','local','models','tools','data','dirs','environment'].includes(sec)&&h('div',{className:'wsa-pagehead'},
                h('h2',null,sections.find(s=>s.id===sec)?.label),
                h('button',{type:'button',className:'dshws-btn',disabled:saving,onClick:()=>{void refreshSpaceData();void loadSpaceProviders()}},tr('刷新清单','Refresh catalog'))),
              sec==='plugins'&&h('div',{className:'wsa-page'},
                h('section',{className:'wsa-block','data-main-kind':'plugin'},header(tr('从主界面选择插件','Choose plugins from the main app'),tr('每行一个插件。保存后重载本空间，插件配置与数据单独管理。','Select plugins, then reload this workspace. Settings and data are managed separately.'),save({plugins:selPlugins})),
                  h(PluginCardSelector,{title:tr('主界面插件白名单','Main app plugin allowlist'),plugins:allPluginItems,selected:selPlugins,onChange:setSelPlugins})),
                privatePanel('plugin')),
              sec==='mcp'&&h('div',{className:'wsa-page'},
                h('section',{className:'wsa-block','data-main-kind':'mcp'},header(tr('从主界面选择 MCP 服务器','Choose MCP servers from the main app'),
                  isIsolatedSpace?tr('隔离模式不连接主界面共享 MCP 池。勾选会配置独立连接，已有开关以本空间连接器为准。','Isolated mode does not use the shared pool. Selections configure direct connections. Existing connector switches are preserved.'):tr('勾选即保存工具组权限。共享服务不必重复启动，本空间直连优先。','Selections save immediately. Direct connections take precedence over shared services.'),
                  !isIsolatedSpace&&h('button',{type:'button',className:'dshws-btn',onClick:refreshPool},tr('刷新并同步共享 MCP 池','Refresh and sync shared MCP pool'))),
                  !isIsolatedSpace&&tri?.proxyCatalogReady===false&&h('p',{className:'wsa-warn'},tr('共享 MCP 代理暂未连通。以下为配置清单，不代表服务已就绪。','The shared MCP proxy is offline. The list shows configured servers, not live availability.')),
                  h(GroupList,{rows:[...mcps.values()],renderRow:groupRow})),privatePanel('mcp'),leftoverGrants('mcp'),
                !isIsolatedSpace&&h(ServiceFacts,{services:st.spaceInfo?.mcpProxy?.services})),
              sec==='tools'&&h('div',{className:'wsa-page'},
                h('section',{className:'wsa-block'},header(tr('内置工具组','Built-in groups'),tr('此处控制继承的工具，勾选即保存。检查具体对话请前往「对话能力与设置对照」。','Controls inherited tools. Changes save immediately. See Session capabilities for actual access.')),
                  h(GroupList,{rows:groups.filter(g=>g.kind==='builtin'),renderRow:groupRow})),
                h('section',{className:'wsa-block'},header(tr('本空间插件工具组','Workspace plugin groups'),tr('开关不负责安装或卸载插件。单对话禁用仍然有效。','These switches do not install or remove plugins. Session restrictions still apply.')),
                  h('label',{className:'wsa-row'},h('input',{type:'checkbox',disabled:saving||!rec||allowed.includes('*'),checked:allowed.includes('*')||allowed.includes('plugin:*'),onChange:e=>toggleL2Group('plugin:*',!e.target.checked)}),
                    tr('默认放行已加载插件和未归类扩展工具（不含 MCP）','Allow loaded plugins and unclassified extensions by default (excludes MCP)')),
                  h(GroupList,{rows:groups.filter(g=>g.kind==='plugin'),renderRow:groupRow}))),
              sec==='local'&&h('div',{className:'wsa-page'},
                h('section',{className:'wsa-block','data-main-kind':'local_tool'},header(tr('从主界面选择轻量工具','Choose tools from the main app'),tr('勾选主界面工具库中的 JavaScript 模块。保存不会改变主端启用状态。','Enable JavaScript modules from the main library without changing the main app.'),save({allowedLocalTools:selLocalTools},tr('保存轻量工具白名单','Save tool allowlist'))),
                  h(AssetChoices,{title:tr('主界面轻量工具','Main app tools'),items:choices(mainCat.localTools||[],selLocalTools,tr('主界面工具库中的 JavaScript 模块。','JavaScript module from the main library.')),selected:selLocalTools,onChange:setSelLocalTools,empty:tr('主界面尚无轻量工具。可在下方添加空间专属工具。','No tools in the main library. Add a workspace-only tool below.')})),
                privatePanel('local_tool'),leftoverGrants('local_tool')),
              sec==='skills'&&h('div',{className:'wsa-page'},
                h('section',{className:'wsa-block','data-main-kind':'skill'},header(tr('从主界面选择技能','Choose skills from the main app'),tr('留空不引入可选技能。空间指南和本地技能单独管理。','An empty list imports no optional skills. Local skills and the workspace guide are separate.'),save({allowedSkills:selSkills})),
                  h(AssetChoices,{title:tr('主界面技能','Main app skills'),items:allSkillItems,selected:selectedSkills,onChange:items=>setSelSkills(items.concat(selSkills.filter(n=>n==='deny:computer-use'))),empty:tr('未检测到可选技能。','No optional skills found.')}),
                  h('label',{className:'wsa-row'},h('input',{type:'checkbox',checked:!selSkills.includes('deny:computer-use'),onChange:e=>setSelSkills(selectedSkills.concat(e.target.checked?[]:['deny:computer-use']))}),
                    tr('跟随官方开关提供电脑操作说明 computer-use（不授予应用访问权限）','Follow the official setting for computer-use instructions. Does not grant app access.'))),
                privatePanel('skill'),
                h('details',{className:'wsa-block'},h('summary',null,tr('空间指南与补充说明','Workspace guide and additional instructions')),
                h('div', { style: { padding: 12, borderRadius: 10, border: '1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.12))', background: 'var(--dsw-alias-bg-base,#111318)', display: 'flex', flexDirection: 'column', gap: 8 } },
                  h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                    h('div', null,
                      h('strong', { style: { fontSize: 13.5 } }, roleText('永久必载技能：dsh-workspace-guide', 'Required skill: dsh-workspace-guide')),
                      h('span', { className: 'dshws-badge dshws-tag-main', style: { marginLeft: 8 } }, roleText('永久放行 · 不可屏蔽', 'Always allowed · Cannot be disabled'))
                    ),
                    h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm',
                      onClick: function () { setShowGuideFull(!showGuideFull) },
                    }, showGuideFull ? roleText('收起技能全文', 'Hide full skill') : roleText('查看技能全文', 'Show full skill'))
                  ),
                  h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                    roleText('向本空间对话说明隔离边界、空间管理工具及专属扩展用法。你可以在下方追加本空间专属补充说明：', 'This skill explains isolation, management tools and workspace-only extensions. Add workspace-specific instructions below:')),
                  showGuideFull && h('pre', { className: 'dshws-ctx-pre', style: { maxHeight: 260, overflow: 'auto' } }, guideSkill.markdown || roleText('加载中...', 'Loading…')),
                  h('textarea', {
                    className: 'dshws-textarea',
                    style: { minHeight: 72 },
                    placeholder: roleText('可选：给 dsh-workspace-guide 追加本空间自定义补充段（例如本空间特有的工作约束或常用目录说明）...', 'Optional: Add workspace rules, frequently used folders or other notes to dsh-workspace-guide…'),
                    value: guideExtraDraft,
                    onChange: function (e) { setGuideExtraDraft(e.target.value) },
                  }),
                  h('div', { style: { textAlign: 'right' } },
                    h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-primary dshws-btn-sm',
                      onClick: function () {
                        void postJson('/guide-skill', { extra: guideExtraDraft }).then(function (r) {
                          if (!r.ok) { store.toast(r.error, 'error'); return }
                          setGuideSkill({ markdown: r.data.markdown || '', extra: r.data.extra || '' })
                          store.toast(roleText('已更新必载技能补充段并热刷新', 'Additional instructions saved and applied.'))
                        })
                      },
                    }, roleText('保存必载技能补充段', 'Save additional instructions'))
                  )
                ),
                )),
              sec==='models'&&h('div',{className:'wsa-page'},
                h('section',{className:'wsa-block','data-main-kind':'model'},header(tr('从主界面选择模型','Choose models from the main app'),tr('勾选可用模型并指定默认项。下方专属提供商的模型也受同一白名单约束。','Select models and a default. The same allowlist applies to workspace-only providers below.'),save({models:modelsCfg})),
                  h(ModelWhitelistEditor,{models:mainModels,privateIds:privateProviderIds,assetRows:true,selected:modelsCfg.allowed,defaultModel:modelsCfg.defaultModel,allowSubagentOther:modelsCfg.allowSubagentOtherModels,subagentSelected:modelsCfg.subagentAllowedModels,onChange:setModelsCfg})),
                h('section',{className:'wsa-block','data-private-kind':'model'},
                  header(tr('本空间专属模型提供商','Workspace-only providers'),tr('可在这里添加并拉取模型，也可从本空间「设置 → 模型」添加。密钥只保存在本空间。','Add a provider here and fetch models, or use Settings → Models in this workspace. Keys stay in this workspace.'),
                    !provForm && h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                      onClick: function () {
                        setDiscoverState({ loading: false, open: false, candidates: [], selectedIds: [], query: '', error: '' })
                        setProvForm({
                          isNew: true,
                          id: '',
                          displayName: '',
                          api: 'openai-completions',
                          baseURL: '',
                          apiKey: '',
                          showKey: false,
                          modelsText: '',
                          modelMetaById: {},
                        })
                      },
                    }, roleText('＋ 添加空间专属模型提供商', '＋ Add workspace provider'))
                  ),
                  provForm && (function () {
                    function parseProvModels(text, metaMap) {
                      return String(text || '').split(/\r?\n/).map(function (ln) {
                        var s = ln.trim()
                        if (!s) return null
                        var parts = s.split('|')
                        var mid = (parts[0] || '').trim()
                        if (!mid) return null
                        var mname = (parts[1] || '').trim()
                        var meta = (metaMap && metaMap[mid]) || {}
                        return Object.assign({}, meta, { id: mid, name: mname || meta.name || mid })
                      }).filter(Boolean)
                    }
                    function triggerDiscover() {
                      var cleanUrl = String(provForm.baseURL || '').trim()
                      var cleanId = String(provForm.id || '').trim()
                      if (!cleanUrl && !cleanId) {
                        store.toast(roleText('请先填写 API Base URL 再拉取模型', 'Enter the API base URL before fetching models.'), 'error')
                        return
                      }
                      setDiscoverState({ loading: true, open: true, candidates: [], selectedIds: [], query: '', error: '' })
                      void postJson('/space-providers/discover', {
                        provider: cleanId,
                        api: provForm.api || 'openai-completions',
                        baseURL: cleanUrl,
                        apiKey: provForm.apiKey || '',
                      }).then(function (r) {
                        if (!r.ok || !r.data || !r.data.ok) {
                          setDiscoverState({
                            loading: false,
                            open: true,
                            candidates: [],
                            selectedIds: [],
                            query: '',
                            error: (r.data && r.data.error) || r.error || '',
                            failed: true,
                          })
                          return
                        }
                        var list = Array.isArray(r.data.models) ? r.data.models : []
                        var existingIds = {}
                        parseProvModels(provForm.modelsText, provForm.modelMetaById).forEach(function (m) { existingIds[m.id] = true })
                        var preSel = list.filter(function (m) { return existingIds[m.id] }).map(function (m) { return m.id })
                        setDiscoverState({
                          loading: false,
                          open: true,
                          candidates: list,
                          selectedIds: preSel,
                          query: '',
                          error: '',
                          empty: list.length === 0,
                        })
                      })
                    }
                    function applyDiscoveredSelection() {
                      var selSet = {}
                      ;(discoverState.selectedIds || []).forEach(function (id) { selSet[id] = true })
                      var currentList = parseProvModels(provForm.modelsText, provForm.modelMetaById)
                      var nextMeta = Object.assign({}, provForm.modelMetaById || {})
                      var existingById = {}
                      currentList.forEach(function (m) { existingById[m.id] = m })
                      var merged = currentList.slice()
                      ;(discoverState.candidates || []).forEach(function (c) {
                        if (!c || !c.id || !selSet[c.id]) return
                        nextMeta[c.id] = {
                          id: c.id,
                          name: c.name || c.id,
                          ...(c.contextWindow ? { contextWindow: c.contextWindow } : {}),
                          ...(c.maxTokens ? { maxTokens: c.maxTokens } : {}),
                          ...(Array.isArray(c.inputModalities) && c.inputModalities.length > 0 ? { input: c.inputModalities } : {}),
                        }
                        if (!existingById[c.id]) {
                          existingById[c.id] = nextMeta[c.id]
                          merged.push(nextMeta[c.id])
                        }
                      })
                      var nextText = merged.map(function (m) {
                        return m.name && m.name !== m.id ? (m.id + ' | ' + m.name) : m.id
                      }).join('\n')
                      setProvForm(function (p) { return p ? Object.assign({}, p, { modelsText: nextText, modelMetaById: nextMeta }) : p })
                      setDiscoverState(function (d) { return Object.assign({}, d, { open: false }) })
                      store.toast(roleText('已填入 ', 'Added ') + (discoverState.selectedIds || []).length + roleText(' 个拉取到的模型', (discoverState.selectedIds || []).length === 1 ? ' fetched model.' : ' fetched models.'))
                    }

                    var filteredCandidates = (discoverState.candidates || []).filter(function (c) {
                      var q = String(discoverState.query || '').trim().toLowerCase()
                      if (!q) return true
                      return String(c.id || '').toLowerCase().indexOf(q) >= 0 || String(c.name || '').toLowerCase().indexOf(q) >= 0
                    })

                    return h('div', { style: { padding: 14, borderRadius: 10, background: 'var(--dsw-alias-bg-base,#101217)', border: '1px solid rgba(59,130,246,0.45)', display: 'flex', flexDirection: 'column', gap: 10 } },
                      h('strong', { style: { fontSize: 13 } }, provForm.isNew ? roleText('新增空间专属模型提供商', 'Add workspace model provider') : (roleText('编辑空间专属提供商：', 'Edit workspace provider: ') + provForm.id)),
                      h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: 10 } },
                        h('div', null,
                          h('label', { style: { display: 'block', fontSize: 12, marginBottom: 4 } }, roleText('Provider ID（英文标识，如 siliconflow / my-relay）*', 'Provider ID (use Latin letters, e.g. siliconflow or my-relay) *')),
                          h('input', {
                            className: 'dshws-input',
                            disabled: !provForm.isNew,
                            placeholder: roleText('如 my-relay', 'e.g. my-relay'),
                            value: provForm.id,
                            onChange: function (e) { var v = e.target.value; setProvForm(function (p) { return p ? Object.assign({}, p, { id: v }) : p }) },
                          })
                        ),
                        h('div', null,
                          h('label', { style: { display: 'block', fontSize: 12, marginBottom: 4 } }, roleText('显示名称', 'Display name')),
                          h('input', {
                            className: 'dshws-input',
                            placeholder: roleText('如 硅基流动 / 我的中转站', 'e.g. SiliconFlow or My Relay'),
                            value: provForm.displayName,
                            onChange: function (e) { var v = e.target.value; setProvForm(function (p) { return p ? Object.assign({}, p, { displayName: v }) : p }) },
                          })
                        )
                      ),
                      h('div', { style: { display: 'grid', gridTemplateColumns: '220px 1fr', gap: 10 } },
                        h('div', null,
                          h('label', { style: { display: 'block', fontSize: 12, marginBottom: 4 } }, roleText('API 协议', 'API protocol')),
                          h('select', {
                            className: 'dshws-select',
                            value: provForm.api,
                            onChange: function (e) { var v = e.target.value; setProvForm(function (p) { return p ? Object.assign({}, p, { api: v }) : p }) },
                          },
                            h('option', { value: 'openai-completions' }, 'OpenAI Chat (Completions)'),
                            h('option', { value: 'openai-responses' }, 'OpenAI Responses'),
                            h('option', { value: 'anthropic-messages' }, 'Anthropic Messages'),
                            h('option', { value: 'google-generative-ai' }, 'Google Gemini')
                          )
                        ),
                        h('div', null,
                          h('label', { style: { display: 'block', fontSize: 12, marginBottom: 4 } }, 'API Base URL *'),
                          h('input', {
                            className: 'dshws-input',
                            placeholder: 'https://api.example.com/v1',
                            value: provForm.baseURL,
                            onChange: function (e) { var v = e.target.value; setProvForm(function (p) { return p ? Object.assign({}, p, { baseURL: v }) : p }) },
                          })
                        )
                      ),
                      h('div', null,
                        h('label', { style: { display: 'block', fontSize: 12, marginBottom: 4 } }, provForm.isNew ? roleText('API Key（仅写入本空间私有凭据，留空表示无密钥本地接口）', 'API key (private to this workspace; leave blank for a local endpoint without a key)') : roleText('更新 API Key（留空保持已保存密钥不变，拉取模型时自动复用已存密钥）', 'Update API key (leave blank to keep the saved key and reuse it when fetching models)')),
                        h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
                          h('input', {
                            type: provForm.showKey ? 'text' : 'password',
                            className: 'dshws-input',
                            style: { flex: 1 },
                            placeholder: 'sk-...',
                            value: provForm.apiKey,
                            onChange: function (e) { var v = e.target.value; setProvForm(function (p) { return p ? Object.assign({}, p, { apiKey: v }) : p }) },
                          }),
                          h('button', {
                            type: 'button',
                            className: 'dshws-btn dshws-btn-sm',
                            onClick: function () { setProvForm(function (p) { return p ? Object.assign({}, p, { showKey: !p.showKey }) : p }) },
                          }, provForm.showKey ? roleText('隐藏', 'Hide') : roleText('显示', 'Show'))
                        )
                      ),
                      h('div', null,
                        h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4, flexWrap: 'wrap', gap: 6 } },
                          h('label', { style: { fontSize: 12 } }, roleText('模型列表（可点右侧「拉取模型」勾选，或每行手填 "模型ID | 显示名称"）*', 'Models (click Fetch models or enter “model ID | display name” on each line) *')),
                          h('button', {
                            type: 'button',
                            className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                            disabled: discoverState.loading,
                            onClick: triggerDiscover,
                          }, discoverState.loading ? roleText('正在拉取模型...', 'Fetching models…') : roleText('↻ 拉取模型', '↻ Fetch models'))
                        ),
                        discoverState.open && h('div', {
                          style: {
                            marginBottom: 8,
                            padding: 10,
                            borderRadius: 8,
                            border: '1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.22))',
                            background: 'var(--dsw-alias-bg-layer-1,rgba(255,255,255,0.03))',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 8,
                          },
                        },
                          h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                            h('strong', { style: { fontSize: 12.5 } },
                              discoverState.loading
                                ? roleText('正在从接口拉取可用模型...', 'Fetching available models from the provider…')
                                : (roleText('拉取到 ', 'Models found: ') + (discoverState.candidates || []).length + roleText(' 个候选模型（已选 ', ' (selected: ') + (discoverState.selectedIds || []).length + roleText('）', ')'))),
                            h('button', {
                              type: 'button',
                              className: 'dshws-btn dshws-btn-sm',
                              onClick: function () { setDiscoverState(function (d) { return Object.assign({}, d, { open: false }) }) },
                            }, roleText('收起', 'Collapse'))
                          ),
                          (discoverState.failed || discoverState.empty) && h('div', { style: { fontSize: 12, color: '#ef4444' } },
                            discoverState.empty ? roleText('远端未返回任何可用模型，请在下方手动填写。', 'The provider returned no available models. Enter them manually below.') : (discoverState.error || roleText('拉取模型失败', 'Could not fetch models.'))),
                          !discoverState.loading && (discoverState.candidates || []).length > 0 && h(React.Fragment, null,
                            h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
                              h('input', {
                                className: 'dshws-input',
                                style: { flex: 1, minWidth: 160, height: 28, fontSize: 12 },
                                placeholder: roleText('搜索拉取到的模型 ID 或名称...', 'Search fetched models by ID or name…'),
                                value: discoverState.query,
                                onChange: function (e) { var q = e.target.value; setDiscoverState(function (d) { return Object.assign({}, d, { query: q }) }) },
                              }),
                              h('button', {
                                type: 'button',
                                className: 'dshws-btn dshws-btn-sm',
                                onClick: function () {
                                  var nextSet = {}
                                  ;(discoverState.selectedIds || []).forEach(function (id) { nextSet[id] = true })
                                  filteredCandidates.forEach(function (c) { nextSet[c.id] = true })
                                  setDiscoverState(function (d) { return Object.assign({}, d, { selectedIds: Object.keys(nextSet) }) })
                                },
                              }, roleText('全选当前 (', 'Select all shown (') + filteredCandidates.length + ')'),
                              h('button', {
                                type: 'button',
                                className: 'dshws-btn dshws-btn-sm',
                                onClick: function () { setDiscoverState(function (d) { return Object.assign({}, d, { selectedIds: [] }) }) },
                              }, roleText('清空已选', 'Clear selection'))
                            ),
                            h('div', { style: { maxHeight: 220, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 3, padding: '2px 0' } },
                              filteredCandidates.length === 0
                                ? h('div', { style: { fontSize: 12, opacity: 0.65, padding: 8, textAlign: 'center' } }, roleText('无匹配的模型', 'No matching models.'))
                                : filteredCandidates.map(function (c) {
                                    var checked = (discoverState.selectedIds || []).indexOf(c.id) >= 0
                                    return h('label', {
                                      key: c.id,
                                      style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '5px 8px', borderRadius: 6, cursor: 'pointer', fontSize: 12.5, background: checked ? 'rgba(59,130,246,0.12)' : 'transparent' },
                                    },
                                      h('span', { style: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 } },
                                        h('input', {
                                          type: 'checkbox',
                                          checked: checked,
                                          onChange: function () {
                                            setDiscoverState(function (d) {
                                              var cur = d.selectedIds || []
                                              var next = cur.indexOf(c.id) >= 0 ? cur.filter(function (x) { return x !== c.id }) : cur.concat([c.id])
                                              return Object.assign({}, d, { selectedIds: next })
                                            })
                                          },
                                        }),
                                        h('span', { style: { fontFamily: 'ui-monospace,Consolas,monospace', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, c.id),
                                        c.name && c.name !== c.id && h('span', { style: { fontSize: 11.5, opacity: 0.65 } }, c.name)
                                      ),
                                      h('span', { style: { display: 'flex', gap: 4, flexShrink: 0 } },
                                        c.contextWindow && h('span', { className: 'dshws-badge', style: { fontSize: 10.5 } }, Math.round(c.contextWindow / 1000) + 'K ctx'),
                                        c.maxTokens && h('span', { className: 'dshws-badge', style: { fontSize: 10.5 } }, Math.round(c.maxTokens / 1000) + 'K out')
                                      )
                                    )
                                  })
                            ),
                            h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 6 } },
                              h('button', {
                                type: 'button',
                                className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                                disabled: !(discoverState.selectedIds && discoverState.selectedIds.length > 0),
                                onClick: applyDiscoveredSelection,
                              }, roleText('确认填入已选模型 (', 'Add selected models (') + (discoverState.selectedIds || []).length + ')')
                            )
                          )
                        ),
                        h('textarea', {
                          className: 'dshws-textarea',
                          style: { minHeight: 84 },
                          placeholder: 'gpt-4o-mini | GPT-4o Mini\ndeepseek-chat | DeepSeek Chat',
                          value: provForm.modelsText,
                          onChange: function (e) { var v = e.target.value; setProvForm(function (p) { return p ? Object.assign({}, p, { modelsText: v }) : p }) },
                        })
                      ),
                      h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8 } },
                        h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', disabled: provBusy, onClick: function () { setProvForm(null); setDiscoverState({ loading: false, open: false, candidates: [], selectedIds: [], query: '', error: '' }) } }, roleText('取消', 'Cancel')),
                        h('button', {
                          type: 'button',
                          className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                          disabled: provBusy,
                          onClick: function () {
                            var cleanId = String(provForm.id || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-')
                            var cleanUrl = String(provForm.baseURL || '').trim()
                            var modelsArr = parseProvModels(provForm.modelsText, provForm.modelMetaById)
                            if (!cleanId) { store.toast(roleText('请填写 Provider ID', 'Enter a provider ID.'), 'error'); return }
                            if (!cleanUrl) { store.toast(roleText('请填写 API Base URL', 'Enter the API base URL.'), 'error'); return }
                            if (modelsArr.length === 0) { store.toast(roleText('请至少填写或拉取一个模型', 'Enter or fetch at least one model.'), 'error'); return }
                            setProvBusy(true)
                            void postJson('/space-providers/save', {
                              provider: {
                                id: cleanId,
                                displayName: (provForm.displayName || cleanId).trim(),
                                api: provForm.api,
                                baseURL: cleanUrl,
                                models: modelsArr,
                              },
                              apiKey: provForm.apiKey,
                              autoWhitelist: true,
                            }).then(function (r) {
                              setProvBusy(false)
                              if (!r.ok) { store.toast(r.error || roleText('保存失败', 'Save failed.'), 'error'); return }
                              setProvForm(null)
                              setDiscoverState({ loading: false, open: false, candidates: [], selectedIds: [], query: '', error: '' })
                              store.set({ needsReload: true })
                              store.toast(roleText('已保存空间专属模型提供商「', 'Saved workspace provider “') + cleanId + roleText('」并自动加入白名单，点击顶部「立即重载」生效', '” and added it to the allowlist. Click Reload Now at the top to apply.'))
                              void loadSpaceProviders()
                              void refreshSpaceInfo()
                            })
                          },
                        }, provBusy ? roleText('保存中...', 'Saving…') : roleText('保存提供商', 'Save provider'))
                      )
                    )
                  })(),
                  spaceProviders.length === 0 && !provForm
                    ? h('p', null, roleText('尚未添加专属提供商。', 'No workspace-only providers yet.'))
                    : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                        spaceProviders.map(function (spv) {
                          return h('div', {
                            key: spv.id,
                            style: {
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              gap: 10,
                              flexWrap: 'wrap',
                              padding: '10px 12px',
                              borderRadius: 8,
                              background: 'var(--dsw-alias-bg-base,#101217)',
                              border: '1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.16))',
                            },
                          },
                            h('div', { style: { minWidth: 0, flex: 1 } },
                              h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
                                h('strong', { style: { fontSize: 13 } }, spv.displayName || spv.id),
                                h('span', { className: 'dshws-badge' }, spv.id),
                                h('span', { className: 'dshws-badge dshws-tag-official' }, spv.api),
                                h('span', { className: 'dshws-badge ' + (spv.hasApiKey ? 'dshws-tag-main' : '') }, spv.hasApiKey ? roleText('密钥已配（空间私有）', 'Key saved (workspace only)') : roleText('无密钥', 'No key')),
                                h('span', { className: 'dshws-badge' }, ((spv.models && spv.models.length) || 0) + roleText(' 个模型', spv.models && spv.models.length === 1 ? ' model' : ' models'))
                              ),
                              h('div', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)', marginTop: 4, wordBreak: 'break-all' } },
                                spv.baseURL + (spv.models && spv.models.length > 0 ? (' · ' + spv.models.map(function (m) { return m.id }).join(', ')) : ''))
                            ),
                            h('div', { style: { display: 'flex', gap: 6 } },
                              h('button', {
                                type: 'button',
                                className: 'dshws-btn dshws-btn-sm',
                                onClick: function () {
                                  var metaMap = {}
                                  ;(spv.models || []).forEach(function (m) { if (m && m.id) metaMap[m.id] = m })
                                  setDiscoverState({ loading: false, open: false, candidates: [], selectedIds: [], query: '', error: '' })
                                  setProvForm({
                                    isNew: false,
                                    id: spv.id,
                                    displayName: spv.displayName || spv.id,
                                    api: spv.api || 'openai-completions',
                                    baseURL: spv.baseURL || '',
                                    apiKey: '',
                                    showKey: false,
                                    modelsText: (spv.models || []).map(function (m) { return m.name && m.name !== m.id ? (m.id + ' | ' + m.name) : m.id }).join('\n'),
                                    modelMetaById: metaMap,
                                  })
                                },
                              }, roleText('编辑', 'Edit')),
                              h('button', {
                                type: 'button',
                                className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
                                onClick: function () {
                                  void postJson('/space-providers/delete', { providerId: spv.id }).then(function (r) {
                                    if (!r.ok) { store.toast(r.error || roleText('删除失败', 'Delete failed.'), 'error'); return }
                                    store.set({ needsReload: true })
                                    store.toast(roleText('已删除空间专属提供商「', 'Deleted workspace provider “') + spv.id + roleText('」及空间私有密钥', '” and its private API key.'))
                                    void loadSpaceProviders()
                                    void refreshSpaceInfo()
                                  })
                                },
                              }, roleText('删除', 'Delete'))
                            )
                          )
                        })
                      ),
                  spaceProviders.some(p=>p.models?.length)&&h(React.Fragment,null,
                    h(ModelWhitelistEditor,{models:spaceProviders.flatMap(p=>(p.models||[]).map(m=>({...m,key:p.id+'/'+m.id,provider:p.id,providerName:p.displayName||p.id}))),assetRows:true,privateOnly:true,selected:modelsCfg.allowed,defaultModel:modelsCfg.defaultModel,allowSubagentOther:modelsCfg.allowSubagentOtherModels,subagentSelected:modelsCfg.subagentAllowedModels,onChange:setModelsCfg}),
                    h('div',{className:'wsa-row'},save({models:modelsCfg},tr('保存模型选择','Save model choices')))))),
              sec==='data'&&h('div',{className:'wsa-page'},h('section',{className:'wsa-block'},header(tr('从主界面同步插件配置','Sync settings from the main app'),tr('一次性复制设置或模板，不调整插件白名单。','Copy settings or templates once without changing plugin selection.')),
                h('div', { className: 'dshws-sync-bar' },
                  h('span', null, roleText('按已保存的白名单同步路由模板、提示词面板等配置，不会自动启用插件。', 'Sync route templates, prompts and other settings from the saved allowlist without enabling plugins.')),
                  h('div', { className: 'dshws-sync-bar' },
                    h(PluginConfigSyncButton, { disabled: spIsoBusy, onClick: () => setSpSyncPlugModal(true) }),
                    isIsolatedSpace && h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm',
                      disabled: spIsoBusy,
                      onClick: function () {
                        setSpIsoBusy(true)
                        postJson('/refresh-isolated-assets', {}).then(function (r) {
                          setSpIsoBusy(false)
                          if (!r.ok) return store.toast(r.error || roleText('刷新失败', 'Refresh failed.'), 'error')
                          var cnt = (r.data && r.data.refreshedPlugins && r.data.refreshedPlugins.length) || 0
                          store.set({ needsReload: true })
                          store.toast(roleText('已刷新 ', 'Refreshed local copies of ') + cnt + roleText(' 个物理插件副本、Skills 与轻量工具副本，请重载生效', cnt === 1 ? ' plugin, plus skills and lightweight tools. Reload to apply.' : ' plugins, plus skills and lightweight tools. Reload to apply.'))
                        })
                      },
                    }, roleText('↻ 刷新物理插件副本', '↻ Refresh local plugin copies'))
                  )
                ),
                ),h('section',{className:'wsa-block'},header(tr('本空间数据目录','Workspace data folders'),tr('默认保留独立数据。只有成功联接的目录实时共享。','Data stays local unless a folder is successfully linked.')),
                isIsolatedSpace
                  ? h('div', { style: { marginTop: 6, paddingTop: 14, borderTop: '1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.1))', fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)', lineHeight: 1.6 } },
                      roleText('隔离模式不共享主界面数据目录。如需一次性复制配置或模板，请使用上方的插件配置同步。', 'Isolated mode does not share data folders with the main app. Use plugin settings sync above for a one-time copy of settings or templates.')
                    )
                  : h('div', { className: 'dshws-sharing', style: { marginTop: 6, paddingTop: 14, borderTop: '1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.1))', display: 'flex', flexDirection: 'column', gap: 10, overflowWrap: 'anywhere' } },
                      h('strong', { style: { fontSize: 13.5 } }, roleText('高级：共享主界面 plugin-data 数据目录（按插件勾选）', 'Advanced: Share plugin-data folders with the main app')),
                  h('div', { role: 'status' }, sharing
                    ? roleText('实际已联接：', 'Linked folders: ') + linked.size + roleText('，未联接：', ' · Not linked: ') + blocked.size
                    : roleText('尚未获取实际联接状态。', 'Link status is not yet available.')),
                  h('div', { className: 'dshws-hero-sub' },
                    roleText('勾选不代表已联接。已联接的目录与主界面实时共用数据。已有本地目录会保留，可用上方的插件配置同步一次性导入设置。', 'Selecting a folder does not mean it is linked. Linked folders share live data with the main app. Existing local folders are kept. Use plugin settings sync above for a one-time import.')),
                  blocked.size > 0 && h('div', { className: 'dshws-hero-sub' },
                    [...blocked.keys()].map(id => id + ' (' + linkStatus(id) + ')').join(roleText('、', ', '))),
                  h(AssetChoices, {
                    title: roleText('共享主界面 plugin-data 的插件列表（保存后需重载本空间生效）', 'Plugins that share data with the main app (reload this workspace after saving)'),
                    countEnabledOnly: true,
                    items: (mainCat.plugins || [])
                      .filter(function (p) { return p && p.source !== 'official' && p.id !== PLUGIN_ID && p.id !== 'dsh-workspaces' })
                      .map(function (p) {
                        var isBridged = (mainCat.bridgeManagedPlugins || []).indexOf(p.id) >= 0
                        return {
                          id: p.id,
                          label: p.title ? (p.title + ' (' + p.id + ')') : p.id,
                          desc: isBridged ? roleText('已通过主 Host 从属桥接模式共享真实数据与代理，无需且禁止挂载目录联接', 'The main host already shares live data and proxies through the bridge. Directory junctions are not allowed.') : (p.description || ''),
                          disabled: isBridged,
                          tag: isBridged ? roleText('已桥接共享', 'Shared via bridge') : linkStatus(p.id),
                        }
                      }),
                    selected: selSharedData,
                    onChange: setSelSharedData,
                    emptyText: roleText('暂无可配置的社区/自定义插件', 'No community or custom plugins to configure.'),
                  }),
                  h('div', { style: { textAlign: 'right' } },
                    h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-primary dshws-btn-sm',
                      onClick: function () { savePatch({ sharedPluginData: selSharedData }) },
                    }, roleText('保存共享数据目录设置', 'Save shared folder settings'))
                  )
                )
                )),

              sec === 'dirs' && h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 16 } },
                h('div', null,
                  h('strong', { style: { display: 'block', marginBottom: 6 } }, roleText('绑定目录（全部平等可读写，且已自动同步到左侧工作区列表）', 'Linked folders (all have read/write access and appear in the sidebar)')),
                  h('div', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)', marginBottom: 8 } }, roleText('主目录（cwd + 台账归属）：', 'Primary folder (working directory and ledger): ') + ((st.spaceInfo && st.spaceInfo.primaryDir) || '')),
                  h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 } },
                    h('span', { style: { fontSize: 12.5 } }, roleText('附加目录：', 'Additional folders:')),
                    h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm',
                      onClick: function () {
                        void pickDirectory((st.spaceInfo && st.spaceInfo.primaryDir) || '', roleText('添加附加工作目录', 'Add a working directory')).then(function (p) {
                          if (!p) return
                          var next = editExtraDirs.indexOf(p) >= 0 ? editExtraDirs : editExtraDirs.concat([p])
                          savePatch({ extraDirs: next })
                        })
                      },
                    }, roleText('📁 选择并添加附加目录', '📁 Choose and add a folder'))
                  ),
                  editExtraDirs.length === 0
                    ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, roleText('无附加目录', 'No additional folders.'))
                    : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
                        editExtraDirs.map(function (d, idx) {
                          return h('div', { key: d + idx, className: 'dshws-input-row' },
                            h('input', { className: 'dshws-input', readOnly: true, value: d }),
                            h('button', {
                              type: 'button',
                              className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
                              onClick: function () {
                                var next = editExtraDirs.filter(function (_x, i) { return i !== idx })
                                savePatch({ extraDirs: next })
                              },
                            }, roleText('移除', 'Remove'))
                          )
                        })
                      )
                ),
              ),sec==='environment'&&h('section',{className:'wsa-block'},
                h('div', null,
                  h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 } },
                    h('strong', null, roleText('空间专属环境变量（注入本空间 Shell 子进程）', 'Workspace environment variables (passed to shell subprocesses)')),
                    h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm',
                      onClick: function () { setEnvRows(envRows.concat([{ key: '', value: '' }])) },
                    }, roleText('＋ 新增变量', '＋ Add variable'))
                  ),
                  envRows.length === 0
                    ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, roleText('暂无自定义环境变量', 'No custom environment variables.'))
                    : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
                        envRows.map(function (row, idx) {
                          return h('div', { key: idx, className: 'dshws-input-row' },
                            h('input', {
                              className: 'dshws-input',
                              style: { maxWidth: 200 },
                              placeholder: roleText('变量名 (KEY)', 'Variable name (KEY)'),
                              value: row.key,
                              onChange: function (e) {
                                var next = envRows.slice(); next[idx] = { key: e.target.value, value: row.value }; setEnvRows(next)
                              },
                            }),
                            h('span', { style: { opacity: 0.6 } }, '='),
                            h('input', {
                              className: 'dshws-input',
                              placeholder: roleText('变量值 (VALUE)', 'Variable value (VALUE)'),
                              value: row.value,
                              onChange: function (e) {
                                var next = envRows.slice(); next[idx] = { key: row.key, value: e.target.value }; setEnvRows(next)
                              },
                            }),
                            h('button', {
                              type: 'button',
                              className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
                              onClick: function () { setEnvRows(envRows.filter(function (_x, i) { return i !== idx })) },
                            }, '×')
                          )
                        })
                      ),
                  h('div', { style: { marginTop: 10, textAlign: 'right' } },
                    h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-primary',
                      onClick: function () {
                        var obj = {}
                        envRows.forEach(function (r) { if (r.key && r.key.trim()) obj[r.key.trim()] = r.value })
                        savePatch({ env: obj })
                      },
                    }, t('save'))
                  )
                )
              ),

              sec === 'about' && h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14 } },
                h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 12 } },
                  curRecNow && h(ExperienceEditor,{record:curRecNow,local:true}),
                  h(IsolationModeEditor, {
                    title: roleText('本空间运行模式与隔离同步（切换后重载生效）', 'Workspace runtime mode and isolation sync (reload to apply changes)'),
                    isolationMode: spIsoMode,
                    isolationOptions: spIsoOpts,
                    onChangeMode: setSpIsoMode,
                    onChangeOptions: setSpIsoOpts,
                  }),
                  isIsolatedSpace && curRecNow && curRecNow.isolatedPorts && Object.keys(curRecNow.isolatedPorts).length > 0 &&
                    h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)', display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } },
                      h('span', null, roleText('本空间防冲突独立端口：', 'Dedicated ports to avoid conflicts: ')),
                      Object.keys(curRecNow.isolatedPorts).map(function (k) {
                        return h('span', { key: k, className: 'dshws-badge dshws-badge-isolated' }, k + ' → 127.0.0.1:' + curRecNow.isolatedPorts[k])
                      })
                    ),
                  h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
                    h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                      disabled: spIsoBusy,
                      onClick: function () {
                        setSpIsoBusy(true)
                        var modeChanged = (curRecNow && curRecNow.isolationMode || 'normal') !== spIsoMode
                        var req = modeChanged
                          ? postJson('/switch-isolation-mode', { isolationMode: spIsoMode, isolationOptions: spIsoOpts })
                          : postJson('/space-settings', { patch: { isolationOptions: spIsoOpts } })
                        req.then(function (r) {
                          setSpIsoBusy(false)
                          if (!r.ok) return store.toast(r.error || roleText('保存失败', 'Save failed.'), 'error')
                          store.set({ needsReload: true })
                          store.toast(modeChanged ? (roleText('已平滑切换至', 'Switched to ') + (spIsoMode === 'isolated' ? roleText('隔离模式', 'isolated mode') : roleText('普通模式', 'normal mode')) + roleText('，请重载本空间生效', '. Reload this workspace to apply.')) : roleText('已保存隔离高级选项，请重载生效', 'Advanced isolation settings saved. Reload to apply.'))
                          void refreshSpaceInfo()
                        })
                      },
                    }, spIsoBusy ? roleText('处理中...', 'Working…') : roleText('保存运行模式与高级选项', 'Save runtime mode and advanced settings')),
                    h(PluginConfigSyncButton, { disabled: spIsoBusy, onClick: () => setSpSyncPlugModal(true) }),
                    isIsolatedSpace && h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm',
                      disabled: spIsoBusy,
                      onClick: function () {
                        setSpIsoBusy(true)
                        postJson('/sync-credentials-snapshot', { mode: 'merge' }).then(function (r) {
                          setSpIsoBusy(false)
                          if (!r.ok) return store.toast(r.error || roleText('凭据同步失败', 'Credential sync failed.'), 'error')
                          var d = r.data || {}
                          store.toast(roleText('已增量合并凭据快照：补齐 ', 'Credential snapshot merged. Keys added: ') + (d.addedRefs || 0) + roleText(' 项 Key，保留本空间私有 Key ', '. Workspace keys kept: ') + (d.preservedLocalRefs || 0) + roleText(' 项（已热生效）', '. Changes applied.'))
                          void refreshSpaceInfo()
                        })
                      },
                    }, roleText('🔑 增量同步凭据快照', '🔑 Merge credential snapshot')),
                    isIsolatedSpace && h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm',
                      disabled: spIsoBusy,
                      onClick: function () {
                        if (!window.confirm(roleText('确定用主界面凭据快照全量覆盖本空间私有凭据？（空间 Web 登录态会自动保留）', 'Overwrite all private credentials in this workspace with the main app’s snapshot? You will stay signed in to the workspace web app.'))) return
                        setSpIsoBusy(true)
                        postJson('/sync-credentials-snapshot', { mode: 'overwrite' }).then(function (r) {
                          setSpIsoBusy(false)
                          if (!r.ok) return store.toast(r.error || roleText('凭据同步失败', 'Credential sync failed.'), 'error')
                          var d = r.data || {}
                          store.toast(roleText('已全量覆盖为主界面凭据快照：写入 ', 'Replaced credentials with the main app’s snapshot. Keys written: ') + ((d.addedRefs || 0) + (d.overwrittenRefs || 0)) + roleText(' 项 Key（已热生效）', '. Changes applied.'))
                          void refreshSpaceInfo()
                        })
                      },
                    }, roleText('全量覆盖主凭据快照', 'Overwrite credentials with main app snapshot')),
                    isIsolatedSpace && h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm',
                      disabled: spIsoBusy,
                      onClick: function () {
                        setSpIsoBusy(true)
                        postJson('/refresh-isolated-assets', {}).then(function (r) {
                          setSpIsoBusy(false)
                          if (!r.ok) return store.toast(r.error || roleText('刷新失败', 'Refresh failed.'), 'error')
                          var cnt = (r.data && r.data.refreshedPlugins && r.data.refreshedPlugins.length) || 0
                          store.set({ needsReload: true })
                          store.toast(roleText('已刷新 ', 'Refreshed local copies of ') + cnt + roleText(' 个物理插件副本、Skills 与轻量工具副本，请重载生效', cnt === 1 ? ' plugin, plus skills and lightweight tools. Reload to apply.' : ' plugins, plus skills and lightweight tools. Reload to apply.'))
                        })
                      },
                    }, roleText('↻ 从主界面刷新物理插件副本', '↻ Refresh local plugin copies from main app'))
                  )
                ),
                h('div', { className: 'dshws-panel', style: { fontSize: 12.5, lineHeight: 1.75 } },
                  h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 6 } },
                    h('strong', { style: { fontSize: 13.5 } }, roleText('本空间独立 App 设置（与上方「空间设置」区分）', 'App settings for this workspace (separate from Workspace Settings)')),
                    h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-sm',
                        onClick: function () {
                          var spName = (st.spaceInfo && st.spaceInfo.spaceName) || roleText('工作空间', 'Workspace')
                          void store.prompt({
                            owner: 'space-settings',
                            title: roleText('将本空间「', 'Save “') + spName + roleText('」存为模板', '” as a template'),
                            description: roleText('将完整保存本空间的全部配置（运行模式、隔离高级选项、白名单、上下文、环境变量、独立 App 设置与 Agent 预设）。', 'Save all workspace settings, including runtime mode, advanced isolation settings, allowlists, context, environment variables, app settings and agent presets.'),
                            placeholder: roleText('输入模板名称', 'Enter a template name'),
                            defaultValue: spName + roleText('模板', ' template'),
                            confirmText: roleText('保存模板', 'Save template'),
                          }).then(function (tplName) {
                            if (!tplName || !tplName.trim()) return
                            void postJson('/save-as-template', { name: tplName.trim(), includeAppSettings: true }).then(function (r) {
                              store.toast(r.ok ? (roleText('已将本空间存为模板「', 'Workspace saved as “') + tplName.trim() + roleText('」，新建空间时可直接选用！', '”. You can use this template when creating a workspace.')) : (r.error || roleText('保存失败', 'Save failed.')), r.ok ? 'info' : 'error')
                            })
                          })
                        },
                      }, roleText('💾 将本空间完整存为模板', '💾 Save workspace as template')),
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-sm',
                        onClick: function () { setSpApplyTplModal(true) },
                      }, roleText('📋 套用模板覆盖本空间', '📋 Overwrite workspace settings with a template')),
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                        onClick: function () {
                          store.toast(roleText('正在从主界面同步设置并重载本空间...', 'Syncing settings from the main app and reloading this workspace…'), 'info')
                          void postJson('/sync-app-settings', { autoReload: false }).then(function (r) {
                            if (!r.ok) { store.toast(r.error || roleText('同步失败', 'Sync failed.'), 'error'); return }
                            store.toast(roleText('已同步 ', 'Synced settings: ') + ((r.data && r.data.count) || 0) + (isIsolatedSpace ? roleText(' 项官方 App 通用设置（不含第三方插件配置）与 ', ' (app only, excluding third-party plugins). Preset files: ') : roleText(' 项 App/插件设置与 ', ' (app and plugins). Preset files: ')) + ((r.data && r.data.presetsCopied) || 0) + roleText(' 个预设文件，正在切换至新空间视图...', '. Switching to the updated workspace…'))
                            triggerSpaceSelfReload()
                          })
                        },
                      }, isIsolatedSpace ? roleText('↻ 从主界面同步官方 App 设置', '↻ Sync app settings from main app') : roleText('↻ 从主界面同步最新 App 设置', '↻ Sync latest app settings from main app'))
                    )
                  ),
                  h('div', { style: { color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                    roleText('• 左侧上方「空间设置」：管理本工作空间的隔离规则（白名单、多目录、两层上下文、必载技能、共享数据目录）。', '• Workspace Settings (top left): Manage isolation rules, allowlists, folders, workspace and session context, required skills and shared data folders.')),
                  h('div', { style: { color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                    roleText('• 左侧左下角「官方设置」：管理本空间完全独立的 DSH 应用自身设置（新建默认干净，互不干扰；弹窗顶部可直接一键「从主界面同步设置」或「恢复默认」，也可在主界面设置弹窗顶部一键推送到您勾选的工作空间名单）。', '• App Settings (bottom left): Each workspace starts with independent DSH settings. Use the buttons at the top of the dialog to sync from the main app or restore defaults. In the main app, you can also push settings to selected workspaces.'))
                ),
                h('div', { className: 'dshws-panel', style: { fontSize: 12.5, lineHeight: 1.8, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                  h('div', null, roleText('空间 ID：', 'Workspace ID: ') + ((st.spaceInfo && st.spaceInfo.spaceId) || '') + roleText(' · 运行模式：', ' · Runtime mode: ') + (isIsolatedSpace ? roleText('隔离模式（零共享业务进程）', 'Isolated (no shared service processes)') : roleText('普通模式（混合共享）', 'Normal (some shared services)'))),
                  h(ApplyTemplateModal, {
                    open: spApplyTplModal,
                    spaceId: (st.spaceInfo && st.spaceInfo.spaceId) || '',
                    spaceName: (st.spaceInfo && st.spaceInfo.spaceName) || roleText('工作空间', 'Workspace'),
                    endpoint: '/apply-template',
                    templatesUrl: '/templates',
                    isLive: true,
                    onClose: function () { setSpApplyTplModal(false) },
                    onApplied: function (d) {
                      void refreshSpaceInfo()
                      if (d && d.reloading) triggerSpaceSelfReload()
                    },
                  }),
                  h('div', null, roleText('凭据保护：', 'Credential protection: ') + (st.spaceInfo && st.spaceInfo.services && st.spaceInfo.services.credentialsSummary && st.spaceInfo.services.credentialsSummary.isolatedLocalOnly
                    ? (roleText('极致文件断连（仅读取空间私有 .credentials.local.yaml，局部 Key ', 'Isolated (reads only this workspace’s .credentials.local.yaml; local keys: ') + ((st.spaceInfo.services.credentialsSummary.localRefKeys && st.spaceInfo.services.credentialsSummary.localRefKeys.length) || 0) + roleText(' 项，零监听主凭据）', '; does not monitor main app credentials)'))
                    : (st.spaceInfo && st.spaceInfo.services && st.spaceInfo.services.credentialsMainReadOnly !== false
                      ? (roleText('正常（空间局部可写 > 主界面只读回退，局部 Key ', 'Normal (writable workspace keys take priority over the read-only main app fallback; local keys: ') + ((st.spaceInfo.services.credentialsSummary && st.spaceInfo.services.credentialsSummary.localRefKeys && st.spaceInfo.services.credentialsSummary.localRefKeys.length) || 0) + roleText(' 项）', ')'))
                      : roleText('检测中', 'Checking…')))),
                  h('div', null, roleText('已启用定时任务：', 'Enabled scheduled tasks: ') + ((st.spaceInfo && st.spaceInfo.scheduledTasks && st.spaceInfo.scheduledTasks.length) || 0) + roleText(' 个', '')),
                  h('div', null, roleText('多根沙箱后端：', 'Multi-root sandbox backend: ') + ((st.spaceInfo && st.spaceInfo.services && st.spaceInfo.services.sandboxRunner) || roleText('未知', 'Unknown'))),
                  h('div', null, roleText('工具门控引擎：', 'Tool access engine: ') + ((st.spaceInfo && st.spaceInfo.services && st.spaceInfo.services.toolGateMode) || roleText('未知', 'Unknown'))),
                  h('div', null, roleText('共享 MCP 代理：', 'Shared MCP proxy: ') + (isIsolatedSpace ? roleText('已停用（隔离模式全部 MCP 本空间独立直连）', 'Disabled (isolated mode uses only direct MCP connections)') : (st.spaceInfo && st.spaceInfo.mcpProxy && st.spaceInfo.mcpProxy.connected ? (roleText('已连接（已同步 ', 'Connected (tools synced: ') + ((st.spaceInfo.mcpRegisteredTools && st.spaceInfo.mcpRegisteredTools.length) || 0) + roleText(' 个工具）', ')')) : roleText('未连接/无共享池', 'Offline / no shared pool')))),
                  !isIsolatedSpace && h(ServiceFacts,{services:st.spaceInfo?.mcpProxy?.services})
                )
              )
            )
          ),
          h(PromptModal, { owner: 'space-settings' }),
          spSyncPlugModal && h(PluginConfigSyncModal, {
            spaceId: null,
            spaceName: st.spaceInfo?.spaceName || curRecNow?.name,
            linked,
            onClose: function () { setSpSyncPlugModal(false) },
            onDone: function (result) {
              if (result.needsReload) store.set({ needsReload: true })
            },
          })
        )
      }

      // ── 组件 7.5：空间内置对话模式（Agent 预设）热切按钮（外置 dsh-agent-preset-swap 存在时自动隐藏防重复） ──
      function SpacePresetSwapPill(props) {
        var st = useWsStore()
        var sid = (props && props.sessionId) || ''
        var externalDetected = Boolean(st.spaceInfo && st.spaceInfo.services && st.spaceInfo.services.externalPresetSwapDetected)
        var _open = React.useState(false)
        var open = _open[0], setOpen = _open[1]
        var _data = React.useState(null)
        var data = _data[0], setData = _data[1]
        var _busy = React.useState('')
        var busy = _busy[0], setBusy = _busy[1]
        var _detail = React.useState(null)
        var detail = _detail[0], setDetail = _detail[1]
        var _detailLoading = React.useState('')
        var detailLoading = _detailLoading[0], setDetailLoading = _detailLoading[1]
        var wrapRef = React.useRef(null)
        var popRef = React.useRef(null)
        var _anchor = React.useState(null)
        var anchor = _anchor[0], setAnchor = _anchor[1]

        var loadState = React.useCallback(function () {
          if (externalDetected) return
          var qs = sid ? ('?sessionId=' + encodeURIComponent(sid)) : ''
          void requestJson('/preset-swap/state' + qs).then(function (r) {
            if (r.ok && r.data && r.data.ok) setData(r.data)
          })
        }, [sid, externalDetected])

        React.useEffect(function () { loadState() }, [loadState, st.roleRefresh])

        React.useEffect(function () {
          if (externalDetected || typeof window === 'undefined' || typeof document === 'undefined') return
          function sync() { if (document.visibilityState === 'visible') loadState() }
          window.addEventListener('focus', sync)
          document.addEventListener('visibilitychange', sync)
          return function () {
            window.removeEventListener('focus', sync)
            document.removeEventListener('visibilitychange', sync)
          }
        }, [loadState, externalDetected])

        React.useEffect(function () {
          if (!open) { setAnchor(null); return }
          var el = wrapRef.current
          if (!el || typeof window === 'undefined') return
          var r = el.getBoundingClientRect()
          setAnchor({
            left: Math.max(12, Math.min(r.left, window.innerWidth - 430)),
            bottom: window.innerHeight - r.top + 8,
          })
          loadState()
        }, [open, loadState])

        React.useEffect(function () {
          if (!open || typeof document === 'undefined') return
          function onDown(ev) {
            var target = ev.target
            if (wrapRef.current && wrapRef.current.contains(target)) return
            if (popRef.current && popRef.current.contains(target)) return
            setOpen(false)
          }
          function onKey(ev) { if (ev.key === 'Escape') setOpen(false) }
          document.addEventListener('mousedown', onDown, true)
          document.addEventListener('keydown', onKey)
          return function () {
            document.removeEventListener('mousedown', onDown, true)
            document.removeEventListener('keydown', onKey)
          }
        }, [open])

        // 自动检测：若空间已安装外部 dsh-agent-preset-swap，则让位不重复渲染按钮
        if (externalDetected) return null

        var presets = (data && Array.isArray(data.presets)) ? data.presets : []
        var currentId = data ? (data.current || data.defaultId || '') : ''
        var currentObj = presets.find(function (p) { return p.id === currentId }) || null
        var btnText = currentObj ? (currentObj.name || currentObj.id) : (currentId || roleText('对话模式', 'Chat mode'))

        function sourceLabel(kind) {
          if (kind === 'builtin') return roleText('内置', 'Built-in')
          if (kind === 'custom') return roleText('自定义', 'Custom')
          return roleText('插件', 'Plugin')
        }

        function handleSwitch(p) {
          if (!p || busy || p.broken) return
          if (!sid) {
            store.toast(roleText('请先进入或创建一个对话再切换单对话模式（或点右侧「设为默认」）', 'Open or create a conversation to switch its mode, or choose Set as default on the right.'), 'error')
            return
          }
          if (p.id === currentId) { setOpen(false); return }
          setBusy('sw:' + p.id)
          void postJson('/preset-swap/switch', { sessionId: sid, presetId: p.id }).then(function (r) {
            setBusy('')
            if (r.ok && r.data && r.data.ok) {
              store.toast(roleText('已切换到「', 'Switched to “') + (p.name || p.id) + roleText('」，下一条消息生效', '”. The change takes effect on your next message.'))
              loadState()
            } else {
              store.toast((r.data && r.data.error) || r.error || roleText('切换模式失败', 'Could not switch modes'), 'error')
            }
          })
        }

        function handleSetDefault(ev, p) {
          if (ev && ev.stopPropagation) ev.stopPropagation()
          if (!p || busy || p.broken) return
          setBusy('def:' + p.id)
          void postJson('/preset-swap/set-default', { presetId: p.id }).then(function (r) {
            setBusy('')
            if (r.ok && r.data && r.data.ok) {
              store.toast(roleText('已将空间默认模式设为「', 'Workspace default mode set to “') + (p.name || p.id) + roleText('」', '”'))
              loadState()
            } else {
              store.toast((r.data && r.data.error) || r.error || roleText('设置默认模式失败', 'Could not set the default mode'), 'error')
            }
          })
        }

        function handleInspect(ev, p) {
          if (ev && ev.stopPropagation) ev.stopPropagation()
          if (!p) return
          if (detail && detail.id === p.id) { setDetail(null); return }
          setDetailLoading(p.id)
          void requestJson('/preset-swap/detail?presetId=' + encodeURIComponent(p.id)).then(function (r) {
            setDetailLoading('')
            if (r.ok && r.data && r.data.ok && r.data.preset) {
              setDetail(r.data.preset)
            } else {
              store.toast((r.data && r.data.error) || r.error || roleText('读取预设详情失败', 'Could not load preset details'), 'error')
            }
          })
        }

        var popNode = open && anchor && typeof ReactDOM.createPortal === 'function'
          ? ReactDOM.createPortal(
              h('div', {
                ref: popRef,
                className: 'dshws-panel',
                style: {
                  position: 'fixed',
                  left: anchor.left + 'px',
                  bottom: anchor.bottom + 'px',
                  zIndex: 2147483000,
                  width: 'min(420px, 94vw)',
                  maxHeight: 'min(66vh, 520px)',
                  overflow: 'auto',
                  padding: 10,
                  borderRadius: 12,
                  boxShadow: '0 14px 40px rgba(0,0,0,0.42)',
                },
              },
                h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, padding: '0 4px' } },
                  h('strong', { style: { fontSize: 13 } }, roleText('对话模式（Agent 预设）', 'Chat mode (agent preset)')),
                  h('span', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                    data && data.live === false ? roleText('冷会话 · 下一轮或唤醒可切', 'Inactive chat · switch on the next turn or when resumed') : roleText('支持已聊对话热切', 'Switch modes in an existing chat')
                  )
                ),
                presets.length === 0
                  ? h('div', { style: { fontSize: 12, padding: 10, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, roleText('未读取到可用预设列表', 'No presets available'))
                  : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
                      presets.map(function (p) {
                        var isCur = p.id === currentId
                        var isDef = Boolean(p.isDefault || (data && data.defaultId === p.id))
                        return h('div', {
                          key: p.id,
                          style: {
                            borderRadius: 8,
                            padding: '8px 10px',
                            border: isCur ? '1px solid var(--dsw-alias-state-business-primary,#3b82f6)' : '1px solid var(--dsw-alias-border-l2,rgba(127,127,127,0.22))',
                            background: isCur ? 'rgba(59,130,246,0.10)' : 'transparent',
                            cursor: p.broken ? 'not-allowed' : 'pointer',
                            opacity: p.broken ? 0.6 : 1,
                          },
                          onClick: function () { handleSwitch(p) },
                        },
                          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 } },
                            h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flexWrap: 'wrap' } },
                              h('span', { style: { fontWeight: 600, fontSize: 13 } }, (isCur ? '✓ ' : '') + (p.name || p.id)),
                              h('span', { className: 'dshws-badge', style: { fontSize: 10.5 } }, sourceLabel(p.sourceKind)),
                              isDef ? h('span', { className: 'dshws-badge', style: { fontSize: 10.5, borderColor: '#10b981', color: '#10b981' } }, roleText('空间默认', 'Workspace default')) : null
                            ),
                            h('div', { style: { display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 } },
                              h('button', {
                                type: 'button',
                                className: 'dshws-btn dshws-btn-sm',
                                style: { padding: '2px 7px', fontSize: 11 },
                                onClick: function (ev) { handleInspect(ev, p) },
                              }, detailLoading === p.id ? '…' : ((detail && detail.id === p.id) ? roleText('收起', 'Collapse') : roleText('详情', 'Details'))),
                              !isDef && !p.broken
                                ? h('button', {
                                    type: 'button',
                                    className: 'dshws-btn dshws-btn-sm',
                                    style: { padding: '2px 7px', fontSize: 11 },
                                    disabled: Boolean(busy),
                                    onClick: function (ev) { handleSetDefault(ev, p) },
                                  }, busy === ('def:' + p.id) ? '…' : roleText('设为默认', 'Set as default'))
                                : null
                            )
                          ),
                          h('div', { style: { fontSize: 11, opacity: 0.65, fontFamily: 'ui-monospace,Consolas,monospace', marginTop: 2 } },
                            p.id + (p.pluginCount ? (' · ' + p.pluginCount + roleText(' 项组件', p.pluginCount === 1 ? ' component' : ' components')) : '')
                          ),
                          p.description
                            ? h('div', { style: { fontSize: 11.5, marginTop: 4, lineHeight: 1.45, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, p.description)
                            : null,
                          p.broken
                            ? h('div', { style: { fontSize: 11, marginTop: 4, color: '#ef4444' } }, roleText('激活异常：', 'Activation error: ') + p.broken)
                            : null,
                          detail && detail.id === p.id
                            ? h('div', {
                                style: {
                                  marginTop: 8,
                                  padding: 8,
                                  borderRadius: 6,
                                  background: 'rgba(0,0,0,0.2)',
                                  fontSize: 11,
                                  lineHeight: 1.45,
                                },
                                onClick: function (ev) { ev.stopPropagation() },
                              },
                                Array.isArray(detail.plugins) && detail.plugins.length > 0
                                  ? h('div', { style: { marginBottom: detail.document ? 6 : 0 } },
                                      h('strong', null, roleText('包含插件/组件（', 'Included plugins and components (') + detail.plugins.length + roleText('）：', '):')),
                                      h('div', { style: { fontFamily: 'ui-monospace,Consolas,monospace', wordBreak: 'break-all', marginTop: 2, opacity: 0.85 } }, detail.plugins.join(', '))
                                    )
                                  : null,
                                detail.document
                                  ? h('pre', { style: { margin: 0, maxHeight: 160, overflow: 'auto', whiteSpace: 'pre-wrap', fontFamily: 'ui-monospace,Consolas,monospace', fontSize: 10.5 } }, detail.document)
                                  : h('div', { style: { opacity: 0.7 } }, roleText('（该预设未暴露额外 YAML 文档）', 'No additional YAML documentation for this preset.'))
                              )
                            : null
                        )
                      })
                    )
              ),
              document.body
            )
          : null

        return h('span', { ref: wrapRef, style: { display: 'inline-flex', alignItems: 'center' } },
          h('button', {
            type: 'button',
            className: 'dshws-btn dshws-btn-sm',
            title: roleText('当前对话模式：', 'Current chat mode: ') + btnText + roleText('（点击切换模式、查看说明与详情或设置空间默认模式）', '. Click to switch modes, view preset details or set the workspace default.'),
            onClick: function () { setOpen(function (v) { return !v }) },
          }, '● ' + btnText + ' ▲'),
          popNode
        )
      }

      // ── 组件 8：空间对话快捷条，角色选择绑定当前 sessionId，不替代官方模式选择器。 ──
      // A conversation input slot is a toolbar, not a content container. Switch the
      // host's main slot and pin this page to the chat that opened it.
      function selectRolePanel(sessionId) {
        try {
          const layout = store.state.ctx.get('layout')
          if (sessionId) store.set({activeSessionId:sessionId,roleSessionId:sessionId})
          layout.selectPanel(sessionId ? SESSION_ROLE_PANEL_ID : null)
          if (!sessionId) store.set({roleSessionId:''})
        } catch {
          store.toast(roleText('未能切换页面，请从侧栏重新打开对话。','Page unavailable. Reopen the chat from the sidebar.'),'error')
        }
      }
      function SessionRolePage() {
        const st=useWsStore(), id=st.roleSessionId
        return h('div',{className:'dshws-root'},h('div',{className:'dshws-hall'},
          id && id===st.activeSessionId && rolePickerEnabled(st.spaceInfo)
            ? h(SessionRolePicker,{key:id,sessionId:id,page:true})
            : h(RolePage,{title:roleText('本对话角色','Conversation role'),close:()=>selectRolePanel(null),backLabel:roleText('返回对话','Back to chat')},
              roleNotice(roleText('对话已切换或角色功能已停用。','Chat changed or roles disabled.')))))
      }
      function SessionRolePicker({ sessionId, page=false }) {
        var tr = roleText
        var { data, loading, error, refresh } = useRoleCatalog(true, sessionId)
        var [target, setTarget] = React.useState(null) // null = browsing, '' = official default
        const [showCurrent,inspectCurrent]=React.useState(false)
        const mounted=React.useRef(false)
        React.useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false}},[])
        var [pending, setPending] = React.useState('')
        var [failure, setFailure] = React.useState('')
        var [requested, setRequested] = React.useState(false)
        const [mention,filterRoles] = React.useState('')
        var current = data?.session
        const canRequest = !!current?.conflicts?.length && Array.isArray(current.additions) && current.additions.length > 0
        var official = tr('官方默认', 'Official default')
        var active = current ? roleName(current.role) : official
        var updates = !data?.busy && current?.updateAvailable && !current.withdrawn
        var notice = error ? tr('读取失败', 'Unavailable') : data?.roleNotice ? tr('默认角色未应用','Default role not applied') : current?.conflicts?.length ? tr('有冲突', 'Conflicts')
          : current?.withdrawn ? tr('已撤下', 'Withdrawn') : updates ? tr('有更新', 'Update') : ''
        function choose(id) { setTarget(id); setFailure('') }
        function reload() { choose(null); filterRoles(''); setRequested(false); void refresh() }
        React.useEffect(function () {
          if (typeof document === 'undefined' || page) return
          function focus() { if (document.visibilityState === 'visible') void refresh() }
          window.addEventListener('focus', focus)
          return function () { window.removeEventListener('focus', focus) }
        }, [page, refresh])
        React.useEffect(function () {
          if (!data?.busy || loading || !page) return
          var timer = setTimeout(refresh, 3000)
          return () => clearTimeout(timer)
        }, [data, loading, page, refresh])
        async function submit(roleId, revision) {
          var requesting = roleId === undefined
          if (!page || pending || loading || !data?.enabled || (requesting ? !canRequest || requested : data.busy)) return
          var body = requesting ? { action: 'request', sessionId } : { action: 'select', sessionId, roleId }
          if (revision !== undefined) body.revision = revision
          setPending(body.action); setFailure('')
          var r = await postJson('/roles', body)
          setPending('')
          if (!r.ok) { setFailure(r.error); return }
          if (requesting) {
            if (!r.data.eventId) return setFailure(tr('未收到监测中心编号，请先刷新并核对监测中心。','No monitoring ID received. Refresh and check the Monitoring Center.'))
            setRequested(true); return
          }
          choose(null)
          store.set(s => ({ roleRefresh: s.roleRefresh + 1 }))
          if (mounted.current && store.state.roleSessionId===sessionId && store.state.activeSessionId===sessionId) selectRolePanel(null)
          store.toast(roleId ? tr('已切换本对话角色', 'Conversation role switched') : tr('已回到官方默认', 'Official default restored'))
        }
        const back=()=>selectRolePanel(null)
        if (data?.enabled === false) return page ? h(RolePage,{title:tr('本对话角色','Conversation role'),close:back,backLabel:tr('返回对话','Back to chat')},
          roleNote(tr('已停用角色增强。','Roles disabled.'))) : null
        var label = tr('角色：', 'Role: ') + (data ? active : loading ? tr('读取中…', 'Loading…') : tr('重试', 'Retry'))
        var locked = !!pending || loading
        if (!page) return h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-role-pill', 'data-session-role':true,
          'data-notice': !!notice, title: label, onClick: () => selectRolePanel(sessionId) }, h('span', null, label), notice)
        if (showCurrent && current) return h(RolePage,{title:active,close:()=>inspectCurrent(false)},
          roleModel(current),roleConflicts(current.conflicts),h(RoleDetails,{role:current.role}))
        return h(RolePage, { title: target===null ? tr('本对话角色','Conversation role') : tr('确认角色切换','Review change'),
            close: target===null ? back : ()=>choose(null), backLabel:target===null?tr('返回对话','Back to chat'):tr('取消切换','Cancel switch'), locked: !!pending },
            h('div', { className: 'dshws-next-head' }, h('span',{className:'dshws-card-icon','aria-hidden':true},[...(current?.role?.avatar || active)].slice(0,2).join('')),h('strong', null, label), roleButton(tr('刷新', 'Refresh'), reload, locked)),
            loading && h('div', { role: 'status' }, tr('正在读取…', 'Loading…')), roleNotice(error),
            data && h(React.Fragment, null,
              roleNote(tr('当前预设：', 'Current preset: ') + (current?.currentPreset || data.currentPreset || '—')),
              roleNotice(data.roleNotice),
              rolePriority(),
              data.busy && roleNotice(tr('本轮运行中，结束后可切换角色或查看更新。', 'A turn is in progress. Switch roles or review updates when it finishes.')),
              current?.withdrawn && roleNotice(tr('此角色已撤下。本对话仍用原版本，切换后将无法重新选回。', 'Withdrawn. This conversation keeps its version until you switch away; you cannot switch back.')),
              current && target === null && h(React.Fragment, null,
                roleModel(current), roleConflicts(current.conflicts),
                roleNotice(current.routeNotice),
                canRequest && (requested ? h('div', { role: 'status' }, tr('申请已提交到大厅的监测中心。', 'Request sent to the hall Monitoring Center.'))
                  : roleButton(tr('提交审批申请', 'Request approval'), () => submit(), locked)),
                roleButton(tr('查看当前角色配置', 'View current role'),()=>inspectCurrent(true),locked)),
              target === null ? h(React.Fragment, null,
                updates && roleButton(tr('比较更新', 'Compare update') + (current.latestRole ? ' · ' + roleName(current.latestRole) : ''), () => choose(current.roleId), locked, true),
                !data.roles.length && roleNote(tr('暂无可选角色。可在空间设置的「个人角色库」中新建。', 'No roles available. Create one in Workspace settings → Personal roles.')),
                !data.busy && h('div', null,
                  data.roles.length > 0 && h('input',{type:'search',className:'dshws-input',value:mention,placeholder:tr('@角色名或职责','@role or task'),
                    'aria-label':tr('查找可切换角色','Find a role'),onChange:e=>filterRoles(e.target.value)}),
                  data.roles.filter(r => r.id !== current?.roleId && [r.name,r.description,r.expertise].join(' ').toLowerCase().includes(mention.trim().replace(/^@/,'').toLowerCase())).map(r => h('div', { key: r.id, className: 'dshws-next-row' },
                    h('span',{className:'dshws-card-icon','aria-hidden':true},[...(r.avatar||r.name)].slice(0,2).join('')),
                    h('div', { className: 'dshws-role-summary' }, h('strong', null, roleName(r)), roleNote(r.description)),
                    data.spaces.find(s=>s.id===data.spaceId)?.defaultRoleId===r.id && roleNote(tr('新对话默认','Default for new chats')),
                    roleButton(tr('查看并切换', 'Review switch'), () => choose(r.id), locked))),
                  current && roleButton(tr('回到官方默认', 'Restore official default'), () => choose(''), locked)))
                : h(React.Fragment, null,
                  target === '' ? h(React.Fragment, null,
                    h('strong', null, active + ' → ' + official),
                    roleNote(tr('仅解除本对话的角色绑定。当前模型、预设和历史不变。', 'Remove the role from this chat only. Its model, preset and history stay unchanged.')),
                    roleButton(tr('确认恢复默认', 'Confirm restore'), () => submit(''), locked || data.busy, true))
                    : h(RolePreview, { key: target, roleId: target, spaceId: data.spaceId, sessionId, previous: current?.role, onConfirm: submit, locked: locked || data.busy }))),
            pending && h('div', { role: 'status' }, tr('正在提交…', 'Submitting…')), roleNotice(failure))
      }

      function SessionQuickTools(props) {
        var st = useWsStore()
        var _dirsOpen = React.useState(false)
        var dirsOpen = _dirsOpen[0], setDirsOpen = _dirsOpen[1]
        var sid = (props && props.sessionId) || ''
        React.useEffect(function () {
          if (sid && sid !== store.state.activeSessionId) {
            store.set({ activeSessionId: sid })
          }
        }, [sid])
        if (st.mode !== 'space') return null
        var record = st.spaceInfo && st.spaceInfo.record
        var primaryDir = record?.primaryDir || st.spaceInfo?.primaryDir || ''
        var extraDirs = record?.extraDirs || st.spaceInfo?.extraDirs || []
        var dirCount = (primaryDir ? 1 : 0) + extraDirs.length

        function copyDir(p) {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(p).then(function () { store.toast(roleText('已复制路径', 'Path copied')) }).catch(function () {})
          }
        }

        function addExtraDirQuick() {
          if (!record) return store.toast(roleText('请等待空间配置加载完成', 'Wait for workspace settings to load.'), 'error')
          void pickDirectory(primaryDir, roleText('添加工作空间附加目录', 'Add a workspace directory')).then(function (p) {
            if (!p) return
            if (p === primaryDir || extraDirs.indexOf(p) >= 0) {
              store.toast(roleText('该目录已在空间目录列表中', 'This directory is already in the workspace.'))
              return
            }
            var next = extraDirs.concat([p])
            void postJson('/space-settings', { patch: { extraDirs: next } }).then(function (r) {
              store.toast(r.ok ? roleText('已添加附加目录（下次重载生效沙箱，目录清单已更新）', 'Extra directory added. The list is up to date; reload the workspace to apply sandbox permissions.') : r.error)
              void refreshSpaceInfo()
            })
          })
        }

        function removeExtraDirQuick(target) {
          var next = extraDirs.filter(function (d) { return d !== target })
          void postJson('/space-settings', { patch: { extraDirs: next } }).then(function (r) {
            store.toast(r.ok ? roleText('已移除附加目录', 'Extra directory removed') : r.error)
            void refreshSpaceInfo()
          })
        }

        return h('div', { style: { display: 'inline-flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 } },
          st.spaceInfo?.instancePolicy?.features?.preset!=='off' && h(SpacePresetSwapPill, { sessionId: sid }),
          sid && rolePickerEnabled(st.spaceInfo) && h(SessionRolePicker, { key: sid, sessionId: sid }),
          h('button', {
            type: 'button',
            className: 'dshws-btn dshws-btn-sm',
            title: roleText('点击查看或管理本空间绑定的主目录与附加目录', 'View or manage this workspace’s primary and extra directories'),
            onClick: function () { setDirsOpen(true) },
          }, '📁 ' + t('dirsBadge') + ' (' + dirCount + ')'),
          st.spaceInfo?.instancePolicy?.features?.context!==false && h('button', {
            type: 'button',
            className: 'dshws-btn dshws-btn-sm',
            onClick: function () { store.set({ sessionCtxDrawerOpen: true, activeSessionId: sid }) },
          }, t('sessionCtxBtn')),

          // 空间目录管理弹窗（可点击、可复制、可直接浏览新增/移除）
          dirsOpen && (typeof ReactDOM.createPortal === 'function'
            ? ReactDOM.createPortal(
                h('div', {
                  className: 'dshws-modal-mask',
                  onClick: function (ev) { if (ev.target === ev.currentTarget) setDirsOpen(false) },
                },
                  h('div', { className: 'dshws-modal-box', style: { width: 'min(620px,94vw)' } },
                    h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 } },
                      h('strong', { style: { fontSize: 15 } }, '📁 ' + t('dirsBadge') + roleText('（全部平等可读写）', ' (all have read and write access)')),
                      h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { setDirsOpen(false) } }, '×')
                    ),
                    h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                      h('div', { className: 'dshws-panel', style: { padding: '10px 12px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 } },
                        h('div', { style: { minWidth: 0 } },
                          h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 2 } },
                            h('span', { className: 'dshws-badge', style: { borderColor: '#3b82f6', color: '#60a5fa' } }, roleText('主目录 · cwd · 台账', 'Primary directory · cwd · ledger')),
                            h('span', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, roleText('默认工作区指向此目录', 'The default working folder points here.'))
                          ),
                          h('div', { style: { fontSize: 12.5, wordBreak: 'break-all' } }, primaryDir)
                        ),
                        h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { copyDir(primaryDir) } }, roleText('复制', 'Copy'))
                      ),
                      extraDirs.map(function (d) {
                        return h('div', { key: d, className: 'dshws-panel', style: { padding: '10px 12px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 } },
                          h('div', { style: { minWidth: 0 } },
                            h('span', { className: 'dshws-badge', style: { marginBottom: 3 } }, roleText('附加目录 · 可读写 · 自动加载 AGENTS.md', 'Extra directory · read/write · loads AGENTS.md automatically')),
                            h('div', { style: { fontSize: 12.5, wordBreak: 'break-all' } }, d)
                          ),
                          h('div', { style: { display: 'flex', gap: 6 } },
                            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { copyDir(d) } }, roleText('复制', 'Copy')),
                            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-danger', onClick: function () { removeExtraDirQuick(d) } }, roleText('移除', 'Remove'))
                          )
                        )
                      })
                    ),
                    h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.1))' } },
                      h('span', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, roleText('注：左侧「默认工作区」初始路径为主目录，但可读写权限覆盖以上全部目录。', 'The default folder in the sidebar starts in the primary directory. Read and write access covers all directories above.')),
                      h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', onClick: addExtraDirQuick }, roleText('📁 添加附加目录', '📁 Add extra directory'))
                    )
                  )
                ),
                document.body
              )
            : null),

          st.sessionCtxDrawerOpen && (typeof ReactDOM.createPortal === 'function'
            ? ReactDOM.createPortal(
                h('div', {
                  className: 'dshws-modal-mask',
                  onClick: function (ev) { if (ev.target === ev.currentTarget) store.set({ sessionCtxDrawerOpen: false }) },
                },
                  h('div', { className: 'dshws-modal-box', style: { width: 'min(1680px, 96vw)', maxWidth: '96vw', maxHeight: '90vh' } },
                    h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 } },
                      h('strong', { style: { fontSize: 15 } }, t('sessionCtxBtn') + (sid ? ' · ' + sid : '')),
                      h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { store.set({ sessionCtxDrawerOpen: false }) } }, '×')
                    ),
                    h(ContextEditorPanel, { initialSessionId: sid })
                  )
                ),
                document.body
              )
            : null)
        )
      }

      // ── 组件 9：主界面「设置 → 工作空间」全局设置页（Q30） ──────────────────
      function GlobalSettingsSection() {
        var st = useWsStore()
        var _mainPolicy = React.useState(null)
        var mainPolicy = _mainPolicy[0], setMainPolicy = _mainPolicy[1]
        var _mainSessions = React.useState([])
        var mainSessions = _mainSessions[0], setMainSessions = _mainSessions[1]
        React.useEffect(function () {
          void refreshMainData()
          var alive = true
          void panelRequest('/instance-policy').then(function (res) {
            if (!alive || !res || !res.ok) return
            if (res.policy && typeof res.policy === 'object') setMainPolicy(res.policy)
            if (Array.isArray(res.sessions)) {
              setMainSessions(res.sessions.filter(function (s) { return s && s.id !== undefined && s.id !== null }).map(function (s) {
                return { id: String(s.id), title: typeof s.title === 'string' ? s.title : '' }
              }))
            }
          })
          return function () { alive = false }
        }, [])
        function mainPolicyRequest(route, body) {
          return panelRequest(route, body).then(function (res) {
            if (body && res && res.ok) {
              if (res.policy && typeof res.policy === 'object') setMainPolicy(res.policy)
              else void panelRequest('/instance-policy').then(function (r) {
                if (r && r.ok && r.policy && typeof r.policy === 'object') setMainPolicy(r.policy)
              })
            }
            return res
          })
        }
        var mainFeatures = mainPolicy && mainPolicy.features ? mainPolicy.features : null
        var enabledEntries = []
        if (mainFeatures) {
          if (mainFeatures.roles === true) enabledEntries.push({
            key: 'roles', label: roleText('个人角色库', 'Personal roles'),
            desc: roleText('为对话选择角色、预设与模型偏好。', 'Choose roles, presets and model preferences for chats.'),
            onClick: function () { openHallView('roles') },
          })
          if (mainFeatures.preset && mainFeatures.preset !== 'off') enabledEntries.push({
            key: 'preset', label: roleText('预设切换', 'Preset switching'),
            desc: roleText('在对话中切换官方或自建预设。', 'Switch official or custom presets in chats.'),
          })
          if (mainFeatures.roles === true || mainFeatures.knowledge === true || mainFeatures.flows === true || mainFeatures.preferences === true) enabledEntries.push({
            key: 'workbench', label: roleText('工作台', 'Workbench'),
            desc: roleText('知识库、工作流与偏好经验入口。', 'Knowledge, workflows and preference entries.'),
          })
        }
        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14, color: 'var(--dsw-alias-label-primary,#f3f4f6)' } },
          h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
            h('h3', { style: { margin: 0, fontSize: 16 } }, roleText('主界面 · 空间设置','Main · Instance settings')),
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', onClick: function () { openHallView('home') } }, t('openHall'))
          ),
          h('div', { className: 'dshws-panel', 'data-main-context': true, style: { fontSize: 12.5, lineHeight: 1.7, display: 'flex', flexDirection: 'column', gap: 10 } },
            h('div', null,
              h('strong', null, roleText('上下文、用户指令与来源', 'Context, user instructions and sources')),
              h('div', { style: { color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, roleText('主端在这里查看上下文、用户指令与来源；上下文增强关闭时仅只读展示已观察到的生效内容。', 'Review context, user instructions and sources for Main. When context enhancement is off, only observed effective content is shown read-only.'))
            ),
            h(ContextEditorPanel, { initialSessionId: st.activeSessionId || '', sessions: mainSessions })
          ),
          h(InstancePolicyPanel, { request: mainPolicyRequest, spaceId: 'main' }),
          enabledEntries.length > 0 && h('div', { className: 'dshws-panel', 'data-main-enabled-features': true, style: { fontSize: 12.5, lineHeight: 1.7, display: 'flex', flexDirection: 'column', gap: 8 } },
            h('strong', null, roleText('已启用的增强入口', 'Enabled enhancement entries')),
            enabledEntries.map(function (entry) {
              return h('div', { key: entry.key, className: 'dshws-next-row', 'data-main-feature-entry': entry.key },
                h('div', { className: 'dshws-card-body' },
                  h('strong', null, entry.label),
                  h('div', { className: 'dshws-next-muted' }, entry.desc)
                ),
                entry.onClick
                  ? h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: entry.onClick }, roleText('打开', 'Open'))
                  : h('span', { className: 'dshws-badge' }, roleText('已启用', 'Enabled'))
              )
            })
          )
        )
      }
      function PluginGlobalSettings(){
        var st=useWsStore()
        React.useEffect(function(){void refreshMainData()},[])
        return h('div',{className:'dshws-next-stack'},
          h('h3',null,t('globalSettingsTitle')),
          h('div', { className: 'dshws-panel', style: { fontSize: 12.5, lineHeight: 1.7 } },
            h('div', { style: { fontWeight: 600, marginBottom: 4 } }, t('patchHintTitle')),
            h('div', { style: { color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, t('patchHintDesc'))
          ),
          h('div', { className: 'dshws-panel', style: { fontSize: 12.5, lineHeight: 1.7 } },
            h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, flexWrap: 'wrap', gap: 8 } },
              h('strong', null, roleText('我的工作空间模板（', 'My workspace templates (') + ((st.catalog.templates && st.catalog.templates.length) || 0) + roleText('）', ')')),
              h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                h('button', {
                  type: 'button',
                  className: 'dshws-btn dshws-btn-sm',
                  onClick: function () { openTemplateFilePicker(function () { void refreshMainData() }) },
                }, roleText('导入文件 (.json/.yaml/.md)', 'Import file (.json/.yaml/.md)')),
                st.spaces.filter(function (s) { return !s.archived }).length > 0 && h('button', {
                  type: 'button',
                  className: 'dshws-btn dshws-btn-sm',
                  onClick: function () {
                    var active = st.spaces.filter(function (s) { return !s.archived })
                    var saveForSpace = function (sp) {
                      void store.prompt({
                        owner: 'global-settings',
                        title: roleText('将空间「', 'Save “') + sp.name + roleText('」存为模板', '” as a template'),
                        placeholder: roleText('输入模板名称', 'Enter a template name'),
                        defaultValue: sp.name + roleText('模板', ' template'),
                        confirmText: roleText('保存模板', 'Save template'),
                      }).then(function (n) {
                        if (!n || !n.trim()) return
                        void postJson('/templates/save-from-space', { spaceId: sp.id, name: n.trim(), includeAppSettings: true }).then(function (r) {
                          store.toast(r.ok ? (roleText('已保存完整模板「', 'Saved full template “') + n.trim() + roleText('」', '”')) : r.error)
                          void refreshMainData()
                        })
                      })
                    }
                    if (active.length === 1) { saveForSpace(active[0]); return }
                    var names = active.map(function (x, i) { return (i + 1) + '. ' + x.name }).join('\n')
                    void store.prompt({
                      owner: 'global-settings',
                      title: roleText('选择要存为模板的工作空间', 'Choose a workspace to save as a template'),
                      description: roleText('输入序号：\n', 'Enter a number:\n') + names,
                      defaultValue: '1',
                      confirmText: roleText('下一步', 'Next'),
                    }).then(function (pick) {
                      if (!pick) return
                      var sp = active[Number(pick) - 1]
                      if (!sp) { store.toast(roleText('无效序号', 'Invalid number'), 'error'); return }
                      saveForSpace(sp)
                    })
                  },
                }, roleText('📥 从已有空间存为模板', '📥 Save an existing workspace as a template')),
                h('button', {
                  type: 'button',
                  className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                  onClick: function () {
                    void store.prompt({
                      owner: 'global-settings',
                      title: roleText('新建空白模板', 'New blank template'),
                      placeholder: roleText('输入模板名称', 'Enter a template name'),
                      confirmText: roleText('创建', 'Create'),
                    }).then(function (n) {
                      if (!n || !n.trim()) return
                      void postJson('/templates/save', { name: n.trim(), template: {} }).then(function (r) {
                        store.toast(r.ok ? roleText('已创建模板「', 'Created template “') + n.trim() + roleText('」', '”') : r.error)
                        void refreshMainData()
                      })
                    })
                  },
                }, roleText('＋ 新建空白模板', '+ New blank template'))
              )
            ),
            (!st.catalog.templates || st.catalog.templates.length === 0)
              ? h('div', { style: { color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, roleText('暂无模板（可在空间详情页、空间设置或上方「从已有空间存为模板」一键生成，新建空间第一步即可套用）', 'No templates yet. Save one from workspace details, workspace settings or the button above. Apply it in the first step when creating a workspace.'))
              : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
                  st.catalog.templates.map(function (tpl) {
                    var isBuiltIn = tpl.builtIn === true
                    var displayTitle = tpl.titleZh || tpl.name
                    var roleCount = (tpl.roles && tpl.roles.length) || 0
                    var pluginCount = (tpl.workspaceTemplate && Array.isArray(tpl.workspaceTemplate.plugins) ? tpl.workspaceTemplate.plugins.length : 0) || ((tpl.plugins && tpl.plugins.length) || 0)
                    var skillCount = (tpl.workspaceTemplate && Array.isArray(tpl.workspaceTemplate.allowedSkills) ? tpl.workspaceTemplate.allowedSkills.length : 0) || ((tpl.allowedSkills && tpl.allowedSkills.length) || 0)
                    return h('div', { key: tpl.name, style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '8px 10px', borderRadius: 6, background: 'var(--dsw-alias-bg-base,#111318)', flexWrap: 'wrap' } },
                      h('div', { style: { minWidth: 0, flex: 1 } },
                        h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
                          h('strong', null, displayTitle),
                          isBuiltIn && h('span', { className: 'dshws-badge', style: { fontSize: 10.5 } }, roleText('内置场景', 'Built-in')),
                          tpl.hasHumanGate === true && h('span', { className: 'dshws-badge', style: { fontSize: 10.5, borderColor: '#f59e0b', color: '#f59e0b' } }, roleText('人工门禁', 'Human Gate')),
                          tpl.id && tpl.id !== displayTitle && h('span', { style: { color: 'var(--dsw-alias-label-tertiary,#6b7280)', fontSize: 11 } }, tpl.id)
                        ),
                        h('div', { style: { color: 'var(--dsw-alias-label-secondary,#9ca3af)', fontSize: 11.5, marginTop: 2 } },
                          roleCount > 0
                            ? (roleText('角色 ', 'Roles: ') + roleCount + ' · ' + roleText('插件 ', 'Plugins: ') + pluginCount + ' · ' + roleText('技能 ', 'Skills: ') + skillCount + (tpl.workspaceTemplate && tpl.workspaceTemplate.isolationMode === 'isolated' ? (' · ' + roleText('隔离模式', 'Isolated')) : ''))
                            : formatTemplateSummary(tpl)
                        )
                      ),
                      h('div', { style: { display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' } },
                        h('button', {
                          type: 'button',
                          className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                          onClick: function () { instantiateScenarioTemplate(tpl, function () { void refreshMainData() }) },
                        }, roleText('以此模板创建空间', 'Create workspace')),
                        h('button', {
                          type: 'button',
                          className: 'dshws-btn dshws-btn-sm',
                          onClick: function () { exportPortableTemplateFile(tpl, 'json') },
                        }, 'JSON'),
                        h('button', {
                          type: 'button',
                          className: 'dshws-btn dshws-btn-sm',
                          onClick: function () { exportPortableTemplateFile(tpl, 'yaml') },
                        }, 'YAML'),
                        h('button', {
                          type: 'button',
                          className: 'dshws-btn dshws-btn-sm',
                          onClick: function () { exportPortableTemplateFile(tpl, 'md') },
                        }, 'MD'),
                        !isBuiltIn && h('button', {
                          type: 'button',
                          className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
                          onClick: function () {
                            if (!window.confirm(roleText('确定删除模板「', 'Delete template “') + tpl.name + roleText('」？', '”?'))) return
                            void postJson('/templates/delete', { name: tpl.name }).then(function (r) {
                              store.toast(r.ok ? roleText('已删除模板', 'Template deleted') : r.error)
                              void refreshMainData()
                            })
                          },
                        }, roleText('删除', 'Delete'))
                      )
                    )
                  })
                )
          ),
          h('div', { className: 'dshws-panel', style: { fontSize: 12.5, lineHeight: 1.7 } },
            h('div', { style: { fontWeight: 600, marginBottom: 6 } }, roleText('主界面轻量 JS 工具管理（共 ', 'Lightweight JS tools in the main app (') + ((st.catalog.localTools && st.catalog.localTools.length) || 0) + roleText(' 个 · 勾选即在主界面零重启启用）', ' · select to enable without restarting)')),
            (!st.catalog.localTools || st.catalog.localTools.length === 0)
              ? h('div', { style: { color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, roleText('全局工具库暂无轻量 JS 工具（可在任意工作空间中让 AI 现场编写并热加载，完成后会自动收纳于此）', 'No lightweight JS tools in the global library yet. Ask the AI in any workspace to write and load a tool. It will appear here automatically.'))
              : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
                  st.catalog.localTools.map(function (lt) {
                    var enabledList = st.catalog.mainEnabledLocalTools || []
                    var checked = enabledList.indexOf(lt.name) >= 0
                    return h('div', { key: lt.name, style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 6, background: 'var(--dsw-alias-bg-base,#111318)' } },
                      h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', flex: 1, minWidth: 0 } },
                        h('input', {
                          type: 'checkbox',
                          checked: checked,
                          onChange: function () {
                            var next = checked
                              ? enabledList.filter(function (x) { return x !== lt.name })
                              : enabledList.concat([lt.name])
                            void postJson('/local-tools/main', { enabled: next }).then(function (r) {
                              store.toast(r.ok ? (checked ? roleText('已在主界面停用 ', 'Disabled in the main app: ') + lt.name : roleText('已在主界面热启用 ', 'Enabled in the main app without restarting: ') + lt.name) : r.error)
                              void refreshMainData()
                            })
                          },
                        }),
                        h('div', { style: { minWidth: 0 } },
                          h('strong', { style: { marginRight: 8 } }, lt.name),
                          h('span', { style: { color: 'var(--dsw-alias-label-secondary,#9ca3af)', fontSize: 11.5 } }, lt.description || '')
                        )
                      ),
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
                        onClick: function () {
                          if (!window.confirm(roleText('确定从主界面工具库永久删除轻量工具「', 'Permanently delete “') + lt.name + roleText('」？', '” from the main app’s tool library?'))) return
                          void postJson('/local-tools/delete', { name: lt.name }).then(function (r) {
                            store.toast(r.ok ? roleText('已删除轻量工具', 'Lightweight tool deleted') : r.error)
                            void refreshMainData()
                          })
                        },
                      }, roleText('删除', 'Delete'))
                    )
                  })
                )
          ),
          h('div', { className: 'dshws-panel', style: { fontSize: 12.5, lineHeight: 1.7 } },
            h('div', { style: { fontWeight: 600, marginBottom: 6 } }, roleText('全局空间与共享 MCP 池状态', 'Workspace and shared MCP pool status')),
            h('div', null, roleText('已创建工作空间：', 'Workspaces created: ') + st.spaces.length + roleText(' 个（活跃运行中：', ' (running: ') + st.openTabs.length + roleText(' 个）', ')')),
            h('div', null, roleText('主 Host 共享 MCP 服务器：', 'MCP servers shared by the main host: ') + ((st.catalog.mcp && st.catalog.mcp.servers) ? st.catalog.mcp.servers.length : 0) + roleText(' 个（活跃工具：', ' (active tools: ') + ((st.catalog.mcp && st.catalog.mcp.tools) ? st.catalog.mcp.tools.length : 0) + roleText(' 个）', ')')),
            h('div', null, roleText('已发现可用模型：', 'Available models detected: ') + ((st.catalog.models && st.catalog.models.length) || 0) + roleText(' 个', ''))
          ),
          h(PromptModal, { owner: 'global-settings' })
        )
      }

      // ── 组件 10：主界面官方设置弹窗顶栏动作「⇄ 同步设置到工作空间」（settings.action） ──
      function MainSettingsSyncAction() {
        var st = useWsStore()
        var _open = React.useState(false)
        var open = _open[0], setOpen = _open[1]
        var _selected = React.useState([])
        var selected = _selected[0], setSelected = _selected[1]
        var _autoReload = React.useState(false)
        var autoReload = _autoReload[0], setAutoReload = _autoReload[1]
        var _syncing = React.useState(false)
        var syncing = _syncing[0], setSyncing = _syncing[1]
        var _creatingDefault = React.useState(false)
        var creatingDefault = _creatingDefault[0], setCreatingDefault = _creatingDefault[1]

        React.useEffect(function () {
          if (!open) return
          void refreshMainData()
        }, [open])

        var activeSpaces = (st.spaces || []).filter(function (s) { return !s.archived })
        var activeIdsKey = activeSpaces.map(function (s) { return s.id }).join('|')
        var tenantScope = st.catalog && st.catalog.tenantScope

        React.useEffect(function () {
          var activeSet = {}
          for (var i = 0; i < activeSpaces.length; i++) activeSet[activeSpaces[i].id] = true
          var saved = ((st.catalog && st.catalog.appSettingsSyncTargets) || []).filter(function (id) { return Boolean(activeSet[id]) })
          if (saved.length > 0) {
            setSelected(saved)
          } else if (activeSpaces.length > 0) {
            // Auto-populate target list with active tenant workspaces when no explicit list is saved yet.
            setSelected(activeSpaces.map(function (s) { return s.id }))
          } else {
            setSelected([])
          }
        }, [st.catalog && st.catalog.appSettingsSyncTargets, activeIdsKey])

        function createDefaultWorkspace() {
          setCreatingDefault(true)
          void postJson('/spaces/ensure-default', {}).then(function (r) {
            setCreatingDefault(false)
            if (!r.ok) {
              store.toast(roleText('创建默认工作空间失败: ', 'Failed to create default workspace: ') + (r.error || ''), 'error')
              return
            }
            var createdId = r.data && r.data.workspace && r.data.workspace.id
            if (createdId) setSelected([createdId])
            store.toast(r.data && r.data.created
              ? roleText('已自动创建默认工作空间', 'Default workspace created automatically')
              : roleText('已关联活跃工作空间', 'Active workspace linked'))
            void refreshMainData()
          })
        }

        function toggleId(id) {
          if (selected.indexOf(id) >= 0) setSelected(selected.filter(function (x) { return x !== id }))
          else setSelected(selected.concat([id]))
        }

        function runSync() {
          if (selected.length === 0) {
            store.toast(roleText('请先勾选至少一个要同步的工作空间', 'Select at least one workspace to sync.'), 'error')
            return
          }
          setSyncing(true)
          void postJson('/app-settings/sync', {
            spaceIds: selected,
            saveTargets: true,
            autoReloadRunning: autoReload,
          }).then(function (r) {
            if (!r || !r.ok) { store.toast(roleText('同步失败: ', 'Sync failed: ') + ((r && r.error) || 'unknown'), 'error'); return }
            var results = (r.data && Array.isArray(r.data.results)) ? r.data.results : []
            var reloaded = results.filter(function (x) { return x && x.reloaded }).length
            // 立刻把已打开的运行中空间 WebContentsView 导航到重启后的新端口，不依赖后台轮询
            var openTabs = Array.isArray(store.state.openTabs) ? store.state.openTabs : []
            if (openTabs.length) {
              var nextTabs = openTabs.map(function (tab) {
                var matched = results.find(function (x) { return x && x.spaceId === tab.id && x.reloaded && x.runtime && x.runtime.launchUrl })
                if (!matched) return tab
                var rt = matched.runtime
                var updated = Object.assign({}, tab, {
                  port: rt.port,
                  origin: rt.origin,
                  launchUrl: rt.launchUrl,
                  state: rt.state || 'running',
                })
                if (hasNativeTabsBridge()) try { window.dshWorkspaceTabs.openOrFocus(updated) } catch (_e) {}
                return updated
              })
              store.set({ openTabs: nextTabs })
            }
            var failed = results.filter(function (x) { return !x || !x.ok || x.reloadFailed })
            if (failed.length) { store.toast(roleText('以下空间同步或重载未完成：', 'Sync or reload incomplete: ') + failed.map(function (x) { return (x && (x.name || x.spaceId)) || 'unknown' }).join(', '), 'error'); void refreshMainData(); return }
            store.toast(roleText('已将主界面设置同步到 ', 'Workspaces synced with main app settings: ') + ((r.data && r.data.syncedCount) || 0) + roleText(' 个工作空间', '') + (reloaded > 0 ? (roleText('（已自动重载 ', ' (running workspaces reloaded: ') + reloaded + roleText(' 个运行中空间）', ')')) : ''))
            setOpen(false)
            void refreshMainData()
          }).catch(function (err) {
            store.toast(roleText('同步失败: ', 'Sync failed: ') + String(err && err.message ? err.message : err), 'error')
          }).then(function () {
            setSyncing(false)
          })
        }

        return h(React.Fragment, null,
          h('button', {
            type: 'button',
            className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
            style: { marginRight: 6 },
            title: roleText('将主界面当前 App 通用设置、Agent 预设与插件设置一键同步到勾选的工作空间', 'Sync general settings, agent presets and plugin settings from the main app to the selected workspaces'),
            onClick: function () { setOpen(true) },
          }, roleText('⇄ 同步设置到工作空间', '⇄ Sync settings to workspaces')),
          open && (typeof ReactDOM.createPortal === 'function'
            ? ReactDOM.createPortal(
                h('div', {
                  className: 'dshws-modal-mask',
                  style: { zIndex: 1400 },
                  onClick: function (ev) { if (ev.target === ev.currentTarget && !syncing && !creatingDefault) setOpen(false) },
                },
                  h('div', { className: 'dshws-modal-box', style: { width: 'min(540px,94vw)' } },
                    h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 } },
                      h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                        h('strong', { style: { fontSize: 15 } }, roleText('⇄ 将主界面设置同步到工作空间', '⇄ Sync main app settings to workspaces')),
                        tenantScope && tenantScope.scopeKey
                          ? h('span', { className: 'dshws-badge', 'data-dshws-tenant-scope': tenantScope.scopeKey }, tenantScope.scopeKey)
                          : null
                      ),
                      h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', disabled: syncing || creatingDefault, onClick: function () { setOpen(false) } }, '×')
                    ),
                    h('div', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)', lineHeight: 1.6, marginBottom: 12 } },
                      roleText('同步主题、字号、语言、快捷键、对话展示和 Agent 预设；普通空间还包括已选插件的通用配置。权限与电脑开关保持独立，网页和终端可在空间的设置对照页单选。', 'Sync appearance, language, shortcuts, chat display and agent presets. Normal spaces also receive selected plugin settings. Permissions and computer use stay separate. Choose web and terminal settings under Session capabilities.')),
                    h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 } },
                      h('span', { style: { fontSize: 12.5, fontWeight: 600 } }, roleText('目标工作空间名单（已选 ', 'Target workspaces (selected: ') + selected.length + ' / ' + activeSpaces.length + roleText('）', ')')),
                      h('div', { style: { display: 'flex', gap: 6 } },
                        h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { setSelected(activeSpaces.map(function (s) { return s.id })) } }, roleText('全选', 'Select all')),
                        h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { setSelected([]) } }, roleText('清空', 'Clear'))
                      )
                    ),
                    activeSpaces.length === 0
                      ? h('div', { style: { padding: '12px 0', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', fontSize: 12.5, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } },
                          h('span', null, roleText('暂无活跃工作空间', 'No active workspaces')),
                          h('button', {
                            type: 'button',
                            className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                            'data-dshws-auto-create-default': 'true',
                            disabled: creatingDefault || syncing,
                            onClick: createDefaultWorkspace,
                          }, creatingDefault ? roleText('正在创建...', 'Creating…') : roleText('自动创建默认工作空间', 'Create default workspace'))
                        )
                      : h('div', { className: 'dshws-checklist-box', style: { maxHeight: 240, marginBottom: 12 } },
                          activeSpaces.map(function (sp) {
                            var isChecked = selected.indexOf(sp.id) >= 0
                            var running = sp.runtime && (sp.runtime.state === 'running' || sp.runtime.state === 'keepalive')
                            return h('label', {
                              key: sp.id,
                              style: { display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 6, cursor: 'pointer', background: isChecked ? 'rgba(37,99,235,0.10)' : 'transparent' },
                            },
                              h('input', { type: 'checkbox', checked: isChecked, onChange: function () { toggleId(sp.id) } }),
                              h('span', { className: 'dshws-dot ' + (running ? 'dshws-dot-running' : 'dshws-dot-stopped') }),
                              h('span', { style: { flex: 1, fontSize: 13, fontWeight: 500 } }, sp.name),
                              h('span', { className: 'dshws-badge' }, running ? roleText('运行中', 'Running') : roleText('已休眠', 'Sleeping'))
                            )
                          })
                        ),
                    h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, marginBottom: 14, cursor: 'pointer' } },
                      h('input', { type: 'checkbox', checked: autoReload, onChange: function (e) { setAutoReload(e.target.checked) } }),
                      h('span', null, roleText('同步后自动重载正在运行中的目标工作空间（使主题/字号/通用设置立刻在界面生效）', 'Automatically reload running workspaces after syncing to apply the theme, font size and other settings immediately.'))
                    ),
                    h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8 } },
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn',
                        disabled: syncing,
                        onClick: function () {
                          void postJson('/app-settings/sync-targets', { spaceIds: selected }).then(function (r) {
                            store.toast(r.ok ? roleText('已保存同步名单', 'Sync list saved') : r.error)
                            void refreshMainData()
                          })
                        },
                      }, roleText('仅保存名单', 'Save list only')),
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-primary',
                        disabled: syncing || selected.length === 0,
                        onClick: runSync,
                      }, syncing ? roleText('正在同步并重载...', 'Syncing and reloading…') : (roleText('立即同步到 ', 'Sync now (') + selected.length + roleText(' 个空间', ')')))
                    )
                  )
                ),
                document.body
              )
            : null)
        )
      }

      // ── 组件 11：空间内官方左下角设置弹窗顶栏标识与同步按钮（settings.action） ──
      function SpaceSettingsHeaderAction() {
        var st = useWsStore()
        var _busy = React.useState(false)
        var busy = _busy[0], setBusy = _busy[1]
        var spName = (st.spaceInfo && st.spaceInfo.spaceName) || roleText('当前空间', 'Current workspace')

        function doSync() {
          setBusy(true)
          store.toast(roleText('正在从主界面拉取设置...', 'Fetching settings from the main app…'), 'info')
          // 先在旧 Host 存活时安全落盘（避免 Failed to fetch），再经 Electron IPC 通知主窗口重载并立刻把本视图切到新端口
          void postJson('/sync-app-settings', { autoReload: false }).then(function (r) {
            setBusy(false)
            if (!r.ok) { store.toast(r.error || roleText('同步失败', 'Sync failed'), 'error'); return }
            store.toast(roleText('已同步 ', 'Main app settings synced: ') + ((r.data && r.data.count) || 0) + roleText(' 项主界面设置，正在重载并切至新端口...', '. Reloading and switching to the new port…'))
            triggerSpaceSelfReload()
          })
        }

        function doReset() {
          if (!window.confirm(roleText('确定将「', 'Reset app settings for “') + spName + roleText('」的独立 App 设置重置为默认？（不会影响主界面，且会自动留存快照）', '” to their defaults? A snapshot will be saved automatically. The main app will not be affected.'))) return
          setBusy(true)
          void postJson('/reset-app-settings', { autoReload: false }).then(function (r) {
            setBusy(false)
            if (!r.ok) { store.toast(r.error || roleText('重置失败', 'Reset failed'), 'error'); return }
            store.toast(roleText('已重置为空间默认设置，正在重载并切至新端口...', 'Workspace defaults restored. Reloading and switching to the new port…'))
            triggerSpaceSelfReload()
          })
        }

        return h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, marginRight: 6, flexWrap: 'wrap' } },
          h('span', {
            className: 'dshws-badge dshws-tag-main',
            title: roleText('此弹窗修改的设置仅保存在本工作空间内，与主界面完全独立', 'Changes in this dialog apply only to this workspace, independently of the main app.'),
          }, roleText('空间独立设置 · ', 'Workspace settings · ') + spName),
          h('button', {
            type: 'button',
            className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
            disabled: busy,
            title: roleText('从主界面拉取最新主题/字号/语言/对话/预设等设置并立刻重载本空间生效', 'Fetch the latest theme, font size, language, chat settings and presets from the main app, then reload this workspace immediately.'),
            onClick: doSync,
          }, busy ? roleText('同步中...', 'Syncing…') : roleText('↻ 从主界面同步', '↻ Sync from main app')),
          h('button', {
            type: 'button',
            className: 'dshws-btn dshws-btn-sm',
            disabled: busy,
            title: roleText('恢复本空间的默认 App 设置（不影响主界面）', 'Restore the default app settings for this workspace without affecting the main app.'),
            onClick: doReset,
          }, roleText('↺ 恢复默认', '↺ Restore defaults'))
        )
      }

      function ServiceFacts({services}) {
        if (!services) return null
        return h('div',{className:'dshws-next dshws-next-stack'},
          h('strong',null,roleText('共享服务来源：', 'Shared services provided by: ')+({main:roleText('主界面', 'Main app'),owner:roleText('空间管理进程', 'Workspace manager')}[services.source] || roleText('未知', 'Unknown'))),
          services.unavailable?.map((r,i)=>h('div',{key:'u'+i,className:'dshws-next-notice'},[r.server,r.code,r.reason].filter(Boolean).join(' · '))),
          services.bridges?.map((r,i)=>h('div',{key:'b'+i},r.plugin+roleText('：', ': ')+(r.state==='main_offline'?roleText('主端离线', 'Main app offline'):r.state))),
          services.modelProxies?.length>0 && h('div',null,roleNote(roleText('模型代理仅检测 TCP 端口，不代表推理可用。', 'Model proxy checks only test the TCP port. They do not confirm that inference is available.')),
            services.modelProxies.map((r,i)=>h('div',{key:i},r.provider+' :'+r.port+' · '+r.tcp))))
      }

      function IndependentHall() {
        const st=useWsStore()
        return h('div',{style:{display:'flex',height:'100dvh',minWidth:0}},
          st.hallSidebar && h('aside',{className:'dshws-root',style:{flex:'0 0 min(28vw,230px)',padding:12}},
            roleButton(roleText('收起侧栏','Hide sidebar'),()=>store.set({hallSidebar:false})),h(LaunchBar,{side:true})),
          h(PanelBoundary,{panelKey:HALL_PANEL_ID},h(WorkspaceHallMain)),h(SwitcherOverlay))
      }
      function mountHall(element) {
        const removeStyles=injectStyles()
        const offLanguage=watchLanguage()
        store.set({mode:'main',hallSubView:'home',activeTabId:'main',switcherOpen:false,ctx:null})
        const root=ReactDOM.createRoot(element)
        function navigate({detail}) {
          const {spaceId,subView,sidebar,nativeSidebar}=detail || {}
          const page=['details','team','events','doctor','updates','settings','select','create','resources'].includes(subView)?subView:'home'
          goHall(page,{hallOwner:sidebar?spaceId:'',hallSidebar:!!sidebar&&!nativeSidebar,selectedDetailId:spaceId || null})
        }
        window.addEventListener('dsh-hall-navigate',navigate)
        const offReload=window.dshWorkspaceTabs?.onRequestReload?.(id=>void reloadSpaceById(id))
        root.render(h(IndependentHall))
        return ()=>{window.removeEventListener('dsh-hall-navigate',navigate);offLanguage();offReload?.();root.unmount();removeStyles?.()}
      }

      // ── 主插件激活入口（全部 ctx.slots.* 均在 apply 内方法调用） ───────────
      return {
        name: PLUGIN_ID,
        mountHall,
        inject: ['slots', 'locale'],
        apply: function apply(ctx) {
          var disposers = []
          var disposed = false
          disposers.push(watchLanguage())
          var removeStyles = injectStyles()
          if (removeStyles) disposers.push(removeStyles)
          store.set({ ctx: ctx })
          // The brand plugin may mark the surface after this plugin activates.
          // Subscribe to the native locale and recheck the surface when it is marked.
          var locale = ctx.get?.('locale')
          if (locale) {
            var syncCloudLanguage = function () {
              if (isCloudWebSurface()) changeLanguage(locale.getSnapshot().active.startsWith('zh') ? 'zh' : 'en', false)
            }
            disposers.push(locale.subscribe(syncCloudLanguage))
            var surfaceObserver = new MutationObserver(syncCloudLanguage)
            surfaceObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-xw-surface'] })
            disposers.push(function () { surfaceObserver.disconnect() })
            syncCloudLanguage()
          }

          function safeRegister(slotName, options, Component) {
            try {
              return ctx.slots.register(options, Component)
            } catch (err) {
              if (typeof console !== 'undefined' && console.warn) {
                console.warn('[' + PLUGIN_ID + '] register ' + slotName + ' failed:', err && err.message || err)
              }
              return function () {}
            }
          }

          // No postMessage commands. The embedder receives menu requests only.
          let embedded=false
          function announce(){
            if(disposed || store.state.mode!=='space' || window.dshHallShell)return
            console.info(MENU_SIGNAL+':hello')
          }
          function onHost(){
            if(disposed || store.state.mode!=='space' || window.dshHallShell)return
            embedded=true
            console.info(MENU_SIGNAL+':ready')
          }
          window.addEventListener('dsh-ws-chooser-host',onHost)
          disposers.push(()=>window.removeEventListener('dsh-ws-chooser-host',onHost))

          if (window.dshWorkspaceTabs && typeof window.dshWorkspaceTabs.onOpenHall === 'function') {
            var offHallEv = window.dshWorkspaceTabs.onOpenHall(function () { openHallView('home') })
            if (typeof offHallEv === 'function') disposers.push(offHallEv)
          }
          if (window.dshWorkspaceTabs && typeof window.dshWorkspaceTabs.onActiveChanged === 'function') {
            var offActiveEv = window.dshWorkspaceTabs.onActiveChanged(function (activeId) {
              store.set({ activeTabId: activeId || 'main', switcherOpen: false, contextMenu: null })
            })
            if (typeof offActiveEv === 'function') disposers.push(offActiveEv)
          }
          if (!window.dshHallShell && window.dshWorkspaceTabs && typeof window.dshWorkspaceTabs.onRequestReload === 'function') {
            var offReloadEv = window.dshWorkspaceTabs.onRequestReload(function (spaceId) {
              if (store.state.mode === 'main' && spaceId) {
                void reloadSpaceById(spaceId)
              }
            })
            if (typeof offReloadEv === 'function') disposers.push(offReloadEv)
          }

          // Esc 关闭下拉切换列表与右键菜单
          function onKeyDown(ev) {
            if (ev.key === 'Escape' && (store.state.switcherOpen || store.state.contextMenu)) {
              store.set({ switcherOpen: false, contextMenu: null })
            }
          }
          window.addEventListener('keydown', onKeyDown, true)
          disposers.push(function () { window.removeEventListener('keydown', onKeyDown, true) })

          // 1. 统一侧栏「工作空间」按钮（主界面与空间内完全同一个按钮，Q62/Q65）
          //    仅由下方单点捕获处理器统一接管，杜绝图标与按钮双事件互抵
          var offSeat = ctx.slots.inject('sidebar.panellist', function () {
            return safeRegister('sidebar.panellist', {
              name: 'sidebar.panellist',
              id: HALL_PANEL_ID,
              order: 5,
              label: function () { return t('workspaces') },
            }, function SidebarWorkspacesIconWrap(panelProps) {
              var stNow = useWsStore()
              return h('span', {
                'data-dshws-ws-icon': '1',
                style: { position: 'relative', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' },
              },
                h(WorkspacesIcon, { size: (panelProps && panelProps.size) || 18 }),
                stNow.mode === 'space' && h('span', { className: 'dshws-ws-space-dot', title: roleText('当前处于独立工作空间', 'You are in a separate workspace') })
              )
            })
          })
          if (typeof offSeat === 'function') disposers.push(offSeat)

          // 捕获侧栏中「工作空间」按钮整行点击：当已有打开的标签页或在空间内时，拉出切换列表；否则直接进大厅
          function onSidebarWorkspacesClick(ev) {
            var btn = ev.target && ev.target.closest ? ev.target.closest('button') : null
            if (!btn) return
            var aria = btn.getAttribute('aria-label') || ''
            var isWsBtn = Boolean(btn.querySelector('[data-dshws-ws-icon]')) || aria === '工作空间' || aria === 'Workspaces'
            if (!isWsBtn) return
            if (store.state.mode === 'space' || store.state.openTabs.length > 0) {
              ev.preventDefault()
              ev.stopPropagation()
              var rect = btn.getBoundingClientRect()
              if (embedded && store.state.mode==='space' && !window.dshHallShell) {
                console.info(MENU_SIGNAL+':'+Math.max(0,Math.round(rect.left))+':'+Math.max(0,Math.round(rect.bottom+6)))
                return
              }
              if(store.state.mode==='main'&&!store.state.switcherOpen)void refreshSpaces(false)
              store.set({
                switcherOpen: !store.state.switcherOpen,
                sidebarWidth: Math.ceil(btn.closest('aside, [data-sidebar], [class*="sidebar-root"]')?.getBoundingClientRect().width || rect.right + rect.left),
                switcherAnchorRect: { left: rect.left, top: rect.bottom + 6 },
              })
            } else {
              store.set({ hallSubView: 'home', switcherOpen: false })
            }
          }
          document.addEventListener('click', onSidebarWorkspacesClick, true)
          disposers.push(function () { document.removeEventListener('click', onSidebarWorkspacesClick, true) })

          // 2. 主大厅面板（main keyed）
          var offHallMain = ctx.slots.inject('main', function () {
            return safeRegister('main', { name: 'main', key: HALL_PANEL_ID }, guardedPanel(HALL_PANEL_ID, WorkspaceHallMain))
          })
          if (typeof offHallMain === 'function') disposers.push(offHallMain)

          // 3. 全局切换浮层 & 零补丁多标签视口（shell.overlay）
          var offOverlay = ctx.slots.inject('shell.overlay', function () {
            return safeRegister('shell.overlay', {
              name: 'shell.overlay',
              id: PLUGIN_ID + '.overlay',
              order: 60,
            }, function OverlayRoot() {
              return h(React.Fragment, null, h(SpaceViewsOverlay), h(SwitcherOverlay))
            })
          })
          if (typeof offOverlay === 'function') disposers.push(offOverlay)

          // 4. 探测当前运行模式（主 Host vs 空间 Host），按模式条件挂载对应设置面与空间增强槽位
          requestJson('/health').then(function (res) {
            if (disposed) return
            var isSpace = Boolean(res.ok && res.data && res.data.mode === 'space')
            store.set({ mode: isSpace ? 'space' : 'main' })

            if (isSpace) {
              announce()
              // 布局服务按需由 ctx.get 读取，不给主界面或独立大厅增加启动依赖。
              void importWorkspaceModule('/hall/layout-prefs.mjs').then(m => {
                if (disposed) return
                const removeLayout = m.installLayoutPrefs({ ctx, api: API })
                if (typeof removeLayout === 'function') disposers.push(removeLayout)
              }).catch(() => {})
              // 仅此空间使用内置中枢时才请求代码；外置、主界面和安全模式均不加载。
              var hubChild = null, hubSwap = Promise.resolve(), hubEpoch = 0, timer
              function syncHub(mode) {
                var epoch = ++hubEpoch
                hubSwap = hubSwap.then(async function () {
                  if (disposed || epoch !== hubEpoch) return
                  if (!mode) {
                    var check = await requestJson('/health')
                    if (!check.ok || disposed || epoch !== hubEpoch) return
                    mode = check.data.sessionHubMode
                  }
                  if (mode !== 'builtin') {
                    var prev = hubChild; hubChild = null
                    if (prev) await prev.dispose()
                    return
                  }
                  if (hubChild) return
                  var entry = await importWorkspaceModule('/session-hub.mjs')
                  if (disposed || epoch !== hubEpoch) return
                  hubChild = ctx.plugin(Object.assign({ name: 'dsh-workspaces-session-hub' }, entry.default(require)))
                  await hubChild
                }).catch(function (err) {
                  if (!disposed) store.toast(roleText('会话中枢加载失败：', 'Session Hub failed: ') + String(err.message || err), 'error')
                })
              }
              syncHub(res.data.sessionHubMode || 'off')
              function refreshHub() {
                clearTimeout(timer)
                timer = setTimeout(function () { if (!disposed) syncHub() }, 250)
              }
              window.addEventListener('focus', refreshHub)
              var offHub = ctx.on?.('internal/plugin', function (fiber) {
                if (fiber?.runtime?.name !== 'dsh-session-hub') return
                if (fiber.uid !== null) syncHub('external')
                else refreshHub()
              })
              disposers.push(function () {
                clearTimeout(timer); window.removeEventListener('focus', refreshHub)
                if (typeof offHub === 'function') offHub()
                return hubChild?.dispose()
              })
              // 空间态：给 html 打标记激活空间侧栏真清空 CSS
              document.documentElement.setAttribute('data-dsh-workspace-mode', '1')
              disposers.push(function () { document.documentElement.removeAttribute('data-dsh-workspace-mode') })

              // 条件注册空间侧栏「设置」行 + 对应 main 面板（仅空间内存在，退出自动 dispose，Q30）
              var offSpaceSetMain = ctx.slots.inject('main', function () {
                return safeRegister('main', { name: 'main', key: SPACE_SETTINGS_PANEL_ID }, guardedPanel(SPACE_SETTINGS_PANEL_ID, SpaceSettingsPanel))
              })
              if (typeof offSpaceSetMain === 'function') disposers.push(offSpaceSetMain)

              var offSessionRoleMain = ctx.slots.inject('main', function () {
                return safeRegister('main', { name:'main', key:SESSION_ROLE_PANEL_ID }, guardedPanel(SESSION_ROLE_PANEL_ID, SessionRolePage))
              })
              if (typeof offSessionRoleMain === 'function') disposers.push(offSessionRoleMain)

              var offSpaceSetSeat = ctx.slots.inject('sidebar.panellist', function () {
                return safeRegister('sidebar.panellist', {
                  name: 'sidebar.panellist',
                  id: SPACE_SETTINGS_PANEL_ID,
                  order: 9,
                  label: function () { return t('spaceSettings') },
                }, function (panelProps) {
                  return h(GearIcon, { size: (panelProps && panelProps.size) || 18 })
                })
              })
              if (typeof offSpaceSetSeat === 'function') disposers.push(offSpaceSetSeat)

              // 空间会话输入区右侧挂载：目录徽章 + 本对话上下文快捷按钮（Q48/Q50，遵循 0.3.0-rc.1 铁律用 conversation.input.right）
              var offQuick = ctx.slots.inject('conversation.input.right', function () {
                return safeRegister('conversation.input.right', {
                  name: 'conversation.input.right',
                  id: PLUGIN_ID + '.quick',
                  order: 115,
                  label: function () { return t('sessionCtxBtn') },
                }, SessionQuickTools)
              })
              if (typeof offQuick === 'function') disposers.push(offQuick)

              // 空间内官方左下角设置弹窗顶栏：明确标识「空间独立设置」+「↻ 从主界面同步」+「↺ 恢复默认」
              var offSpaceSettingsAct = ctx.slots.inject('settings.action', function () {
                return safeRegister('settings.action', {
                  name: 'settings.action',
                  id: PLUGIN_ID + '.space-settings-action',
                  order: 10,
                }, SpaceSettingsHeaderAction)
              })
              if (typeof offSpaceSettingsAct === 'function') disposers.push(offSpaceSettingsAct)

              void refreshSpaceInfo()
            } else {
              // 主界面态：挂载全局设置分区（settings.section，Q30）
              var offGlobalSettings = ctx.slots.inject('settings.section', function () {
                return safeRegister('settings.section', {
                  name: 'settings.section',
                  id: PLUGIN_ID + '.global-settings',
                  order: 65,
                  label: function () { return t('workspaces') },
                }, PluginGlobalSettings)
              })
              if (typeof offGlobalSettings === 'function') disposers.push(offGlobalSettings)
              var offInstanceSettings=ctx.slots.inject('settings.section',function(){
                return safeRegister('settings.section',{name:'settings.section',id:PLUGIN_ID+'.main-instance',order:66,label:function(){return roleText('主界面 · 空间设置','Main · Instance settings')}},GlobalSettingsSection)
              })
              if(typeof offInstanceSettings==='function')disposers.push(offInstanceSettings)

              // 主界面官方设置弹窗顶栏：挂载「⇄ 同步设置到工作空间」按钮（一键推送到勾选的工作空间名单）
              var offMainSettingsAct = ctx.slots.inject('settings.action', function () {
                return safeRegister('settings.action', {
                  name: 'settings.action',
                  id: PLUGIN_ID + '.main-settings-sync',
                  order: 10,
                }, MainSettingsSyncAction)
              })
              if (typeof offMainSettingsAct === 'function') disposers.push(offMainSettingsAct)

              // 主窗口轻量轮询：仅当有已打开的空间标签页时，每 2.5s 同步运行态与重载后的新端口 launchUrl
              var syncTimer = setInterval(function () {
                if (store.state.openTabs && store.state.openTabs.length > 0) {
                  void refreshSpaces(true)
                }
              }, 2500)
              disposers.push(function () { clearInterval(syncTimer) })

              // 监听系统托盘右键菜单工作空间操作（启动/切换/后台启动/关闭带任务守护）
              if (hasNativeTabsBridge() && typeof window.dshWorkspaceTabs.onTrayAction === 'function') {
                var offTray = window.dshWorkspaceTabs.onTrayAction(function (payload) {
                  if (!payload || !payload.action) return
                  if (payload.action === 'open-hall') {
                    openHallView('home')
                  } else if (payload.action === 'open' && payload.spaceId) {
                    void openSpaceTab(payload.spaceId)
                  } else if (payload.action === 'start-bg' && payload.spaceId) {
                    void postJson('/spaces/start', { id: payload.spaceId }).then(function (r) {
                      store.toast(r.ok ? roleText('已在后台启动工作空间', 'Workspace started in the background') : (r.error || roleText('后台启动失败', 'Background startup failed')), r.ok ? 'info' : 'error')
                      void refreshMainData()
                    })
                  } else if (payload.action === 'stop' && payload.spaceId) {
                    void requestCloseTab(payload.spaceId, false, true)
                  }
                })
                if (typeof offTray === 'function') disposers.push(offTray)
              }

              void refreshMainData()
            }
          })

          return function dispose() {
            disposed = true
            var pending = []
            for (var i = disposers.length - 1; i >= 0; i--) {
              try { var result = disposers[i](); if (result?.then) pending.push(result) } catch (_e) {}
            }
            return Promise.allSettled(pending)
          }
        },
      }
    },
  })
})()
