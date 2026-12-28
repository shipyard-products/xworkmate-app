import fs from 'node:fs'
import path from 'node:path'
import { getAnchorRequire } from './paths.js'

export const COMPUTER_USE_SKILL = 'computer-use'
export const DENY_COMPUTER_USE_SKILL = 'deny:computer-use'
const CUA_PROVIDER = 'dsh-cua'

// Cordis returns different service proxies to different consumers. Keep only
// an opaque token on the service, never a public unfiltered list/get method.
const catalogKey = Symbol('workspace settings skill catalog')
const readers = new WeakMap()
export function registerSettingsCatalog(service, snapshot) {
  const token = {}
  Object.defineProperty(service, catalogKey, { value: token, configurable: true })
  readers.set(token, snapshot)
  return () => {
    readers.delete(token)
    if (service[catalogKey] === token) delete service[catalogKey]
  }
}

export function isOfficialComputerUse(item) {
  return item?.name === COMPUTER_USE_SKILL && item.source === 'runtime' && item.provider === CUA_PROVIDER &&
    item.path === undefined && item.resourceBase === undefined && item.invocation?.modelInvocable !== false
}

// DSH 0.3.0: offerSkill registers the packaged rules globally, only while
// enabled. A project can outrank them. Never fetch a lower-ranked definition
// in place of the winner. On SDKs exposing the runtime table, check identity
// as well: a scoped provider can reuse both public labels but isn't that row.
const verified = new WeakMap()
export function trustedComputerUse(ctx, service, item, definition = false) {
  if (!isOfficialComputerUse(item)) return false
  try {
    const owner = typeof ctx?.get === 'function' ? ctx.get('computerUse') : ctx?.computerUse
    const runtime = service?.layers?.global?.runtime
    if (!(runtime instanceof Map)) {
      // Older public-summary registries may not expose a capability registry.
      return !owner || !('providerName' in owner) || owner.providerName === CUA_PROVIDER
    }
    if (owner?.providerName !== CUA_PROVIDER) return false
    const original = runtime.get(COMPUTER_USE_SKILL)
    if (!isOfficialComputerUse(original) || !original.invocation || original.invocation !== item.invocation ||
        original.description !== item.description || (definition && original !== item)) return false
    // An installation anchor, when available, also authenticates the body of
    // the global runtime registration. Resolve only the package, never load CUA.
    const anchor = ctx?.get?.('profileContext')?.installAnchor
    if (anchor) {
      const prior = verified.get(original)
      if (prior?.anchor !== anchor || prior.content !== original.content) {
        const entry = getAnchorRequire(anchor).resolve('@deepseek-ai/dsh-cua')
        const file = path.resolve(path.dirname(entry), '../assets/computer-use.md')
        if (original.content !== fs.readFileSync(file, 'utf8').trimEnd()) return false
        verified.set(original, { anchor, content: original.content })
      }
    }
    return true
  } catch { return false }
}

const label = value => typeof value === 'string' && /^[\w@.:-]+(?:\/[\w.-]+)?$/.test(value) ? value : ''

/** Return only catalog metadata. The settings view is not an invocation route. */
export async function discoverSkills(ctx, fallbackArray = [], options = {}) {
  const byName = new Map()
  const { unfiltered, ...lookup } = options
  let service
  function add(item, live, key) {
    const name = typeof item === 'string' ? item : item?.name ?? item?.id ?? key
    if (typeof name !== 'string' || !name.trim() || name !== name.trim() || /[\\/:\0]/.test(name) ||
        name === '*' || byName.has(name) || (key !== undefined && key !== name)) return
    if (name.toLowerCase() === COMPUTER_USE_SKILL && (!live || !trustedComputerUse(ctx, service, item))) return
    const provider = live && label(item?.provider)
    byName.set(name, {
      name,
      description: typeof item?.description === 'string' ? item.description : '',
      source: label(item?.source) || (item?.source === '~/.agents' ? '~/.agents' : live ? 'runtime' : 'disk'),
      ...(provider ? { provider } : {}),
    })
  }
  try {
    service = ctx?.get?.('skills') ?? ctx?.skills
    const read = unfiltered === true && readers.get(service?.[catalogKey])
    const snap = await (read ? read(lookup) : typeof service?.list === 'function'
      ? service.list(lookup) : service?.snapshot?.(lookup))
    const items = snap?.skills ?? snap
    if (items instanceof Map) {
      for (const [key, item] of items) add(item, true, key)
    } else if (Array.isArray(items)) {
      for (const item of items) add(item, true)
    }
  } catch (error) {
    if (lookup.signal?.aborted) throw error
    // Optional registry still mounting, or discovery failed: use disk metadata.
  }
  if (Array.isArray(fallbackArray)) for (const item of fallbackArray) add(item, false)
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name))
}
