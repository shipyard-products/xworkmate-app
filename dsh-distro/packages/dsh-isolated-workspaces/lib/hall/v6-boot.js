/**
 * 桌面补丁 v6 运行期引导器（`lib/hall/v6-boot.js`）。
 *
 * 由官方 `main.js` 末尾唯一 1 处自举尾钩动态加载（完全驻留在插件目录内）：
 * - 升级插件时自动更新织入逻辑，无需重新给官方桌面端打补丁；
 * - 实时读取磁盘最新 `main.js`（兼容 Purge 等任意深度第三方补丁改动）并在内存中做 AST 织入；
 * - 按 `sha256(cleanMain) + WEAVER_VERSION` 做持久化织入缓存，冷启动额外耗时 < 5ms；
 * - 通过 Electron 44 原生 `session.defaultSession.registerPreloadScript` 注册沙箱预加载桥
 *   `lib/hall/preload-bridge.cjs`，彻底实现官方 `preload-app.cjs` 磁盘 0 字节改动；
 * - 任一步失败均安全返回 `false`，由尾钩自动降级到内置保底/官方纯净启动。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'
import { BYPASS_HOOK_DATA_URL, stripPatchedSource } from './desktop-patch.js'
import { WEAVER_VERSION, weaveMainJsSource } from './v6-weaver.js'
import { createDesktop } from './desktop.js'

const PRELOAD_BRIDGE_PATH = fileURLToPath(new URL('./preload-bridge.cjs', import.meta.url))

function resolveMainHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
}

function cacheFilePath() {
  return path.join(resolveMainHome(), 'plugin-data', 'dsh-isolated-workspaces', 'v6-weave-cache.json')
}

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex')
}

function readCachedWoven(key) {
  try {
    const file = cacheFilePath()
    const st = fs.lstatSync(file, { throwIfNoEntry: false })
    if (!st || !st.isFile() || st.size > 8 * 1024 * 1024) return null
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (doc?.key === key && typeof doc.source === 'string' && doc.source.length > 0) return doc.source
  } catch {}
  return null
}

function writeCachedWoven(key, source) {
  try {
    const file = cacheFilePath()
    const dir = path.dirname(file)
    fs.mkdirSync(dir, { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify({ key, weaverVersion: WEAVER_VERSION, at: new Date().toISOString(), source }), 'utf8')
    fs.renameSync(tmp, file)
  } catch {}
}

let preloadRegistered = false
function registerMainSessionPreload(sessionMod) {
  if (preloadRegistered || !sessionMod?.defaultSession) return
  const def = sessionMod.defaultSession
  if (typeof def.registerPreloadScript === 'function') {
    def.registerPreloadScript({ type: 'frame', filePath: PRELOAD_BRIDGE_PATH })
    preloadRegistered = true
    return
  }
  if (typeof def.setPreloads === 'function' && typeof def.getPreloads === 'function') {
    const existing = def.getPreloads() || []
    if (!existing.includes(PRELOAD_BRIDGE_PATH)) {
      def.setPreloads([...existing, PRELOAD_BRIDGE_PATH])
    }
    preloadRegistered = true
  }
}

/**
 * 供 `main.js` 末尾单行尾钩调用的总入口。
 *
 * @param {object} params
 * @param {string} params.mainUrl `import.meta.url`（指向 `resources/app/lib/main.js` 或 `app.asar/lib/main.js`）
 * @returns {Promise<boolean>} 返回 `true` 表示已完整接管启动；返回 `false` 表示需退回官方/保底路径
 */
export async function bootDesktop({ mainUrl } = {}) {
  if (typeof mainUrl !== 'string' || !mainUrl.startsWith('file:')) return false
  if (globalThis.__DSH_WS_V6_WOVEN__) return false

  const officialEscape = process.env.DSH_HALL_OFF === '1' || process.argv.includes('--dsh-official-start')
  const mode = officialEscape ? 'bypass' : 'hall'

  let rawSource
  try {
    rawSource = fs.readFileSync(fileURLToPath(mainUrl), 'utf8')
  } catch (err) {
    console.warn('desktop: v6 failed to read main.js:', err?.message || err)
    return false
  }

  let cleanSource
  try {
    cleanSource = stripPatchedSource(rawSource, 'main')
  } catch (err) {
    console.warn('desktop: v6 failed to strip boot marker:', err?.message || err)
    return false
  }

  const cacheKey = `${mode}:v${WEAVER_VERSION}:${sha256(cleanSource)}:${sha256(BYPASS_HOOK_DATA_URL)}`
  let wovenSource = readCachedWoven(cacheKey)
  if (!wovenSource) {
    try {
      const woven = weaveMainJsSource(cleanSource, { mode, bypassHookDataUrl: BYPASS_HOOK_DATA_URL })
      wovenSource = woven.source
      writeCachedWoven(cacheKey, wovenSource)
    } catch (err) {
      console.warn('desktop: v6 AST weave unavailable, falling back to official startup:', err?.message || err)
      return false
    }
  }

  const queryToken = `dsh-ws-v6=${mode}`
  if (mode === 'hall') {
    globalThis.__DSH_WS_V6_INIT_HALL__ = async (native) => {
      registerMainSessionPreload(native.session)
      return createDesktop({
        ...native,
        // 大厅与空间视图直接使用插件自带的独立 preload-bridge.cjs，零依赖官方 preload-app.cjs
        appPreload: PRELOAD_BRIDGE_PATH,
      })
    }
  } else {
    globalThis.__DSH_WS_V6_BYPASS__ = true
  }

  registerHooks({
    load(url, ctx, nextLoad) {
      if (typeof url === 'string' && url.includes(queryToken)) {
        return { format: 'module', source: wovenSource, shortCircuit: true }
      }
      return nextLoad(url, ctx)
    },
  })

  globalThis.__DSH_WS_V6_WOVEN__ = true
  try {
    await import(`${mainUrl}?${queryToken}`)
    return true
  } catch (err) {
    console.warn('desktop: v6 woven main execution failed, falling back:', err?.message || err)
    globalThis.__DSH_WS_V6_WOVEN__ = false
    globalThis.__DSH_WS_V6_HALL__ = undefined
    return false
  }
}

export default { bootDesktop, PRELOAD_BRIDGE_PATH }
