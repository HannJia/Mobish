import { describe, expect, it } from 'vitest'
import { createProjectBackupFile, parseProjectBackupFile } from './projectBackup'
import { setImageAssetBackend } from './imageAssetStore'
import { createTestProjectBackup } from '@/test/projectBackupFixture'

describe('project image backups', () => {
  it('keeps the legacy JSON shape when no image manifest exists', async () => {
    setImageAssetBackend({ readManifest: async () => null, writeManifest: async () => {}, deleteManifest: async () => {}, listManifestNovelIds: async () => [], putBlob: async b => ({ sha256: 'a'.repeat(64), mime: 'image/png', byteLength: b.length }), getBlob: async () => null, pruneOrphans: async () => 0 })
    const backup = createTestProjectBackup([], [], [])
    const file = await createProjectBackupFile(backup)
    expect(file.filename).toBe('mobish-backup.json')
    expect((await parseProjectBackupFile(file.blob)).backup.format).toBe('ai-novel-writer-backup')
    setImageAssetBackend()
  })
})
