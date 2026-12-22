export type ImageMime = 'image/png' | 'image/jpeg' | 'image/webp'

export const IMAGE_ASSET_MAX_BYTES = 4 * 1024 * 1024
export const IMAGE_BOOK_MAX_BYTES = 40 * 1024 * 1024
export const IMAGE_MAX_EDGE_PX = 1536
export const IMAGE_MAX_PIXELS = 12_000_000
export const IMAGE_MAX_RECORDS_PER_BOOK = 100
export const IMAGE_MAX_CANDIDATES_PER_TARGET = 20

export interface ImageAssetRef {
  assetId: string
  sha256: string
  mime: ImageMime
  byteLength: number
  width?: number
  height?: number
  createdAt: string
}

export interface ImagePlacement {
  targetKind: 'cover' | 'character' | 'scene' | 'item' | 'custom'
  targetId: string
  assetId: string
  sourceLabel?: string
  sourceVersionId?: string
  chapterId?: string
  excerpt?: string
  createdAt: string
  updatedAt: string
}

export interface ImageGenerationRecord {
  id: string
  targetKind: ImagePlacement['targetKind']
  targetId: string
  assetId?: string
  candidateAssetIds?: string[]
  modelId?: string
  modelName?: string
  prompt: string
  revisedPrompt?: string
  status: 'completed' | 'failed' | 'refused' | 'cancelled'
  error?: string
  createdAt: string
  updatedAt: string
}

export interface ImageProjectManifest {
  novelId: string
  assets: ImageAssetRef[]
  placements: ImagePlacement[]
  generations: ImageGenerationRecord[]
  updatedAt: string
}

export interface CoverTextLayout {
  authorText?: string
  font: 'serif' | 'sans' | 'kai'
  position: 'top' | 'center' | 'bottom'
  align: 'left' | 'center' | 'right'
  titleScale?: number
}
