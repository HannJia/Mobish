import { reactive } from 'vue'
import { applyFindingEdits, type FindingTextEdit } from '@/services/findingEdits'
import { sentenceAt, trimRange } from '@/services/findingSentences'
import { findingNeedsNewPlot, type LocatedQuote, type locateFindingQuotes } from '@/services/reconstructionFindings'
import type { ReviewFinding } from '@/types/reconstruction'
import { fixableFindingRanges, type Anchor } from './marks'

export interface FindingEditGroup {
  id: string
  parts: string[]
  findings: ReviewFinding[]
  start: number
  end: number
  before: string
  ready?: string
}

export interface FindingBatchItem {
  id: string
  findingIds: string[]
  baseContent: string
  start: number
  before: string
  suggested: string
  text: string
  checked: boolean
  /** 部分采纳后供续写定位，采纳旧改法仍核对原文。 */
  rewriteOrigin?: FindingOrigin
}

/** 一处原句在请求改法时的位置，正文改过以后靠它找到新位置。 */
export type FindingOrigin = Pick<FindingBatchItem, 'findingIds' | 'baseContent' | 'start' | 'before'>

export interface FindingBatchSkip { findingIds: string[]; before: string; reason: string; retry: boolean }

export interface FindingBatch {
  status: 'running' | 'done'
  startedAt: number
  phase: 'waiting' | 'thinking' | 'writing'
  /** 这一次要写多少处、已经有结果多少处（含没给改法的）。 */
  total: number
  completed: number
  /** 还没轮到或 AI 漏掉的处。 */
  unwritten: FindingOrigin[]
  items: FindingBatchItem[]
  skipped: FindingBatchSkip[]
  error: string
  stopped: boolean
  controller: AbortController
}

export const findingBatches: Map<string, FindingBatch> = reactive(new Map<string, FindingBatch>())

export function findingBatchKey(novelId: string, chapterId: string): string {
  return JSON.stringify([novelId, chapterId])
}

const wholeChapter = '说的是整章，没有指到具体句子'

function sentenceRange(content: string, anchor: Anchor): Anchor {
  const { start, end } = trimRange(content, anchor.start, anchor.end)
  if (start === end) return anchor
  const first = sentenceAt(content, start)
  const last = end <= first.end ? first : sentenceAt(content, end - 1)
  return { start: first.start, end: last.end }
}

function uniqueStart(content: string, text: string) {
  const start = content.indexOf(text)
  return start >= 0 && start === content.lastIndexOf(text) ? start : -1
}

/** 用邻句找回的范围只能重新写改法，不能直接采纳旧改法。 */
function relocateFindingOrigin(content: string, { baseContent, start, before }: FindingOrigin): Anchor | undefined {
  const exact = uniqueStart(content, before)
  if (exact >= 0) return { start: exact, end: exact + before.length }

  function boundary(step: -1 | 1) {
    let at = step < 0 ? start - 1 : start + before.length
    for (let i = 0; i < 3; i++) {
      while (at >= 0 && at < baseContent.length && /\s/.test(baseContent[at])) at += step
      if (at < 0) return 0
      if (at === baseContent.length) return content.length
      const sentence = sentenceAt(baseContent, at)
      const text = baseContent.slice(sentence.start, sentence.end)
      if (text.replace(/\s/g, '').length >= 4 && uniqueStart(baseContent, text) === sentence.start) {
        const found = uniqueStart(content, text)
        if (found >= 0) return step < 0 ? found + text.length : found
      }
      at = step < 0 ? sentence.start - 1 : sentence.end
    }
  }
  const left = boundary(-1), right = boundary(1)
  if (left === undefined || right === undefined) return
  const range = trimRange(content, left, right)
  if (range.end > range.start && range.end - range.start <= before.length * 3 + 100) return range
}

function itemOrigin(item: FindingBatchItem): FindingOrigin {
  return item.rewriteOrigin ?? item
}

export function movedFindingRange(content: string, item: FindingBatchItem) {
  return relocateFindingOrigin(content, itemOrigin(item))
}

