import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { stubBrowserDatabase } from '@/test/browserDatabase'
import { createPinia, setActivePinia } from 'pinia'
import { useNovelStore } from '@/stores/novel'
import { useKnowledgeStore } from '@/stores/knowledge'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import { createAgentToolDeps } from '@/composables/useAgentBridge'
import { loadAllNovelsFromDb } from './db/novels'
import { runAgentTool } from './agentTools'
import type { AgentGrant, AgentToolCall } from '@/types/agent'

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

const route = { value: { path: '/shelf', params: {} as Record<string, string> } }
const router = { currentRoute: route } as never

async function setup() {
  const store = useNovelStore()
  await store.initStore()
  const create = (title: string) => {
    const book = store.addNovel({ genre: 'fantasy', subGenre: 'oriental', tags: [], targetWordCountMin: 10, targetWordCountMax: 20,
      writingStyle: store.defaultWritingStyle(), settings: store.defaultSettings(), workingTitle: title })
    store.updateTitle(book.id, title)
    return book
  }
  const book = create('雾港')
  const other = create('不给看的书')
  const contents = ['第一章：沈掌柜在盐仓门口拦下林青，递来一封密信。', '第二章：林青拆开密信，发现落款是师父。盐仓夜里起火。', '']
  for (const [index, content] of contents.entries()) {
    const chapter = store.addChapter(book.id, { volumeIndex: -1, title: `章${index + 1}` })!
    if (content) store.updateChapter(book.id, chapter.id, { content, status: 'writing' })
  }
  await store.saveSecretSettings(book.id, '[]', [
    { id: 'teacher', content: '师父就是灭门案主谋', visibility: { mode: 'from-chapter', chapter: 3 } },
    { id: 'world', content: '天幕之外另有一界', visibility: { mode: 'never' } },
  ])
  await store.addEvent(book.id, { chapterIndex: 0, title: '密信之谜', description: '密信的主人是谁', characters: [], type: '伏笔',
    truth: { content: '密信是师父亲笔', visibility: { mode: 'from-chapter', chapter: 3 } } })
  await store.addEvent(book.id, { chapterIndex: -1, title: '古灯', description: '古灯一直没亮', characters: [], type: '伏笔',
    truth: { content: '古灯属于凶手', visibility: { mode: 'never' } } })
  await store.addEvent(book.id, { chapterIndex: 1, title: '盐仓余烬', description: '盐仓起火后的残留线索', characters: [], type: '主线' })
  await store.flushPendingSaves()
  return { store, book: store.getNovel(book.id)!, other }
}

function caller(grants: Record<string, AgentGrant>, quickNotes = false) {
  const deps = createAgentToolDeps(router)
  return (tool: string, args: Record<string, unknown> = {}) => runAgentTool({ tool, args, grants, quickNotes, client: 'test' } as AgentToolCall, deps)
}

