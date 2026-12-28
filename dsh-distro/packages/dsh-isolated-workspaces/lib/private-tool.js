// Space-owned JS is trusted Host code, not a JS sandbox. Approval is collected
// by the UI / workspace_extensions before dispatch. Never join allowedLocalTools:
// that list belongs to the global library and its isolated physical copies.
import fs from 'node:fs'
import path from 'node:path'
import { shortHash } from './fs-utils.js'
import { installLocalToolsLoader, resolveLocalToolsDir, resolveSpaceLocalToolsDir } from './local-tools-loader.js'
import { nativeText as t } from './native-language.js'

const NAME = /^spacejs_[a-z][a-z0-9_-]{0,55}$/
const LIMIT = 256 * 1024
const errorText = (zh, en) => `${zh} / ${en}`
const unavailable = () => t('专属工具存储不可用或文件有改动。', 'Private tool storage unavailable or file changed.')
const storageError = () => errorText('专属工具存储不可用或文件有改动。', 'Private tool storage unavailable or file changed.')
const conflict = () => errorText('工具名冲突，请换一个名称。', 'Tool name already in use. Choose a different name.')
const failed = () => errorText('专属工具校验或注册失败，请检查导出名、execute 和依赖。', 'Private tool validation or registration failed. Check the export name, execute and dependencies.')
const stat = file => fs.lstatSync(file, { throwIfNoEntry: false })
const disabled = env => !!(env.policy.safeMode || env.config?.safeMode)

class ToolError extends Error {}
function requireValid(ok, message) {
  if (!ok) throw new ToolError(message || storageError())
}

function directory(policy) {
  const { spaceHome, spaceId, mainHome } = policy
  requireValid(spaceId && path.isAbsolute(spaceHome) && (!mainHome || path.relative(mainHome, spaceHome)))
  const dir = path.join(spaceHome, 'private-tools')
  for (const current of [spaceHome, dir]) {
    const st = stat(current)
    if (!st && current === dir) continue
    requireValid(st?.isDirectory() && !path.relative(current, fs.realpathSync.native(current)))
  }
  return dir
}

// A single exclusively-created file is both the source and its ownership record.
// The marker detects edits and accidental copies, not malicious Host code.
function marker(policy, name, code) {
  return `// dsh-private-tool-v1 ${shortHash(JSON.stringify([policy.spaceId, name, code]), 64)}\n`
}
function readOwned(policy, name) {
  requireValid(NAME.test(name))
  const file = path.join(directory(policy), `${name}.mjs`)
  const st = stat(file)
  requireValid(st?.isFile() && st.nlink === 1 && st.size <= LIMIT + 128)
  const bytes = fs.readFileSync(file)
  const text = bytes.toString('utf8')
  const code = text.slice(text.indexOf('\n') + 1)
  requireValid(code.trim() && Buffer.byteLength(code) <= LIMIT && bytes.equals(Buffer.from(marker(policy, name, code) + code)))
  return bytes
}

export function matchesOnlineTool(env,name,code) {
  try { return readOwned(env.policy,name).equals(Buffer.from(marker(env.policy,name,code)+code)) }
  catch { return false }
}

function inventory(policy) {
  const dir = directory(policy)
  if (!stat(dir)) return []
  return fs.readdirSync(dir).filter(file => file.endsWith('.mjs') && NAME.test(file.slice(0, -4))).sort().map(file => {
    const name = file.slice(0, -4)
    try { readOwned(policy, name); return { name, owned: true } }
    catch { return { name, owned: false } }
  })
}

// Only a new install consults the unselected library. Cold start and calls
// must not depend on its availability, including in physical-copy mode.
function shared(env, name) {
  const rec = env.policy.getSpaceRecord()
  requireValid(rec && !rec.archived && (!rec.id || rec.id === env.policy.spaceId))
  return rec.allowedLocalTools?.includes(name) || env.localToolsLoader?.getLoadedNames?.().includes(name)
}
function registered(svc, name) {
  const known = svc?.names?.()?.known
  if (known?.has?.(name) || known?.includes?.(name) || svc?.registered?.(name)) return true
  return known?.has || known?.includes || svc?.registered ? false : null
}
function checkFree(env, name, svc) {
  requireValid(!shared(env, name) && !registered(svc, name), conflict())
}

function list(env) {
  const loaded = new Set(env.privateLoader?.getLoadedNames() || [])
  const errors = env.privateLoader?.getErrors() || {}
  const items = inventory(env.policy).map(({ name, owned }) => ({
    name,
    description: owned ? t('本空间专属 JS 工具', 'Workspace-only JS tool') : unavailable(),
    state: !owned ? 'error' : disabled(env) ? 'disabled' : loaded.has(name) ? 'loaded' : errors[name] ? 'error' : 'saved',
    removable: owned && !disabled(env),
  }))
  return { ok: true, items, needsReload: false }
}

