// Desktop adapter v6: single-line tail bootstrap hook + in-memory AST weaving.
// Zero edits to package.json and preload-app.cjs; coexists cleanly with other
// heavy desktop patches (such as Purge) and upgrades without repatching host.
import { findBootstrapIfRange, weaveMainJsSource } from './v6-weaver.js'

export const REVISION = 6
export const BEGIN = '/* <<< dsh-workspaces:desktop-patch:start >>> */'
export const END = '/* <<< dsh-workspaces:desktop-patch:end >>> */'
const tag = `/* dsh-workspaces-patch-rev:${REVISION} */`
const wrap = code => `${BEGIN}${tag}${code}${END}`

// Pure in-memory Node 24 loader hook injected ONLY when falling back to official
// startup due to a broken/missing workspaces plugin or explicit official escape.
// Skips dsh-isolated-workspaces via official skippedBundles without touching
// profiles/desktop/package.json or disabling any other third-party plugin.
export const BYPASS_HOOK_SOURCE = [
  'import { registerHooks } from "node:module";',
  'const PKG = "dsh-isolated-workspaces";',
  'const STUB = "data:text/javascript,export const name=%22dsh-isolated-workspaces%22;export function apply(){}";',
  'registerHooks({',
  '  resolve(specifier, ctx, nextResolve) {',
  '    if (specifier === PKG || specifier.startsWith(PKG + "/")) return { url: STUB, shortCircuit: true };',
  '    return nextResolve(specifier, ctx);',
  '  },',
  '  load(url, ctx, nextLoad) {',
  '    const res = nextLoad(url, ctx);',
  '    if (url.endsWith("/@deepseek-ai/dsh-app-boot/lib/index.js") && res.source) {',
  '      const src = typeof res.source === "string" ? res.source : Buffer.from(res.source).toString("utf8");',
  '      const needle = "for (const packageName of bundles) try {";',
  '      if (src.includes(needle)) {',
  '        return { ...res, source: src.replace(needle, needle + " if (packageName === \x27dsh-isolated-workspaces\x27) throw new Error(\x27bypassed by desktop fallback\x27);") };',
  '      }',
  '    }',
  '    return res;',
  '  },',
  '});',
].join('\n')
export const BYPASS_HOOK_DATA_URL = `data:text/javascript;base64,${Buffer.from(BYPASS_HOOK_SOURCE, 'utf8').toString('base64')}`

// Legacy compatibility export; v6 verifies compatibility via AST weaving instead
// of locking out newer official RC/minor releases.
export const desktopBuilds = Object.freeze(['0.3.0-rc.4', '0.3.0-rc.5'])

export function assertDesktopBuild(pkg) {
  if (pkg?.name !== '@deepseek-ai/dsh-desktop' || pkg?.main !== 'lib/main.js') {
    throw Error('独立大厅仅适配 @deepseek-ai/dsh-desktop（入口 lib/main.js），未改动桌面。')
  }
}

export function stripPatchedSource(source, kind = 'main') {
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const block = `${esc(BEGIN)}[\\s\\S]*?${esc(END)}`
  if (source.split(BEGIN).length !== source.split(END).length) throw Error('桌面增强标记残缺，请用完整备份还原。')
  if (source.includes(`${BEGIN}/* dsh-workspaces-patch-rev:`)) {
    const stripped = source.replace(new RegExp(block, 'g'), '')
    if (stripped.includes(BEGIN) || stripped.includes(END)) throw Error('桌面增强标记顺序异常。')
    return stripped
  }
  // rev 1–3 put extra newlines outside the block. Inline tray fragments
  // must retain both their surrounding whitespace and the next menu item.
  if (kind === 'preload') {
    source = source.replace(new RegExp(`^${block}\\r?\\n\\r?\\n`), '')
    source = source.replace(new RegExp(`\\r?\\n\\r?\\n${block}\\r?\\n\\r?\\n$`), '')
  } else source = source.replace(new RegExp(`\\r?\\n${block}\\r?\\n`, 'g'), '')
  return source.replace(new RegExp(block, 'g'), '')
}

/**
 * 构造插入官方 `main.js` 末尾 `claimDesktopSingleInstance` 前的唯一 1 处自举尾钩：
 * - 零依赖 `main.js` 内部任何局部变量名，仅用 `globalThis`/`process`/`import.meta.url` 与 Node 内置模块；
 * - 正常路径动态加载插件目录内 `lib/hall/v6-boot.js` 在内存中完成 AST 织入；
 * - 若插件目录被删/损坏或主动传 `--dsh-official-start`/`DSH_HALL_OFF=1`，内置自包含 `catch` 保底路径
 *   通过 Node 24 `registerHooks` 仅在内存中为子进程 Host 注入 `BYPASS_HOOK_DATA_URL`，保证官方纯净启动。
 */
