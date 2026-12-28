








const MCP_PREFIX_RE = /^mcp__([A-Za-z0-9_-]{1,32}?)__/

export const DESCRIBE_TOOL_NAME = 'describe_tool'
export const isLockedTool = name => name === 'run_code' || name === DESCRIBE_TOOL_NAME


export const UNGROUPED_ID = 'ungrouped'


export const MCP_PREFIX = 'mcp:'


export const PLUGIN_PREFIX = 'plugin:'






export function parseMcpServer(toolName) {
  if (typeof toolName !== 'string') return undefined
  const m = MCP_PREFIX_RE.exec(toolName)
  return m ? m[1] : undefined
}






export function isMcpTool(toolName) {
  return parseMcpServer(toolName) !== undefined
}











export function schemaBytes(schema) {
  try {
    return Buffer.byteLength(JSON.stringify(schema), 'utf8')
  } catch {
    return 0
  }
}












export function estimateTokens(bytes) {
  return Math.round(bytes / 4)
}










export function countParams(schema) {
  try {
    const props = schema?.parameters?.properties
    return props && typeof props === 'object' ? Object.keys(props).length : 0
  } catch {
    return 0
  }
}

















export function groupSchemas(schemas, catalog, owners) {
  const list = Array.isArray(schemas) ? schemas : []
  const plugins = catalog && typeof catalog === 'object' && catalog.plugins ? catalog.plugins : {}


  const toolToPlugin = new Map()
  for (const [pkgName, entry] of Object.entries(plugins)) {
    const tools = Array.isArray(entry?.tools) ? entry.tools : []
    for (const toolName of tools) {

      if (!toolToPlugin.has(toolName)) toolToPlugin.set(toolName, pkgName)
    }
  }


  const groups = new Map()

  const byToolName = new Map()


  function ensure(id, kind, label) {
    let g = groups.get(id)
    if (g === undefined) {
      g = { id, kind, label, toolNames: [], bytes: 0, tools: [] }
      groups.set(id, g)
    }
    return g
  }

  for (const schema of list) {
    const toolName = schema?.name
    if (typeof toolName !== 'string' || toolName === '') continue

    const server = parseMcpServer(toolName)
    let group
    if (server !== undefined) {

      group = ensure(`${MCP_PREFIX}${server}`, 'mcp', server)
    } else {
      const pkgName = isLockedTool(toolName) ? undefined : toolToPlugin.get(toolName) ?? owners?.get(toolName)
      if (pkgName !== undefined) {

        const entry = plugins[pkgName] ?? {}
        const label = typeof entry.label === 'string' && entry.label !== '' ? entry.label : pkgName
        group = ensure(`${PLUGIN_PREFIX}${pkgName}`, 'plugin', label)
      } else {

        group = ensure(UNGROUPED_ID, 'ungrouped', '未归类')
      }
    }

    const bytes = schemaBytes(schema)
    group.toolNames.push(toolName)
    group.bytes += bytes


    group.tools.push({
      name: toolName,
      description: typeof schema?.description === 'string' ? schema.description : '',
      bytes,
      tokens: estimateTokens(bytes),
      paramCount: countParams(schema),
    })
    byToolName.set(toolName, group.id)
  }


  const out = [...groups.values()]
  const kindOrder = { mcp: 0, plugin: 1, ungrouped: 2 }
  out.sort((a, b) => {
    const ka = kindOrder[a.kind] ?? 9
    const kb = kindOrder[b.kind] ?? 9
    if (ka !== kb) return ka - kb
    if (a.id === b.id) return 0
    return a.label < b.label ? -1 : a.label > b.label ? 1 : a.id < b.id ? -1 : 1
  })

  return { groups: out, byToolName }
}

























export function resolveHiddenToolNames(grouped, hiddenGroupIds, hiddenToolNames) {
  const hidden = new Set()

  const groupSet = hiddenGroupIds instanceof Set ? hiddenGroupIds : new Set()
  const toolSet = hiddenToolNames instanceof Set ? hiddenToolNames : new Set()


  for (const group of grouped.groups) {
    if (group.kind === 'ungrouped') continue
    if (!groupSet.has(group.id)) continue
    for (const toolName of group.toolNames) {
      if (isLockedTool(toolName)) continue
      hidden.add(toolName)
    }
  }


  for (const toolName of toolSet) {
    if (isLockedTool(toolName)) continue
    hidden.add(toolName)
  }

  return hidden
}





























