/**
 * 官方入口本地漂移协调（Q2 / Q66 / Q68）。
 *
 * 空间官方入口（`@deepseek-ai/dsh-config-editor`、`@deepseek-ai/dsh-plugin-manager`）只写两处：
 * 1. `profiles/web/package.json`：启用/禁用/卸载 bundle（本文件不接管，由生成器的 bundle 差分处理）；
 * 2. `profiles/web/cordis.patch.yml`：ConfigEditor.edit 改写「最后一个 id 匹配、非 insert」的 override 行，
 *    没有匹配行时在文件末尾追加 `{id,name,config}`；plugin-manager.writePluginEnabled 在文件末尾追加/改写
 *    `{id,disabled}`。官方组合语义是「后一条 override 整键替换 config」，同一 id 的多条 config 不是字段合并。
 *
 * 本模块只做可逆的文本级小步修补，不执行 YAML 里的 !!js：
 * - 读取最后一条 override 的生效 config（与官方组合语义一致）；
 * - 把官方在本实例里改过的默认模型/思考强度识别为本地漂移并交回生成器并入注册表；
 * - 生成器重写托管块后，把标记块之外的官方 config 行同步为最终值，避免旧副本在下次组合时反覆盖。
 *
 * 大厅显式改动（注册表）与官方本地改动通过 `manifest.officialManagedSnapshot` 区分：
 * 只有文件里的生效值与上一轮生成快照不同，才视为官方本地改动；相同则注册表（大厅）优先。
 */

import { isDeepStrictEqual } from 'node:util'

const MANAGED_START = '# <<< dsh-workspaces:managed:start >>>'
const MANAGED_END = '# <<< dsh-workspaces:managed:end >>>'
const JS_TAG = { tag: 'tag:yaml.org,2002:js', resolve: (value) => value }
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

function parsePatch(text, yaml) {
  if (typeof text !== 'string' || !text.trim() || !yaml?.parseDocument) return null
  let doc
  try {
    doc = yaml.parseDocument(text, { customTags: [JS_TAG], keepSourceTokens:true })
  } catch {
    return null
  }
  if (!doc || doc.errors?.length || !doc.contents || !Array.isArray(doc.contents.items)) return null
  return doc
}

