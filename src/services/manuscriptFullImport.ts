import type { ModelConfig } from '@/stores/config'
import type { Chapter, Novel } from '@/types/novel'
import type { ChatMessage } from './ai'
import { storyMemorySourceFingerprint } from './aiRunRequestValidation'
import { breakdownRequestEstimate } from './bookBreakdownAnalysis'
import { extractMessages, mergeMessages, outlineMessages, SETTING_LABELS } from './manuscriptFullImportAnalysis'
import { largestFit } from './manuscriptImportTask'
import { DEFAULT_SUMMARY_CONTEXT_WINDOW } from './summaryGraph'

export { SETTING_LABELS, SETTING_PATHS } from './manuscriptFullImportAnalysis'

export type FullImportItem = 'characters' | 'settings' | 'outline' | 'foreshadowing'
export type SettingPath = keyof typeof SETTING_LABELS
export type FullImportStep = 'extract' | 'merge' | 'volume' | 'book'
export interface FullImportOptions {
  items: FullImportItem[]
  recentCount?: number
  concurrency: 2 | 3
  budgetTokens: number
}

export interface ImportEvidence {
  id: string
  chapterId: string
  chapterNumber: number
  sourceVersionId: string
  quote: string
  start: number
  end: number
}
export interface ImportCharacterFact {
  name: string
  aliases: string[]
  identity: string
  personality: string
  description: string
  status: string
  evidenceIds: string[]
}
export interface ImportSettingFact { path: SettingPath; value: string; evidenceIds: string[] }
export interface ImportThread { label: string; setup: string[]; advance: string[]; payoff: string[]; note: string }
export interface ImportFacts {
  evidence: ImportEvidence[]
  characters: ImportCharacterFact[]
  settings: ImportSettingFact[]
  threads: ImportThread[]
}
export interface VolumeOutlinePart { summary: string; keyTurningPoints: string; characterChanges: string }
export interface BookOutlinePart { outline: string }
export type OutlinePart = VolumeOutlinePart | BookOutlinePart

export type ImportDraftTarget =
  | { kind: 'setting'; path: SettingPath }
  | { kind: 'outline' }
  | { kind: 'volume'; volumeId: string; field: keyof VolumeOutlinePart }
export interface ImportDraft {
  id: string
  target: ImportDraftTarget
  baseValue: string
  proposedValue: string
  chapterIds: string[]
  evidence: ImportEvidence[]
  status: 'pending' | 'applied' | 'discarded'
}

export interface FullImportUnit {
  id: string
  step: FullImportStep
  chapterIds: string[]
  dependsOn: string[]
  status: 'pending' | 'running' | 'done' | 'skipped' | 'failed'
  baseContentVersion?: string
  range?: { start: number; end: number }
  output?: ImportFacts | OutlinePart
  error?: string
  usage?: { input: number; output: number; estimated: boolean }
}
export interface FullImportJob {
  id: string
  novelId: string
  summaryJobId: string
  createdAt: string
  updatedAt: string
  options: FullImportOptions
  status: 'ready' | 'running' | 'paused' | 'budget' | 'done' | 'failed'
  pauseReason?: string
  effectiveConcurrency: number
  usedTokens: number
  chapterIds: string[]
  units: FullImportUnit[]
  unverified: number
  drafts: ImportDraft[]
  publishedCandidateIds: string[]
}

export const EXTRACT_OUTPUT_TOKENS = 4000
export const MERGE_OUTPUT_TOKENS = 6000
export const OUTLINE_OUTPUT_TOKENS = 3000

export function fullImportMaxTokens(step: FullImportStep, model: ModelConfig): number {
  const limit = step === 'extract' ? EXTRACT_OUTPUT_TOKENS : step === 'merge' ? MERGE_OUTPUT_TOKENS : OUTLINE_OUTPUT_TOKENS
  return Math.min(limit, model.maxTokens)
}

