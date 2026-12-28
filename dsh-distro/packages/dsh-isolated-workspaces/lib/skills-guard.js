/**
 * Skills 白名单热过滤模块（Q47 + P0-04）。
 *
 * 配合生成器封堵 `$DSH_AGENTS_HOME`（`~/.agents` 穿透），
 * 在空间 Host 运行期包裹 `ctx.skills` 的 `snapshot` / `list` / `get`，按 `space.allowedSkills` 白名单过滤，
 * 并在空间设置变更时触发 `ctx.emit('skills/change')`，令 `dsh-tool-skill` 自动热更新 `<available_skills>`。
 */

import { MANDATORY_WORKSPACE_SKILL_NAME, syncSpaceSkillsDirectory } from './workspace-skill.js'
import { skillPolicy } from './hall/skill-names.js'
import { COMPUTER_USE_SKILL, registerSettingsCatalog, trustedComputerUse } from './runtime-skills.js'

const mapResult = (value, fn) => typeof value?.then === 'function' ? value.then(fn) : fn(value)
const nameOf = item => typeof item === 'string' ? item : item?.name || item?.id

/**
 * 安装空间 Skills 白名单过滤器。
 * @param {object} opts
 * @param {object} opts.ctx 空间 Host Cordis Context
 * @param {string} [opts.mainHome] 主 DSH Home
 * @param {string} [opts.spaceHome] 空间 Home
 * @param {() => object | null} opts.getSpaceRecord 读取最新空间配置
 */
