import { isSensitiveText } from './resource-inventory.js'
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const SCOPE_CONFIG_KEY = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/
const SCOPE_CONFIG_SECRET_KEY = /(?:secret|token|password|passwd|pwd|credential|authorization|cookie|private[_-]?key|api[_-]?key|access[_-]?key|bearer|session)/i
const SCOPE_CONFIG_PATH_KEY = /(?:^|[_-])(?:path|file|filepath|dir|directory|cwd|url|uri|command|cmd|env|headers|args)(?:$|[_-])/i
const SCOPE_CONFIG_STRING = /^[A-Za-z0-9][A-Za-z0-9._:@+-]*$/

/**
 * Validate the optional per-binding scoped configuration. It is deliberately a
 * tiny flat dictionary of short labels/scalars, never a credential or path.
 * The limits mirror the owner-pool consumer so anything accepted here can be
 * sent without changing its meaning.
 */
export function normalizeScopeConfig(raw) {
  if (!plain(raw)) throw new Error('scopeConfig 必须是平面字典 / scopeConfig must be a flat plain object')
  const proto = Object.getPrototypeOf(raw)
  if (proto !== Object.prototype && proto !== null) throw new Error('scopeConfig 必须是普通字典 / scopeConfig must be a plain dictionary')
  if (Object.getOwnPropertySymbols(raw).length) throw new Error('scopeConfig 只能含简单字段 / scopeConfig accepts simple string fields only')
  const entries = Object.entries(raw)
  if (entries.length > 32) throw new Error('scopeConfig 字段过多 / scopeConfig has too many fields')
  const out = {}
  for (const [key, value] of entries) {
    if (!SCOPE_CONFIG_KEY.test(key) || key === 'constructor' || key === 'prototype') {
      throw new Error('scopeConfig 字段名只能是简短字母数字标识 / scopeConfig keys must be short alphanumeric identifiers')
    }
    const normalizedKey = key.replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    if (SCOPE_CONFIG_SECRET_KEY.test(key) || SCOPE_CONFIG_PATH_KEY.test(normalizedKey) || Object.hasOwn(Object.prototype,key) || /^(?:key|auth|environment|scripts?|endpoint|home|root|filename|workdir|directories|paths|files)$/i.test(key)) {
      throw new Error('scopeConfig 不接受密钥或路径类字段 / scopeConfig must not contain credential or path fields')
    }
    if (typeof value === 'string') {
      if (value.length > 128 || /[\u0000-\u001f\u007f]/.test(value) || /[\\/]/.test(value) ||
          value.includes('..') || value.includes('://') || /^[A-Za-z]:/.test(value) || value.startsWith('~') ||
          !SCOPE_CONFIG_STRING.test(value)) {
        throw new Error('scopeConfig 字符串值必须是简短标识，不能含密钥或路径 / scopeConfig string values must be short non-path labels')
      }
      if (isSensitiveText(value) || /^(?:(?:sk|pk|rk)[_-]|gh[pousr][_-]|github_pat_|xox[baprs][_-]|AKIA|ASIA|AIza|Bearer\b|Basic\b)/i.test(value)) throw new Error('scopeConfig 不接受密钥或路径 / scopeConfig must not contain credentials or paths')
    } else if (typeof value === 'number') {
      if (!Number.isFinite(value)) throw new Error('scopeConfig 数值必须是有限原始标量 / scopeConfig numeric values must be finite scalars')
    } else if (typeof value !== 'boolean' && value !== null) {
      throw new Error('scopeConfig 值只能是字符串、数字、布尔或 null / scopeConfig values must be primitive scalars')
    }
    out[key] = value
  }
  let size = 0
  try { size = Buffer.byteLength(JSON.stringify(out), 'utf8') } catch {
    throw new Error('scopeConfig 无法序列化 / scopeConfig is not serializable')
  }
  if (size > 2048) throw new Error('scopeConfig 过大 / scopeConfig is too large')
  return out
}

