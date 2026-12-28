import path from 'node:path'
import { readJsonSafe, readTextSafe } from './fs-utils.js'
import { getYamlModule } from './paths.js'

const HUB = 'dsh-session-hub'
const installations = new WeakMap()

function enabled(row) {
  return row?.disabled !== true && row?.enabled !== false && row?.config?.enabled !== false
}

// Cordis: pending (0) / loading (1) already reserve their endpoints. Ignore
// failed (3), disposed (4) and unloading (5) fibers. Standalone rows may omit it.
function liveFiber(fiber) {
  return fiber?.uid !== null && !(fiber?.state >= 3)
}

// During boot the Loader may still be composing entries. The *web profile*, not
// registry.plugins, dependencies, a desktop manifest or node_modules, is the fallback.
function profileNames(spaceHome) {
  const dir = path.join(spaceHome, 'profiles', 'web')
  const bundles = readJsonSafe(path.join(dir, 'package.json'), null)?.dsh?.profile?.bundles
  const byId = new Map()
  for (const name of Array.isArray(bundles) ? bundles : []) {
    if (typeof name === 'string') byId.set(name, { name })
  }
  const text = readTextSafe(path.join(dir, 'cordis.patch.yml'))
  if (text) {
    // Never evaluate expressions from the patch. The composed Loader knows
    // effective conditions, disabled parent groups and nonstandard entry ids.
    const docs = getYamlModule()?.parseDocument(text, { logLevel: 'silent' })
    const rows = docs && !docs.errors.length ? docs.toJS() : []
    for (const row of Array.isArray(rows) ? rows : []) {
      for (const item of Array.isArray(row?.insert) ? row.insert : []) {
        if (item?.name) byId.set(item.id || item.name, item)
      }
      const prev = byId.get(row?.id)
      if (prev) byId.set(row.id, { ...prev, ...row, config: { ...prev.config, ...row.config } })
    }
  }
  return new Set([...byId.values()].filter(enabled).map(row => row.name))
}

function activeNames(ctx, fallback) {
  const names = new Set(fallback)
  let loader
  try { loader = ctx.get?.('loader', false) } catch { /* standalone host */ }
  if (!loader && Object.hasOwn(ctx, 'loader')) loader = ctx.loader
  if (typeof loader?.entries === 'function') {
    const rows = new Map()
    for (const entry of loader.entries()) {
      const opts = entry?.options ?? entry
      if (!opts?.name) continue
      // Multiple rows may refer to one plugin. One active row wins; an
      // explicitly disabled row overrides a bundle still present on disk.
      const live = enabled(entry) && enabled(opts) && liveFiber(entry.fiber)
      rows.set(opts.name, live || rows.get(opts.name) === true)
    }
    for (const [name, live] of rows) live ? names.add(name) : names.delete(name)
  } else {
    for (const runtime of ctx.registry?.values?.() ?? []) {
      if (Array.from(runtime.fibers ?? []).some(liveFiber)) names.add(runtime.name)
    }
  }
  return names
}

export function isSpacePluginEnabled(ctx, spaceHome, name) {
  if (!ctx || !spaceHome || !path.isAbsolute(spaceHome)) return false
  return activeNames(ctx, profileNames(spaceHome)).has(name)
}

// Explicit dataDir alone is insufficient: the hub's legacy importer also reads
// dshHomePath/profileContext. Pin those lookups to this space, preserving native
// Cordis service resolution, injection, effects and ownership for child plugins.
function hubScope(ctx, home, fallback) {
  const localPath = (...parts) => {
    const target = path.resolve(home, ...parts)
    const rel = path.relative(home, target)
    if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) throw Error('Invalid hub path')
    return target
  }
  const overrides = {
    get(key, ...args) {
      if (key === 'dshHomePath') return localPath
      if (key === 'profileContext') return { home }
      if (key === 'loader') return {
        *entries() {
          for (const name of activeNames(ctx, fallback)) yield { options: { name } }
        },
      }
      return ctx.get?.(key, ...args)
    },
  }
  return typeof ctx.extend === 'function' ? ctx.extend(overrides) : Object.assign(Object.create(ctx), overrides)
}

const HUB_SELECTIONS = Object.freeze(['off', 'builtin', 'external', 'auto'])
/** Optional provider choice from instance policy: off | builtin | external | auto (default, legacy). */
export function normalizeHubSelection(value) {
  return HUB_SELECTIONS.includes(value) ? value : 'auto'
}

/**
 * Synchronous selection, asynchronous Cordis activation. Await .ready, then
 * check .mode/.status; pending service injections are not startup failures.
 * opts.selection: 'off' never starts anything; 'builtin' reserves no routes
 * if an external owner is active (status 'conflict'); 'external' never falls
 * back to builtin (status 'missing' when absent); 'auto' is the legacy default.
 */
