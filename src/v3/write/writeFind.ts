import { reactive } from 'vue'
import type { BookTextPlace } from '@/services/bookTextReplace'

export interface FindTarget { chapterId: string; query: string; nth: number }

/** 上一次全书替换，供「撤销这次替换」用。只在本次打开软件期间保留；之后用各章「版本历史」里的「全书替换前版本」恢复。 */
export interface ReplaceRecord {
  query: string
  replacement: string
  count: number
  chapters: Array<{ chapterId: string; before: string; after: string }>
  /** 一起换掉的总纲、章纲、人物等资料 */
  places: BookTextPlace[]
}

/** 写作台的查找状态。写作台每换一章都会重新挂载，所以放在模块里，换章后查找词、结果和待选中的位置都还在；换书时清空。 */
export const findState = reactive({
  novelId: '',
  open: false,
  query: '',
  scope: 'book' as 'book' | 'volume',
  closed: new Set<string>(),
  active: '',
  /** 点了别的章的结果：换章、正文载入后选中第 nth 处 */
  pending: undefined as FindTarget | undefined,
  /** 替换：是否展开「替换为」，替换成什么，取消勾选的章、第几处（hitKey）和资料（BookTextPlace 的 key） */
  replacing: false,
  replacement: '',
  skipChapters: new Set<string>(),
  skipHits: new Set<string>(),
  skipPlaces: new Set<string>(),
  lastReplace: undefined as ReplaceRecord | undefined,
})

export function useFindState(novelId: string) {
  if (findState.novelId !== novelId) {
    Object.assign(findState, { novelId, open: false, query: '', scope: 'book', closed: new Set(), active: '', pending: undefined,
      replacing: false, replacement: '', skipChapters: new Set(), skipHits: new Set(), skipPlaces: new Set(), lastReplace: undefined })
    clearFindCache()
  }
  return findState
}

/** 一章里查到的一处：第 nth 处（从 0 数）和它前后的原句。 */
export interface FindHit extends FindTarget { before: string; after: string }
interface ChapterFind { text: string; hits: FindHit[]; count: number }

/**
 * 每章的查找结果缓存（1.3.1）：只存当前这本书、当前查找词，按章节 ID 记「查的是哪段正文、查到了什么」。
 * 正文没变就直接用，所以改当前章只重查这一章，勾选、换章（面板会重新挂载）都不重查。
 * 换查找词、换书时整个清空，删掉的章下次查找时清掉，所以最多是一本书每章一份，不会越搜越大。
 */
const findCache = { novelId: '', query: '', chapters: new Map<string, ChapterFind>() }
let scans = 0

/** 在一章正文里查 query：列出前 limit 处的原句（命中前后各取一段，不跨段落），并数出一共几处。 */
function scanChapter(chapterId: string, text: string, query: string, limit: number): ChapterFind {
  scans++
  const hits: FindHit[] = []
  let count = 0
  for (let at = text.indexOf(query); at >= 0; at = text.indexOf(query, at + query.length)) {
    if (count < limit) {
      const lineStart = text.lastIndexOf('\n', at) + 1
      const lineEnd = text.indexOf('\n', at + query.length)
      const start = Math.max(lineStart, at - 18)
      const end = Math.min(lineEnd < 0 ? text.length : lineEnd, at + query.length + 26)
      hits.push({ chapterId, query, nth: count, before: (start > lineStart ? '…' : '') + text.slice(start, at),
        after: text.slice(at + query.length, end) + (end < (lineEnd < 0 ? text.length : lineEnd) ? '…' : '') })
    }
    count++
  }
  return { text, hits, count }
}

/** 查一章，正文和查找词都没变时用缓存。 */
export function findInChapter(chapterId: string, text: string, query: string, limit: number): { hits: FindHit[]; count: number } {
  if (findCache.novelId !== findState.novelId || findCache.query !== query) {
    clearFindCache()
    Object.assign(findCache, { novelId: findState.novelId, query })
  }
  const cached = findCache.chapters.get(chapterId)
  if (cached && cached.text === text) return cached
  const found = scanChapter(chapterId, text, query, limit)
  findCache.chapters.set(chapterId, found)
  return found
}

/** 换书、清空查找词时整个清掉。 */
export function clearFindCache() {
  Object.assign(findCache, { novelId: '', query: '' })
  findCache.chapters.clear()
}

/** 清掉已经不在书里的章（删除、换书）。 */
export function forgetMissingChapters(chapterIds: Set<string>) {
  for (const id of findCache.chapters.keys()) if (!chapterIds.has(id)) findCache.chapters.delete(id)
}

/** 给测试看的：一共实际查了几章正文、缓存里存了几章。 */
export function findCacheStats() { return { scans, cached: findCache.chapters.size } }

/** 第 nth 处（从 0 数，不重叠）在正文里的位置；没有时返回 -1。和查找结果的数法一致。 */
export function nthIndex(text: string, query: string, nth: number): number {
  let at = text.indexOf(query)
  for (let index = 0; index < nth && at >= 0; index++) at = text.indexOf(query, at + query.length)
  return at
}
