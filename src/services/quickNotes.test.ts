import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useKnowledgeStore } from '@/stores/knowledge'
import { addQuickNote, findQuickNotesKB, listQuickNotes, moveQuickNoteToBook, quickNoteTitle, updateQuickNote, QUICK_NOTES_KB_NAME } from './quickNotes'

describe('灵感速记', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('第一次记录时建一个专用知识库，之后都记在同一个库里', () => {
    const store = useKnowledgeStore()
    store.createKB(QUICK_NOTES_KB_NAME, '作者自己建的同名库')
    addQuickNote(store, '  雨夜里的钟表匠\n他总在午夜修表  ')
    addQuickNote(store, '第二条')
    const kb = findQuickNotesKB(store.knowledgeBases)!
    expect(kb.name).not.toBe(QUICK_NOTES_KB_NAME)
    expect(kb.entries).toHaveLength(2)
    expect(listQuickNotes(store.knowledgeBases).map(note => note.content)).toContain('雨夜里的钟表匠\n他总在午夜修表')
  })

  it('标题取第一行非空文字，过长时截断', () => {
    expect(quickNoteTitle('\n\n  开头一句  \n第二句')).toBe('开头一句')
    expect(quickNoteTitle('一'.repeat(30))).toBe('一'.repeat(24) + '…')
  })

  it('编辑时同步更新标题', () => {
    const store = useKnowledgeStore()
    const note = addQuickNote(store, '旧想法')
    updateQuickNote(store, note.id, '新想法\n细节')
    expect(listQuickNotes(store.knowledgeBases)[0]).toMatchObject({ title: '新想法', content: '新想法\n细节' })
  })

  it('归入作品时移进这本书的讨论资料库，并从速记里去掉', () => {
    const store = useKnowledgeStore()
    const note = addQuickNote(store, '城南有座废弃钟楼')
    const kbId = moveQuickNoteToBook(store, { title: '钟表匠', knowledgeBaseIds: [] }, note.id)
    expect(listQuickNotes(store.knowledgeBases)).toHaveLength(0)
    const target = store.getKB(kbId)!
    expect(target.name).toBe('钟表匠')
    expect(target.entries[0].content).toContain('城南有座废弃钟楼')
    expect(target.entries[0].content).toContain('速记：城南有座废弃钟楼')
  })
})
