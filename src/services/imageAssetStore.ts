import { detectImageMime, MAX_IMAGE_BYTES } from './imageSecurity'
import { createImageAssetBrowserBackend, type ImageAssetBrowserBackend } from './imageAssetBrowserStore'
import type { ImageAssetRef, ImageGenerationRecord, ImageMime, ImagePlacement, ImageProjectManifest } from '@/types/image'
import { IMAGE_ASSET_MAX_BYTES, IMAGE_BOOK_MAX_BYTES, IMAGE_MAX_CANDIDATES_PER_TARGET, IMAGE_MAX_RECORDS_PER_BOOK, IMAGE_MAX_EDGE_PX, IMAGE_MAX_PIXELS } from '@/types/image'

export type ImageAssetBackend = ImageAssetBrowserBackend
let injected: ImageAssetBackend | undefined
const memoryBlobs = new Map<string, Uint8Array>(); const memoryManifests = new Map<string, ImageProjectManifest>()
const memoryBackend: ImageAssetBackend = {
  readManifest: async id => memoryManifests.get(id) || null,
  writeManifest: async (id, value) => { memoryManifests.set(id, value) },
  deleteManifest: async id => { memoryManifests.delete(id) },
  listManifestNovelIds: async () => [...memoryManifests.keys()],
  putBlob: async bytes => { const mime = detectImageMime(bytes) as ImageMime | null; if (!mime) throw new Error('图片数据无效或格式不受支持'); const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes).buffer); const sha256 = [...new Uint8Array(digest)].map(v => v.toString(16).padStart(2, '0')).join(''); memoryBlobs.set(sha256, bytes.slice()); return { sha256, mime, byteLength: bytes.byteLength } },
  getBlob: async sha => memoryBlobs.get(sha)?.slice() || null,
  pruneOrphans: async () => { const used = new Set([...memoryManifests.values()].flatMap(m => m.assets.map(a => a.sha256))); let n = 0; for (const key of memoryBlobs.keys()) if (!used.has(key)) { memoryBlobs.delete(key); n++ } return n },
}
export function setImageAssetBackend(backend?: ImageAssetBackend) { injected = backend }
function backend(): ImageAssetBackend {
  if (injected) return injected
  const api = typeof window !== 'undefined' ? window.electronAPI : undefined
  if (api?.imageAssetReadManifest && api.imageAssetWriteManifest && api.imageAssetPutBlob && api.imageAssetGetBlob) return {
    readManifest: api.imageAssetReadManifest,
    writeManifest: api.imageAssetWriteManifest,
    deleteManifest: api.imageAssetDeleteManifest!,
    listManifestNovelIds: api.imageAssetListManifestNovelIds!,
    putBlob: api.imageAssetPutBlob,
    getBlob: api.imageAssetGetBlob,
    pruneOrphans: api.imageAssetPruneOrphans!,
  }
  if (typeof indexedDB === 'undefined') return memoryBackend
  return createImageAssetBrowserBackend()
}
const emptyManifest = (novelId: string): ImageProjectManifest => ({ novelId, assets: [], placements: [], generations: [], updatedAt: new Date().toISOString() })
const totalBytes = (m: ImageProjectManifest) => m.assets.reduce((n, x) => n + x.byteLength, 0)

