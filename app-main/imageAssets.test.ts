import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createImageAssets } from './imageAssets.cjs'

describe('image asset files', () => {
  it('deduplicates, verifies hashes, rejects traversal and prunes orphans', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mobish-image-assets-'))
    const store = createImageAssets({ root })
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const first = store.putBlob(bytes), second = store.putBlob(bytes)
    expect(first.sha256).toBe(second.sha256)
    expect(() => store.readManifest('../escape')).toThrow()
    store.writeManifest('book', { novelId: 'book', assets: [{ assetId: 'asset', ...first, createdAt: new Date().toISOString() }], placements: [], generations: [], updatedAt: new Date().toISOString() })
    expect(store.pruneOrphans()).toBe(0)
    fs.writeFileSync(path.join(root, 'blobs', first.sha256), Buffer.from('tampered'))
    expect(() => store.getBlob(first.sha256)).toThrow()
  })
})
