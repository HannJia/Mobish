import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useNovelStore } from '@/stores/novel'
import { useKnowledgeStore } from '@/stores/knowledge'
import { useOnboardingStore } from '@/stores/onboarding'
import { defaultOnboardingState, ONBOARDING_STORAGE_KEY } from './onboardingGuide'
import { createTestProjectBackup as createProjectBackup } from '@/test/projectBackupFixture'
import { setImageAssetBackend } from './imageAssetStore'
import type { ImageProjectManifest } from '@/types/image'
import { importProject, importProjectFile, projectTransferBusy } from './projectTransfer'
import { replaceProjectInDb } from './db/project'
import { retainProjectRestorePoint } from './database'

vi.mock('./aiTaskQueue', () => ({ chapterBackgroundQueue: { pendingCount: 0 } }))
vi.mock('./db/project', () => ({ replaceProjectInDb: vi.fn() }))
vi.mock('./database', () => ({ retainProjectRestorePoint: vi.fn() }))
vi.mock('./db/chapterRevisions', () => ({ loadProjectChapterRevisions: vi.fn().mockResolvedValue([]) }))
vi.mock('./db/inspirationSessions', () => ({ loadInspirationSessions: vi.fn().mockResolvedValue([]), saveInspirationSessions: vi.fn().mockResolvedValue(undefined) }))
vi.mock('./db/reconstruction', () => ({
  loadReconstructionWorkspace: vi.fn().mockResolvedValue({ candidates: [], reviewFindings: [], chapterReviews: [], aiRuns: [], canonMutations: [] }),
  saveReconstructionWorkspace: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('./db/novels', () => ({ saveNovelToDb: vi.fn().mockResolvedValue(undefined) }))
vi.mock('./db/knowledge', () => ({ saveKnowledgeBaseToDb: vi.fn().mockResolvedValue(undefined) }))
beforeEach(() => { setActivePinia(createPinia()); vi.clearAllMocks() })
afterEach(() => { vi.unstubAllGlobals(); setImageAssetBackend() })

describe('project import store boundary', () => {
  it.each(['write', 'remove', 'project', 'cleanup'])('含图导入中途失败不会提前清理原图 · %s', async failure => {
    const manifest = (novelId: string, updatedAt = 'old'): ImageProjectManifest =>
      ({ novelId, updatedAt, assets: [], placements: [], generations: [] })
    const original = [manifest('keep'), manifest('retire')]
    const disk = new Map(original.map(row => [row.novelId, row]))
    const pruneOrphans = vi.fn(async () => { throw new Error('cleanup') })
    setImageAssetBackend({
      readManifest: async id => disk.get(id) || null, listManifestNovelIds: async () => [...disk.keys()],
      writeManifest: async (id, row) => { disk.set(id, row); if (failure === 'write' && id === 'new') throw new Error('write') },
      deleteManifest: async id => { disk.delete(id); if (failure === 'remove' && id === 'retire') throw new Error('remove') },
      getBlob: vi.fn(), putBlob: vi.fn(), pruneOrphans,
    })
    const novels = useNovelStore()
    const backup = createProjectBackup([], [])
    if (failure === 'project') vi.mocked(replaceProjectInDb).mockRejectedValueOnce(new Error('project'))
    const manifests = [manifest('keep', 'changed'), manifest('new')]
    const request = importProjectFile({ backup, manifests, blobs: [] })
    if (failure === 'cleanup') {
      await request
      expect([...disk.values()]).toEqual(manifests)
      expect(pruneOrphans).toHaveBeenCalledOnce()
    } else {
      await expect(request).rejects.toThrow(failure)
      expect([...disk.values()]).toEqual(original)
      expect(pruneOrphans).not.toHaveBeenCalled()
      expect(replaceProjectInDb).toHaveBeenCalledTimes(failure === 'project' ? 1 : 0)
    }
    expect(novels.hasPendingSaves).toBe(false)
    expect(projectTransferBusy.value).toBe(false)
  })

  it('keeps stores unchanged on failure, retains a restore point first, and adopts only after commit', async () => {
    vi.stubGlobal('localStorage', { getItem: (key: string) => key === ONBOARDING_STORAGE_KEY ? JSON.stringify(defaultOnboardingState('new')) : null,
      setItem: vi.fn() })
    const onboarding = useOnboardingStore()
    await onboarding.initialize()
    const novels = useNovelStore()
    const knowledge = useKnowledgeStore()
    const book = novels.addNovel({ genre: '', subGenre: '', tags: [], targetWordCountMin: 1, targetWordCountMax: 2,
      settings: novels.defaultSettings(), writingStyle: novels.defaultWritingStyle() })
    const original = novels.getNovel(book.id)
    const backup = createProjectBackup(novels.novels, [])
    backup.novels[0].title = '导入书名'
    vi.mocked(replaceProjectInDb).mockRejectedValueOnce(new Error('写盘失败'))
    await expect(importProject(backup)).rejects.toThrow('写盘失败')
    expect(onboarding.showChecklist).toBe(true)
    expect(novels.getNovel(book.id)).toBe(original)
    expect(projectTransferBusy.value).toBe(false)
    expect(retainProjectRestorePoint).toHaveBeenCalled()
    expect(vi.mocked(retainProjectRestorePoint).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(replaceProjectInDb).mock.invocationCallOrder[0])
    vi.mocked(replaceProjectInDb).mockResolvedValue(undefined)
    await importProject(backup)
    expect(onboarding.showChecklist).toBe(false)
    expect(novels.getNovel(book.id)?.title).toBe('导入书名')
    expect(novels.getNovel(book.id)).not.toBe(original)
    expect(knowledge.knowledgeBases).toEqual([])
    expect(novels.hasPendingSaves).toBe(false)
  })
})
