/**
 * 桌面补丁 v6 纯内存 AST 语义织入器（`lib/hall/v6-weaver.js`）。
 *
 * 设计原则：
 * - 全部织入仅在运行期内存中完成，永不将织入代码写回官方 `resources/app/lib/main.js`；
 * - 使用 `acorn` 对当前磁盘实时 `main.js`（可包含 Purge 等任意深度第三方补丁的改动）做 AST 语义定位，
 *   免疫缩进/空白/注释/行号漂移与无关联代码的外部补丁修改；
 * - 取消官方版本号硬锁，以「所有必需语义节点命中且结果语法合法」为唯一判定标准；
 * - 任何必需节点失配时抛出结构化 `WeaveError`，由 `v6-boot.js` 捕获后无损回退官方原版启动。
 */
import * as acorn from 'acorn'

export const WEAVER_VERSION = 1

export class WeaveError extends Error {
  constructor(code, message, detail = {}) {
    super(message)
    this.code = code
    this.detail = detail
  }
}

function walk(node, visit, parent = null) {
  if (!node || typeof node !== 'object') return
  if (visit(node, parent) === false) return
  for (const [k, v] of Object.entries(node)) {
    if (k === 'start' || k === 'end' || k === 'loc' || k === 'type') continue
    if (Array.isArray(v)) {
      for (const item of v) walk(item, visit, node)
    } else if (v && typeof v.type === 'string') {
      walk(v, visit, node)
    }
  }
}

function findAll(root, pred) {
  const out = []
  walk(root, (node, parent) => {
    if (pred(node, parent)) out.push({ node, parent })
  })
  return out
}

function requireOne(list, anchorName) {
  if (list.length !== 1) {
    throw new WeaveError(
      'ANCHOR_MISMATCH',
      `DSH 桌面语义锚点缺失或不唯一：${anchorName} (hits=${list.length})`,
      { anchor: anchorName, hits: list.length },
    )
  }
  return list[0]
}

function applyEdits(source, edits) {
  // 按倒序应用区间替换；允许同一点多次插入（按声明顺序合并），禁止交错重叠替换。
  const sorted = edits
    .map((e, idx) => ({ ...e, idx }))
    .sort((a, b) => (b.start - a.start) || (b.end - a.end) || (b.idx - a.idx))
  let out = source
  let lastStart = Infinity
  for (const edit of sorted) {
    if (edit.end > lastStart) {
      throw new WeaveError('OVERLAP_EDIT', `AST 织入区间重叠: [${edit.start}, ${edit.end}) vs ${lastStart}`)
    }
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end)
    lastStart = edit.start
  }
  return out
}

const isIdent = (n, name) => n?.type === 'Identifier' && n.name === name
const isMember = (n, objName, propName) =>
  n?.type === 'MemberExpression' &&
  !n.computed &&
  (objName === null || (objName === 'this' ? n.object?.type === 'ThisExpression' : isIdent(n.object, objName))) &&
  isIdent(n.property, propName)

function isStringLiteral(n, value) {
  return n?.type === 'Literal' && n.value === value
}

/**
 * 定位顶层 `claimDesktopSingleInstance(...)` 所在的启动 `IfStatement`（用于单行尾钩落盘与验证）。
 */
export function findBootstrapIfRange(cleanSource) {
  const ast = acorn.parse(cleanSource, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true })
  const matches = []
  for (const stmt of ast.body) {
    if (stmt.type !== 'IfStatement') continue
    const test = stmt.test
    if (test?.type === 'CallExpression' && isIdent(test.callee, 'claimDesktopSingleInstance')) {
      matches.push({ start: stmt.start, end: stmt.end })
    }
  }
  if (matches.length !== 1) {
    throw new WeaveError('BOOTSTRAP_ANCHOR_MISSING', `未找到唯一顶层启动入口 claimDesktopSingleInstance (hits=${matches.length})`)
  }
  return matches[0]
}

