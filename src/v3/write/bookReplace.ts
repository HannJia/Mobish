// 写作台「全书替换」：按查找结果勾选要替换的位置，算出每章替换后的正文，以及预览用的差异段落。
// 第几处的数法和查找一致：从 0 数、不重叠（见 writeFind.nthIndex）。
import type { Chapter } from '@/types/novel'

/** 预览里的一小段：原样的文字，或一处替换（删掉 del、换上 ins）。 */
export type ReplacePiece = { text: string } | { del: string; ins: string }

export interface ChapterReplacePlan {
  chapterId: string
  /** 替换时这一章的正文；保存前核对，变了就不替换 */
  before: string
  after: string
  count: number
  /** 有替换的段落。长段落只留每处替换前后的一截，中间用「…」 */
  paragraphs: ReplacePiece[][]
}

/** 查找栏确认替换后交给写作台保存的内容。 */
export interface BookReplaceRequest { query: string; replacement: string; plans: ChapterReplacePlan[] }

/** 查找栏里取消勾选的位置：整章，或某章的第 n 处。 */
export interface ReplaceSkips { chapters: ReadonlySet<string>; hits: ReadonlySet<string> }

export const hitKey = (chapterId: string, nth: number) => chapterId + ':' + nth

/** 已完成、已审校、已定稿：替换后状态不变，原来的审校结果作废。 */
export const FINISHED_STATUSES: ReadonlyArray<Chapter['status']> = ['completed', 'reviewed', 'finalized']

const CONTEXT = 24

function clip(text: string, side: 'before' | 'after' | 'between'): string {
  if (side === 'before') return text.length > CONTEXT ? '…' + text.slice(-CONTEXT) : text
  if (side === 'after') return text.length > CONTEXT ? text.slice(0, CONTEXT) + '…' : text
  return text.length > CONTEXT * 2 + 1 ? text.slice(0, CONTEXT) + '…' + text.slice(-CONTEXT) : text
}

/** 把有替换的段落挑出来，并裁掉替换处之外过长的原文。 */
function changedParagraphs(pieces: ReplacePiece[]): ReplacePiece[][] {
  const paragraphs: ReplacePiece[][] = [[]]
  for (const piece of pieces) {
    if (!('text' in piece)) { paragraphs[paragraphs.length - 1].push(piece); continue }
    piece.text.split('\n').forEach((line, index) => {
      if (index) paragraphs.push([])
      if (line) paragraphs[paragraphs.length - 1].push({ text: line })
    })
  }
  return paragraphs.filter(paragraph => paragraph.some(piece => !('text' in piece))).map(paragraph => paragraph.map((piece, index) => {
    if (!('text' in piece)) return piece
    const side = index === 0 ? 'before' : index === paragraph.length - 1 ? 'after' : 'between'
    return { text: clip(piece.text, side) }
  }))
}

/** 把 text 里的 query 换成 replacement；skip(n) 为真的第 n 处保留原样。 */
export function replaceOccurrences(text: string, query: string, replacement: string, skip: (nth: number) => boolean = () => false) {
  const pieces: ReplacePiece[] = []
  let after = '', from = 0, nth = 0, count = 0
  for (let at = query ? text.indexOf(query) : -1; at >= 0; at = text.indexOf(query, at + query.length), nth++) {
    if (skip(nth)) continue
    if (at > from) pieces.push({ text: text.slice(from, at) })
    pieces.push({ del: query, ins: replacement })
    after += text.slice(from, at) + replacement
    from = at + query.length
    count++
  }
  if (from < text.length) pieces.push({ text: text.slice(from) })
  return { text: after + text.slice(from), count, pieces }
}

/**
 * 按勾选算出每章怎么换。chapters 按目录顺序传入，当前章传编辑器里的实时正文。
 * 已锁定的章不替换；查找和替换内容相同时什么都不做。
 */
export function planBookReplace(chapters: ReadonlyArray<Pick<Chapter, 'id' | 'content' | 'status'>>, query: string, replacement: string,
  skips: ReplaceSkips): ChapterReplacePlan[] {
  if (!query || query === replacement) return []
  return chapters.flatMap(chapter => {
    if (chapter.status === 'locked' || skips.chapters.has(chapter.id)) return []
    const result = replaceOccurrences(chapter.content, query, replacement, nth => skips.hits.has(hitKey(chapter.id, nth)))
    return result.count ? [{ chapterId: chapter.id, before: chapter.content, after: result.text, count: result.count,
      paragraphs: changedParagraphs(result.pieces) }] : []
  })
}