function plainOf(node) {
  try {
    const value = node?.toJSON?.()
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch {
    return null
  }
}

/**
 * 返回最后一个带 `config` 的同 id 顶层 override 的生效 config（官方组合：整键替换）。
 * 没有这样的行返回 null。
 */
export function readLastEntryConfig(text, id, yaml) {
  const doc = parsePatch(text, yaml)
  if (!doc) return null
  let last = null
  for (const node of doc.contents.items) {
    const plain = plainOf(node)
    if (!plain || plain.id !== id || Object.hasOwn(plain, 'insert')) continue
    if (!Object.hasOwn(plain, 'config')) continue
    last = isRecord(plain.config) ? structuredClone(plain.config) : null
  }
  return last
}

/**
 * 读取空间 `llm-pi-ai` 的生效 provider 映射。
 * 与官方一致：最后一条带 config 的 override 整份替换前面的 providers，而不是跨行取并集。
 * @returns {{ providers: Record<string, any>, hasEntry: boolean }}
 */
export function readEffectiveLlmProviders(text, yaml) {
  const cfg = readLastEntryConfig(text, 'llm-pi-ai', yaml)
  if (cfg === null) return { providers: {}, hasEntry: false }
  const providers = {}
  const raw = cfg.providers
  if (isRecord(raw)) {
    for (const [key, value] of Object.entries(raw)) {
      if (value === null || value === undefined) continue
      if (typeof value === 'object') providers[key] = structuredClone(value)
    }
  }
  return { providers, hasEntry: true }
}

/** 只保留官方默认模型行里与生成器有关的三个字段，便于稳定比较。 */
export function normalizeDefaultModelConfig(raw) {
  if (!isRecord(raw)) return null
  const provider = typeof raw.provider === 'string' ? raw.provider.trim() : ''
  const model = typeof raw.model === 'string' ? raw.model.trim() : ''
  const reasoningEffort = typeof raw.reasoningEffort === 'string' && raw.reasoningEffort.trim() ? raw.reasoningEffort.trim() : null
  if (!provider && !model) return null
  return {
    ...(provider ? { provider } : {}),
    ...(model ? { model } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
  }
}

/**
 * 官方「默认模型 / 思考强度」本地漂移识别。
 * 上一轮生成快照存在且与当前文件生效值不同 → 认定官方入口改过，采用文件现值；
 * 否则注册表（大厅）优先（大厅改默认模型后，文件里尚未刷新的旧值不得反写）。
 *
 * @returns {{ changed: boolean, models: object, adopted?: object|null }}
 */
export function adoptOfficialDefaultModelDrift({ space, previousManifest, existingPatch, yaml }) {
  const curModels = isRecord(space?.models) ? space.models : {}
  const snap = previousManifest?.officialManagedSnapshot
  if (!isRecord(snap) || !Object.hasOwn(snap, 'defaultModel')) return { changed: false, models: curModels }
  const baseline = normalizeDefaultModelConfig(snap.defaultModel)
  const existing = normalizeDefaultModelConfig(readLastEntryConfig(existingPatch, 'agent-default-model', yaml))
  if (isDeepStrictEqual(existing, baseline)) return { changed: false, models: curModels }

  const next = { ...curModels }
  const params = { ...(isRecord(curModels.defaultParams) ? curModels.defaultParams : {}) }
  if (existing === null) {
    // 官方把默认模型行改回空/移除：尊重本实例的删除，不保留早已过时的注册表值。
    next.defaultModel = null
    delete params.reasoningEffort
  } else {
    const route = existing.provider && existing.model ? `${existing.provider}/${existing.model}` : (existing.model || null)
    next.defaultModel = route
    if (existing.reasoningEffort) params.reasoningEffort = existing.reasoningEffort
    else delete params.reasoningEffort
    if (route && route.includes('/') && Array.isArray(next.allowed) && next.allowed.length > 0 && !next.allowed.includes(route)) {
      next.allowed = [...next.allowed, route]
    }
  }
  next.defaultParams = params
  return { changed: !isDeepStrictEqual(next, curModels), models: next, adopted: existing }
}

/**
 * 生成器写入托管块后，把标记块之外的官方 ConfigEditor 行同步为最终生成值：
 * - `llm-pi-ai`：只更新该行 config.providers，保留行内其他 config 字段；
 * - `agent-default-model`：同步 provider/model/reasoningEffort；最终没有默认模型时清掉这些官方 config 行。
 *
 * 只触碰「标记块之外、非 insert、带 config 的对象行」；insert 行（连接器等）与用户手写注释不动。
 * @param {string} text 已合并托管块的完整补丁文本
 * @param {object} yaml getYamlModule(...)
 * @param {{ piAiProviders?: Record<string, any>, defaultModel?: object|null }} desired
 * @returns {{ text: string, changed: boolean }}
 */
export function reconcileOfficialOverrideRows(text, yaml, desired = {}) {
  const doc = parsePatch(text, yaml)
  if (!doc) return { text, changed: false }
  const items = doc.contents.items
  // The first outside row may own the preceding managed:end comment. Avoid
  // removing it or re-serialising unrelated YAML tags along with a model row.
  const edits=[]
  function replaceRow(i,value) {
    const token=doc.contents.srcToken?.items?.[i]?.start?.find(t=>t.type==='seq-item-ind')
    if (!token || doc.contents.flow) throw Error('Expected a block sequence')
    const start=token.offset-token.indent
    const end=items[i].range[1]
    const replacement=value?yaml.stringify([value],{lineWidth:0}).trimEnd().replace(/^/gm,' '.repeat(token.indent)):''
    edits.push({start,end,replacement})
  }
  const managedStart = text.indexOf(MANAGED_START)
  const managedEnd = text.indexOf(MANAGED_END)
  const insideManaged = (node) => managedStart >= 0 && managedEnd > managedStart && Array.isArray(node?.range) && node.range[0] > managedStart && node.range[0] < managedEnd
  let changed = false

  const outsideConfigIndexes = (id) => {
    const out = []
    for (let i = 0; i < items.length; i++) {
      const node = items[i]
      if (insideManaged(node)) continue
      const plain = plainOf(node)
      if (!plain || plain.id !== id || Object.hasOwn(plain, 'insert')) continue
      if (Object.hasOwn(plain, 'config') && isRecord(plain.config)) out.push({ i, config: plain.config, plain })
    }
    return out
  }

  if (isRecord(desired.piAiProviders)) {
    const want = structuredClone(desired.piAiProviders)
    for (const { i, config } of outsideConfigIndexes('llm-pi-ai')) {
      if (isDeepStrictEqual(config.providers ?? {}, want)) continue
      replaceRow(i,{...plainOf(items[i]),config:{...config,providers:want}})
      changed = true
    }
  }

  if (Object.hasOwn(desired, 'defaultModel')) {
    const want = isRecord(desired.defaultModel) ? normalizeDefaultModelConfig(desired.defaultModel) : null
    if (want) {
      // 最后一个带 config 的官方行是生效行；前面若有历史官方行也一并刷新，避免陈旧副本在未来重新露出。
      for (const { i, config } of outsideConfigIndexes('agent-default-model')) {
        const normalizedCurrent = normalizeDefaultModelConfig(config)
        if (isDeepStrictEqual(normalizedCurrent, want) && Object.keys(config).length === Object.keys(want).length) continue
        replaceRow(i,{...plainOf(items[i]),config:want})
        changed = true
      }
    } else {
      for (let i = items.length - 1; i >= 0; i--) {
        const node = items[i]
        if (insideManaged(node)) continue
        const plain = plainOf(node)
        if (!plain || plain.id !== 'agent-default-model' || Object.hasOwn(plain, 'insert') || !Object.hasOwn(plain, 'config')) continue
        const {config,...left}=plain
        replaceRow(i,Object.keys(left).every(key=>key==='id'||key==='name')?null:left)
        changed = true
      }
    }
  }

  for(const {start,end,replacement} of edits.sort((a,b)=>b.start-a.start)){
    const newline=text.slice(start,end).endsWith('\n')?'\n':''
    text=text.slice(0,start)+replacement+(replacement?newline:'')+text.slice(end)
  }
  return {text,changed}
}
