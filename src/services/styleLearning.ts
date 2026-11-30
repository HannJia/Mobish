import type { ChapterRevision } from '@/types/novel'
import type { StyleLearningState, StyleSample, StyleSampleKind, StyleScene } from '@/types/styleLearning'
import { changedStyleChars, extractReplacementPairs, mergeReplacementPairs } from './styleReplacements'

const MAX_SAMPLES = 600
const MAX_COUNTEREXAMPLES = 60
const MAX_SAMPLE_BYTES = 1024 * 1024
const isCounterexample = (sample: StyleSample) => sample.kind === 'rejected' || sample.kind === 'rerolled'
const countText = (text: string) => [...text].length
const countNonWhitespace = (text: string) => countText(text.replace(/\s/gu, ''))

export function guessScene(text: string): StyleScene | undefined {
  const source = text.trim()
  const quotes = [...source.matchAll(/“([^”]+)”|「([^」]+)」|『([^』]+)』|"([^"]+)"/gu)]
  const quoted = quotes.reduce((count, quote) => count + countText(quote[0]) - 2, 0)
  if (quoted > countText(source) / 2) return '对白'
  if (!/[“”「」『』"]/.test(source) && /想|觉得|明白|记得|害怕|担心|心里|心中/.test(source)) return '心理'
  if (/^(第二天|次日|几天后|与此同时|另一边|回到)/.test(source)) return '过渡'
  const senses = source.match(/风|雨|光|雾|声|气味|街|屋|山|河|天色/g)?.length ?? 0
  const actions = source.match(/走|跑|推|拉|转身|举|伸|拿|抓|冲|跳|挥|抬|放/g)?.length ?? 0
  if (senses >= 2 && actions < senses && actions <= 1) return '环境'
  return source ? '动作' : undefined
}

function cutSample(text: string): string {
  const chars = [...text]
  if (chars.length <= 300) return text
  const prefix = chars.slice(0, 300).join('')
  const ends = [...prefix.matchAll(/[。！？!?….]+[”’」』"]*/gu)]
  const end = ends[ends.length - 1]
  return end ? prefix.slice(0, end.index! + end[0].length) : prefix
}

function paragraphs(text: string): string[] {
  return text.split(/\r\n|\r|\n/).map(part => part.trim()).filter(Boolean)
}

type EventSource = { novelId: string; sourceId: string; now: string }
type ChapterSource = { novelId: string; chapterId: string; now: string }
type RevisionSource = ChapterSource & { revisionId: string; aiText: string }
export type AuthoredTextEvent = EventSource & ChapterSource & { previous: string; next: string; excludedTexts: string[] }
export type ImportedChaptersEvent = EventSource & { chapters: Array<{ id: string; content: string }> }
export type AcceptedEditEvent = RevisionSource & { finalText: string }
export type RejectedStyleEvent = RevisionSource & { kind: 'rejected' | 'rerolled' }

function sample(source: EventSource & { chapterId?: string }, index: number, kind: StyleSampleKind, text: string, aiText?: string): StyleSample {
  return { id: `${source.sourceId}:${index}`, sourceId: source.sourceId, novelId: source.novelId,
    chapterId: source.chapterId, createdAt: source.now, kind, scene: guessScene(text), text, aiText }
}

function hasSeen(state: StyleLearningState, sourceId: string): boolean {
  return state.seenSourceIds.includes(sourceId) || state.samples.some(item => item.sourceId === sourceId)
}

function seen(state: StyleLearningState, sourceId: string): StyleLearningState {
  return { ...state, seenSourceIds: [...state.seenSourceIds, sourceId].slice(-5000) }
}

function removeEvidence(state: StyleLearningState, removed: Set<string>): StyleLearningState {
  if (!removed.size) return state
  return { ...state,
    profile: state.profile.map(entry => ({ ...entry, evidenceIds: entry.evidenceIds.filter(id => !removed.has(id)) })),
    replacements: state.replacements.map(entry => ({ ...entry, evidenceIds: entry.evidenceIds.filter(id => !removed.has(id)) })),
  }
}

export function deleteSample(state: StyleLearningState, id: string): StyleLearningState {
  return removeEvidence({ ...state, samples: state.samples.filter(item => item.id !== id) }, new Set([id]))
}

function capSamples(state: StyleLearningState): StyleLearningState {
  const samples = [...state.samples]
  const removed = new Set<string>()
  const encoder = new TextEncoder()
  const sizes = new Map(samples.map(item => [item.id, encoder.encode(JSON.stringify(item)).length]))
  let bytes = 2 + Math.max(0, samples.length - 1) + [...sizes.values()].reduce((sum, size) => sum + size, 0)
  let counterexamples = samples.filter(isCounterexample).length
  while (samples.length > MAX_SAMPLES || counterexamples > MAX_COUNTEREXAMPLES || bytes > MAX_SAMPLE_BYTES) {
    const ordered = [...samples].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    let next = ordered.find(isCounterexample)
    if (!next) {
      const sceneCounts = new Map<StyleScene | undefined, number>()
      for (const item of samples) sceneCounts.set(item.scene, (sceneCounts.get(item.scene) ?? 0) + 1)
      const most = Math.max(...sceneCounts.values())
      next = ordered.find(item => item.kind !== 'acceptedEdit' && sceneCounts.get(item.scene) === most) ?? ordered[0]
    }
    samples.splice(samples.indexOf(next), 1)
    removed.add(next.id)
    bytes -= sizes.get(next.id)! + Number(samples.length > 0)
    if (isCounterexample(next)) counterexamples--
  }
  return removeEvidence({ ...state, samples }, removed)
}

export function recordAuthoredText(state: StyleLearningState, event: AuthoredTextEvent): StyleLearningState {
  if (hasSeen(state, event.sourceId)) return state
  const before = new Set(paragraphs(event.previous))
  const excluded = event.excludedTexts.flatMap(paragraphs)
  const added = [...new Set(paragraphs(event.next))].filter(text => !before.has(text)
    && !excluded.some(fragment => text.includes(fragment) || fragment.includes(text)))
  const samples = added.filter(text => countText(text) >= 40).map((text, index) => sample(event, index, 'authored', cutSample(text)))
  return capSamples({ ...seen(state, event.sourceId), samples: [...state.samples, ...samples],
    effectiveChars: state.effectiveChars + added.reduce((sum, text) => sum + countNonWhitespace(text), 0) })
}

function importedParagraphs(content: string): string[] {
  const texts = paragraphs(content).filter(text => countText(text) >= 40)
  // Choose within each third so strong opening paragraphs don't crowd out the rest of the chapter.
  const count = Math.min(3, texts.length)
  return Array.from({ length: count }, (_, index) => {
    const start = Math.floor(index * texts.length / count)
    const end = Math.floor((index + 1) * texts.length / count)
    const section = texts.slice(start, end)
    const preferred = section.filter(text => countText(text) >= 150 && countText(text) <= 300)
    const choices = preferred.length ? preferred : section
    return choices[index === 0 ? 0 : index === 2 ? choices.length - 1 : Math.floor(choices.length / 2)]
  })
}

export function recordImportedChapters(state: StyleLearningState, event: ImportedChaptersEvent): StyleLearningState {
  if (hasSeen(state, event.sourceId)) return state
  const samples: StyleSample[] = []
  for (const chapter of event.chapters) {
    for (const text of importedParagraphs(chapter.content)) {
      samples.push(sample({ ...event, chapterId: chapter.id }, samples.length, 'imported', cutSample(text)))
      if (samples.length === 200) break
    }
    if (samples.length === 200) break
  }
  return capSamples({ ...seen(state, event.sourceId), samples: [...state.samples, ...samples],
    effectiveChars: state.effectiveChars + samples.reduce((sum, item) => sum + countNonWhitespace(item.text), 0) })
}

export function recordAcceptedEdit(state: StyleLearningState, event: AcceptedEditEvent): StyleLearningState {
  const sourceId = 'revision:' + event.revisionId
  if (hasSeen(state, sourceId)) return state
  const next = seen(state, sourceId)
  if (event.aiText === event.finalText) return next
  const evidence = sample({ ...event, sourceId }, 0, 'acceptedEdit', cutSample(event.finalText), cutSample(event.aiText))
  const merged = mergeReplacementPairs(next, extractReplacementPairs(event.aiText, event.finalText), evidence.id, event.now)
  return capSamples({ ...merged, samples: [...merged.samples, evidence], totalEditCount: state.totalEditCount + 1,
    effectiveChars: state.effectiveChars + changedStyleChars(event.aiText, event.finalText) })
}

export function recordRejected(state: StyleLearningState, event: RejectedStyleEvent): StyleLearningState {
  const sourceId = 'revision:' + event.revisionId
  if (hasSeen(state, sourceId)) return state
  const next = seen(state, sourceId)
  if (countText(event.aiText.trim()) < 40) return next
  return capSamples({ ...next, samples: [...state.samples, sample({ ...event, sourceId }, 0, event.kind, cutSample(event.aiText.trim()))] })
}

export function shouldRemindExtract(state: StyleLearningState): boolean {
  return state.extractMode === 'reminder' && state.effectiveChars >= 10000
}

export function revisionSegments(revision: ChapterRevision): { aiText: string; start: number; end: number } {
  const { selection, baseContent, proposedContent } = revision
  if (selection) {
    const insert = selection.mode === 'continue'
    const start = insert ? selection.endOffset : selection.startOffset
    const baseLength = baseContent.length - (insert ? 0 : selection.endOffset - selection.startOffset)
    const end = start + proposedContent.length - baseLength
    return { aiText: proposedContent.slice(start, end), start, end }
  }
  const base = [...baseContent], proposed = [...proposedContent]
  let prefix = 0, suffix = 0
  while (prefix < Math.min(base.length, proposed.length) && base[prefix] === proposed[prefix]) prefix++
  while (suffix < Math.min(base.length, proposed.length) - prefix
    && base[base.length - suffix - 1] === proposed[proposed.length - suffix - 1]) suffix++
  const start = proposed.slice(0, prefix).join('').length
  const end = suffix ? proposedContent.length - proposed.slice(-suffix).join('').length : proposedContent.length
  return { aiText: proposedContent.slice(start, end), start, end }
}
