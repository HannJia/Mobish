import type { useKnowledgeStore } from '@/stores/knowledge'
import type { KBEntry, KnowledgeBase } from '@/types/knowledge'
import type { Novel } from '@/types/novel'
import { resolveDefaultSaveTarget, saveStructuredChatKnowledge, uniqueKBName } from './chatKnowledgeDocument'

// 灵感速记存在一个专用知识库里，备份、导入导出和同步都沿用知识库的现有流程。
// 用描述识别这个库，作者改了库名也还能找到。
export const QUICK_NOTES_KB_NAME = '灵感速记'
export const QUICK_NOTES_KB_DESC = '灵感速记：在书架和写作台随手记下的想法'
const QUICK_NOTE_CATEGORY = '灵感速记'
const TITLE_LIMIT = 24

type KnowledgeStore = ReturnType<typeof useKnowledgeStore>

export function findQuickNotesKB(bases: KnowledgeBase[]): KnowledgeBase | undefined {
  return bases.find(base => base.description === QUICK_NOTES_KB_DESC)
}

export function quickNoteTitle(text: string): string {
  const line = text.split(/\r?\n/).map(part => part.trim()).find(Boolean) || '速记'
  return line.length > TITLE_LIMIT ? line.slice(0, TITLE_LIMIT).replace(/[\uD800-\uDBFF]$/, '') + '…' : line
}

export function listQuickNotes(bases: KnowledgeBase[]): KBEntry[] {
  return [...findQuickNotesKB(bases)?.entries || []].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
}

export function addQuickNote(store: KnowledgeStore, text: string): KBEntry {
  const content = text.trim()
  const kb = findQuickNotesKB(store.knowledgeBases)
    ?? store.createKB(uniqueKBName(store.knowledgeBases.map(base => base.name), QUICK_NOTES_KB_NAME), QUICK_NOTES_KB_DESC)
  return store.addEntry(kb.id, { category: QUICK_NOTE_CATEGORY, title: quickNoteTitle(content), content, summary: '', tags: [] })!
}

export function updateQuickNote(store: KnowledgeStore, entryId: string, text: string) {
  const content = text.trim()
  store.updateEntry(findQuickNotesKB(store.knowledgeBases)!.id, entryId, { content, title: quickNoteTitle(content) })
}

export function deleteQuickNote(store: KnowledgeStore, entryId: string) {
  store.deleteEntry(findQuickNotesKB(store.knowledgeBases)!.id, entryId)
}

export function findQuickNote(bases: KnowledgeBase[], entryId: string): KBEntry | undefined {
  return findQuickNotesKB(bases)?.entries.find(entry => entry.id === entryId)
}

/** 把速记移进这本书的讨论资料库（没有就新建），返回目标库 ID，由调用方把库挂到作品上。 */
export function moveQuickNoteToBook(store: KnowledgeStore, novel: Pick<Novel, 'title' | 'knowledgeBaseIds'>, entryId: string): string {
  const note = findQuickNote(store.knowledgeBases, entryId)!
  const target = resolveDefaultSaveTarget(store.knowledgeBases, { mode: 'book', bookTitle: novel.title, boundIds: novel.knowledgeBaseIds })
  const saved = saveStructuredChatKnowledge(store, {
    targetKbId: target.kbId, mode: 'book', bookTitle: novel.title, sectionTitle: `速记：${note.title}`,
    body: note.content, category: QUICK_NOTE_CATEGORY, tags: [], summary: '',
  })
  deleteQuickNote(store, entryId)
  return saved.kbId
}
