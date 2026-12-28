// New spaces only. A stored allowlist, even [], is a deliberate ceiling:
// old versions did not record whether a missing group was unchecked by hand.
export const DEFAULT_GROUPS = Object.freeze([
  'builtin:core', 'builtin:filesystem', 'builtin:shell', 'builtin:subagent', 'builtin:skills',
  'plugin:dsh-isolated-workspaces', 'plugin:dsh-ledger-memory', 'plugin:*',
])

// Display facets, not permission groups. In particular read_image is still
// filesystem and user_terminal_* is still core, even in the same family.
export function toolFamily(name) {
  if (typeof name !== 'string') return 'other'
  if (/^web_?(search|fetch)$/i.test(name)) return 'web'
  if (/^cua(?:_run_code)?$/i.test(name)) return 'computer'
  if (/^(?:read_?image|(?:codex_)?image_(?:generate|edit))$/i.test(name)) return 'image'
  if (/^(?:(?:document|office|univer)_|load_workspace_dependencies$|present$)/i.test(name)) return 'office'
  if (/^session_(?:event_)?(?:search|trace|read)$/i.test(name)) return 'history'
  if (/^(?:(?:user_)?terminal_|job_|pwsh$|powershell$|bash$|shell$)/i.test(name)) return 'terminal'
  if (/^(?:subagent(?:_|$)|team_task_|list_agents$|list_subagent_models$|(?:spawn|wait|interrupt|close)_agent$|(?:session_)?send_message$|delegate$)/i.test(name)) return 'agent'
  return 'other'
}

export function groupAllowed(groups, id) {
  if (id === 'plugin:dsh-isolated-workspaces' || groups == null) return true
  const set = groups instanceof Set ? groups : new Set(groups)
  if (id.startsWith('plugin:') && set.has(`deny:${id}`)) return false
  return set.has('*') || set.has(id) ||
    (id.startsWith('plugin:') && set.has('plugin:*')) ||
    (id.startsWith('builtin:') && set.has('builtin:*')) ||
    (id.startsWith('mcp:') && set.has('mcp:*'))
}

// Keep the exception inside the existing group list so clones, snapshots and
// shared templates cannot lose it. Removing a group wins over adding it.
export function pluginExceptions(next, added, removed) {
  const groups = new Set(next)
  // After opting out, don't reclassify unknown extensions as allowed core tools.
  if (removed?.includes('plugin:*')) groups.add('policy:explicit-plugins')
  else if (added?.includes('plugin:*')) groups.delete('policy:explicit-plugins')
  for (const g of added || []) if (typeof g === 'string' && g.startsWith('plugin:')) groups.delete(`deny:${g}`)
  for (const g of removed || []) {
    if (typeof g !== 'string' || !g.startsWith('plugin:') || g === 'plugin:*' || g === 'plugin:dsh-isolated-workspaces') continue
    groups.delete(g)
    groups.add(`deny:${g}`)
  }
  return [...groups]
}
