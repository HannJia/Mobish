import { describe, expect, it } from 'vitest'
import { createProjectBackupFile, parseProjectBackupFile } from './projectBackup'
import { setImageAssetBackend } from './imageAssetStore'
import { createTestProjectBackup } from '@/test/projectBackupFixture'
import { defaultWritingStyle } from '@/data/styles'
import { createNovelDraft, defaultSettings } from '@/stores/novel'

describe('project image backups', () => {
  it('keeps the legacy JSON shape when no image manifest exists', async () => {
    setImageAssetBackend({ readManifest: async () => null, writeManifest: async () => {}, deleteManifest: async () => {}, listManifestNovelIds: async () => [], putBlob: async b => ({ sha256: 'a'.repeat(64), mime: 'image/png', byteLength: b.length }), getBlob: async () => null, pruneOrphans: async () => 0 })
    const backup = createTestProjectBackup([], [], [])
    const file = await createProjectBackupFile(backup)
    expect(file.filename).toBe('mobish-backup.json')
    expect((await parseProjectBackupFile(file.blob)).backup.format).toBe('ai-novel-writer-backup')
    setImageAssetBackend()
  })

  it('round-trips an item placement through the zip backup', async () => {
    const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='), char => char.charCodeAt(0))
    const digest = await crypto.subtle.digest('SHA-256', bytes)
    const sha256 = [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('')
    const backup = createTestProjectBackup([createNovelDraft({ workingTitle: '图片备份', genre: '', subGenre: '', tags: [], targetWordCountMin: 1, targetWordCountMax: 2, writingStyle: defaultWritingStyle(), settings: defaultSettings() })], [], [])
    backup.novels[0].id = 'book'
    backup.reconstructionWorkspaces[0].novelId = 'book'
    setImageAssetBackend({
      readManifest: async () => ({ novelId: 'book', assets: [{ assetId: 'asset-item', sha256, mime: 'image/png', byteLength: bytes.length, createdAt: '' }], placements: [{ targetKind: 'item', targetId: 'sword', assetId: 'asset-item', sourceLabel: '青锋', createdAt: '', updatedAt: '' }], generations: [], updatedAt: '' }),
      writeManifest: async () => {}, deleteManifest: async () => {}, listManifestNovelIds: async () => ['book'],
      putBlob: async () => ({ sha256, mime: 'image/png', byteLength: bytes.length }), getBlob: async () => bytes,
      pruneOrphans: async () => 0,
    })
    const file = await createProjectBackupFile(backup)
    const parsed = await parseProjectBackupFile(new File([file.blob], file.filename))
    expect(parsed.manifests[0].placements[0].targetKind).toBe('item')
    expect(parsed.manifests[0].placements[0].targetId).toBe('sword')
    setImageAssetBackend()
  })
})