function requestPreview(
  novel: Novel,
  byChapter: Map<string, Chapter>,
  unit: FullImportUnit,
  children: FullImportUnit[],
  model: ModelConfig,
  items: FullImportItem[],
): ChatMessage[] {
  if (unit.step === 'extract') {
    const chapter = byChapter.get(unit.chapterIds[0])!
    const { start, end } = unit.range!
    return extractMessages(chapter, chapter.content.slice(start, end), items)
  }
  if (unit.step === 'merge') {
    const messages = mergeMessages([], items)
    // 子结果尚未生成，用各自的输出额度占位。
    messages[1].content = JSON.stringify(children.map(child => '界'.repeat(fullImportMaxTokens(child.step, model))))
    return messages
  }
  if (!children.length) return outlineMessages({ step: 'volume', chapters: unit.chapterIds.map(id => byChapter.get(id)!) })
  return outlineMessages({
    step: unit.step,
    parts: children.map(child => {
      const { volumeIndex } = byChapter.get(child.chapterIds[0])!
      const title = volumeIndex === -1 ? '未分卷' : novel.volumes.find(volume => volume.volumeIndex === volumeIndex)!.title
      const summary = '界'.repeat(fullImportMaxTokens(child.step, model))
      return { title, part: { summary, keyTurningPoints: '', characterChanges: '' } }
    }),
  })
}

function chapterRanges(chapter: Chapter, items: FullImportItem[], model: ModelConfig) {
  const context = model.contextWindow ?? DEFAULT_SUMMARY_CONTEXT_WINDOW
  const fits = (start: number, end: number) => breakdownRequestEstimate(
    extractMessages(chapter, chapter.content.slice(start, end), items), fullImportMaxTokens('extract', model)).charged <= context
  const content = chapter.content
  if (fits(0, content.length)) return [{ start: 0, end: content.length }]
  const ranges: Array<{ start: number; end: number }> = []
  for (let start = 0; start < content.length;) {
    let end = largestFit(start, Math.min(content.length, start + context * 2), size => fits(start, size))
    if (end < content.length) {
      const paragraph = content.lastIndexOf('\n', end - 1) + 1
      if (paragraph > start && paragraph <= end) end = paragraph
      else if (/[\uD800-\uDBFF]/.test(content.charAt(end - 1)) && /[\uDC00-\uDFFF]/.test(content.charAt(end))) end--
    }
    if (end <= start) throw new Error('模型上下文无法容纳一个完整正文字符')
    ranges.push({ start, end })
    start = end
  }
  return ranges
}

export function planFullImport(novel: Novel, chapterIds: string[], options: FullImportOptions, model: ModelConfig): FullImportUnit[] {
  const context = model.contextWindow ?? DEFAULT_SUMMARY_CONTEXT_WINDOW
  const units: FullImportUnit[] = []
  const byChapter = new Map(novel.chapters.map(chapter => [chapter.id, chapter]))
  const chapters = chapterIds.map(id => byChapter.get(id)!).sort((a, b) => a.chapterIndex - b.chapterIndex)
  const add = (unit: Omit<FullImportUnit, 'status'>): FullImportUnit => {
    const next: FullImportUnit = { ...unit, status: 'pending' }
    units.push(next)
    return next
  }
  const dependencies = (parts: FullImportUnit[]) => ({
    chapterIds: [...new Set(parts.flatMap(part => part.chapterIds))].sort((a, b) => byChapter.get(a)!.chapterIndex - byChapter.get(b)!.chapterIndex),
    dependsOn: parts.map(part => part.id),
  })
  const fits = (unit: FullImportUnit, children: FullImportUnit[]) => breakdownRequestEstimate(
    requestPreview(novel, byChapter, unit, children, model, options.items), fullImportMaxTokens(unit.step, model)).charged <= context

  function combine(parts: FullImportUnit[], step: 'merge' | 'volume', idFor: (level: number, index: number) => string) {
    let current = parts
    for (let level = 0; current.length > 1; level++) {
      const next: FullImportUnit[] = []
      let index = 0
      for (let start = 0; start < current.length;) {
        const make = (children: FullImportUnit[]): FullImportUnit => ({
          id: '', step, ...dependencies(children), status: 'pending',
        })
        const count = largestFit(1, current.length - start, size => {
          const children = current.slice(start, start + size)
          return fits(make(children), children)
        })
        if (count === 1) next.push(current[start])
        else {
          const merged = make(current.slice(start, start + count))
          next.push(add({ ...merged, id: idFor(level, index++) }))
        }
        start += count
      }
      if (next.length === current.length) throw new Error('模型上下文无法容纳两个待合并的导入结果')
      current = next
    }
    return current[0]
  }

  if (options.items.some(item => item !== 'outline')) {
    const start = options.recentCount === undefined ? 0 : Math.max(0, chapters.length - options.recentCount)
    const parts = chapters.slice(start).flatMap(chapter => {
      const baseContentVersion = storyMemorySourceFingerprint(chapter.content)
      return chapterRanges(chapter, options.items, model).map((range, part) => add({
        id: `extract:${chapter.id}:${part}`, step: 'extract', chapterIds: [chapter.id],
        dependsOn: [], baseContentVersion, range,
      }))
    })
    combine(parts, 'merge', (level, index) => `merge:${level}:${index}`)
  }
  if (options.items.includes('outline')) {
    const groups = new Map<number, Chapter[]>()
    for (const chapter of chapters) {
      if (!chapter.summary.trim()) continue
      const group = groups.get(chapter.volumeIndex)
      if (group) group.push(chapter)
      else groups.set(chapter.volumeIndex, [chapter])
    }
    const roots: FullImportUnit[] = []
    for (const [volumeKey, group] of groups) {
      const parts: FullImportUnit[] = []
      let index = 0
      const id = () => `volume:${volumeKey}:${index}`
      for (let start = 0; start < group.length;) {
        const make = (size: number): FullImportUnit => ({
          id: id(), step: 'volume', status: 'pending',
          chapterIds: group.slice(start, start + size).map(chapter => chapter.id), dependsOn: [],
        })
        const count = largestFit(1, group.length - start, size => fits(make(size), []))
        const leaf = make(count)
        if (!fits(leaf, [])) throw new Error('模型上下文无法容纳一章摘要')
        parts.push(add(leaf))
        index++
        start += count
      }
      roots.push(combine(parts, 'volume', () => `volume:${volumeKey}:${index++}`))
    }
    if (roots.length) {
      const book: FullImportUnit = { id: 'book', step: 'book', status: 'pending', ...dependencies(roots) }
      if (!fits(book, roots)) throw new Error('模型上下文无法容纳全书的分卷结果')
      add(book)
    }
  }
  return units
}

