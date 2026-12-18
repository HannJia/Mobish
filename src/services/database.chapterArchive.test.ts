import { afterEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { stubBrowserDatabase } from '@/test/browserDatabase'
import { characterStateFixture } from '@/test/characterStateFixture'

afterEach(() => vi.unstubAllGlobals())

it('migrates existing archives without inventing references and rejects corrupt metadata', async () => {
  stubBrowserDatabase()
  vi.stubGlobal('window', {})
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
  setActivePinia(createPinia())
  const { novel } = characterStateFixture()
  const target = novel.chapters.splice(1, 1)[0]
  novel.archivedChapters = [{ ...target, archivedAt: novel.updatedAt }]
  const db = await import('./database')
  const { saveNovelToDb } = await import('./db/novels')
  await saveNovelToDb(novel)
  await db.runTransaction(() => db.execute('ALTER TABLE chapters DROP COLUMN archive_metadata'))

  vi.resetModules()
  const migrated = await import('./database')
  const { loadAllNovelsFromDb, saveNovelToDb: saveMigrated } = await import('./db/novels')
  const [book] = await loadAllNovelsFromDb()
  expect(book.archivedChapters![0]).toMatchObject({ id: target.id, content: target.content, archivedAt: novel.updatedAt })
  expect(book.archivedChapters![0]).not.toHaveProperty('archivedReferences')
  expect(book.archivedChapters![0]).not.toHaveProperty('archivedPlans')
  book.archivedChapters![0].archivedReferences = { nextChapterId: target.id, entries: [{ kind: 'character', ids: ['person-0'] }] }
  await expect(saveMigrated(book)).rejects.toThrow('归档章节不能指向自身')
  expect(migrated.queryAll('SELECT archive_metadata FROM chapters WHERE id = ?', [target.id])).toEqual([{ archive_metadata: null }])
  await migrated.runTransaction(() => migrated.execute('UPDATE chapters SET archive_metadata = ? WHERE id = ?',
    [JSON.stringify({ content: '不能混入正文' }), target.id]))
  await expect(loadAllNovelsFromDb()).rejects.toThrow('章节归档')
  expect(migrated.queryAll('SELECT content FROM chapters WHERE id = ?', [target.id])).toEqual([{ content: target.content }])
})
