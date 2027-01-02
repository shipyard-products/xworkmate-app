/**
 * Main-instance enhancement adapter (task-72).
 *
 * The main Host is the official DSH experience with a very large number of
 * workspaces and sessions. Enhancements are therefore strictly opt-in:
 *
 *   - Only a non-legacy record (an explicitly saved `instancePolicy`) may
 *     attach anything. Legacy records (no `instancePolicy`) keep their old
 *     behaviour and are never changed by this module.
 *   - `off` never probes or mounts anything.
 *   - For the four provider bridges (gate / ledger / hub / preset) the
 *     `off | builtin | external | auto` selection is honoured. An active
 *     external provider is never duplicated: explicit `builtin` reports
 *     `conflict` and leaves the external owner alone, `auto` uses it, and
 *     `external` reports `missing`/`ready` without falling back.
 *   - Installing this adapter creates no business files and never uses
 *     `process.cwd()` as a project. Ledger auto-initialisation is disabled
 *     and the main record handed to bridges has no project root and no
 *     space-only tool whitelist, so the official tool boundary cannot be
 *     narrowed by space policy fields.
 *   - The context engine, roles/studio objects and their lifecycle stay the
 *     caller's (lead's) responsibility. This adapter only reads them for
 *     status and gates `roles.prompt` so a disabled `roles` feature cannot
 *     leak a role projection into a main conversation.
 *
 * @param {object} opts
 * @param {object} opts.ctx Cordis context of the main Host
 * @param {string} opts.mainHome Main DSH home (absolute)
 * @param {object} [opts.registry] WorkspaceRegistry (reserved for caller wiring)
 * @param {string} [opts.installAnchor] DSH installation anchor (reserved)
 * @param {object} [opts.roles] main Host roles facade (global manager or main-scoped)
 * @param {object} [opts.studio] main Host studio facade
 * @param {object} [opts.contextEngine] main context engine created by lead
 * @param {() => object} [opts.getRecord] latest main record reader
 * @returns {{ dispose: () => Promise<void>, status: () => object, handles: object, rolePrompt: Function }}
 */
import fs from 'node:fs'
import path from 'node:path'
import { readJsonSafe } from './fs-utils.js'
import { resolveMainProfileName } from './paths.js'
import { policyOf, policyPatch } from './instance-policy.js'
import { installToolGateBridge, normalizeGateSelection } from './tool-gate-bridge.js'
import { mountSpaceLedgerBridge, normalizeLedgerSelection } from './ledger-bridge.js'
import { installSessionHub, normalizeHubSelection } from './session-hub-bridge.js'
import {
  EXTERNAL_PRESET_SWAP_PLUGIN,
  installPresetSwapBridge,
  normalizePresetSelection,
} from './preset-swap-bridge.js'

const BRIDGE_FEATURES = Object.freeze(['gate', 'ledger', 'hub', 'preset'])
const RELOAD_FEATURES = Object.freeze(['gate', 'hub', 'preset', 'ledger', 'roles', 'flows', 'knowledge', 'preferences'])
const EXTERNAL_PLUGINS = Object.freeze({
  gate: 'dsh-int-tool-visibility-gate',
  ledger: 'dsh-ledger-memory',
  hub: 'dsh-session-hub',
  preset: EXTERNAL_PRESET_SWAP_PLUGIN,
})

/** Keep in sync with the reader in instance-routes.js, without importing its heavy graph. */
function readMainRecordFile(mainHome) {
  if (typeof mainHome !== 'string' || !mainHome) return { id: 'main', name: 'Main', primaryDir: '', extraDirs: [], context: {} }
  const file = path.join(mainHome, 'plugin-data', 'dsh-isolated-workspaces', 'main-instance.json')
  const saved = readJsonSafe(file, null)
  return {
    id: 'main', name: 'Main', primaryDir: '', extraDirs: [], context: saved?.context || {},
    ...(saved?.instancePolicy ? policyPatch({ id: 'main' }, saved.instancePolicy) : {}),
  }
}