export function estimateFullImport(
  novel: Novel, units: FullImportUnit[], model: ModelConfig, concurrency: 2 | 3, items: FullImportItem[],
) {
  const byChapter = new Map(novel.chapters.map(chapter => [chapter.id, chapter]))
  const byId = new Map(units.map(unit => [unit.id, unit]))
  let sendChars = 0, inputTokens = 0, outputTokens = 0
  const originalChapters = new Set<string>()
  const summaryChapters = new Set<string>()
  for (const unit of units) {
    const messages = requestPreview(novel, byChapter, unit, unit.dependsOn.map(id => byId.get(id)!), model, items)
    const usage = breakdownRequestEstimate(messages, fullImportMaxTokens(unit.step, model))
    sendChars += messages.reduce((sum, message) => sum + message.content.length, 0)
    inputTokens += usage.input
    outputTokens += usage.output
    if (unit.step === 'extract') originalChapters.add(unit.chapterIds[0])
    if (unit.step === 'volume' && !unit.dependsOn.length) unit.chapterIds.forEach(id => summaryChapters.add(id))
  }
  const done = new Set<string>()
  const waiting = new Set(units)
  let waves = 0
  while (waiting.size) {
    const batch = [...waiting].filter(unit => unit.dependsOn.every(id => done.has(id))).slice(0, concurrency)
    for (const unit of batch) {
      done.add(unit.id)
      waiting.delete(unit)
    }
    waves++
  }
  const minutes: [number, number] = [Math.ceil(waves / 3), waves]
  return { requests: units.length, sendChars, inputTokens, outputTokens, minutes,
    originalChapters: originalChapters.size, summaryChapters: summaryChapters.size }
}

export function runnableUnits(job: FullImportJob): FullImportUnit[] {
  const byId = new Map(job.units.map(unit => [unit.id, unit]))
  const ready: FullImportUnit[] = []
  for (const unit of job.units) {
    if (unit.status !== 'pending') continue
    const statuses = unit.dependsOn.map(id => byId.get(id)!.status)
    if (statuses.some(status => status === 'pending' || status === 'running')) continue
    if (statuses.length && !statuses.includes('done')) {
      unit.status = 'skipped'
      unit.error = '没有可用的上游导入结果'
    } else ready.push(unit)
  }
  return ready
}
