import type { KBEntry } from '@/types/knowledge'
import type { Novel } from '@/types/novel'
import { knowledgeSections } from '@/services/knowledgeSections'
import { buildAnalysisSourceVersionId } from '@/services/reconstructionCandidates'
import { entrySourceVersion } from '@/services/knowledgeSources'

export type BreakdownOrigin = { kind: 'file' } | { kind: 'knowledge'; baseId: string; entryId: string }
  | { kind: 'manuscript'; novelId: string }

export interface BreakdownBlock { start: number; end: number; paragraph: number }
export interface BreakdownSection { key: string; title: string; volume: string; blocks: BreakdownBlock[] }
export interface BreakdownSource {
  title: string
  version: string
  origin: BreakdownOrigin
  text: string
  sections: BreakdownSection[]
}

export const BREAKDOWN_TOPICS = [
  '开篇如何让人追读', '人物动机与弧线', '冲突升级与节奏', '伏笔与回收', '自定义问题',
] as const

const VOLUME = /^(?:第\s*[\d０-９一二三四五六七八九十百千两零〇]+\s*[卷部集]|卷\s*[一二三四五六七八九十百\d]+)(?:\s|[：:·、]|$)/u
const CHAPTER = /^(?:第\s*[\d０-９一二三四五六七八九十百千两零〇]+\s*[章节回]|chapter\s+\d+\b|(?:序章|楔子|引子|序言|卷首语|后记|尾声)(?:\s|[：:·、]|$))/iu
const FRONT_MATTER = /^(?:序章|楔子|引子|序言|卷首语|后记|尾声)/u
/** 「卷首语：潮水退下去的时候……」这类标题与正文写在同一行的前言、卷首。 */
const INLINE_FRONT = /^(序章|楔子|引子|序言|卷首语|后记|尾声)\s*[：:]\s*/u

export interface BookHeading { lineStart: number; lineEnd: number; title: string; kind: 'volume' | 'chapter'; volume: string }