describe('Agent 工具', () => {
  it('lists and reads only authorized works, and never reveals secrets outside the chapter plan the author allowed', async () => {
    const { book, other } = await setup()
    expect((await caller({})('list_works')).text).toContain('还没有给你授权任何作品')
    const call = caller({ [book.id]: { read: true, write: false } })
    const works = JSON.parse((await call('list_works')).text)
    expect(works).toEqual([expect.objectContaining({ work_id: book.id, title: '雾港', chapters: 3, can_read: true, can_write: false })])
    // 没授权和不存在的作品回答一样
    const hidden = await call('get_work_overview', { work_id: other.id }).catch(error => error.message)
    const missing = await call('get_work_overview', { work_id: 'nope' }).catch(error => error.message)
    expect(hidden).toBe(missing)
    expect(hidden).toContain('找不到这部作品')
    await expect(call('write_chapter', { work_id: book.id, content: '正文' })).rejects.toThrow('没有授权你写入《雾港》')

    const early = await call('get_chapter_plan', { work_id: book.id, chapter_number: 2 })
    expect(early.text).not.toContain('师父就是灭门案主谋')
    expect(early.text).not.toContain('密信是师父亲笔')
    const late = await call('get_chapter_plan', { work_id: book.id, chapter_number: 3 })
    expect(late.text).toContain('师父就是灭门案主谋')
    expect(late.text).toContain('密信是师父亲笔')
    const everything = [early, late,
      await call('get_work_overview', { work_id: book.id }),
      await call('get_codex', { work_id: book.id }),
      await call('read_chapter', { work_id: book.id, chapter_number: 2 }),
      await call('search_work', { work_id: book.id, query: '师父' }),
    ].map(reply => reply.text).join('\n')
    const later = (await call('get_chapter_plan', { work_id: book.id, chapter_number: 4 })).text
    expect(later).toContain('师父就是灭门案主谋')
    for (const secret of ['天幕之外另有一界', '古灯属于凶手']) expect(everything + later).not.toContain(secret)
    const outsidePlan = everything.replace(late.text, '').replace(early.text, '')
    expect(outsidePlan).not.toContain('师父就是灭门案主谋')
    expect(outsidePlan).not.toContain('密信是师父亲笔')
    expect(everything).toContain('古灯')
  })

  it('returns stable chapter/entity identifiers, content hashes, and chapter-bounded codex data', async () => {
    const { store, book } = await setup()
    await store.addCharacter(book.id, { name: '未来人物', firstAppearChapter: 5 })
    await store.flushPendingSaves()
    const call = caller({ [book.id]: { read: true, write: false } })
    const overview = JSON.parse((await call('get_work_overview', { work_id: book.id })).text)
    expect(overview.chapters[0]).toMatchObject({
      chapter_id: book.chapters[0].id,
      status_code: 'writing',
      updated_at: expect.any(String),
      content_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
    })

    const early = JSON.parse((await call('get_codex', { work_id: book.id, as_of_chapter: 1 })).text)
    expect(early.events).toEqual(expect.arrayContaining([expect.objectContaining({ event_id: expect.any(String), title: '密信之谜' })]))
    expect(early.events).not.toEqual(expect.arrayContaining([expect.objectContaining({ title: '盐仓余烬' })]))
    expect(early.characters).not.toEqual(expect.arrayContaining([expect.objectContaining({ name: '未来人物' })]))

    const full = JSON.parse((await call('get_codex', { work_id: book.id })).text)
    expect(full.events).toEqual(expect.arrayContaining([expect.objectContaining({ title: '盐仓余烬' })]))
  })

  it('returns revision markers for chapter content, plan, and chapter-bounded codex', async () => {
    const { book } = await setup()
    const call = caller({ [book.id]: { read: true, write: false } })
    const revision = JSON.parse((await call('get_chapter_revision', { work_id: book.id, chapter_number: 1 })).text)
    expect(revision).toMatchObject({
      work_id: book.id,
      chapter_id: book.chapters[0].id,
      chapter_number: 1,
      status_code: book.chapters[0].status,
      content: { revision: book.chapters[0].updatedAt, hash: expect.stringMatching(/^[0-9a-f]{64}$/) },
      outline: { revision: null, hash: expect.stringMatching(/^[0-9a-f]{64}$/) },
      codex: { revision: book.updatedAt, hash: expect.stringMatching(/^[0-9a-f]{64}$/), as_of_chapter: 1 },
    })
  })

  it('pages chapter text, searches the whole book, and hides character fields the author hid', async () => {
    const { store, book } = await setup()
    const call = caller({ [book.id]: { read: true, write: false } })
    const first = await call('read_chapter', { work_id: book.id, chapter_number: 2, max_chars: 5 })
    expect(first.text).toContain('【正文（第 1–5 字）】\n第二章：林')
    expect(first.text).toContain('用 offset=5 接着读')
    expect((await call('read_chapter', { work_id: book.id, chapter_number: 2, offset: 5 })).text).toContain('青拆开密信')
    await expect(call('read_chapter', { work_id: book.id, chapter_number: 9 })).rejects.toThrow('只有 3 章，没有第 9 章')
    await expect(call('read_chapter', { work_id: book.id, chapter_number: 0 })).rejects.toThrow('从 1 开始的整数')
    const search = JSON.parse((await call('search_work', { work_id: book.id, query: '盐仓' })).text)
    expect(search).toMatchObject({ total: 2, hits: [{ chapter: 1 }, { chapter: 2 }] })

    await store.addCharacter(book.id, { name: '沈掌柜', identity: '盐商', personality: '多疑', description: '' })
    await store.setCharacterFields(book.id, { order: ['aliases', 'identity', 'personality', 'powerLevel', 'faction', 'status', 'description'], hidden: ['personality'], custom: [] })
    const codex = JSON.parse((await call('get_codex', { work_id: book.id, section: 'characters' })).text)
    expect(codex.characters).toEqual([expect.objectContaining({ character_id: expect.any(String), name: '沈掌柜', identity: '盐商', has_avatar: false })])
    expect(codex.characters[0]).not.toHaveProperty('personality')
  })

  it('writes only new or empty chapters, never the one the author has open, and saves to disk', async () => {
    const { store, book } = await setup()
    const call = caller({ [book.id]: { read: true, write: true } })
    await expect(call('write_chapter', { work_id: book.id, chapter_number: 1, content: '覆盖' })).rejects.toThrow('第 1 章已经有正文')
    await expect(call('write_chapter', { work_id: book.id, chapter_number: 9, content: '跳章' })).rejects.toThrow('新章节只能是第 4 章')
    const empty = store.getNovel(book.id)!.chapters.find(chapter => !chapter.content)!
    route.value = { path: `/write/${book.id}/${empty.id}`, params: { novelId: book.id, chapterId: empty.id } }
    await expect(call('write_chapter', { work_id: book.id, chapter_number: 3, content: '正文' })).rejects.toThrow('作者正在写作台打开第 3 章')
    route.value = { path: '/shelf', params: {} }

    const filled = await call('write_chapter', { work_id: book.id, chapter_number: 3, title: '第3章 夜探盐仓', content: '林青夜探盐仓，火光未灭。' })
    expect(filled.text).toContain('已写入《雾港》第 3 章《章3》')
    const added = await call('write_chapter', { work_id: book.id, title: '第四章 余烬', content: '天亮时，盐仓只剩余烬。' })
    expect(added.text).toContain('第 4 章《余烬》')
    const saved = (await loadAllNovelsFromDb()).find(novel => novel.id === book.id)!
    const ordered = [...saved.chapters].sort((a, b) => a.chapterIndex - b.chapterIndex)
    expect(ordered.map(chapter => [chapter.title, chapter.content, chapter.status])).toEqual([
      ['章1', expect.any(String), 'writing'], ['章2', expect.any(String), 'writing'],
      ['章3', '林青夜探盐仓，火光未灭。', 'writing'], ['余烬', '天亮时，盐仓只剩余烬。', 'writing'],
    ])
  })

  it('submits candidates for the author to confirm, and writes quick notes only when allowed', async () => {
    const { book } = await setup()
    const readOnly = caller({ [book.id]: { read: true, write: false } })
    await expect(readOnly('propose_candidates', { work_id: book.id, chapter_number: 1, characters: [{ name: '沈掌柜' }] })).rejects.toThrow('没有授权你写入')
    const call = caller({ [book.id]: { read: true, write: true } })
    await expect(call('propose_candidates', { work_id: book.id, chapter_number: 3, characters: [{ name: '沈掌柜' }] })).rejects.toThrow('还没有正文')
    await expect(call('propose_candidates', { work_id: book.id, chapter_number: 1, events: [{ title: '拦路', type: '打架', description: '' }] })).rejects.toThrow('事件类型只能是')
    const reply = await call('propose_candidates', { work_id: book.id, chapter_number: 1,
      characters: [{ name: '沈掌柜', gender: '男', identity: '盐商', evidence: '沈掌柜在盐仓门口拦下林青' }],
      events: [{ title: '盐仓门口递密信', type: '支线', description: '沈掌柜把密信交给林青', characters: ['沈掌柜', '林青'], evidence: '递来一封密信' }] })
    expect(reply.text).toContain('已提交 2 条候选')
    const workspace = useReconstructionWorkspaceStore()
    const candidates = workspace.getCandidates(book.id).filter(candidate => candidate.id.includes(':agent:'))
    expect(candidates).toHaveLength(2)
    expect(candidates.every(candidate => candidate.status === 'proposed')).toBe(true)
    expect(useNovelStore().getNovel(book.id)!.characters.some(character => character.name === '沈掌柜')).toBe(false)
    expect((await call('propose_candidates', { work_id: book.id, chapter_number: 1, characters: [{ name: '沈掌柜', gender: '男', identity: '盐商', evidence: '沈掌柜在盐仓门口拦下林青' }] })).text)
      .toContain('已提交 0 条候选')

    await expect(call('add_quick_note', { text: '下一章写雨' })).rejects.toThrow('没有允许你写灵感速记')
    const knowledge = useKnowledgeStore()
    const before = JSON.stringify(knowledge.$state).split('下一卷让沈掌柜反水').length
    await caller({}, true)('add_quick_note', { text: '下一卷让沈掌柜反水' })
    expect(JSON.stringify(knowledge.$state).split('下一卷让沈掌柜反水').length).toBeGreaterThan(before)
  })
})
