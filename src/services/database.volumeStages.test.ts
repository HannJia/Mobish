import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { stubBrowserDatabase } from '@/test/browserDatabase'
import { createPinia, setActivePinia } from 'pinia'
import { characterStateFixture } from '@/test/characterStateFixture'

const memory = new Map<string, string>()
beforeEach(() => {
  stubBrowserDatabase()
  vi.resetModules(); memory.clear(); vi.stubGlobal('window', {})
  vi.stubGlobal('localStorage', { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => memory.set(key, value), removeItem: (key: string) => memory.delete(key) })
})
afterEach(() => vi.unstubAllGlobals())

it('旧库补上阶段列，阶段能存能读，清空阶段时保留骨架节点', async () => {
  let db = await import('./database'); await db.initDb()
  await db.runTransaction(() => db.execute('ALTER TABLE volume_planning_metadata DROP COLUMN stages'))
  vi.resetModules(); db = await import('./database'); await db.initDb()
  expect(db.queryAll<{ name: string }>('PRAGMA table_info(volume_planning_metadata)').map(row => row.name)).toContain('stages')

  const { saveNovelToDb, loadAllNovelsFromDb } = await import('./db/novels')
  setActivePinia(createPinia())
  const { novel } = characterStateFixture()
  const stages = [{ id: 's1', title: '入城', targetChapterStart: 0, targetChapterEnd: 2, endChange: '主角拿到通行令' }]
  novel.volumes = [
    { id: 'v1', volumeIndex: 0, title: '上卷', theme: '', summary: '', keyTurningPoints: '', characterChanges: '',
      estimatedChapters: 5, estimatedWordCount: 0, versions: [], skeletonBeatIds: ['beat-a'], stages },
    { id: 'v2', volumeIndex: 1, title: '下卷', theme: '', summary: '', keyTurningPoints: '', characterChanges: '',
      estimatedChapters: 5, estimatedWordCount: 0, versions: [], stages: [{ ...stages[0], id: 's2', targetChapterStart: 5, targetChapterEnd: 5 }] },
  ]
  await saveNovelToDb(novel)
  let loaded = (await loadAllNovelsFromDb()).find(item => item.id === novel.id)!
  expect(loaded.volumes[0].stages).toEqual(stages)
  expect(loaded.volumes[1].stages).toHaveLength(1)

  delete novel.volumes[0].stages
  delete novel.volumes[1].stages
  await saveNovelToDb(novel)
  loaded = (await loadAllNovelsFromDb()).find(item => item.id === novel.id)!
  expect(loaded.volumes[0]).toMatchObject({ skeletonBeatIds: ['beat-a'] })
  expect(loaded.volumes[0]).not.toHaveProperty('stages')
  expect(db.queryAll('SELECT id FROM volume_planning_metadata ORDER BY id')).toEqual([{ id: 'v1' }])
})
