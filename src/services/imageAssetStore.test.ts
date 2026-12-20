import { describe, expect, it } from 'vitest'
import { bindImagePlacement, getImageBlob, readImageManifest, saveImageAsset, setImageAssetBackend, writeImageGeneration } from './imageAssetStore'
import type { ImageAssetBackend } from './imageAssetStore'

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
function backend(): ImageAssetBackend {
  const blobs = new Map<string, Uint8Array>(); const manifests = new Map<string, any>()
  return { readManifest: async id => manifests.get(id) || null, writeManifest: async (id, m) => { manifests.set(id, m) }, deleteManifest: async id => { manifests.delete(id) }, listManifestNovelIds: async () => [...manifests.keys()], putBlob: async bytes => { const sha256 = 'a'.repeat(64); blobs.set(sha256, bytes); return { sha256, mime: 'image/png', byteLength: bytes.byteLength } }, getBlob: async id => blobs.get(id) || null, pruneOrphans: async () => 0 }
}
describe('image asset service', () => {
  it('round trips an injected backend and protects bound candidates', async () => {
    setImageAssetBackend(backend())
    const asset = await saveImageAsset('book', png)
    await bindImagePlacement('book', { targetKind: 'cover', targetId: 'book', assetId: asset.assetId, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
    await writeImageGeneration('book', { id: 'g', targetKind: 'cover', targetId: 'book', assetId: asset.assetId, prompt: 'p', status: 'completed', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
    expect((await readImageManifest('book')).placements).toHaveLength(1)
    expect(await getImageBlob(asset.sha256)).toEqual(png)
    setImageAssetBackend()
  })
})
