import fs from 'node:fs'
import path from 'node:path'
import { parse } from 'yaml'
import { safeRemoveDir, shortHash } from './fs-utils.js'
import { COMPUTER_USE_SKILL } from './runtime-skills.js'
import { MANDATORY_WORKSPACE_SKILL_NAME, locateMainSkillDir } from './workspace-skill.js'

const marker = '.dsh-workspace-skill-v1'
const limit = 128 * 1024
const stat = file => fs.lstatSync(file, { throwIfNoEntry: false })
const valid = name => typeof name === 'string' && name.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) &&
  !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(name) && ![COMPUTER_USE_SKILL, MANDATORY_WORKSPACE_SKILL_NAME].includes(name)
class SkillError extends Error {}
const unsafe = () => { throw new SkillError('技能目录或文件异常，请检查链接、归属和内容 / Unsafe or modified skill bundle') }
const conflict = () => { throw new SkillError('已有同名技能，不会覆盖 / A skill with this name already exists') }
const sensitive = /(?:[a-z]:[\\/]|\\\\|(?:^|\s)\/(?:[^/\s]+\/)|:\/\/|\bbearer\s|\b(?:password|token|api[-_ ]?key|secret)\s*[:=]|\bsk-[\w-]{12,}|[\u202a-\u202e\u2066-\u2069])/i

function rootFor(home, create = false) {
  if (!home || !path.isAbsolute(home) || !stat(home)?.isDirectory() || path.relative(home, fs.realpathSync.native(home))) unsafe()
  let dir = home
  for (const part of ['.agents', 'skills']) {
    dir = path.join(dir, part)
    if (!stat(dir)) {
      if (!create) return
      fs.mkdirSync(dir, { mode: 0o700 })
    }
    if (!stat(dir)?.isDirectory() || path.relative(dir, fs.realpathSync.native(dir))) unsafe()
  }
  return dir
}

function parseSkill(name, text) {
  const bad = () => { throw new SkillError('请提供含同名 name、单行 description 和正文的 SKILL.md（≤128 KiB） / Invalid SKILL.md: matching name, description and body required') }
  if (typeof text !== 'string' || Buffer.byteLength(text) > limit || text.includes('\0') || Buffer.from(text).toString() !== text) bad()
  const section = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text)
  if (!section || section[1].length > 16384) bad()
  const body = text.slice(section[0].length).trim()
  let meta
  try { meta = parse(section[1], { maxAliasCount: 0, logLevel: 'error' }) } catch { bad() }
  if (!valid(meta?.name) || (name !== undefined && meta.name !== name) || !body || typeof meta.description !== 'string' || !meta.description.trim() ||
      meta.description.length > 1024 || /[\x00-\x1f\x7f]/.test(meta.description) ||
      ['disableModelInvocation','modelInvocable','userInvocable'].some(k => Object.hasOwn(meta,k)) ||
      ['disable-model-invocation','user-invocable'].some(k => Object.hasOwn(meta,k) && typeof meta[k] !== 'boolean')) bad()
  return { name:meta.name, description: meta.description.trim(), body }
}

export function skillMetadata(text) {
  const {name, description} = parseSkill(undefined, text)
  return {name, description:sensitive.test(description) ? '' : description}
}

const fileLimit = 4 * 1024 * 1024, totalLimit = 16 * 1024 * 1024, countLimit = 256
const tooLarge = () => { throw new SkillError('技能资源超限：至多 256 个文件、每件 4 MiB、共 16 MiB / Skill resources exceed 256 files, 4 MiB each or 16 MiB total') }

