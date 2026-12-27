'use strict';

/** Extract ordered directory paths from a DSH 0.4+ Environment object. */
function directoriesFromEnvironment(env) {
  if (!env || !Array.isArray(env.resources)) return null;
  const paths = env.resources
    .filter((resource) => resource && resource.kind === 'dir' && typeof resource.path === 'string' && resource.path.trim())
    .map((resource) => resource.path);
  return paths.length ? paths : null;
}

/** Read a workspace's directories from a DSH 0.4+ workspaceRegistry; returns null on older hosts. */
function registryWorkspaceDirectories(registry, workspace) {
  const id = workspace && workspace.defaultEnvironmentId;
  if (!id || !registry || !registry.environments || typeof registry.environments.get !== 'function') return null;
  return directoriesFromEnvironment(registry.environments.get(id));
}

/** Enrich workspace.follow baseline payloads with resolved directories when `environments` is present. */
function withWorkspaceDirectories(value) {
  if (!value || !Array.isArray(value.items) || !Array.isArray(value.environments)) return value;
  const byId = new Map();
  for (const env of value.environments) {
    if (env && typeof env.environmentId === 'string') byId.set(env.environmentId, env);
  }
  let changed = false;
  const items = value.items.map((item) => {
    const dirs = item && item.defaultEnvironmentId
      ? directoriesFromEnvironment(byId.get(item.defaultEnvironmentId))
      : null;
    if (!dirs) return item;
    changed = true;
    return { ...item, directories: dirs };
  });
  return changed ? { ...value, items } : value;
}

/** Collect all valid directory paths declared on a workspace item (multi-dir `directories` or legacy `path`). */
function workspacePathsOf(item) {
  if (!item || typeof item !== 'object') return [];
  const rawList = [];
  if (Array.isArray(item.directories) && item.directories.length) {
    rawList.push(...item.directories);
  }
  if (typeof item.path === 'string') {
    rawList.push(item.path);
  }
  const seen = new Set();
  const result = [];
  for (const raw of rawList) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

module.exports = {
  directoriesFromEnvironment,
  registryWorkspaceDirectories,
  withWorkspaceDirectories,
  workspacePathsOf,
};