/** 清单里已写和未写的每一处。 */
export function findingBatchOrigins(batch?: FindingBatch): FindingOrigin[] {
  return batch ? [...batch.items.map(itemOrigin), ...batch.unwritten] : []
}

/** 采纳可能改掉用来定位的邻句，按采纳前的位置把剩余各处移到新正文。 */
export function updateFindingOrigins(batch: FindingBatch, content: string, edits: FindingTextEdit[]) {
  const baseContent = applyFindingEdits(content, edits)
  function updated(origin: FindingOrigin): FindingOrigin | undefined {
    const range = relocateFindingOrigin(content, origin)
    if (!range || edits.some(edit => edit.start < range.end && range.start < edit.end)) return
    let start = range.start
    for (const edit of edits) if (edit.end <= range.start) start += edit.text.length - (edit.end - edit.start)
    return { findingIds: origin.findingIds, baseContent, start, before: content.slice(range.start, range.end) }
  }
  for (const item of batch.items) {
    const origin = updated(itemOrigin(item))
    if (origin) item.rewriteOrigin = origin
  }
  batch.unwritten = batch.unwritten.map(origin => updated(origin) ?? origin)
}

interface Part extends Anchor {
  id: string
  replacement?: string
}

function readyReplacement(content: string, sentence: Anchor, hit?: LocatedQuote) {
  if (!hit?.exact) return
  const { start, end, replacement } = hit
  const original = content.slice(start, end)
  if (!replacement?.trim() || replacement === original || /[\r\n]/.test(original)) return
  if (start - sentence.start >= 4 && replacement.includes(content.slice(start - 4, start))) return
  if (sentence.end - end >= 4 && replacement.includes(content.slice(end, end + 4))) return
  // 引文没带句末标点、替换文字却带了时，不重复写一个。
  const last = replacement[replacement.length - 1]
  return /\p{P}/u.test(last) && last === content[end] && !original.endsWith(last) ? replacement.slice(0, -1) : replacement
}

function readyText(content: string, start: number, end: number, parts: Part[]) {
  let cursor = start, text = ''
  let last: Part | undefined
  for (const part of parts.sort((a, b) => a.start - b.start)) {
    if (!part.replacement) return
    if (last && part.start === last.start && part.end === last.end && part.replacement === last.replacement) continue
    if (part.start < cursor) return
    text += content.slice(cursor, part.start) + part.replacement
    cursor = part.end
    last = part
  }
  return text + content.slice(cursor, end)
}

export function planFindingBatch(content: string, findings: ReviewFinding[], isCurrent: (finding: ReviewFinding) => boolean,
  origins: FindingOrigin[] = []) {
  const open = findings.filter(finding => finding.status === 'open')
  const locations = new Map<string, ReturnType<typeof locateFindingQuotes>>()
  const ranges = fixableFindingRanges(content, open, isCurrent, locations)
  const located: Array<Anchor & { finding: ReviewFinding; parts: Part[] }> = []
  const manual: Array<{ finding: ReviewFinding; reason: string }> = []
  for (const finding of open) {
    if (findingNeedsNewPlot(finding)) {
      manual.push({ finding, reason: '要补写情节，只改这几句解决不了' })
      continue
    }
    const { found, missing } = locations.get(finding.id)!
    const anchors = ranges.get(finding.id) ?? []
    if (missing.length) {
      for (const origin of origins) {
        if (!origin.findingIds.includes(finding.id)) continue
        const range = relocateFindingOrigin(content, origin)
        if (range && !anchors.some(row => row.start < range.end && range.start < row.end)) anchors.push(range)
      }
    }
    if (anchors.length) {
      anchors.sort((a, b) => a.start - b.start).forEach((anchor, index) => {
        const sentence = sentenceRange(content, anchor)
        const { start, end } = sentence.end - sentence.start > 400 ? anchor : sentence
        const part: Part = { id: index ? finding.id + '#' + index : finding.id, ...anchor }
        const hit = found.find(row => row.start === anchor.start)
        part.replacement = readyReplacement(content, sentence, hit)
        const last = located[located.length - 1]
        if (last?.finding === finding && start <= last.end) {
          last.end = Math.max(last.end, end)
          last.parts.push(part)
        } else located.push({ finding, parts: [part], start, end })
      })
      continue
    }
    const reason = !missing.some(item => item.quote.trim()) && finding.startOffset === undefined ? wholeChapter
      : missing.some(item => item.hits > 1) ? '原句在正文里不止一处，确定不了是哪一处'
      : isCurrent(finding) ? '批注引用的话和正文对不上，找不到是哪一句'
      : '原句已经改过，重审后再看'
    manual.push({ finding, reason })
  }

  const merged: Array<Anchor & { findings: ReviewFinding[]; parts: Part[] }> = []
  for (const { finding, parts, start, end } of located.sort((a, b) => a.start - b.start || a.parts[0].start - b.parts[0].start)) {
    const last = merged[merged.length - 1]
    if (last && start < last.end) {
      last.end = Math.max(last.end, end)
      last.parts.push(...parts)
      if (!last.findings.includes(finding)) last.findings.push(finding)
    } else merged.push({ parts, findings: [finding], start, end })
  }

  const groups: FindingEditGroup[] = []
  for (const { start, end, findings, parts } of merged) {
    const before = content.slice(start, end)
    if (!before.trim() || before.length > 12000) {
      const reason = before.length > 12000 ? '这一处原文太长，请单独生成修改候选' : wholeChapter
      for (const finding of findings) manual.push({ finding, reason })
    } else {
      const ready = readyText(content, start, end, parts)
      groups.push({ id: parts[0].id, parts: parts.map(part => part.id), findings, start, end, before, ready })
    }
  }
  const planned = new Set(groups.flatMap(group => group.findings))
  return { groups, manual: manual.filter(row => !planned.has(row.finding)) }
}