export function installSkillsGuard(opts) {
  const { ctx, mainHome, spaceHome, getSpaceRecord } = opts
  const disposers = []

  const cache = new Map()
  let active, rawCatalog, disposed = false
  function current() {
    const rec = getSpaceRecord?.()
    const policy = skillPolicy({ mainHome, spaceHome, cache, safeMode:opts.safeMode, allowedSkills: rec?.allowedSkills,
      trustComputerUse: (item, definition) => !!active && trustedComputerUse(ctx, active, item, definition) })
    if (rec?.instancePolicy?.features?.guide !== false) return policy
    // Guide is a policy-gated mandatory skill. The file stays on disk (it may
    // be user-edited), but live catalog/list/get/invocation filtering hides it
    // immediately and the next toggle makes it visible again.
    const hidden = name => name === MANDATORY_WORKSPACE_SKILL_NAME
    return {
      ...policy,
      direct: name => !hidden(name) && policy.direct(name),
      hasMountedAlias: name => !hidden(name) && policy.hasMountedAlias(name),
      allows: name => !hidden(name) && policy.allows(name),
      accepts: (name, item, definition = false) => !hidden(name) && policy.accepts(name, item, definition),
    }
  }
  function filterCatalog(snap) {
    const policy = current()
    if (!snap) return snap
    const accepts = s => policy.accepts(nameOf(s), s)
    const items = snap.skills ?? snap
    const filtered = Array.isArray(items) ? items.filter(accepts) : items instanceof Map
      ? new Map([...items].filter(([k, v]) => (!nameOf(v) || nameOf(v) === k) && policy.accepts(k, v))) : items
    return items === snap ? filtered : { ...snap, skills: filtered }
  }

  function wrapSkillsService(skillsSvc) {
    if (disposed || !skillsSvc || skillsSvc.__dshWorkspacesWrapped) return null
    active = skillsSvc
    const origList = typeof skillsSvc.list === 'function' ? skillsSvc.list.bind(skillsSvc) : null
    const origGet = typeof skillsSvc.get === 'function' ? skillsSvc.get.bind(skillsSvc) : null
    const origSnapshot = typeof skillsSvc.snapshot === 'function' ? skillsSvc.snapshot.bind(skillsSvc) : null
    // The official list() itself calls this.snapshot(). Use the untouched
    // snapshot for the settings picker without disabling a live session guard.
    const unregister = registerSettingsCatalog(skillsSvc, origSnapshot || origList)
    rawCatalog = origSnapshot || origList

    if (origList) {
      skillsSvc.list = function filteredList(...args) {
        return mapResult(origList(...args), filterCatalog)
      }
    }

    if (origGet) {
      skillsSvc.get = function filteredGet(skillName, ...rest) {
        const policy = current()
        if (!policy.allows(skillName)) return undefined
        const load = () => mapResult(origGet(skillName, ...rest), item => {
          const live = current()
          if (!item) return item
          if (item.name && item.name !== skillName) return undefined
          return live.accepts(skillName, item, true) ? item : undefined
        })
        if (policy.direct(skillName)) return load()
        // Check the actual winner in this scope before invoking an alias provider.
        const catalog = origList || origSnapshot
        if (!catalog) return undefined
        return mapResult(catalog(...rest), snap => {
          const items = snap?.skills ?? snap
          const winner = items instanceof Map ? items.get(skillName) : Array.isArray(items) && items.find(s => nameOf(s) === skillName)
          return winner && current().accepts(skillName, winner) ? load() : undefined
        })
      }
    }

    if (origSnapshot) {
      skillsSvc.snapshot = function filteredSnapshot(...args) {
        return mapResult(origSnapshot(...args), filterCatalog)
      }
    }

    skillsSvc.__dshWorkspacesWrapped = true
    return () => {
      unregister()
      if (active === skillsSvc) active = rawCatalog = null
      try {
        if (origList) skillsSvc.list = origList
        if (origGet) skillsSvc.get = origGet
        if (origSnapshot) skillsSvc.snapshot = origSnapshot
        delete skillsSvc.__dshWorkspacesWrapped
      } catch {}
    }
  }

  const existing = typeof ctx?.get === 'function' ? ctx.get('skills') : ctx?.skills
  if (existing) {
    const off = wrapSkillsService(existing)
    if (off) disposers.push(off)
  } else if (typeof ctx?.inject === 'function') {
    try {
      ctx.inject(['skills'], (scoped) => {
        const off = wrapSkillsService(scoped.skills)
        if (off) disposers.push(off)
      })
    } catch {
      // 忽略
    }
  }

  // Emitting skills/change alone does not invalidate DSH's cached snapshots.
  // Private changes must not project or rewrite the main skill directory.
  function notifyPrivateChanged() {
    cache.clear()
    try {
      if (typeof active?.invalidateCache === 'function') active.invalidateCache()
    } catch { /* Fall through for earlier registries. */ }
    try { ctx?.emit?.('skills/change') } catch {}
  }

  function notifyChanged() {
    try {
      const rec = getSpaceRecord?.()
      if (spaceHome && rec) {
        syncSpaceSkillsDirectory({ mainHome, spaceHome, space: rec })
      }
    } catch {
      // 忽略目录同步尾差
    }
    notifyPrivateChanged()
  }

  if (typeof ctx?.on === 'function') {
    const offWsChanged = ctx.on('workspace/changed', () => notifyChanged())
    if (typeof offWsChanged === 'function') disposers.push(offWsChanged)
  }

  return {
    notifyChanged,
    notifyPrivateChanged,
    canRefresh: () => typeof active?.invalidateCache === 'function',
    async hasSkill(name, roots, scope) {
      if (current().hasMountedAlias(name)) return true
      if (!rawCatalog) return false
      for (const cwd of new Set([undefined, ...roots])) {
        const snap = await rawCatalog({ cwd, scope })
        const rows = snap?.skills ?? snap
        if (rows instanceof Map ? rows.has(name) : Array.isArray(rows) && rows.some(item => nameOf(item) === name)) return true
      }
      return false
    },
    allows(name) {
      const policy = current()
      if (name !== COMPUTER_USE_SKILL) return policy.allows(name)
      // Name-only checks are diagnostic. On current DSH also detect a
      // disabled/unmounted provider without performing asynchronous discovery.
      const runtime = active?.layers?.global?.runtime
      return runtime instanceof Map ? policy.accepts(name, runtime.get(name), true) : !!active && policy.allows(name)
    },
    dispose() {
      disposed = true
      for (const off of disposers.splice(0).reverse()) {
        try { off() } catch {}
      }
    },
  }
}