export async function readImageManifest(novelId: string) { return (await backend().readManifest(novelId)) || emptyManifest(novelId) }
export async function listImageManifestNovelIds() { return backend().listManifestNovelIds() }
export async function writeImageManifest(novelId: string, manifest: ImageProjectManifest) { return backend().writeManifest(novelId, manifest) }
export async function putRawImageBlob(bytes: Uint8Array) { return backend().putBlob(bytes) }
export async function saveImageAsset(novelId: string, bytes: Uint8Array, meta: { width?: number; height?: number } = {}) {
  if (bytes.byteLength > IMAGE_ASSET_MAX_BYTES) throw new Error('图片超过 4 MiB 上限，未保存图片')
  const mime = detectImageMime(bytes) as ImageMime | null
  if (!mime) throw new Error('图片数据无效或格式不受支持，未保存图片')
  const m = await readImageManifest(novelId)
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes).buffer)
  const sha256 = [...new Uint8Array(digest)].map(v => v.toString(16).padStart(2, '0')).join('')
  const existing = m.assets.find(x => x.sha256 === sha256)
  if (!existing && totalBytes(m) + bytes.byteLength > IMAGE_BOOK_MAX_BYTES) throw new Error('本书图片资源已超过 40 MiB 上限，未保存图片')
  const ref = await backend().putBlob(bytes)
  const asset: ImageAssetRef = existing || { assetId: `${Date.now().toString(36)}-${ref.sha256.slice(0, 12)}`, sha256: ref.sha256, mime, byteLength: bytes.byteLength, ...meta, createdAt: new Date().toISOString() }
  if (!existing) m.assets.push(asset)
  m.updatedAt = new Date().toISOString(); await backend().writeManifest(novelId, m); return asset
}
export async function normalizeImageBytes(input: Uint8Array): Promise<{ bytes: Uint8Array; mime: ImageMime; width?: number; height?: number }> {
  const mime = detectImageMime(input) as ImageMime | null
  if (!mime || input.byteLength > MAX_IMAGE_BYTES) throw new Error('图片数据无效或超过安全大小上限')
  if (typeof document === 'undefined' || typeof createImageBitmap !== 'function' || typeof document.createElement !== 'function') {
    if (input.byteLength > IMAGE_ASSET_MAX_BYTES) throw new Error('图片超过 4 MiB 上限')
    return { bytes: input, mime }
  }
  try {
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(input).buffer], { type: mime })); const width = bitmap.width; const height = bitmap.height
    if (width * height > IMAGE_MAX_PIXELS) { bitmap.close(); throw new Error('图片像素超过 1200 万上限') }
    const needsResize = Math.max(width, height) > IMAGE_MAX_EDGE_PX
    const needsCompress = mime !== 'image/webp' || input.byteLength > IMAGE_ASSET_MAX_BYTES || needsResize
    if (!needsCompress) { bitmap.close(); return { bytes: input, mime, width, height } }
    const scale = needsResize ? IMAGE_MAX_EDGE_PX / Math.max(width, height) : 1
    const canvas = document.createElement('canvas'); canvas.width = Math.max(1, Math.round(width * scale)); canvas.height = Math.max(1, Math.round(height * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) { bitmap.close(); if (input.byteLength > IMAGE_ASSET_MAX_BYTES) throw new Error('图片超过 4 MiB 上限'); return { bytes: input, mime, width, height } }
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height); bitmap.close()
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', 0.86))
    if (!blob || blob.size > IMAGE_ASSET_MAX_BYTES) throw new Error('图片压缩后仍超过 4 MiB 上限')
    return { bytes: new Uint8Array(await blob.arrayBuffer()), mime: 'image/webp', width: canvas.width, height: canvas.height }
  } catch (error) { if (error instanceof Error) throw error; if (input.byteLength > IMAGE_ASSET_MAX_BYTES) throw new Error('图片超过 4 MiB 上限'); return { bytes: input, mime } }
}
function referencedAssetIds(m: ImageProjectManifest): Set<string> {
  const ids = new Set<string>()
  for (const p of m.placements) ids.add(p.assetId)
  for (const g of m.generations) {
    if (g.assetId) ids.add(g.assetId)
    for (const cid of g.candidateAssetIds || []) ids.add(cid)
  }
  return ids
}
export async function writeImageGeneration(novelId: string, record: ImageGenerationRecord) {
  const m = await readImageManifest(novelId); m.generations.push(record)
  const byTarget = new Map<string, ImageGenerationRecord[]>()
  for (const row of m.generations) { const key = `${row.targetKind}:${row.targetId}`; const list = byTarget.get(key) || []; list.push(row); byTarget.set(key, list) }
  m.generations = [...byTarget.values()].flatMap(rows => rows.slice(-IMAGE_MAX_CANDIDATES_PER_TARGET)).slice(-IMAGE_MAX_RECORDS_PER_BOOK)
  const keep = referencedAssetIds(m)
  const beforeCount = m.assets.length
  m.assets = m.assets.filter(a => keep.has(a.assetId))
  m.updatedAt = new Date().toISOString(); await backend().writeManifest(novelId, m)
  if (m.assets.length < beforeCount) await backend().pruneOrphans()
}
export async function bindImagePlacement(novelId: string, placement: ImagePlacement) { const m = await readImageManifest(novelId); m.placements = m.placements.filter(x => !(x.targetKind === placement.targetKind && x.targetId === placement.targetId)); m.placements.push(placement); m.updatedAt = new Date().toISOString(); await backend().writeManifest(novelId, m) }
export async function unbindImagePlacement(novelId: string, targetKind: ImagePlacement['targetKind'], targetId: string, assetId?: string) { const m = await readImageManifest(novelId); m.placements = m.placements.filter(x => !(x.targetKind === targetKind && x.targetId === targetId && (!assetId || x.assetId === assetId))); m.updatedAt = new Date().toISOString(); await backend().writeManifest(novelId, m) }
export async function deleteImageAsset(novelId: string, assetId: string) {
  const m = await readImageManifest(novelId)
  m.placements = m.placements.filter(item => item.assetId !== assetId)
  m.generations = m.generations.map(item => ({ ...item, assetId: item.assetId === assetId ? undefined : item.assetId, candidateAssetIds: (item.candidateAssetIds || []).filter(id => id !== assetId) }))
  m.assets = m.assets.filter(item => item.assetId !== assetId)
  m.updatedAt = new Date().toISOString()
  await backend().writeManifest(novelId, m)
  await backend().pruneOrphans()
}
export async function getImageBlob(sha256: string) { return backend().getBlob(sha256) }
/** 恢复过程中旧图片仍可能用于回滚，统一等项目与清单都提交后才回收。 */
export async function removeImageManifest(novelId: string) { await backend().deleteManifest(novelId) }
export async function deleteImageProject(novelId: string) { await removeImageManifest(novelId); await backend().pruneOrphans() }
export async function pruneImageOrphans() { return backend().pruneOrphans() }