export function resolveFindingBatchItem(content: string, findings: ReviewFinding[], item: FindingBatchItem):
  { state: 'ready' | 'same'; start: number; end: number; findingIds: string[] } | { state: 'moved' | 'handled' } {
  const findingIds = item.findingIds.filter(id => findings.some(finding => finding.id === id && finding.status === 'open'))
  if (!findingIds.length) return { state: 'handled' }
  let start = item.start
  if (content !== item.baseContent) {
    start = uniqueStart(content, item.before)
    if (start < 0) return { state: 'moved' }
  }
  let end = start + item.before.length
  // 删掉整段时连同后面的换行一起删，不留空行。
  if (!item.text && (start === 0 || content[start - 1] === '\n')) while (content[end] === '\n') end++
  return { state: item.text === item.before ? 'same' : 'ready', start, end, findingIds }
}

/** 采纳后各处会重新编号，接着写时按当前正文中的位置认出已写的改法。 */
export function remainingFindingGroups(content: string, findings: ReviewFinding[], groups: FindingEditGroup[],
  items: FindingBatchItem[], skipped: FindingBatchSkip[]) {
  const ranges = items.map(item => resolveFindingBatchItem(content, findings, item)).filter(row => 'start' in row)
  const used = new Set(items.map(item => item.id))
  const remaining: FindingEditGroup[] = []
  for (const group of groups) {
    if (ranges.some(row => row.start < group.end && group.start < row.end)) continue
    if (skipped.some(row => !row.retry && row.before === group.before && group.findings.some(finding => row.findingIds.includes(finding.id)))) continue
    let id = group.id, index = 1
    while (used.has(id)) id = group.findings[0].id + '#' + index++
    used.add(id)
    remaining.push({ ...group, id })
  }
  return remaining
}

/** 原句改过后，能找到新位置的清单还可以接着写。 */
export function findingBatchUsable(content: string, findings: ReviewFinding[], batch: FindingBatch): boolean {
  if (batch.status === 'running' || (!batch.items.length && !batch.skipped.length)) return true
  const open = new Set(findings.filter(finding => finding.status === 'open').map(finding => finding.id))
  return batch.skipped.some(row => row.findingIds.some(id => open.has(id)))
    || batch.unwritten.some(row => row.findingIds.some(id => open.has(id)))
    || batch.items.some(item => {
      const { state } = resolveFindingBatchItem(content, findings, item)
      return state === 'moved' ? !!movedFindingRange(content, item) : state !== 'handled'
    })
}
