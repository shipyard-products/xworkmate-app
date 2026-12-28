import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import { bestEffortFailed } from './best-effort.ts'
import type { CatalogModelMeta } from './types.ts'

const VERSION = 1

export interface CatalogSnapshot<TMeta extends CatalogModelMeta = CatalogModelMeta> {
  readonly at: number
  readonly ids: readonly string[]
  readonly meta: Readonly<Record<string, TMeta>>
}

interface CacheFile<TMeta extends CatalogModelMeta = CatalogModelMeta> extends CatalogSnapshot<TMeta> {
  readonly version: number
  readonly baseURL: string
}

export function catalogCachePathFor(cacheDir: string): string {
  const home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  return join(home, 'cache', cacheDir, 'catalog.json')
}

function isMeta<TMeta extends CatalogModelMeta>(value: unknown): value is TMeta {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return typeof record.id === 'string'
    && typeof record.transport === 'string'
    && typeof record.contextWindow === 'number'
    && Array.isArray(record.input)
    && Array.isArray(record.reasoning)
}

function parse<TMeta extends CatalogModelMeta>(value: unknown): CacheFile<TMeta> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  if (record.version !== VERSION || typeof record.baseURL !== 'string') return undefined
  if (typeof record.at !== 'number' || !Number.isFinite(record.at)) return undefined
  if (!Array.isArray(record.ids) || !record.ids.every((id) => typeof id === 'string' && id !== '')) return undefined
  if (typeof record.meta !== 'object' || record.meta === null || Array.isArray(record.meta)) return undefined
  const meta: Record<string, TMeta> = {}
  for (const [id, entry] of Object.entries(record.meta as Record<string, unknown>)) {
    if (isMeta<TMeta>(entry) && entry.id === id) meta[id] = entry
  }
  return { version: VERSION, baseURL: record.baseURL, at: record.at, ids: record.ids, meta }
}

export interface CatalogCacheClient<TMeta extends CatalogModelMeta = CatalogModelMeta> {
  catalogCachePath(): string
  loadCatalogSnapshot(baseURL: string): Promise<CatalogSnapshot<TMeta> | undefined>
  saveCatalogSnapshot(baseURL: string, ids: readonly string[], meta: Readonly<Record<string, TMeta>>): Promise<void>
  clearCatalogSnapshot(): void
}

export function createCatalogCache<TMeta extends CatalogModelMeta = CatalogModelMeta>(cacheDir: string): CatalogCacheClient<TMeta> {
  const catalogCachePath = (): string => catalogCachePathFor(cacheDir)
  const loadCatalogSnapshot = async (baseURL: string): Promise<CatalogSnapshot<TMeta> | undefined> => {
    try {
      const parsed = parse<TMeta>(JSON.parse(await readFile(catalogCachePath(), 'utf8')))
      if (parsed === undefined || parsed.baseURL !== baseURL) return undefined
      return { at: parsed.at, ids: parsed.ids, meta: parsed.meta }
    } catch {
      return undefined
    }
  }
  const saveCatalogSnapshot = async (
    baseURL: string,
    ids: readonly string[],
    meta: Readonly<Record<string, TMeta>>,
  ): Promise<void> => {
    const path = catalogCachePath()
    const temp = `${path}.${process.pid}.${createHash('sha1').update(`${Date.now()}`).digest('hex').slice(0, 8)}.tmp`
    const payload: CacheFile<TMeta> = { version: VERSION, baseURL, at: Date.now(), ids, meta }
    try {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(temp, `${JSON.stringify(payload)}\n`, 'utf8')
      await rename(temp, path)
    } catch (error) {
      bestEffortFailed('catalog cache write failed', error)
      try {
        await unlink(temp)
      } catch (unlinkError) {
        bestEffortFailed('cleanup temp cache failed', unlinkError)
      }
    }
  }
  const clearCatalogSnapshot = (): void => {
    try {
      unlinkSync(catalogCachePath())
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        bestEffortFailed('clear catalog snapshot failed', error)
      }
    }
  }
  return { catalogCachePath, loadCatalogSnapshot, saveCatalogSnapshot, clearCatalogSnapshot }
}
