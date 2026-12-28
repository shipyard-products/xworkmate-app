import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { isLockedTool, isMcpTool } from './grouping.js'


function packageName(specifier) {
  if (typeof specifier !== 'string') return
  const pkg = /^(?:@[\w.-]+\/)?[\w-][\w.-]*(?=\/|$)/.exec(specifier)?.[0]
  if (!pkg || ['apply', 'anonymous', 'default'].includes(pkg)) return
  return ['dsh-session-hub-router', 'dsh-session-hub-gate'].includes(pkg) ? 'dsh-session-hub' : pkg
}




function sources(ctx, fiber, pkg) {
  const texts = [Function.prototype.toString.call(fiber.runtime.callback)]
  const entry = fiber.entry
  if (!entry || entry.options?.group) return texts
  const base = entry.parent?.tree?.ctx?.baseUrl ?? ctx.baseUrl
  if (!base) return texts
  try {
    const info = ctx.get?.('pluginPackages')?.packageOf?.(pkg, base)
    const manifest = info?.manifestPath ?? createRequire(base).resolve(pkg + '/package.json')
    const root = fs.realpathSync(path.dirname(manifest)) + path.sep
    const metadata = info?.manifest ?? JSON.parse(fs.readFileSync(manifest, 'utf8'))
    if (metadata.name !== pkg) return texts
    const sub = entry.options.name?.slice(pkg.length)
    const exp = metadata.exports?.['.' + (sub || '')] ?? metadata.exports?.['.'] ?? metadata.exports
    const main = typeof exp === 'string' ? exp : exp?.import ?? exp?.default ?? metadata.main ?? 'index.js'
    const queue = new Set([path.resolve(root, main)])
    let budget = 2 * 1024 * 1024, remaining = 32
    for (const file of queue) {
      if (--remaining < 0 || budget <= 0) break
      if (!file.startsWith(root) || !/\.[cm]?js$/i.test(file)) continue
      try {
        const real = fs.realpathSync(file)
        if (!real.startsWith(root)) continue
        const stat = fs.statSync(real)
        if (!stat.isFile() || stat.size > budget) continue
        budget -= stat.size
        const code = fs.readFileSync(real, 'utf8')
        texts.push(code)
        for (const m of code.matchAll(/\b(?:from|import|require\()\s*['"](\.{1,2}\/[^'"\r\n]+\.[cm]?js)['"]/g)) {
          if (queue.size >= 32) break
          queue.add(path.resolve(path.dirname(real), m[1]))
        }
      } catch {  }
    }
  } catch {  }
  return texts
}

const contributes = effect => /^tools\.(register|include)\(\)$/.test(effect.label) || effect.children?.some(contributes)

function discoverExisting(ctx, definitions, ownerOf, runtimes) {
  const owners = new WeakMap()
  const pending = definitions.filter(d => d?.name && !registrations.has(d) && !isMcpTool(d.name) && !isLockedTool(d.name))
  if (!pending.length) return owners
  const matches = new Map()
  const scanned = new Set()
  for (const runtime of runtimes) {
    for (const fiber of runtime.fibers ?? []) {
      try {
        const pkg = ownerOf(fiber)
        if (!pkg || scanned.has(fiber.runtime) || !fiber.getEffects?.().some(contributes)) continue
        scanned.add(fiber.runtime)
        const texts = sources(ctx, fiber, pkg)


        const names = new Set()
        for (const code of texts) {
          for (const m of code.matchAll(/\b(?:register\w*|regTool|addTool|defineTool|tool)\(\s*(?:\{\s*name\s*:\s*)?['"`]([\w-]+)['"`]/gi)) names.add(m[1])
          for (const m of code.matchAll(/\bname\s*:\s*['"`]([\w-]+)['"`]\s*,\s*description\s*:/g)) names.add(m[1])


          const constants = new Map()
          for (const m of code.matchAll(/\bconst\s+([\w$]{1,96})\s*=\s*(['"`])([\w-]{1,128})\2(?=[\t ]*(?:[;,\r\n]|$))/g)) {
            if (constants.size >= 1024) break
            constants.set(m[1], constants.has(m[1]) ? null : m[3])
          }
          for (const m of code.matchAll(/\bname\s*:\s*([\w$]{1,96})\s*(?=[,}])/g)) {
            const literal = constants.get(m[1])
            if (literal) names.add(literal)
          }
        }
        for (const d of pending) {
          const fn = typeof d.execute === 'function' ? Function.prototype.toString.call(d.execute) : ''
          if (!names.has(d.name) && !(fn.length >= 48 && !fn.includes('[native code]') && texts.some(s => s.includes(fn)))) continue
          if (matches.has(d) && matches.get(d) !== pkg) matches.set(d, null)
          else matches.set(d, pkg)
        }
      } catch {  }
    }
  }
  for (const [d, pkg] of matches) if (pkg) owners.set(d, pkg)
  return owners
}


const registrations = new WeakMap()

export function createOwners(ctx, definitions) {
  let resolution
  try { resolution = ctx.get?.('pluginPackages')?.resolution } catch {  }
  const packages = new Map((resolution?.entries ?? []).map(row => [row.name, row.scope]))
  for (const pkg of resolution?.localPackageNames ?? []) packages.set(pkg, 'profile')
  function ownerOf(fiber) {
    const entry = fiber?.entry?.options
    const pkg = packageName(entry?.name && !entry.group ? entry.name : fiber?.runtime?.name)
    const scope = packages.get(pkg)

    if (scope === 'installation' || (!scope && pkg?.startsWith('@deepseek-ai/'))) return
    return pkg
  }
  const existing = discoverExisting(ctx, definitions, ownerOf, ctx.registry?.values?.() ?? [])


  function activated(fiber, getDefinitions) {
    if (fiber?.state !== 2 || !ownerOf(fiber) || !fiber.getEffects?.().some(contributes)) return false
    const pending = getDefinitions().filter(d => !owner(d))
    const found = discoverExisting(ctx, pending, ownerOf, [{ fibers: [fiber] }])
    let changed = false
    for (const d of pending) if (found.has(d)) {
      existing.set(d, found.get(d))
      changed = true
    }
    return changed
  }
  function owner(definition) {
    try {
      let d = definition
      for (let depth = 0; d && depth < 8; depth++, d = d.origin) {
        const pkg = registrations.get(d) ?? packageName(d.pluginName ?? d.packageName ?? d.plugin?.name) ?? existing.get(d)
        if (pkg) return pkg
      }
    } catch {  }
  }




  function observe() {
    return ctx.on('internal/get', (caller, key, _error, next) => {
      const service = next()
      if (key !== 'tools' || !service || caller.fiber === ctx.fiber) return service
      const pkg = ownerOf(caller.fiber)
      if (!pkg) return service
      return new Proxy(service, {
        get(target, prop, receiver) {
          if (prop !== 'register') return Reflect.get(target, prop, receiver)
          const value = Reflect.get(target, prop, target)
          if (typeof value !== 'function') return value
          return function (definition, ...args) {
            const previous = registrations.get(definition)
            if (definition && typeof definition === 'object') registrations.set(definition, pkg)
            try { return Reflect.apply(value, target, [definition, ...args]) }
            catch (error) {
              if (previous) registrations.set(definition, previous)
              else registrations.delete(definition)
              throw error
            }
          }
        },
      })
    })
  }
  return { owner, observe, activated }
}