const rowEnabled = row => row?.disabled !== true && row?.enabled !== false && row?.config?.enabled !== false

/**
 * Live/native plugin names on the main Host. Unlike the space bridge helper
 * (which only reads the `web` profile), the desktop main Host stores its
 * bundles in `profiles/desktop`; read both and let the live Loader override
 * bundle declarations (a disabled Loader row must win).
 */
function activePluginNames(ctx, mainHome, record) {
  const rows = new Map()
  // Main records normally do not carry a plugin list, but a caller-provided
  // record may. Treat a listed provider as present unless the live Loader
  // explicitly disables it below.
  if (Array.isArray(record?.plugins)) {
    for (const name of record.plugins) if (typeof name === 'string' && name) rows.set(name, true)
  }
  if (typeof mainHome === 'string' && path.isAbsolute(mainHome)) {
    const profileCandidates = [...new Set([resolveMainProfileName(mainHome), 'desktop', 'web'])]
    for (const profile of profileCandidates) {
      const doc = readJsonSafe(path.join(mainHome, 'profiles', profile, 'package.json'), null)
      const bundles = doc?.dsh?.profile?.bundles
      if (Array.isArray(bundles)) {
        for (const name of bundles) if (typeof name === 'string' && name) rows.set(name, true)
      }
    }
  }
  let loader
  try { loader = ctx?.get?.('loader', false) } catch { loader = undefined }
  if (!loader && ctx && Object.hasOwn(ctx, 'loader')) loader = ctx.loader
  if (typeof loader?.entries === 'function') {
    const seen = new Map()
    try {
      for (const entry of loader.entries()) {
        const opts = entry?.options ?? entry
        const name = opts?.name
        if (typeof name !== 'string' || !name) continue
        const fiber = entry?.fiber
        const liveFiber = fiber == null ? true : !(fiber.uid === null || fiber.state >= 3)
        const live = rowEnabled(entry) && rowEnabled(opts) && liveFiber
        // Multiple rows may refer to one plugin. One active row wins; an
        // explicitly disabled row overrides a bundle still present on disk.
        seen.set(name, live || seen.get(name) === true)
      }
      for (const [name, live] of seen) rows.set(name, live)
    } catch { /* A broken Loader view must not turn into a duplicate builtin. */ }
  } else {
    try {
      for (const runtime of ctx?.registry?.values?.() ?? []) {
        if (Array.from(runtime.fibers ?? []).some(f => f?.uid !== null && !(f?.state >= 3))) rows.set(runtime.name, true)
      }
    } catch { /* optional legacy view */ }
  }
  return rows
}

/**
 * Safe record handed to bridges. Main never has a project root of its own,
 * never carries space tool whitelists and never auto-initialises a ledger.
 */
function bridgeRecord(record) {
  const base = record && typeof record === 'object' ? record : {}
  const ledger = { mode: 'shared-primary', autoInit: false }
  if (typeof base?.ledger?.protocol === 'string' && ['v3', 'v4'].includes(base.ledger.protocol)) ledger.protocol = base.ledger.protocol
  return {
    id: 'main',
    name: typeof base.name === 'string' && base.name ? base.name : 'Main',
    primaryDir: '',
    extraDirs: [],
    ledger,
    ...(base.instancePolicy ? { instancePolicy: base.instancePolicy } : {}),
    // Intentionally never copied: allowedGroups, allowedLocalTools, plugins,
    // models, allowedSkills, primaryDir, extraDirs. Official main tools and
    // the official workspace directory stay untouched.
  }
}

const sameFeatures = (a, b, keys) => keys.every(k => a?.[k] === b?.[k])