// Apply the same portable naming rules on every OS. In particular, a resource
// may not introduce another filesystem skill, a device, an ADS or our marker.
export function safeSkillPath(key) {
  return typeof key === 'string' && key.length <= 512 && Buffer.from(key).toString() === key &&
    key.split('/').length <= 16 && key.split('/').every(part => part && Buffer.byteLength(part) <= 255 &&
    !/[<>:"\\|?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]|[. ]$|^ |~\d/.test(part) &&
    !/^(?:(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$) *(?:\.|$)|\.git$)/i.test(part))
}

export function validateSkillResources(entries) {
  if (entries.length > countLimit) tooLarge()
  const seen = new Map()
  let total = 0
  for (const [key, size] of entries) {
    if (!safeSkillPath(key) || !Number.isSafeInteger(size) || size < 0) unsafe()
    if (size > fileLimit || (total += size) > totalLimit) tooLarge()
    let current = ''
    for (const part of key.split('/')) {
      if (['skill.md', marker].includes(part.toLowerCase())) unsafe()
      current = current ? `${current}/${part}` : part
      const folded = current.normalize('NFC').toUpperCase()
      if (seen.has(folded) && (current === key || seen.get(folded) !== current)) unsafe()
      seen.set(folded, current === key ? null : current)
    }
  }
}

// Single-file stamps stay byte-for-byte compatible with the original format.
export function skillDigest(content, resources = {}) {
  if (typeof content !== 'string' || !resources || typeof resources !== 'object' ||
      ![null, Object.prototype].includes(Object.getPrototypeOf(resources))) unsafe()
  const keys = Object.keys(resources).sort()
  validateSkillResources(keys.map(k => [k, Buffer.isBuffer(resources[k]) ? resources[k].length : -1]))
  const main = shortHash(content, 64)
  return keys.length ? shortHash(JSON.stringify([main, ...keys.map(k => [k, shortHash(resources[k], 64)])]), 64) : main
}

function bytesFor(file, max) {
  const info = stat(file)
  if (!info?.isFile() || info.nlink !== 1 || info.size > max) unsafe()
  const bytes = fs.readFileSync(file)
  if (bytes.length !== info.size) unsafe()
  return bytes
}

function regular(file, max) {
  const bytes = bytesFor(file, max)
  if (!bytes.equals(Buffer.from(bytes.toString()))) unsafe()
  return bytes.toString()
}

function readResources(dir) {
  const files = Object.create(null)
  let left = totalLimit, count = 0
  function walk(folder, prefix) {
    const names = fs.readdirSync(folder)
    if (!names.length) unsafe()
    for (const name of names) {
      if (!prefix && (name === marker || name === 'SKILL.md')) continue
      const key = prefix + name
      if (!safeSkillPath(key)) unsafe()
      const file = path.join(folder, name)
      if (stat(file)?.isDirectory()) {
        if (path.relative(file, fs.realpathSync.native(file))) unsafe()
        walk(file, key + '/')
      } else {
        if (++count > countLimit) unsafe()
        const bytes = bytesFor(file, Math.min(left, fileLimit))
        left -= bytes.length
        files[key] = bytes
      }
    }
  }
  walk(dir, '')
  return files
}

// The marker records exactly what was installed. Never remove a hand-created,
// modified or augmented directory, even if its name is identical.
function inspect(dir, name) {
  if (!stat(dir)?.isDirectory() || path.relative(dir, fs.realpathSync.native(dir))) unsafe()
  const stamp = path.join(dir, marker), file = path.join(dir, 'SKILL.md')
  if (!stat(stamp)) {
    if (stat(file) && !stat(file).isFile()) unsafe()
    return { dir, managed: false }
  }
  if (!valid(name)) unsafe()
  const text = regular(file, limit)
  const digest = skillDigest(text, readResources(dir))
  if (regular(stamp, 64) !== digest) unsafe()
  return { dir, managed: true, digest, ...parseSkill(name, text) }
}

export function matchesGithubSkill(env, name, {content, resources}) {
  try {
    const current = localSkillReader(env.policy.spaceHome)(name)
    return current?.managed === true && current.digest === skillDigest(content, resources)
  } catch { return false }
}

// Scope this reader to one policy observation. Each get() checks a fresh root
// after loading, without realpath-ing every parent for every registry entry.
export function localSkillReader(home) {
  let root
  return name => {
    if (!home || !valid(name)) return
    root ??= rootFor(home) || false
    if (root && stat(path.join(root, name))) return inspect(path.join(root, name), name)
  }
}

export function matchesLocalSkill(item, skill, definition = false) {
  const base = item?.resourceBase
  return item?.source === 'user-agents' && item.provider === 'filesystem' &&
    item.path === path.join(skill.dir, 'SKILL.md') && (!base || (base.kind === 'directory' && base.host === undefined && base.path === skill.dir)) &&
    (!definition || !skill.managed || item.content === skill.body)
}

function mutate(policy, name, text, resources = {}) {
  let digest = text === undefined ? undefined : skillDigest(text, resources)
  if (text !== undefined && (stat(path.join(policy.spaceHome, 'skills', name)) ||
      (policy.mainHome && locateMainSkillDir(policy.mainHome, name)))) conflict()
  const root = rootFor(policy.spaceHome, text !== undefined)
  if (!root) unsafe()
  const dir = path.join(root, name)
  if (text !== undefined) {
    if (stat(dir) || fs.readdirSync(root).some(n => n.toLowerCase() === name)) conflict()
  } else {
    digest = inspect(dir, name).digest
    if (!digest) unsafe()
  }
  // Publish/withdraw as one rename, outside the provider's scan root.
  const stage = fs.mkdtempSync(path.join(path.dirname(root), '.skill-'))
  const bundle = path.join(stage, name)
  try {
    if (text !== undefined) {
      fs.mkdirSync(bundle)
      fs.writeFileSync(path.join(bundle, 'SKILL.md'), text, { flag:'wx', mode:0o600 })
      for (const [key, bytes] of Object.entries(resources)) {
        let parent = bundle
        for (const part of key.split('/').slice(0, -1)) {
          parent = path.join(parent, part)
          if (!stat(parent)) fs.mkdirSync(parent, {mode:0o700})
          if (!stat(parent)?.isDirectory() || path.relative(parent, fs.realpathSync.native(parent))) unsafe()
        }
        fs.writeFileSync(path.join(bundle, key), bytes, { flag:'wx', mode:0o600 })
      }
      fs.writeFileSync(path.join(bundle, marker), digest, { flag:'wx', mode:0o600 })
      if (inspect(bundle, name).digest !== digest) unsafe()
      if (rootFor(policy.spaceHome) !== root || stat(dir)) conflict()
      fs.renameSync(bundle, dir)
    } else {
      fs.renameSync(dir, bundle)
      try { if (inspect(bundle, name).digest !== digest) unsafe() }
      catch (e) { if (!stat(dir)) fs.renameSync(bundle, dir); throw e }
    }
  } finally {
    try {
      if (!stat(stage)?.isDirectory() || path.relative(stage, fs.realpathSync.native(stage))) unsafe()
      if (stat(bundle)?.isDirectory() && (text !== undefined || inspect(bundle, name).digest === digest)) {
        safeRemoveDir(bundle)
      }
      fs.rmdirSync(stage)
    } catch { /* Leave an inaccessible or changed staging directory untouched. */ }
  }
}

async function scopeFor(ctx, callCtx) {
  if (callCtx?.agent) return callCtx.agent
  // DSH installs the filesystem provider per agent. A settings page has no
  // caller; observe an existing scope, never create a session just to list.
  try {
    const agents = ctx?.get?.('agents') ?? ctx?.agents
    const scopes = await (agents?.list?.() ?? agents?.values?.())
    for (const agent of scopes || []) if (agent?.session) return agent
  } catch { /* An idle host still has a useful persisted inventory. */ }
}

async function inventory({ policy, ctx }, lookup) {
  const root = rootFor(policy.spaceHome)
  if (!root) return []
  const names = fs.readdirSync(root).filter(valid).sort()
  let rows = []
  if (names.length && !policy.safeMode) {
    try {
      const service = ctx?.get?.('skills') ?? ctx?.skills
      const list = await service?.list?.(lookup)
      rows = list instanceof Map ? [...list.values()] : Array.isArray(list) ? list : []
    } catch { /* Saved, not confirmed loaded. */ }
  }
  const read = localSkillReader(policy.spaceHome)
  return names.map(name => {
    try {
      const skill = read(name)
      const loaded = rows.some(item => item?.name === name && matchesLocalSkill(item, skill))
      const state = policy.safeMode ? 'disabled' : loaded ? 'loaded' : 'saved'
      const desc = skill.description || ''
      return { name, description: sensitive.test(desc) ? '' : desc, state, removable: skill.managed && !policy.safeMode }
    } catch { return { name, description:'', state:'error', removable:false } }
  })
}

export async function privateSkill(env, args, callCtx) {
  try {
    const { policy, skillsGuard, ctx } = env, { action, name } = args
    const lookup = {cwd:callCtx?.cwd || policy.primaryDir, scope:await scopeFor(ctx,callCtx)}
    if (action !== 'list') {
      if (policy.safeMode) throw new SkillError('安全模式只允许查看 / Safe mode is read only')
      if (!valid(name) || !['install','remove'].includes(action)) throw new SkillError('技能名保留或格式无效 / Invalid or reserved skill name or action')
      if (action === 'install') {
        parseSkill(name, args.content)
        rootFor(policy.spaceHome)
        if (await skillsGuard?.hasSkill?.(name, [lookup.cwd, policy.primaryDir, ...(policy.extraDirs || [])], lookup.scope)) conflict()
      }
      callCtx?.signal?.throwIfAborted?.()
      mutate(policy, name, action === 'install' ? args.content : undefined, args.resources)
      skillsGuard?.notifyPrivateChanged?.()
    }
    const items = await inventory(env, lookup)
    return { ok:true, items, needsReload:!skillsGuard?.canRefresh?.() && items.some(x => x.removable && x.state === 'saved') }
  } catch (error) {
    if (error instanceof SkillError) throw error
    throw new SkillError('空间技能操作失败，请检查目录和权限 / Space skill operation failed; check directory and permissions')
  }
}