function buildV6TailHook() {
  const bypassUrlLit = JSON.stringify(BYPASS_HOOK_DATA_URL)
  // 避免尾钩自身字面包含 BEGIN/END 哨兵串，保证 stripPatchedSource 100% 可逆剥离
  const beginExpr = '["/* <<< ","dsh-workspaces:desktop-patch:start >>> */"].join("")'
  const endExpr = '["/* <<< ","dsh-workspaces:desktop-patch:end >>> */"].join("")'
  const code = `if(!globalThis.__DSH_WS_V6_WOVEN__){let _handled=false;const _esc=process.env.DSH_HALL_OFF==="1"||process.argv.includes("--dsh-official-start");try{const [_fs,_p,_os,_u]=await Promise.all([import("node:fs"),import("node:path"),import("node:os"),import("node:url")]);const _h=process.env.DSH_HOME||_p.join(_os.homedir(),".dsh");const _prof=_p.join(_h,"profiles",process.env.DSH_PROFILE||(_fs.existsSync(_p.join(_h,"profiles","xworkmate-distro"))?"xworkmate-distro":"desktop"));const _b=JSON.parse(_fs.readFileSync(_p.join(_prof,"package.json"),"utf8")).dsh?.profile?.bundles;if(Array.isArray(_b)&&_b.includes("dsh-isolated-workspaces")&&_b.includes("@deepseek-ai/dsh-desktop-host")){const _r=_fs.realpathSync(_p.join(_prof,"node_modules","dsh-isolated-workspaces"));const _e=_fs.realpathSync(_p.join(_r,"lib","hall","v6-boot.js"));if(JSON.parse(_fs.readFileSync(_p.join(_r,"package.json"),"utf8")).name==="dsh-isolated-workspaces"&&_e===_p.join(_r,"lib","hall","v6-boot.js")){const _m=await import(_u.pathToFileURL(_e).href);_handled=Boolean(await _m.bootDesktop({mainUrl:import.meta.url}));}}}catch{console.warn("desktop: v6 hall boot unavailable, activating built-in official fallback");}if(!_handled&&(_esc||!globalThis.__DSH_WS_V6_WOVEN__)){try{const [_fs,_u,_mod]=await Promise.all([import("node:fs"),import("node:url"),import("node:module")]);let _s=_fs.readFileSync(_u.fileURLToPath(import.meta.url),"utf8");const _bg=${beginExpr},_ed=${endExpr},_i=_s.indexOf(_bg),_j=_s.indexOf(_ed);if(_i>=0&&_j>_i)_s=_s.slice(0,_i)+_s.slice(_j+_ed.length);_s=_s.replace(/app\\.setAppLogsPath\\(\\);/,"void 0;").replace(/protocol\\.registerSchemesAsPrivileged\\(\\[[\\s\\S]*?\\]\\);/,"void 0;").replace("const child = spawn(this.node, [","const child = spawn(this.node, [\\"--import\\", "+${bypassUrlLit}+", ");_mod.registerHooks({load(u,c,n){if(typeof u==="string"&&u.includes("dsh-ws-v6-fallback=1"))return{format:"module",source:_s,shortCircuit:true};return n(u,c);}});globalThis.__DSH_WS_V6_WOVEN__=true;await import(import.meta.url+"?dsh-ws-v6-fallback=1");_handled=true;}catch{console.warn("desktop: v6 built-in fallback unavailable, continuing direct official startup");}}if(_handled)globalThis.__DSH_WS_V6_HANDLED__=true;}if(!globalThis.__DSH_WS_V6_HANDLED__)`
  return wrap(code)
}

/**
 * v6 不再修改官方 `preload-app.cjs`（主窗口改走 `session.registerPreloadScript` + `preload-bridge.cjs`）。
 * 若检测到旧版 rev.1–rev.5 留下的补丁标记，则自动剥离还原为干净官方文件。
 */
export function patchPreloadSource(source, opts = {}) {
  const cleanSource = stripPatchedSource(source, 'preload')
  if (!opts.force && cleanSource === source) return { changed: false, source, cleanSource }
  return { changed: cleanSource !== source, source: cleanSource, cleanSource }
}

/**
 * 仅在官方 `main.js` 末尾 `claimDesktopSingleInstance` 启动入口前插入唯一 1 处 rev.6 尾钩，
 * 并提前在内存中做一次 AST 试织入，确保当前文件（含第三方补丁）可被安全织入。
 */
export function patchMainJsSource(source, opts = {}) {
  const cleanSource = stripPatchedSource(source, 'main')
  const tailHook = buildV6TailHook()
  if (!opts.force && source.includes(BEGIN + tag) && source === insertTailHook(cleanSource, tailHook)) {
    // 仍校验当前 cleanSource 可通过 AST 试织入（防止第三方补丁改坏核心语义点）
    weaveMainJsSource(cleanSource, { mode: 'hall', bypassHookDataUrl: BYPASS_HOOK_DATA_URL })
    return { changed: false, source, cleanSource }
  }
  weaveMainJsSource(cleanSource, { mode: 'hall', bypassHookDataUrl: BYPASS_HOOK_DATA_URL })
  const out = insertTailHook(cleanSource, tailHook)
  if (stripPatchedSource(out, 'main') !== cleanSource) throw Error('桌面适配器可逆校验失败。')
  return { changed: out !== source, source: out, cleanSource }
}

function insertTailHook(cleanSource, tailHook) {
  const range = findBootstrapIfRange(cleanSource)
  return cleanSource.slice(0, range.start) + tailHook + cleanSource.slice(range.start)
}
