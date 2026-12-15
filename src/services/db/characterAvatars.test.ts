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

describe('角色头像持久化', () => {
  it('retains a manual ID through SQLite reload, identity updates and explicit edits, then restores automatic matching', async () => {
    const store = useNovelStore()
    await store.initStore()
    const book = store.addNovel({ genre: 'fantasy', subGenre: 'oriental', tags: [], targetWordCountMin: 10, targetWordCountMax: 20, writingStyle: store.defaultWritingStyle(), settings: store.defaultSettings() })
    const character = await store.addCharacter(book.id, { name: '合成角色', identity: '书生', avatarId: 'ink-warrior-f' })!
    await store.flushPendingSaves()
    expect((await loadAllNovelsFromDb()).find(n => n.id === book.id)?.characters[0].avatarId).toBe('ink-warrior-f')
    await store.updateCharacter(book.id, character.id, { identity: '江湖医师' })
    await expect(store.addCharacter(book.id, { name: character.name, description: '重复新增' })).rejects.toThrow()
    await store.updateCharacter(book.id, character.id, { description: '作者明确补充的合成资料' })
    await store.flushPendingSaves()
    const reloaded = (await loadAllNovelsFromDb()).find(n => n.id === book.id)!.characters[0]
    expect(reloaded.avatarId).toBe('ink-warrior-f')
    expect(reloaded.identity).toBe('江湖医师')
    await store.updateCharacter(book.id, character.id, { avatarId: undefined })
    await store.flushPendingSaves()
    expect((await loadAllNovelsFromDb()).find(n => n.id === book.id)?.characters[0].avatarId).toBeUndefined()
  })

  it('persists gender and both importance values, then reloads cleared fields as absent', async () => {
    const store = useNovelStore()
    await store.initStore()
    const book = store.addNovel({ genre: 'fantasy', subGenre: 'oriental', tags: [], targetWordCountMin: 10, targetWordCountMax: 20,
      writingStyle: store.defaultWritingStyle(), settings: store.defaultSettings() })
    const character = (await store.addCharacter(book.id, { name: '合成配角', gender: 'female', important: false }))!
    const reload = async () => (await loadAllNovelsFromDb()).find(n => n.id === book.id)!.characters[0]

    await store.flushPendingSaves()
    expect(await reload()).toMatchObject({ gender: 'female', important: false })

    await store.updateCharacter(book.id, character.id, { important: true })
    await store.flushPendingSaves()
    expect(await reload()).toMatchObject({ gender: 'female', important: true })

    await store.updateCharacter(book.id, character.id, { gender: undefined, important: undefined })
    await store.flushPendingSaves()
    const cleared = await reload()
    expect(cleared).not.toHaveProperty('gender')
    expect(cleared).not.toHaveProperty('important')
  })
})

describe('人物资料栏和上传头像持久化', () => {
  const order = ['aliases', 'identity', 'personality', 'powerLevel', 'faction', 'status', 'description'] as const
  const picture = 'data:image/webp;base64,AAAA'

  it('keeps custom values, an uploaded picture and the no-avatar choice through reload, and drops values of a deleted field', async () => {
    const store = useNovelStore()
    await store.initStore()
    const book = store.addNovel({ genre: 'urban', subGenre: 'urban-life', tags: [], targetWordCountMin: 10, targetWordCountMax: 20,
      writingStyle: store.defaultWritingStyle(), settings: store.defaultSettings() })
    // 都市日常默认隐藏「实力」
    expect(store.getNovel(book.id)!.settings.characterFields).toEqual({ order: [...order], hidden: ['powerLevel'], custom: [] })
    await store.setCharacterFields(book.id, { order: [...order], hidden: [], custom: [{ id: 'job', label: '职业', multiline: false }] })
    const character = (await store.addCharacter(book.id, { name: '合成配角', customFields: { job: '书吏' }, avatarImage: picture }))!
    const reload = async () => (await loadAllNovelsFromDb()).find(n => n.id === book.id)!
    await store.flushPendingSaves()
    expect((await reload()).characters[0]).toMatchObject({ customFields: { job: '书吏' }, avatarImage: picture })
    expect((await reload()).settings.characterFields?.custom).toEqual([{ id: 'job', label: '职业', multiline: false }])

    await store.updateCharacter(book.id, character.id, { avatarImage: undefined, avatarOff: true })
    await store.flushPendingSaves()
    const off = (await reload()).characters[0]
    expect(off).toMatchObject({ avatarOff: true })
    expect(off).not.toHaveProperty('avatarImage')

    await store.setCharacterFields(book.id, { order: [...order], hidden: [], custom: [] })
    await store.flushPendingSaves()
    expect((await reload()).characters[0]).not.toHaveProperty('customFields')
  })
})