export function installMainEnhancements(opts = {}) {
  const { ctx, mainHome, registry, installAnchor, roles, studio, contextEngine } = opts || {}
  void registry
  void installAnchor
  const getRecord = typeof opts?.getRecord === 'function' ? opts.getRecord : () => readMainRecordFile(mainHome)

  const errors = []
  const addError = (feature, err) => {
    const message = String(err?.message || err || 'unknown error')
    if (!errors.some(e => e.feature === feature && e.message === message)) errors.push({ feature, message })
    try { ctx?.logger?.warn?.('[main-enhancements] %s: %s', feature, message) } catch {}
  }
  let readFailed = false
  function currentRecord() {
    try {
      const rec = getRecord()
      return rec && typeof rec === 'object' ? rec : { id: 'main', name: 'Main', primaryDir: '', extraDirs: [], context: {} }
    } catch (err) {
      readFailed = true
      addError('record', err)
      return { id: 'main', name: 'Main', primaryDir: '', extraDirs: [], context: {} }
    }
  }

  const initialRecord = currentRecord()
  const legacy = initialRecord?.instancePolicy == null
  const applied = legacy ? null : { ...policyOf(initialRecord).features }
  const liveFeatures = () => policyOf(currentRecord()).features

  let disposed = false
  let disposePromise = null

  // Public bridge states. Never keep handles inside the objects returned by
  // status(); handles are exposed separately for lead wiring only.
  const idleStatus = legacy ? 'legacy' : 'off'
  const states = {
    gate: { feature: 'gate', selection: 'off', provider: 'off', status: idleStatus, attached: false, legacy },
    ledger: { feature: 'ledger', selection: 'off', provider: 'off', status: idleStatus, attached: false, legacy },
    hub: { feature: 'hub', selection: 'off', provider: 'off', status: idleStatus, attached: false, legacy },
    preset: { feature: 'preset', selection: 'off', provider: 'off', status: idleStatus, attached: false, legacy },
  }
  const handles = { gate: null, ledger: null, hub: null, preset: null }
  let ledgerPromise = null
  let ledgerResult = null

  // ── roles prompt gate ───────────────────────────────────────────────────
  // The context engine keeps its own getRolePrompt callback (lead wiring).
  // This guard is defence in depth: when the main feature is off (or after
  // dispose) a role must not be projected, even if the callback still points
  // at the provided roles facade.
  let originalPrompt = null
  let promptPatched = false
  let rolesWrapper = null
  const rolesIsObject = Boolean(roles && typeof roles === 'object')
  if (!legacy && rolesIsObject && typeof roles.prompt === 'function') {
    originalPrompt = roles.prompt
    rolesWrapper = function mainEnhancedRolePrompt(id, terms) {
      if (disposed) return ''
      let features
      try { features = liveFeatures() } catch { return '' }
      if (features?.roles !== true) return ''
      return originalPrompt.call(this, id, terms)
    }
    try {
      roles.prompt = rolesWrapper
      promptPatched = true
    } catch (err) {
      addError('roles', err)
      rolesWrapper = null
    }
  }
  function rolePrompt(id, terms = '') {
    if (legacy || disposed) return ''
    let features
    try { features = liveFeatures() } catch { return '' }
    if (features?.roles !== true) return ''
    try { return typeof roles?.prompt === 'function' ? (roles.prompt(id, terms) ?? '') : '' } catch { return '' }
  }

  let externalNames = null

  function offState(feature, selection = 'off') {
    return {
      feature, selection, provider: selection === 'external' || selection === 'auto' ? selection : 'off',
      status: 'off', attached: false, legacy: false,
    }
  }

  function resolveProvider(feature, rawSelection) {
    const normalize = { gate: normalizeGateSelection, ledger: normalizeLedgerSelection, hub: normalizeHubSelection, preset: normalizePresetSelection }[feature]
    const selection = normalize(rawSelection)
    if (selection === 'off') return { action: 'off', state: offState(feature, 'off') }
    if (externalNames === null) externalNames = activePluginNames(ctx, mainHome, currentRecord())
    const external = externalNames.get(EXTERNAL_PLUGINS[feature]) === true
    if (selection === 'external') {
      return {
        action: 'skip',
        state: {
          feature, selection, provider: 'external', status: external ? 'ready' : 'missing',
          attached: false, externalAlsoInstalled: false, legacy: false,
        },
      }
    }
    if (external) {
      // auto = external first; explicit builtin while external is active =
      // honest conflict, but NEVER a second builtin provider.
      return {
        action: 'skip',
        state: selection === 'auto'
          ? { feature, selection, provider: 'external', status: 'ready', attached: false, externalAlsoInstalled: false, legacy: false }
          : { feature, selection, provider: 'builtin', status: 'conflict', attached: false, externalAlsoInstalled: true, legacy: false, reason: 'external-provider-active' },
      }
    }
    return { action: 'mount', selection, state: null }
  }

  // ── gate ────────────────────────────────────────────────────────────────
  function mountGate(selection) {
    if (typeof mainHome !== 'string' || !path.isAbsolute(mainHome)) {
      states.gate = { feature: 'gate', selection, provider: 'builtin', status: 'missing', attached: false, legacy: false, reason: 'main-home-required' }
      return
    }
    try {
      const handle = installToolGateBridge({
        selection,
        ctx,
        mainHome,
        spaceHome: mainHome,
        getSpaceRecord: () => bridgeRecord(currentRecord()),
        getMcpCatalog: () => undefined,
        getFallbackConfiguredMcps: () => [],
      })
      handles.gate = handle
      Object.assign(states.gate, {
        selection: handle.selection, provider: handle.provider, status: handle.status,
        engineMode: handle.engineMode, externalGateDetected: Boolean(handle.externalGateDetected),
        l2Enforced: Boolean(handle.l2Enforced), builtinL3Active: Boolean(handle.builtinL3Active),
        attached: true, legacy: false,
      })
    } catch (err) {
      addError('gate', err)
      states.gate = { feature: 'gate', selection, provider: 'builtin', status: 'error', attached: false, legacy: false, error: String(err?.message || err) }
    }
  }

  // ── ledger ──────────────────────────────────────────────────────────────
  async function withMainHomeEnv(home, fn) {
    const previous = process.env.DSH_HOME
    let changed = false
    try {
      // The bundled vendor engine resolves its data home from DSH_HOME. Pin it
      // to this main home only while mounting so a custom/temporary main home
      // never writes capability data into an unrelated user home.
      if (typeof home === 'string' && path.isAbsolute(home)) { process.env.DSH_HOME = path.resolve(home); changed = true }
      return await fn()
    } finally {
      if (changed) {
        if (previous === undefined) delete process.env.DSH_HOME
        else process.env.DSH_HOME = previous
      }
    }
  }
  function mountLedger(selection) {
    if (typeof mainHome !== 'string' || !path.isAbsolute(mainHome)) {
      states.ledger = { feature: 'ledger', selection, provider: 'builtin', status: 'missing', attached: false, legacy: false, reason: 'main-home-required' }
      return
    }
    states.ledger = { feature: 'ledger', selection, provider: 'builtin', status: 'pending', attached: true, legacy: false }
    try {
      ledgerPromise = withMainHomeEnv(mainHome, () => mountSpaceLedgerBridge({
        selection,
        ctx,
        spaceHome: mainHome,
        safeMode: false,
        getSpaceRecord: () => bridgeRecord(currentRecord()),
      }))
      ledgerPromise.then(res => {
        ledgerResult = res
        if (disposed) {
          try { res?.dispose?.() } catch {}
          states.ledger = { ...states.ledger, attached: false, status: 'disposed' }
          return
        }
        handles.ledger = res
        Object.assign(states.ledger, {
          selection: res?.selection ?? selection,
          provider: res?.provider ?? 'builtin',
          status: res?.status ?? 'error',
          mode: res?.mode,
          vendorVersion: res?.vendorVersion ?? null,
          externalAlsoInstalled: Boolean(res?.externalAlsoInstalled),
          attached: typeof res?.dispose === 'function',
        })
      }).catch(err => {
        if (disposed) return
        addError('ledger', err)
        states.ledger = { feature: 'ledger', selection, provider: 'builtin', status: 'error', attached: false, legacy: false, error: String(err?.message || err) }
      })
    } catch (err) {
      addError('ledger', err)
      states.ledger = { feature: 'ledger', selection, provider: 'builtin', status: 'error', attached: false, legacy: false, error: String(err?.message || err) }
    }
  }

  // ── hub ─────────────────────────────────────────────────────────────────
  function mountHub(selection) {
    if (typeof mainHome !== 'string' || !path.isAbsolute(mainHome)) {
      states.hub = { feature: 'hub', selection, provider: 'builtin', status: 'missing', attached: false, legacy: false, reason: 'main-home-required' }
      return
    }
    try {
      const handle = installSessionHub({ ctx, spaceHome: mainHome, safeMode: false, selection })
      handles.hub = handle
      Object.assign(states.hub, { selection: handle.selection, provider: handle.provider, status: handle.status, mode: handle.mode, attached: true, legacy: false })
    } catch (err) {
      addError('hub', err)
      states.hub = { feature: 'hub', selection, provider: 'builtin', status: 'error', attached: false, legacy: false, error: String(err?.message || err) }
    }
  }

  // ── preset ──────────────────────────────────────────────────────────────
  function mountPreset(selection) {
    try {
      const handle = installPresetSwapBridge({
        selection,
        ctx,
        spaceHome: typeof mainHome === 'string' && path.isAbsolute(mainHome) ? mainHome : '',
        getSpaceRecord: () => bridgeRecord(currentRecord()),
        // No persistence here: installing the adapter must not rewrite the
        // official main profile. Lead can wire persistence explicitly.
        persistDefaultPreset: null,
      })
      handles.preset = handle
      Object.assign(states.preset, {
        selection: handle.selection, provider: handle.provider, status: handle.status,
        engineMode: handle.engineMode, externalSwapDetected: Boolean(handle.externalSwapDetected),
        attached: !handle.unavailable, legacy: false,
      })
    } catch (err) {
      addError('preset', err)
      states.preset = { feature: 'preset', selection, provider: 'builtin', status: 'error', attached: false, legacy: false, error: String(err?.message || err) }
    }
  }

  // ── install pass (legacy never enters) ──────────────────────────────────
  if (!legacy) {
    for (const feature of BRIDGE_FEATURES) {
      const resolved = resolveProvider(feature, applied[feature])
      if (resolved.action !== 'mount') {
        const st = resolved.state
        if (feature === 'gate') states.gate = st
        else if (feature === 'ledger') states.ledger = st
        else if (feature === 'hub') states.hub = st
        else states.preset = st
        continue
      }
      if (feature === 'gate') mountGate(resolved.selection)
      else if (feature === 'ledger') mountLedger(resolved.selection)
      else if (feature === 'hub') mountHub(resolved.selection)
      else mountPreset(resolved.selection)
    }
  }

  // ── status ──────────────────────────────────────────────────────────────
  function liveBridgeState(feature) {
    const st = states[feature]
    if (disposed) return { ...st, attached: false }
    if (st.attached && handles[feature]) {
      if (feature === 'hub') {
        try { return { ...st, mode: handles.hub.mode, status: handles.hub.status, provider: handles.hub.provider } } catch {}
      }
      if (feature === 'gate') {
        try { return { ...st, status: handles.gate.status, provider: handles.gate.provider } } catch {}
      }
    }
    return { ...st }
  }

  function status() {
    const record = currentRecord()
    const policy = policyOf(record)
    const features = { ...policy.features }
    const contextEnabled = typeof contextEngine?.isContextEnabled === 'function'
      ? Boolean(contextEngine.isContextEnabled())
      : (legacy ? false : features.context === true)
    const rolesEnabled = !legacy && features.roles === true
    const rolesAvailable = rolesIsObject && typeof originalPrompt === 'function' || promptsAvailable()
    function promptsAvailable() {
      return rolesIsObject && typeof roles?.dispatch === 'function' && typeof roles?.prompt === 'function'
    }
    const workbenchEnabled = features.roles === true || features.knowledge === true || features.flows === true || features.preferences === true
    const needsReload = !legacy && !disposed && applied ? !sameFeatures(applied, features, RELOAD_FEATURES) : false
    const offOrLegacy = (key, extra = {}) => ({
      feature: key, enabled: features[key] === true, attached: false, legacy,
      status: legacy ? 'legacy' : (features[key] === true ? (extra.status || 'enabled') : 'off'), ...extra,
    })
    return {
      ok: true,
      mode: 'main',
      legacy,
      disposed,
      readFailed,
      features,
      applied,
      needsReload,
      guide: {
        feature: 'guide', enabled: features.guide === true, attached: false, legacy,
        status: legacy ? 'legacy' : (features.guide === true ? 'on' : 'off'),
        handledBy: 'existing-wiring',
      },
      context: {
        feature: 'context', enabled: contextEnabled,
        attached: disposed ? false : Boolean(contextEngine),
        status: disposed ? 'disposed' : (legacy ? 'legacy' : (!contextEngine ? 'missing' : (contextEnabled ? 'active' : 'read-only'))),
        readOnly: !contextEnabled,
        engine: Boolean(contextEngine),
        legacy,
      },
      gate: liveBridgeState('gate'),
      ledger: disposed ? { ...states.ledger, attached: false } : { ...states.ledger },
      hub: liveBridgeState('hub'),
      preset: liveBridgeState('preset'),
      roles: {
        feature: 'roles', enabled: rolesEnabled, attached: rolesEnabled && rolesAvailable && !disposed,
        status: legacy ? 'legacy' : (!rolesEnabled ? 'off' : (rolesAvailable ? 'ready' : 'missing')),
        promptGated: !legacy && promptPatched,
        legacy,
      },
      preferences: offOrLegacy('preferences', { available: typeof roles?.dispatch === 'function' }),
      knowledge: offOrLegacy('knowledge', { providedBy: 'studio' }),
      flows: offOrLegacy('flows', { providedBy: 'studio' }),
      workbench: { provided: Boolean(studio), enabled: !legacy && workbenchEnabled },
      installed: {
        gate: Boolean(states.gate.attached && !disposed),
        ledger: Boolean(states.ledger.attached && !disposed),
        hub: Boolean(states.hub.attached && !disposed),
        preset: Boolean(states.preset.attached && !disposed),
      },
      errors: errors.map(e => ({ ...e })),
    }
  }

  // ── dispose ─────────────────────────────────────────────────────────────
  function dispose() {
    if (disposePromise) return disposePromise
    disposed = true
    disposePromise = (async () => {
      // Reverse attach order. Context engine, studio and roles lifecycle are
      // owned by lead and are never disposed here.
      if (promptPatched && rolesIsObject) {
        try { if (roles.prompt === rolesWrapper) roles.prompt = originalPrompt } catch {}
        promptPatched = false
      }
      try { await handles.preset?.dispose?.() } catch {}
      try { await handles.hub?.dispose?.() } catch {}
      if (ledgerResult && handles.ledger) { try { await handles.ledger.dispose?.() } catch {} }
      else if (ledgerPromise) {
        try {
          const res = await ledgerPromise
          // The .then handler above disposes a late result when `disposed`
          // was already true; nothing to do here.
          void res
        } catch {}
      }
      try { handles.gate?.dispose?.() } catch {}
      for (const key of BRIDGE_FEATURES) states[key] = { ...states[key], attached: false }
      states.ledger = { ...states.ledger, status: states.ledger.status === 'pending' ? 'disposed' : states.ledger.status }
    })()
    return disposePromise
  }

  // `getRolePrompt` is an alias so lead can pass it straight to the main
  // context engine: (sid, terms) => mainEnh.getRolePrompt(sid, terms).
  return { dispose, status, handles, rolePrompt, getRolePrompt: rolePrompt, get features() { return liveFeatures() } }
}

export default installMainEnhancements