export function installSessionHub({ ctx, spaceHome, safeMode = false, selection: rawSelection }) {
  // rc.4 injection proxies reject undeclared ctx.root, even for optional chaining.
  const selection = normalizeHubSelection(rawSelection)
  if (safeMode || selection === 'off') {
    const previous = installations.get(ctx?.get?.('webServer') ?? ctx)
    // Never own endpoints and never touch an external plugin; only release a
    // builtin fiber that this bridge started earlier on the same owner.
    const closing = (() => { try { return previous?.handle?.dispose?.() } catch { return undefined } })()
    return {
      selection,
      mode: 'off', status: 'off', provider: 'off',
      ready: Promise.resolve(closing).then(() => {}),
      dispose() { return Promise.resolve() },
    }
  }
  const owner = ctx?.get?.('webServer') ?? ctx
  const previous = installations.get(owner)
  let mode = 'off', fallback, home, externalHost = false
  const externalActive = () => {
    // Re-read the profile on every status check so an explicit 'external'
    // choice reports missing/ready from the current state, not a stale snapshot.
    try { return activeNames(ctx, profileNames(home)).has(HUB) } catch { return externalHost }
  }
  try {
    if (!ctx || !path.isAbsolute(spaceHome)) throw Error('Missing space host')
    home = path.resolve(spaceHome)
    fallback = profileNames(home)
    externalHost = activeNames(ctx, fallback).has(HUB)
    mode = selection === 'external' || externalHost ? 'external' : 'builtin'
    if (mode === 'builtin' && typeof ctx.plugin !== 'function') mode = 'error'
  } catch { mode = 'error' }
  if (previous && previous.ctx === ctx && previous.home === home && previous.handle.selection === selection && previous.handle.mode === mode && mode !== 'error') {
    return previous.handle
  }
  const barrier = previous?.handle.dispose()
  let fiber, closing, closed = false, listener, scheduled
  const fail = () => {
    if (closed) return
    mode = 'error'
    ctx?.logger?.warn?.('[workspaces] session hub activation failed')
  }
  const handle = {
    selection,
    get provider() { const m = this.mode; return m === 'builtin' ? 'builtin' : m },
    get mode() { return !closed && fiber?.state === 3 ? 'error' : mode },
    get status() {
      if (this.mode === 'external') return externalActive() ? (selection === 'builtin' ? 'conflict' : 'ready') : 'missing'
      if (this.mode !== 'builtin') return this.mode
      if (selection === 'builtin' && externalActive()) return 'conflict'
      return fiber && (fiber.state === 2 || fiber.state === undefined) ? 'ready' : 'pending'
    },
    ready: Promise.resolve(),
    dispose() {
      if (closed) return closing
      closed = true
      mode = 'off'
      clearImmediate(scheduled)
      if (typeof listener === 'function') listener()
      // Retain a shutdown barrier even if a caller starts a replacement before
      // awaiting dispose(). The new plugin must never compete for the same routes.
      closing = stop().finally(() => {
        if (installations.get(owner)?.handle === handle) installations.delete(owner)
      })
      return closing
    },
  }
  if (!home || mode === 'error') {
    handle.ready = barrier ?? handle.ready
    return handle
  }
  installations.set(owner, { ctx, home, handle })

  async function stop() {
    const pending = handle.ready
    const child = fiber
    fiber = undefined
    try { await child?.dispose() } catch { fail() }
    await pending
  }
  async function start(waitFor) {
    if (waitFor) await waitFor
    if (closed || mode !== 'builtin') return
    // This is deliberately not a top-level import: no hub code runs in safe
    // mode, on the desktop, or when the external plugin owns the endpoints.
    const hub = await import('../vendor/session-hub/lib/index.js')
    if (closed || mode !== 'builtin') return
    if (activeNames(ctx, fallback).has(HUB)) { mode = 'external'; return }
    fiber = ctx.plugin({
      name: 'dsh-isolated-workspaces-builtin-hub',
      inject: hub.inject,
      async apply(child) {
        if (closed || mode !== 'builtin') return
        const shutdown = await hub.apply(hubScope(child, home, fallback), { dataDir: path.join(home, 'plugin-data', HUB) })
        // The upstream plugin logs and rolls back on a route registration error.
        if (typeof shutdown !== 'function') fail()
        return shutdown
      },
    })
    if (typeof fiber?.dispose !== 'function') throw Error('Invalid Cordis fiber')
    await fiber
  }
  try {
    // Cordis emits before updating the registry. Recheck removal next tick.
    // Never double-register the hub, even during a conflicting explicit choice.
    if (selection !== 'external') {
      listener = ctx.on?.('internal/plugin', child => {
        if (closed || child?.runtime?.name !== HUB) return
        clearImmediate(scheduled)
        if (child.uid !== null && mode === 'builtin') {
          mode = 'external'
          handle.ready = stop()
        } else if (child.uid === null) {
          scheduled = setImmediate(() => {
            if (closed || mode !== 'external') return
            try {
              fallback = profileNames(home)
              if (activeNames(ctx, fallback).has(HUB)) return
              mode = 'builtin'
              handle.ready = start(handle.ready).catch(fail)
            } catch { fail() }
          })
        }
      })
    }
    handle.ready = mode === 'builtin' ? start(barrier).catch(fail) : barrier ?? handle.ready
  } catch { fail() }
  return handle
}
