import fs from 'node:fs'
import path from 'node:path'
import { parse } from 'yaml'
import { locateMainSkillDir, MANDATORY_WORKSPACE_SKILL_NAME } from '../workspace-skill.js'
import { COMPUTER_USE_SKILL, DENY_COMPUTER_USE_SKILL, isOfficialComputerUse } from '../runtime-skills.js'
import { localSkillReader, matchesLocalSkill } from '../private-skill.js'

const safeDir = s => typeof s === 'string' && !!s && s === s.trim() && !/[\\/:\0*]/.test(s) && !s.includes('..') && s !== '.'

// Only the mounted copy is authoritative. An isolated copy may differ from the main
// file. A junction must still point at the directory selected by the synchronizer.
function declaration(spaceHome, mainHome, folder, cache) {
  if (!spaceHome || !safeDir(folder)) return
  try {
    const dir = path.resolve(spaceHome, 'skills', folder)
    const st = fs.lstatSync(dir, { throwIfNoEntry: false })
    if (!st) return
    const real = fs.realpathSync.native(dir)
    if (st.isSymbolicLink()) {
      if (!mainHome || real !== locateMainSkillDir(mainHome, folder)) return
    } else if (!st.isDirectory()) return
    const file = path.join(real, 'SKILL.md')
    const info = fs.lstatSync(file, { bigint: true })
    if (!info.isFile()) return
    const stamp = `${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`
    const old = cache?.get(file)
    let name = old?.name
    if (old?.stamp !== stamp) {
      // Do not scan the instructions for a name or parse an unbounded document.
      const buf = Buffer.allocUnsafe(16384)
      const fd = fs.openSync(file, 'r')
      let text
      try { text = buf.toString('utf8', 0, fs.readSync(fd, buf)) } finally { fs.closeSync(fd) }
      const yaml = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1]
      name = yaml && parse(yaml, { maxAliasCount: 0, logLevel: 'error' })?.name
      cache?.set(file, { stamp, name })
    }
    if (typeof name === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) && name !== folder) {
      return { name, dir, real }
    }
  } catch { /* Missing, malformed or redirected bundles grant no extra names. */ }
}

// The filesystem provider exposes a resolved path and a logical resourceBase.
// A project skill, remote host or virtual provider can win the same name.
function matchesBundle(item, { dir, real }) {
  if (item?.provider !== 'filesystem' || item.source !== 'user-dsh') return false
  const base = item.resourceBase
  if (base && (base.kind !== 'directory' || base.host !== undefined || ![dir, real].includes(base.path))) return false
  return item.path === path.join(dir, 'SKILL.md') || item.path === path.join(real, 'SKILL.md')
}

export function skillPolicy({ spaceHome, mainHome, allowedSkills, cache, safeMode, trustComputerUse = isOfficialComputerUse }) {
  const unrestricted = !Array.isArray(allowedSkills) || allowedSkills.includes('*')
  const allowed = new Set(Array.isArray(allowedSkills) ? allowedSkills : [])
  const followComputerUse = !allowed.has(DENY_COMPUTER_USE_SKILL)
  allowed.delete(COMPUTER_USE_SKILL)
  allowed.delete(DENY_COMPUTER_USE_SKILL)
  let aliases
  function bundles() {
    return aliases ??= [...allowed].map(folder => declaration(spaceHome, mainHome, folder, cache)).filter(Boolean)
  }
  const local = new Map(), readLocal = localSkillReader(spaceHome)
  function own(name) {
    if (!local.has(name)) {
      try { local.set(name, readLocal(name)) }
      catch { local.set(name, { invalid:true }) }
    }
    return local.get(name)
  }
  function direct(name) {
    // Even '*' and a same-named local folder cannot authorize a replacement.
    if (name === COMPUTER_USE_SKILL || name === DENY_COMPUTER_USE_SKILL) return false
    if (own(name)) return false
    if (unrestricted || name === MANDATORY_WORKSPACE_SKILL_NAME) return true
    // A configured folder with a different declaration is not a second callable ID.
    if (allowed.has(name)) return !bundles().some(b => path.basename(b.dir) === name)
    return false
  }
  // Name-only checks are for role diagnostics and preflight only, never the
  // authority for a discovered candidate or the definition returned by get().
  return {
    direct,
    hasMountedAlias: name => bundles().some(b => b.name === name),
    allows: name => name === COMPUTER_USE_SKILL ? followComputerUse : own(name) ? !safeMode && !own(name).invalid :
      allowed.has(name) || direct(name) || bundles().some(b => b.name === name),
    accepts(name, item, definition = false) {
      if (name === COMPUTER_USE_SKILL) return followComputerUse && trustComputerUse(item, definition)
      const skill = own(name)
      if (skill) {
        if (safeMode || skill.invalid) return false
        // Old synchronous registries used name-only rows for hand-made skills.
        if (!skill.managed && !item?.source && !item?.provider && !item?.path && !item?.resourceBase) return true
        return matchesLocalSkill(item, skill, definition)
      }
      if (spaceHome && item?.source === 'user-agents') {
        // Preserve old hand-managed folder aliases only when independently
        // authorized. A stale provider row from a withdrawn bundle never wins.
        const folder = typeof item.path === 'string' && path.basename(path.dirname(item.path))
        const legacy = folder && own(folder)
        return !!legacy && !safeMode && !legacy.invalid && !legacy.managed && direct(name) && matchesLocalSkill(item, legacy, definition)
      }
      return direct(name) || bundles().some(b => b.name === name && matchesBundle(item, b))
    },
  }
}

export function allowsSkillName(options) {
  return skillPolicy(options)?.allows(options.name) ?? true
}
