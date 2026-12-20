import type { ImageProjectManifest } from '@/types/image'
import { detectImageMime } from './imageSecurity'
import { IMAGE_ASSET_MAX_BYTES } from '@/types/image'

export interface ImageAssetBrowserBackend {
  readManifest(novelId: string): Promise<ImageProjectManifest | null>
  writeManifest(novelId: string, manifest: ImageProjectManifest): Promise<void>
  deleteManifest(novelId: string): Promise<void>
  listManifestNovelIds(): Promise<string[]>
  putBlob(bytes: Uint8Array): Promise<{ sha256: string; mime: string; byteLength: number }>
  getBlob(sha256: string): Promise<Uint8Array | null>
  pruneOrphans(): Promise<number>
}

const DB = 'mobish-image-assets-v1'
const openDb = (): Promise<IDBDatabase> => new Promise((resolve, reject) => {
  const req = indexedDB.open(DB, 1)
  req.onupgradeneeded = () => { req.result.createObjectStore('blobs'); req.result.createObjectStore('manifests') }
  req.onsuccess = () => resolve(req.result)
  req.onerror = () => reject(req.error)
})
const transaction = async <T>(store: string, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest): Promise<T> => {
  const db = await openDb()
  return new Promise((resolve, reject) => { const tx = db.transaction(store, mode); const req = run(tx.objectStore(store)); req.onsuccess = () => resolve(req.result as T); req.onerror = () => reject(req.error) })
}

export function createImageAssetBrowserBackend(): ImageAssetBrowserBackend {
  return {
    readManifest: novelId => transaction<ImageProjectManifest | undefined>('manifests', 'readonly', s => s.get(novelId)).then(v => v || null),
    writeManifest: async (novelId, manifest) => { await transaction('manifests', 'readwrite', s => s.put(manifest, novelId)) },
    deleteManifest: async novelId => { await transaction('manifests', 'readwrite', s => s.delete(novelId)) },
    listManifestNovelIds: async () => transaction<IDBValidKey[]>('manifests', 'readonly', s => s.getAllKeys()).then(keys => keys.filter(k => typeof k === 'string') as string[]),
    putBlob: async bytes => { const mime = detectImageMime(bytes); if (!mime || bytes.byteLength > IMAGE_ASSET_MAX_BYTES) throw new Error('图片数据无效或超过 4 MiB 上限'); const sha256 = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes).buffer); const hex = [...new Uint8Array(sha256)].map(v => v.toString(16).padStart(2, '0')).join(''); await transaction('blobs', 'readwrite', s => s.put(bytes, hex)); return { sha256: hex, mime, byteLength: bytes.byteLength } },
    getBlob: async sha => { const value = await transaction<Uint8Array | undefined>('blobs', 'readonly', s => s.get(sha)); if (!value) return null; if (!detectImageMime(value) || [...new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(value).buffer))].map(v => v.toString(16).padStart(2, '0')).join('') !== sha) throw new Error('图片资源校验失败'); return new Uint8Array(value) },
    pruneOrphans: async () => { const db = await openDb(); const manifests = await new Promise<ImageProjectManifest[]>(resolve => { const tx = db.transaction('manifests', 'readonly'); const req = tx.objectStore('manifests').getAll(); req.onsuccess = () => resolve(req.result || []); req.onerror = () => resolve([]) }); const used = new Set(manifests.flatMap(m => m.assets.map(a => a.sha256))); const keys = await transaction<IDBValidKey[]>('blobs', 'readonly', s => s.getAllKeys()); let removed = 0; for (const key of keys) if (typeof key === 'string' && !used.has(key)) { await transaction('blobs', 'readwrite', s => s.delete(key)); removed++ } return removed },
  }
}