export function resolveToolModes(grouped, modes) {
  const hiddenGroups = modes?.hiddenGroups instanceof Set ? modes.hiddenGroups : new Set()
  const hiddenTools = modes?.hiddenTools instanceof Set ? modes.hiddenTools : new Set()
  const lazyGroups = modes?.lazyGroups instanceof Set ? modes.lazyGroups : new Set()
  const lazyTools = modes?.lazyTools instanceof Set ? modes.lazyTools : new Set()


  const byTool = new Map()

  const put = (name, state) => {
    if (isLockedTool(name)) return
    const prev = byTool.get(name)

    const rank = { disabled: 3, lazy: 2, resident: 1 }
    if (prev === undefined || rank[state] > rank[prev]) byTool.set(name, state)
  }

  for (const group of Array.isArray(grouped?.groups) ? grouped.groups : []) {


    const lockable = group.kind !== 'ungrouped'
    const groupDisabled = lockable && hiddenGroups.has(group.id)
    const groupLazy = lockable && lazyGroups.has(group.id)
    for (const name of group.toolNames ?? []) {
      if (groupDisabled) put(name, 'disabled')
      else if (groupLazy) put(name, 'lazy')
      else put(name, 'resident')
    }
  }


  for (const name of hiddenTools) put(name, 'disabled')
  for (const name of lazyTools) put(name, 'lazy')

  const disabled = new Set()
  const lazy = new Set()
  const deny = new Set()
  const resident = new Set()

  for (const [name, state] of byTool) {
    if (state === 'disabled') {
      disabled.add(name)
      deny.add(name)
    } else if (state === 'lazy') {
      lazy.add(name)
      deny.add(name)
    } else {
      resident.add(name)
    }
  }

  return { disabled, lazy, deny, resident }
}





















export function buildLazyCatalog(grouped, lazyNames, options) {
  const set = lazyNames instanceof Set ? lazyNames : new Set()
  if (set.size === 0) return ''
  const maxPerGroup = Number.isFinite(options?.maxNamesPerGroup) ? options.maxNamesPerGroup : 8

  const lines = []
  for (const group of Array.isArray(grouped?.groups) ? grouped.groups : []) {
    const lazyInGroup = (group.toolNames ?? []).filter((n) => set.has(n))
    if (lazyInGroup.length === 0) continue


    const sorted = lazyInGroup.slice().sort()
    const shown = sorted.slice(0, maxPerGroup)
    const rest = sorted.length - shown.length
    const tail = rest > 0 ? `，等 ${rest} 个` : ''
    const head = `${group.label}（${sorted.length} 个）`
    lines.push(`- ${head}：${shown.join(', ')}${tail}`)
  }

  if (lines.length === 0) return ''

  return [
    '【工具目录】以下工具为「按需」，当前不在工具表里、不可直接调用。',
    '需要时先调 describe_tool（传 name 或 names）拿到完整参数，**下一步即可调用**。',
    ...lines,
  ].join('\n')
}









export function applyGate(schemas, hiddenToolNames, reorderPlan) {
  const list = Array.isArray(schemas) ? schemas : []
  const kept = hiddenToolNames && hiddenToolNames.size > 0
    ? list.filter((s) => !hiddenToolNames.has(s?.name))
    : list.slice()

  if (reorderPlan === null || reorderPlan === undefined) return kept
  return reorderSchemas(kept, reorderPlan)
}











export function reorderSchemas(schemas, reorderPlan) {

  const weighted = schemas.map((schema, index) => ({
    schema,
    weight: reorderPlan.weightOf(schema?.name),
    index,
  }))
  weighted.sort((a, b) => {
    if (a.weight !== b.weight) return a.weight - b.weight


    const an = typeof a.schema?.name === 'string' ? a.schema.name : ''
    const bn = typeof b.schema?.name === 'string' ? b.schema.name : ''
    if (an !== bn) return an < bn ? -1 : 1
    return a.index - b.index
  })
  return weighted.map((w) => w.schema)
}
