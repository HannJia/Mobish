import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { stubBrowserDatabase } from '@/test/browserDatabase'
import { createPinia, setActivePinia } from 'pinia'
import { useNovelStore } from '@/stores/novel'
import { loadAllNovelsFromDb } from './novels'

afterAll(() => vi.unstubAllGlobals())
beforeAll(() => {
  stubBrowserDatabase()
  const values = new Map<string, string>()
  Object.defineProperty(globalThis, 'window', { configurable: true, value: Object.assign(new EventTarget(), { electronAPI: undefined }) })
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  } })
  setActivePinia(createPinia())
})

describe('伏笔真相与保密设定持久化', () => {
  it('reloads a foreshadowing truth from SQLite and reloads a cleared one as absent', async () => {
    const store = useNovelStore()
    await store.initStore()
    const book = store.addNovel({ genre: 'fantasy', subGenre: 'oriental', tags: [], targetWordCountMin: 10, targetWordCountMax: 20,
      writingStyle: store.defaultWritingStyle(), settings: store.defaultSettings() })
    const event = await store.addEvent(book.id, { chapterIndex: -1, title: '古灯', description: '古灯一直没亮', characters: [], type: '伏笔',
      truth: { content: '古灯属于凶手', visibility: { mode: 'never' } } })
    await store.flushPendingSaves()
    const reload = async () => (await loadAllNovelsFromDb()).find(n => n.id === book.id)!.eventLog[0]
    expect((await reload()).truth).toEqual({ content: '古灯属于凶手', visibility: { mode: 'never' } })
    await store.updateEvent(book.id, event.id, { truth: undefined })
    await store.flushPendingSaves()
    expect(await reload()).not.toHaveProperty('truth')
  })

  it('reloads secret settings from SQLite, refuses a stale edit, and reloads an emptied list as absent', async () => {
    const store = useNovelStore()
    const book = store.addNovel({ genre: 'fantasy', subGenre: 'oriental', tags: [], targetWordCountMin: 10, targetWordCountMax: 20,
      writingStyle: store.defaultWritingStyle(), settings: store.defaultSettings() })
    expect(await store.saveSecretSettings(book.id, '[]', [
      { id: 'teacher', content: '  师父是主谋  ', visibility: { mode: 'from-chapter', chapter: 3 } },
      { id: 'blank', content: '   ', visibility: { mode: 'never' } },
    ])).toBe(true)
    await store.flushPendingSaves()
    const reload = async () => (await loadAllNovelsFromDb()).find(n => n.id === book.id)!
    const saved = (await reload()).secretSettings!
    expect(saved).toEqual([{ id: 'teacher', content: '师父是主谋', visibility: { mode: 'from-chapter', chapter: 3 }, updatedAt: expect.any(String) }])
    expect(JSON.stringify((await reload()).settings)).not.toContain('师父')
    await expect(store.saveSecretSettings(book.id, '[]', [])).rejects.toThrow('编辑期间被改过')
    await expect(store.saveSecretSettings(book.id, JSON.stringify(saved), [{ id: 'teacher', content: '师父是主谋', visibility: { mode: 'from-chapter', chapter: 0 } }]))
      .rejects.toThrow('什么时候告诉 AI')
    expect(await store.saveSecretSettings(book.id, JSON.stringify(saved), saved)).toBe(false)
    expect(await store.saveSecretSettings(book.id, JSON.stringify(saved), [])).toBe(true)
    await store.flushPendingSaves()
    expect(await reload()).not.toHaveProperty('secretSettings')
  })
})
