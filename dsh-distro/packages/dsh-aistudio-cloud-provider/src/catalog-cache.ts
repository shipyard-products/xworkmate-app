import {
  createCatalogCache,
  type CatalogSnapshot as CoreCatalogSnapshot,
} from '@ai-workspace-lab/dsh-cloud-provider-core/catalog-cache'
import type { OllamaCloudModelMeta } from './models.generated.ts'

export type CatalogSnapshot = CoreCatalogSnapshot<OllamaCloudModelMeta>

const cache = createCatalogCache<OllamaCloudModelMeta>('dsh-aistudio-cloud')

export const catalogCachePath = cache.catalogCachePath
export const loadCatalogSnapshot = cache.loadCatalogSnapshot
export const saveCatalogSnapshot = cache.saveCatalogSnapshot
export const clearCatalogSnapshot = cache.clearCatalogSnapshot