export function scanBookHeadings(text: string): BookHeading[] {
  const headings: BookHeading[] = []
  let volume = ''
  for (const match of text.matchAll(/[^\r\n]+/g)) {
    const line = match[0].trim()
    const heading = /^(#{1,6})\s+(.+)$/.exec(line)
    if (line.length > 100) continue
    const title = (heading?.[2] || line).trim()
    const lineStart = match.index
    const lineEnd = lineStart + match[0].length
    if (VOLUME.test(title)) {
      volume = title
      headings.push({ lineStart, lineEnd, title, kind: 'volume', volume })
    } else if (CHAPTER.test(title) || (heading && heading[1].length <= 2)) {
      // 冒号后面是一句完整的话（带句末标点或超过 20 字）时，只把前面的名称当标题，其余留作正文。
      const inline = heading ? null : INLINE_FRONT.exec(line)
      const rest = inline ? line.slice(inline[0].length) : ''
      if (inline && (/[。！？!?…]/u.test(rest) || rest.length > 20)) {
        headings.push({ lineStart, lineEnd: lineStart + match[0].indexOf(line) + inline[0].length, title: inline[1], kind: 'chapter', volume })
      } else {
        headings.push({ lineStart, lineEnd, title, kind: 'chapter', volume })
      }
    }
  }
  return headings
}

export function makeBreakdownSource(title: string, text: string, origin: BreakdownOrigin, version?: string, keepEmpty = false): BreakdownSource {
  const virtualEntry: KBEntry = { id: '', title, content: text, category: '', summary: '', tags: [], createdAt: '', updatedAt: '' }
  const sections: BreakdownSection[] = []
  const headings = scanBookHeadings(text)

  // The knowledge parser supplies exact offsets. Split again at any chapter
  // heading it did not recognise while retaining the rest of the source text.
  const breaks = new Set(knowledgeSections(virtualEntry).flatMap(part => [part.start, part.end]))
  const seen = new Map<string, number>()
  let number = 0
  let paragraph = 0
  const addRegion = (start: number, end: number, heading?: BookHeading) => {
    const blocks: BreakdownBlock[] = []
    for (const match of text.slice(start, end).matchAll(/[^\r\n]+/g)) {
      const value = match[0].trim()
      if (!value || /^---+$/.test(value)) continue
      const from = start + match.index + match[0].indexOf(value)
      const to = from + value.length
      paragraph++
      for (let offset = from; offset < to;) {
        let next = Math.min(offset + 1100, to)
        if (next < to && /[\uDC00-\uDFFF]/.test(text[next])) next--
        blocks.push({ start: offset, end: next, paragraph })
        offset = next
      }
    }
    if (!blocks.length && !(keepEmpty && heading?.kind === 'chapter')) return
    if (!heading && !headings.length) {
      let group: BreakdownBlock[] = []
      let startOfGroup = blocks[0].start
      for (const block of blocks) {
        if (group.length && (breaks.has(block.start) || block.end - startOfGroup > 3500)) {
          sections.push({ key: 'part-' + ++number, title: '原文段落 ' + number, volume: '', blocks: group })
          group = []
          startOfGroup = block.start
        }
        group.push(block)
      }
      if (group.length) sections.push({ key: 'part-' + ++number, title: '原文段落 ' + number, volume: '', blocks: group })
      return
    }
    const label = heading?.kind === 'volume' ? '卷首' : heading?.title || '卷首语'
    const path = JSON.stringify([heading?.volume || '', label])
    const occurrence = (seen.get(path) || 0) + 1
    seen.set(path, occurrence)
    sections.push({ key: JSON.stringify([path, occurrence]), title: label, volume: heading?.volume || '', blocks })
  }
  let start = 0
  let current: BookHeading | undefined
  for (const heading of headings) {
    addRegion(start, heading.lineStart, current)
    start = heading.lineEnd
    current = heading
  }
  addRegion(start, text.length, current)
  return { title, text, sections, origin, version: version || buildAnalysisSourceVersionId(JSON.stringify([title, text])) }
}

export function knowledgeBreakdownSource(baseId: string, entry: KBEntry, keepEmpty = false) {
  return makeBreakdownSource(entry.title, entry.content, { kind: 'knowledge', baseId, entryId: entry.id }, entrySourceVersion(baseId, entry), keepEmpty)
}

export function manuscriptBreakdownSource(novel: Novel, keepEmpty = false): BreakdownSource {
  let text = ''
  const sections: BreakdownSection[] = []
  let paragraph = 0
  const chapters = [...novel.chapters].sort((left, right) => left.chapterIndex - right.chapterIndex)
  for (const chapter of chapters) {
    if (!keepEmpty && !chapter.content.trim()) continue
    const shift = text.length
    const original = chapter.content
    const parts = makeBreakdownSource(chapter.title, original, { kind: 'file' }).sections
    const blocks = parts.flatMap(part => part.blocks.map(block => ({ start: block.start + shift, end: block.end + shift,
      paragraph: block.paragraph + paragraph })))
    if (!blocks.length && !keepEmpty) continue
    if (blocks.length) paragraph = blocks[blocks.length - 1].paragraph
    text += original + '\n\n'
    const volume = novel.volumes.find(item => item.volumeIndex === chapter.volumeIndex)
    sections.push({ key: chapter.id, title: `第${chapter.chapterIndex + 1}章 · ${chapter.title}`, volume: volume?.title || '', blocks })
  }
  const version = buildAnalysisSourceVersionId(JSON.stringify([novel.title, text, sections.map(({ key, title, volume }) => [key, title, volume])]))
  return { title: novel.title, origin: { kind: 'manuscript', novelId: novel.id }, version, text, sections }
}

/** 引句的前后文。有章节的原文只取本章，免得带出相邻章的正文和章名。 */
export function quoteContext(source: BreakdownSource, evidence: { start: number; end: number; sectionKey: string }, size: number) {
  const section = source.sections.find(item => item.key === evidence.sectionKey)
  const whole = !section?.blocks.length || /^part-\d+$/.test(section.key)
  const from = whole ? 0 : section.blocks[0].start, to = whole ? source.text.length : section.blocks[section.blocks.length - 1].end
  return { before: source.text.slice(Math.max(from, evidence.start - size), evidence.start),
    after: source.text.slice(evidence.end, Math.min(to, evidence.end + size)) }
}

export function openingSections(source: BreakdownSource): string[] {
  const chapters = source.sections.filter(section => section.blocks.length && CHAPTER.test(section.title) && !FRONT_MATTER.test(section.title))
  const body = chapters.length ? chapters : source.sections.filter(section => section.blocks.length && !FRONT_MATTER.test(section.title) && section.title !== '卷首')
  return body.slice(0, 3).map(section => section.key)
}

export interface BreakdownPart {
  key: string
  fingerprint: string
  sectionKey: string
  blocks: BreakdownBlock[]
}

export function breakdownParts(source: BreakdownSource, selected: string[], singleBlock: BreakdownBlock | null, limit: number): BreakdownPart[] {
  const keys = new Set(selected)
  return source.sections.filter(section => keys.has(section.key)).flatMap(section => {
    const blocks = singleBlock ? section.blocks.filter(block => block.start === singleBlock.start && block.end === singleBlock.end) : section.blocks
    const result: BreakdownPart[] = []
    let group: BreakdownBlock[] = []
    let size = 0
    const push = () => {
      if (!group.length) return
      result.push({
        key: JSON.stringify([section.key, result.length]), sectionKey: section.key, blocks: group,
        fingerprint: buildAnalysisSourceVersionId(JSON.stringify([source.title, section.title, section.volume,
          group.map(block => source.text.slice(block.start, block.end))])),
      })
    }
    for (const block of blocks) {
      const next = block.end - block.start + 18
      if (group.length && (size + next > limit || group.length >= 30)) {
        push()
        group = []
        size = 0
      }
      group.push(block)
      size += next
    }
    push()
    return result
  })
}