/**
 * 对干净的官方（含第三方补丁）`main.js` 源码执行纯内存 AST 语义织入。
 *
 * @param {string} cleanSource 已剥离我们尾钩的 `main.js` 源码
 * @param {object} [opts]
 * @param {'hall'|'bypass'} [opts.mode='hall'] 织入模式
 * @param {string} opts.bypassHookDataUrl 纯内存 Node 24 跳过本插件钩子 data URL
 * @returns {{ source: string, anchorCount: number, mode: string }}
 */
export function weaveMainJsSource(cleanSource, { mode = 'hall', bypassHookDataUrl = '' } = {}) {
  if (typeof cleanSource !== 'string' || !cleanSource.trim()) {
    throw new WeaveError('INVALID_SOURCE', 'main.js 源码为空')
  }
  let ast
  try {
    ast = acorn.parse(cleanSource, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true })
  } catch (err) {
    throw new WeaveError('PARSE_ERROR', `main.js 语法解析失败: ${err instanceof Error ? err.message : String(err)}`)
  }

  const edits = []

  // 1. 跳过首遍加载已执行过的顶层一次性调用（app.setAppLogsPath / protocol.registerSchemesAsPrivileged）
  for (const stmt of ast.body) {
    if (stmt.type !== 'ExpressionStatement') continue
    const expr = stmt.expression
    if (
      expr?.type === 'CallExpression' &&
      (isMember(expr.callee, 'app', 'setAppLogsPath') ||
        isMember(expr.callee, 'protocol', 'registerSchemesAsPrivileged'))
    ) {
      edits.push({ start: stmt.start, end: stmt.end, text: 'void 0;' })
    }
  }

  // 2. 子进程 spawn(this.node, [...]) 注入纯内存 BYPASS_HOOK_DATA_URL（hall 与 bypass 共用）
  const spawnHit = requireOne(
    findAll(
      ast,
      n =>
        n.type === 'CallExpression' &&
        isIdent(n.callee, 'spawn') &&
        isMember(n.arguments[0], 'this', 'node') &&
        n.arguments[1]?.type === 'ArrayExpression',
    ),
    'spawn(this.node, [...])',
  )
  const spawnArr = spawnHit.node.arguments[1]
  const bypassFlagExpr = mode === 'bypass' ? 'true' : 'globalThis.__DSH_WS_V6_BYPASS__'
  edits.push({
    start: spawnArr.start + 1,
    end: spawnArr.start + 1,
    text: `...(${bypassFlagExpr} ? ["--import", ${JSON.stringify(bypassHookDataUrl)}] : []), `,
  })

  if (mode === 'bypass') {
    const woven = applyEdits(cleanSource, edits)
    return { source: woven, anchorCount: edits.length, mode }
  }

  // 3. 顶层 function reportFatal(error, source) 统一拦截（1 处取代原 rev.5 的 6 处崩溃锚点）
  const reportFatalHit = requireOne(
    findAll(ast, (n, p) => p === ast && n.type === 'FunctionDeclaration' && isIdent(n.id, 'reportFatal')),
    'function reportFatal',
  )
  const rfParams = reportFatalHit.node.params.map(p => (p.type === 'Identifier' ? p.name : null))
  if (!rfParams[0] || !rfParams[1]) {
    throw new WeaveError('ANCHOR_MISMATCH', 'reportFatal 参数签名非标准双参')
  }
  edits.push({
    start: reportFatalHit.node.body.start + 1,
    end: reportFatalHit.node.body.start + 1,
    text: ` if (globalThis.__DSH_WS_V6_HALL__?.failed(${rfParams[1]}, ${rfParams[0]})) return; `,
  })

  // 4. DesktopHostProcess.stop 的 const graceful = await exitsWithin(exited, <timeout>) 快停包装
  const exitsDeclHit = requireOne(
    findAll(
      ast,
      n =>
        n.type === 'VariableDeclarator' &&
        isIdent(n.id, 'graceful') &&
        n.init?.type === 'AwaitExpression' &&
        n.init.argument?.type === 'CallExpression' &&
        isIdent(n.init.argument.callee, 'exitsWithin') &&
        n.init.argument.arguments.length >= 2 &&
        isIdent(n.init.argument.arguments[0], 'exited'),
    ),
    'graceful = await exitsWithin(exited, timeout)',
  )
  const timeoutArg = exitsDeclHit.node.init.argument.arguments[1]
  edits.push({
    start: timeoutArg.start,
    end: timeoutArg.start,
    text: '(globalThis.__DSH_WS_V6_QUICK_STOP__?.() ? 500 : (',
  })
  edits.push({
    start: timeoutArg.end,
    end: timeoutArg.end,
    text: '))',
  })

  // 5. createWindow() 中主窗口自动注入 --dsh-hall-view=main（无需改 preload-app.cjs！）
  const createWinHit = requireOne(
    findAll(ast, (n, p) => p === ast && n.type === 'FunctionDeclaration' && isIdent(n.id, 'createWindow')),
    'function createWindow',
  )
  const webPrefPropHit = requireOne(
    findAll(
      createWinHit.node,
      n =>
        n.type === 'Property' &&
        !n.computed &&
        isIdent(n.key, 'webPreferences') &&
        n.value?.type === 'ObjectExpression',
    ),
    'createWindow.webPreferences',
  )
  const wpObj = webPrefPropHit.node.value
  const primaryParam = createWinHit.node.params[2]
  const primaryName =
    primaryParam?.type === 'AssignmentPattern' && primaryParam.left?.type === 'Identifier'
      ? primaryParam.left.name
      : primaryParam?.type === 'Identifier'
        ? primaryParam.name
        : 'primary'
  edits.push({
    start: wpObj.end - 1,
    end: wpObj.end - 1,
    text: `, ...(${primaryName} && globalThis.__DSH_WS_V6_HALL__ ? { additionalArguments: ["--dsh-hall-view=main"] } : {})`,
  })

  // 6. DesktopTray 托盘菜单项：在含 label: messages.openApplication 的菜单对象后拼接大厅子菜单
  const trayMenuItemHit = requireOne(
    findAll(
      ast,
      (n, p) =>
        p?.type === 'ArrayExpression' &&
        n.type === 'ObjectExpression' &&
        n.properties.some(
          prop =>
            prop.type === 'Property' &&
            !prop.computed &&
            isIdent(prop.key, 'label') &&
            isMember(prop.value, 'messages', 'openApplication'),
        ),
    ),
    'DesktopTray.openApplicationMenuItem',
  )
  edits.push({
    start: trayMenuItemHit.node.end,
    end: trayMenuItemHit.node.end,
    text: ', ...(globalThis.__DSH_WS_V6_HALL__?.menu() ?? [])',
  })

  // 7. 定位顶层 async function main()，以下所有锚点均严格限定在 main() 体内
  const mainHit = requireOne(
    findAll(ast, (n, p) => p === ast && n.type === 'FunctionDeclaration' && n.async && isIdent(n.id, 'main')),
    'async function main()',
  )
  const mainBody = mainHit.node.body
  edits.push({
    start: mainBody.start + 1,
    end: mainBody.start + 1,
    text: '\n\tlet dshHall;\n\tglobalThis.__DSH_WS_V6_QUICK_STOP__ = () => Boolean(dshHall?.stopping && !requireCleanStop && !quitting);\n',
  })

  // 7a. hostEnvironment 展开处合并 dshHall?.mainEnv
  const hostEnvSpread = requireOne(
    findAll(mainBody, n => n.type === 'SpreadElement' && isIdent(n.argument, 'hostEnvironment')),
    '...hostEnvironment',
  )
  edits.push({
    start: hostEnvSpread.node.end,
    end: hostEnvSpread.node.end,
    text: ', ...dshHall?.mainEnv',
  })

  // 7b. inspectQuit: () => host.inspectQuit() 所属对象暴露 get pid()
  const inspectQuitProp = requireOne(
    findAll(
      mainBody,
      n =>
        n.type === 'Property' &&
        !n.computed &&
        isIdent(n.key, 'inspectQuit') &&
        n.value?.type === 'ArrowFunctionExpression' &&
        n.value.body?.type === 'CallExpression' &&
        isMember(n.value.body.callee, 'host', 'inspectQuit'),
    ),
    'hostWrapper.inspectQuit',
  )
  edits.push({
    start: inspectQuitProp.node.end,
    end: inspectQuitProp.node.end,
    text: ', get pid() { return host.child?.pid; }',
  })

  // 7c. const currentDialogWindow = () => <expr>
  const dialogWinHit = requireOne(
    findAll(
      mainBody,
      n =>
        n.type === 'VariableDeclarator' &&
        isIdent(n.id, 'currentDialogWindow') &&
        n.init?.type === 'ArrowFunctionExpression',
    ),
    'const currentDialogWindow',
  )
  const dwBody = dialogWinHit.node.init.body
  edits.push({
    start: dwBody.start,
    end: dwBody.start,
    text: 'dshHall?.visibleWindow() ?? (',
  })
  edits.push({
    start: dwBody.end,
    end: dwBody.end,
    text: ')',
  })

  // 7d. backend.host?.inspectQuit() 包装
  const backendInspectQuitHit = requireOne(
    findAll(
      mainBody,
      n =>
        n.type === 'ChainExpression' &&
        n.expression?.type === 'CallExpression' &&
        n.expression.callee?.type === 'MemberExpression' &&
        isIdent(n.expression.callee.property, 'inspectQuit') &&
        isMember(n.expression.callee.object, 'backend', 'host'),
    ),
    'backend.host?.inspectQuit()',
  )
  edits.push({
    start: backendInspectQuitHit.node.start,
    end: backendInspectQuitHit.node.start,
    text: '(dshHall ? dshHall.inspectQuit(',
  })
  edits.push({
    start: backendInspectQuitHit.node.end,
    end: backendInspectQuitHit.node.end,
    text: `) : ${cleanSource.slice(backendInspectQuitHit.node.start, backendInspectQuitHit.node.end)})`,
  })

  // 7e. mainWindow = createMainWindow();（冷启初始化 dshHall，若激活则拦截首开主窗口）
  const initMainWinStmt = requireOne(
    findAll(
      mainBody,
      n =>
        n.type === 'ExpressionStatement' &&
        n.expression?.type === 'AssignmentExpression' &&
        isIdent(n.expression.left, 'mainWindow') &&
        n.expression.right?.type === 'CallExpression' &&
        isIdent(n.expression.right.callee, 'createMainWindow'),
    ),
    'mainWindow = createMainWindow()',
  )
  const connectCode = `
  if (app.isPackaged && process.platform === "win32" && tray && !raiseAfterUpdate && typeof globalThis.__DSH_WS_V6_INIT_HALL__ === "function") {
    try {
      dshHall = await globalThis.__DSH_WS_V6_INIT_HALL__({
        BrowserWindow, WebContentsView, ipcMain, session, dialog, appPreload,
        mainHome: resolveDshHome(), installAnchor: join(resources.dsh, "package.json"), executablePath: resources.node,
        logsDir: app.getPath("logs"),
        mainWindow: () => mainWindow, primary: () => welcomeWindow ?? mainWindow,
        busy: () => quitting || shuttingDown || shellInstallerOwnsQuit || sessionEnding || requireCleanStop || recovery.active,
        blocked: () => isMandatory() || updateState.phase === "installing" || Boolean(workspaceRecovery),
        mandatory: isMandatory, policyFocus: () => mandatoryUI?.focus(),
        closeWindow: hide => backgroundNotice.close(hide),
        sessionEnd: () => { sessionEnding = true; },
        relabel: () => tray?.relabel(), onFocus: automaticCheck,
        quit: () => app.quit(), locale: () => locale.id,
        facts: () => backend.host ? { pid: backend.host.pid, origin: new URL(hostUrl).origin } : null,
        async start(show) {
          if (!show) {
            startup ??= backend.start(async () => {
              await Promise.all([manager.applyRelease(), prepareHostEnvironment()]);
            }).finally(() => { startup = void 0; });
            await startup;
          } else if (mainWindow && !mainWindow.isDestroyed() && backend.host) {
            const front = welcomeWindow ?? mainWindow;
            if (front.isMinimized()) front.restore();
            front.show(); front.focus();
          } else {
            mainWindow ??= createMainWindow();
            mandatoryUI?.sync();
            await reconcileBackend();
          }
        },
        async stop() {
          const stopping = backend.stop();
          stopAccount?.(); stopAccount = void 0;
          if (welcomeWindow && !welcomeWindow.isDestroyed()) welcomeWindow.destroy();
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy();
          enteredWorkspace = false;
          refreshApplicationMenu();
          try { await Promise.all([stopping, platformView.closeAndWait()]); }
          finally {
            navigation = hostUrl = hostCookie = welcomeBackend = previousAccountStatus = void 0;
            injections = []; analyticsEnabled = false;
          }
        },
      });
      globalThis.__DSH_WS_V6_HALL__ = dshHall;
    } catch {
      globalThis.__DSH_WS_V6_BYPASS__ = true;
      dshHall = globalThis.__DSH_WS_V6_HALL__ = void 0;
      console.warn("desktop: v6 hall adapter init failed, using official startup");
    }
  }
  if (!dshHall) `
  edits.push({
    start: initMainWinStmt.node.start,
    end: initMainWinStmt.node.start,
    text: connectCode,
  })

  // 7f. await reconcileBackend().catch(() => void 0);（启动独立大厅，失败则保底进官方主界面）
  const reconcileStmt = requireOne(
    findAll(
      mainBody,
      n =>
        n.type === 'ExpressionStatement' &&
        n.expression?.type === 'AwaitExpression' &&
        findAll(n.expression, sub => sub.type === 'CallExpression' && isIdent(sub.callee, 'reconcileBackend')).length === 1,
    ),
    'await reconcileBackend()',
  )
  edits.push({
    start: reconcileStmt.node.start,
    end: reconcileStmt.node.start,
    text: `if (dshHall) {
    try { await dshHall.boot(); }
    catch {
      console.warn("desktop: v6 hall boot failed, using official startup");
      globalThis.__DSH_WS_V6_BYPASS__ = true;
      const failedHall = dshHall;
      dshHall = globalThis.__DSH_WS_V6_HALL__ = void 0;
      if (!quitting) mainWindow ??= createMainWindow();
      await failedHall.close(false).catch(() => {});
    }
  }
  if (!dshHall) `,
  })

  // 7g. focusPrimaryWindow 赋值的函数体内 if (isMandatory()) { ... } 之后
  const focusAssignHit = requireOne(
    findAll(
      mainBody,
      n =>
        n.type === 'AssignmentExpression' &&
        isIdent(n.left, 'focusPrimaryWindow') &&
        n.right?.type === 'ArrowFunctionExpression' &&
        n.right.body?.type === 'BlockStatement',
    ),
    'focusPrimaryWindow = () => {...}',
  )
  const focusMandatoryIf = requireOne(
    findAll(
      focusAssignHit.node.right.body,
      n => n.type === 'IfStatement' && n.test?.type === 'CallExpression' && isIdent(n.test.callee, 'isMandatory'),
    ),
    'focusPrimaryWindow.isMandatory',
  )
  edits.push({
    start: focusMandatoryIf.node.end,
    end: focusMandatoryIf.node.end,
    text: '\n\t\tif (dshHall?.focusCurrent()) return;',
  })

  // 7h. mandatoryPolicy 状态回调（含 policyAuthenticationQueued = false 与 state.blocking）
  const policyCallbackHit = requireOne(
    findAll(
      mainBody,
      n =>
        n.type === 'ArrowFunctionExpression' &&
        n.body?.type === 'BlockStatement' &&
        findAll(n.body, sub => sub.type === 'AssignmentExpression' && isIdent(sub.left, 'policyAuthenticationQueued') && sub.right?.value === false).length === 1 &&
        findAll(n.body, sub => isMember(sub, 'state', 'blocking')).length >= 1,
    ),
    'mandatoryPolicy.stateCallback',
  )
  const policyAuthStmt = requireOne(
    findAll(
      policyCallbackHit.node.body,
      n =>
        n.type === 'IfStatement' &&
        findAll(n, sub => sub.type === 'AssignmentExpression' && isIdent(sub.left, 'policyAuthenticationQueued')).length === 1,
    ),
    'mandatoryPolicy.authResetStmt',
  )
  edits.push({
    start: policyAuthStmt.node.end,
    end: policyAuthStmt.node.end,
    text: '\n\t\t\tif (state.blocking && !wasBlocking) dshHall?.policy().catch(error => reportFatal(error, "main"));',
  })

  // 7i. await workspaceRecovery; 后
  const recoveryStmt = requireOne(
    findAll(
      mainBody,
      n =>
        n.type === 'ExpressionStatement' &&
        n.expression?.type === 'AwaitExpression' &&
        isIdent(n.expression.argument, 'workspaceRecovery'),
    ),
    'await workspaceRecovery',
  )
  edits.push({
    start: recoveryStmt.node.end,
    end: recoveryStmt.node.end,
    text: '\n\t\tif (dshHall) await dshHall.ensureOfficial();',
  })

  const isJournalActionCall = (expr, actionName) => {
    const call = expr?.type === 'ChainExpression' ? expr.expression : expr
    return (
      call?.type === 'CallExpression' &&
      call.callee?.type === 'MemberExpression' &&
      isIdent(call.callee.object, 'updateJournal') &&
      isIdent(call.callee.property, 'action') &&
      isStringLiteral(call.arguments[0], actionName)
    )
  }

  // 7j. updateJournal?.action("install-confirmed"); 前
  const installConfirmedStmt = requireOne(
    findAll(
      mainBody,
      n => n.type === 'ExpressionStatement' && isJournalActionCall(n.expression, 'install-confirmed'),
    ),
    'updateJournal.install-confirmed',
  )
  edits.push({
    start: installConfirmedStmt.node.start,
    end: installConfirmedStmt.node.start,
    text: 'if (dshHall) { await dshHall.close(true); dshHall = globalThis.__DSH_WS_V6_HALL__ = void 0; }\n\t\t\t',
  })

  // 7k. finishQuit 的 Promise.all([... backend.close().then(...) ...]) 追加 dshHall.close(true)
  const backendCloseElem = requireOne(
    findAll(
      mainBody,
      (n, p) =>
        p?.type === 'ArrayExpression' &&
        n.type === 'CallExpression' &&
        n.callee?.type === 'MemberExpression' &&
        isIdent(n.callee.property, 'then') &&
        n.callee.object?.type === 'CallExpression' &&
        isMember(n.callee.object.callee, 'backend', 'close'),
    ),
    'finishQuit.backend.close().then(...)',
  )
  edits.push({
    start: backendCloseElem.node.start,
    end: backendCloseElem.node.start,
    text: '...(dshHall ? [dshHall.close(true)] : []), ',
  })

  // 7l. app.on("window-all-closed", () => { ... })
  const winAllClosedHit = requireOne(
    findAll(
      mainBody,
      n =>
        n.type === 'CallExpression' &&
        isMember(n.callee, 'app', 'on') &&
        isStringLiteral(n.arguments[0], 'window-all-closed') &&
        n.arguments[1]?.body?.type === 'BlockStatement',
    ),
    'app.on("window-all-closed")',
  )
  edits.push({
    start: winAllClosedHit.node.arguments[1].body.start + 1,
    end: winAllClosedHit.node.arguments[1].body.start + 1,
    text: '\n\t\tif (quitting && dshHall) return;',
  })

  // 7m. quitConfirmation 取消后 if (!enteredWorkspace && !recovery.active) showWelcome()...
  const quitShowWelcomeIf = requireOne(
    findAll(
      mainBody,
      n =>
        n.type === 'IfStatement' &&
        n.test?.type === 'LogicalExpression' &&
        n.test.operator === '&&' &&
        findAll(n.test, sub => isIdent(sub, 'enteredWorkspace')).length === 1 &&
        findAll(n.test, sub => isMember(sub, 'recovery', 'active')).length === 1 &&
        findAll(n.consequent, sub => sub.type === 'CallExpression' && isIdent(sub.callee, 'showWelcome')).length === 1,
    ),
    'quitCancel.showWelcome',
  )
  edits.push({
    start: quitShowWelcomeIf.node.start,
    end: quitShowWelcomeIf.node.start,
    text: 'if (dshHall && !enteredWorkspace) { dshHall.focusCurrent(); return; }\n\t\t\t',
  })

  // 7n. welcomeWindow closed 回调中的 if (enteredWorkspace || recovery.active) return;
  const welcomeClosedIf = requireOne(
    findAll(
      mainBody,
      n =>
        n.type === 'IfStatement' &&
        n.test?.type === 'LogicalExpression' &&
        n.test.operator === '||' &&
        isIdent(n.test.left, 'enteredWorkspace') &&
        isMember(n.test.right, 'recovery', 'active') &&
        n.consequent?.type === 'ReturnStatement',
    ),
    'welcomeClosed.guard',
  )
  edits.push({
    start: welcomeClosedIf.node.start,
    end: welcomeClosedIf.node.start,
    text: 'if (dshHall?.stopping) return;\n\t\t\t\t',
  })

  // 7o. window.on("focus", automaticCheck); 后追加 mainFocused 通知
  const winFocusStmt = requireOne(
    findAll(
      mainBody,
      n =>
        n.type === 'ExpressionStatement' &&
        n.expression?.type === 'CallExpression' &&
        isMember(n.expression.callee, 'window', 'on') &&
        isStringLiteral(n.expression.arguments[0], 'focus') &&
        isIdent(n.expression.arguments[1], 'automaticCheck'),
    ),
    'window.on("focus", automaticCheck)',
  )
  edits.push({
    start: winFocusStmt.node.end,
    end: winFocusStmt.node.end,
    text: '\n\t\twindow.on("focus", () => dshHall?.mainFocused());',
  })

  // 7p. reconcileBackend 内的 await backend.start(async () => { ... }); 前防停止重入
  const backendStartStmt = requireOne(
    findAll(
      mainBody,
      n =>
        n.type === 'ExpressionStatement' &&
        n.expression?.type === 'AwaitExpression' &&
        n.expression.argument?.type === 'CallExpression' &&
        isMember(n.expression.argument.callee, 'backend', 'start'),
    ),
    'reconcileBackend.backend.start',
  )
  edits.push({
    start: backendStartStmt.node.start,
    end: backendStartStmt.node.start,
    text: 'if (dshHall?.stopping) return;\n\t\t\t',
  })

  // 7q. updateJournal?.action("workspace-failed"); 后上报启动失败
  const wsFailedStmt = requireOne(
    findAll(
      mainBody,
      n => n.type === 'ExpressionStatement' && isJournalActionCall(n.expression, 'workspace-failed'),
    ),
    'updateJournal.workspace-failed',
  )
  edits.push({
    start: wsFailedStmt.node.end,
    end: wsFailedStmt.node.end,
    text: '\n\t\t\tif (dshHall?.failed("startup", error)) throw error;',
  })

  const woven = applyEdits(cleanSource, edits)
  return { source: woven, anchorCount: edits.length, mode }
}