export function installPrivateLoader(env) {
  const { policy, ctx, toolGate } = env
  let closed = false, queue = Promise.resolve(), invalid = []
  const read = name => {
    requireValid(!closed && !disabled(env) && !shared(env, name))
    return readOwned(policy, name)
  }
  const loader = installLocalToolsLoader({
    ctx, mode: 'space', getToolsDir: () => directory(policy),
    getEnabledNames() {
      invalid = []
      if (disabled(env)) return []
      const names = []
      for (const { name, owned } of inventory(policy)) {
        if (owned && !shared(env, name)) names.push(name)
        else invalid.push(name)
      }
      return names
    },
    getRuntimeEnv() {
      const rec = policy.getSpaceRecord()
      return { spaceId: policy.spaceId, spaceName: rec?.name || policy.spaceName,
        primaryDir: rec?.primaryDir || policy.primaryDir, extraDirs: [...(rec?.extraDirs || policy.extraDirs || [])] }
    },
    managed: {
      read(name, svc) {
        checkFree(env, name, svc)
        return read(name)
      },
      checkRegistration(name, snapshot, svc) {
        requireValid(snapshot.equals(read(name)))
        checkFree(env, name, svc)
      },
      verifyRegistration(name, svc) { requireValid(registered(svc, name) !== false, failed()) },
      checkCall(name, snapshot, callCtx) {
        requireValid(snapshot.equals(read(name)))
        const sid = callCtx?.sessionId || callCtx?.agent?.session?.header?.id || ''
        const denied = toolGate?.computeDenySet?.(sid, callCtx?.agent)
        requireValid(denied instanceof Set && !denied.has(name))
      },
    },
  })
  function getErrors() {
    const errors = Object.fromEntries(Object.keys(loader.getErrors()).map(name => [name, failed()]))
    for (const name of invalid) errors[name] = storageError()
    return errors
  }
  function enqueue(work) {
    const current = queue.then(work)
    queue = current.catch(() => {})
    return current
  }
  async function refresh() {
    if (!closed) {
      await loader.sync()
      if (!closed) toolGate?.refreshAllAgents?.('private-tools')
    }
    return { loaded: loader.getLoadedNames(), errors: getErrors() }
  }
  const sync = () => enqueue(refresh)
  const off = ctx?.on?.('workspace/changed', () => { void sync().catch(() => {}) })
  return {
    sync, getErrors, getLoadedNames: loader.getLoadedNames,
    change: (args) => enqueue(async () => {
      requireValid(!closed && !disabled(env))
      const { name, code, action } = args
      requireValid(typeof name === 'string' && NAME.test(name) && ['install', 'remove'].includes(action))
      const dir = directory(policy), file = path.join(dir, `${name}.mjs`)
      if (action === 'remove') {
        readOwned(policy, name)
        fs.unlinkSync(file)
        await refresh()
        return
      }
      requireValid(typeof code === 'string' && code.trim() && Buffer.byteLength(code) <= LIMIT && Buffer.from(code).toString('utf8') === code,
        errorText('须提供不超过 256 KiB 的 UTF-8 JS 源码。', 'Provide UTF-8 JS source up to 256 KiB.'))
      const svc = ctx?.get?.('tools') || ctx?.tools
      requireValid(typeof svc?.register === 'function', failed())
      requireValid(!stat(file) && !stat(path.join(resolveSpaceLocalToolsDir(policy.spaceHome), `${name}.mjs`)) &&
        (!policy.mainHome || !stat(path.join(resolveLocalToolsDir(policy.mainHome), `${name}.mjs`))), conflict())
      checkFree(env, name, svc)
      if (!stat(dir)) fs.mkdirSync(dir, { mode: 0o700 })
      const bytes = Buffer.from(marker(policy, name, code) + code)
      fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 })
      try {
        const { loaded } = await refresh()
        requireValid(loaded.includes(name) && bytes.equals(read(name)), failed())
      } catch {
        // Never delete an edited file or a redirected path after awaiting import.
        try { if (bytes.equals(readOwned(policy, name))) fs.unlinkSync(file) }
        finally { await refresh() }
        throw new ToolError(failed())
      }
    }),
    dispose() {
      if (closed) return
      closed = true
      invalid = []
      loader.dispose()
      if (typeof off === 'function') off()
    },
  }
}

export async function privateTool(env, args) {
  try {
    if (args.action !== 'list') {
      requireValid(['install', 'remove'].includes(args.action) && typeof args.name === 'string' && NAME.test(args.name),
        errorText('工具名须以 spacejs_ 和小写字母开头，总长至多 64 位，仅限小写字母、数字、下划线和短横线。',
          'Use spacejs_ followed by a lowercase letter; up to 64 lowercase letters, digits, underscores or hyphens total.'))
      requireValid(env.privateLoader && !disabled(env), errorText('安全模式或专属加载器不可用。', 'Safe mode or private loader unavailable.'))
      await env.privateLoader.change(args)
    }
    return list(env)
  } catch (error) {
    if (error instanceof ToolError) throw error
    throw new ToolError(storageError())
  }
}
