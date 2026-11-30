import { expect, it } from 'vitest'
import type { ChapterRevision } from '@/types/novel'
import { emptyStyleLearning, type StyleSample } from '@/types/styleLearning'
import { guessScene, recordAcceptedEdit, recordAuthoredText, recordImportedChapters, recordRejected, revisionSegments, shouldRemindExtract } from './styleLearning'

const now = '2026-11-30T00:00:00.000Z'
const chapter = { novelId: 'book', chapterId: 'chapter', now }
const prose = '他把椅子拉过来，坐下继续翻看案上的信。'.repeat(4)

it.each([
  ['他说：“明天我到渡口接你，你就在老地方等。”', '对白'],
  ['他想，那封信大概已经寄到了。', '心理'],
  ['第二天，林澈推开了门。', '过渡'],
  ['河上有雾，远山映着天光。', '环境'],
  ['他提起箱子，跑到门外。', '动作'],
] as const)('labels %s as %s', (text, scene) => {
  expect(guessScene(text)).toBe(scene)
})

it('counts only new paragraphs outside known AI fragments and deduplicates saves', () => {
  const event = { ...chapter, sourceId: 'save:chapter:1', previous: '原来的一段。',
    next: `原来的一段。\n${prose}\n${'他放下手。'.repeat(12)}`, excludedTexts: ['他放下手。'] }
  const state = recordAuthoredText(emptyStyleLearning(), event)
  expect(state.samples.map(item => item.text)).toEqual([prose])
  expect(state.effectiveChars).toBe([...prose].length)
  expect(recordAuthoredText(state, event)).toBe(state)
})

it('fits whole imported sentences before the cap and hard-cuts at code point boundaries', () => {
  const hard = '𠮷'.repeat(305)
  const sentences = '甲'.repeat(220) + '。' + '乙'.repeat(90) + '。'
  const state = recordImportedChapters(emptyStyleLearning(), { novelId: 'book', now, sourceId: 'import:book',
    chapters: [{ id: 'chapter', content: `${hard}\n${sentences}` }] })
  expect(state.samples.map(sample => [...sample.text].length)).toEqual([300, 221])
  expect(state.effectiveChars).toBe(521)
})

it('counts effective change blocks and reminds at ten thousand only in reminder mode', () => {
  const initial = { ...emptyStyleLearning(), effectiveChars: 9997 }
  const unchanged = recordAcceptedEdit(initial, { ...chapter, revisionId: 'r0', aiText: '原样。', finalText: '原样。' })
  expect(unchanged).toMatchObject({ totalEditCount: 0, effectiveChars: 9997, samples: [], seenSourceIds: ['revision:r0'] })
  expect(shouldRemindExtract(unchanged)).toBe(false)
  const edit = { ...chapter, revisionId: 'r1', aiText: '甲删乙丙戊', finalText: '甲乙新丙丁戊' }
  const changed = recordAcceptedEdit(unchanged, edit)
  expect(changed).toMatchObject({ totalEditCount: 1, effectiveChars: 10000 })
  expect(recordAcceptedEdit(changed, edit)).toBe(changed)
  expect(recordRejected(changed, { ...chapter, revisionId: 'r1', aiText: prose, kind: 'rerolled' })).toBe(changed)
  expect(shouldRemindExtract(changed)).toBe(true)
  expect(shouldRemindExtract({ ...changed, extractMode: 'manual' })).toBe(false)
})

function row(id: string, kind: StyleSample['kind'], scene: StyleSample['scene'], createdAt = now): StyleSample {
  return { ...chapter, createdAt, id, sourceId: id, kind, scene, text: prose }
}

it('evicts counterexamples first, then from the largest scene and detaches their evidence', () => {
  const rare = row('rare', 'authored', '环境', '2026-01-01')
  const common = row('common', 'authored', '动作', '2026-02-01')
  const counter = row('counter', 'rejected', '动作')
  const state = { ...emptyStyleLearning(),
    samples: [rare, common, counter, ...Array.from({ length: 597 }, (_, i) => row('e' + i, 'acceptedEdit', '动作'))],
    profile: [{ id: 'p', instruction: '示例', evidenceIds: ['common', 'counter', 'rare'], status: 'confirmed' as const, editedByAuthor: false, updatedAt: now }],
    replacements: [{ id: 'r', from: '甲', to: '乙', evidenceIds: ['counter', 'common'], count: 2, sentences: [prose], status: 'collecting' as const, updatedAt: now }] }
  const first = recordAcceptedEdit(state, { ...chapter, revisionId: 'a', aiText: '前', finalText: '后' })
  expect(first.samples).toHaveLength(600)
  expect(first.profile[0].evidenceIds).toEqual(['common', 'rare'])
  const next = recordAcceptedEdit(first, { ...chapter, revisionId: 'b', aiText: '前', finalText: '后' })
  expect(next.samples).toHaveLength(600)
  expect(next.profile[0].evidenceIds).toEqual(['rare'])
  expect(next.replacements[0]).toMatchObject({ evidenceIds: [], sentences: [prose], count: 2 })
})

it('bounds counterexamples and serialized UTF-8 sample bytes independently', () => {
  const state = { ...emptyStyleLearning(), samples: Array.from({ length: 60 }, (_, i) => row('r' + i, 'rejected', '动作')) }
  const next = recordRejected(state, { ...chapter, revisionId: 'new', kind: 'rerolled', aiText: prose })
  expect(next.samples).toHaveLength(60)
  expect(next.samples[0].id).toBe('r1')
  const large = { ...emptyStyleLearning(), samples: Array.from({ length: 500 }, (_, i) => ({
    ...row('e' + i, 'acceptedEdit', '动作'), text: '𠮷'.repeat(300), aiText: '𠮺'.repeat(300),
  })) }
  const capped = recordAcceptedEdit(large, { ...chapter, revisionId: 'new', aiText: '甲', finalText: '乙' })
  expect(new TextEncoder().encode(JSON.stringify(capped.samples)).length).toBeLessThanOrEqual(1024 * 1024)
  expect(capped.samples.some(item => item.id === 'e0')).toBe(false)
})

it('uses selection coordinates even when the selected text repeats', () => {
  const replacement = { baseContent: '甲甲甲', proposedContent: '甲甲乙甲',
    selection: { mode: 'expand', startOffset: 1, endOffset: 2, contextVersion: 'v' } } as ChapterRevision
  expect(revisionSegments(replacement)).toEqual({ aiText: '甲乙', start: 1, end: 3 })
  expect(revisionSegments({ ...replacement, selection: { ...replacement.selection!, mode: 'continue' } })).toEqual({ aiText: '乙', start: 2, end: 3 })
  expect(revisionSegments({ ...replacement, proposedContent: '甲甲甲\n追加。', selection: undefined })).toEqual({ aiText: '\n追加。', start: 3, end: 7 })
})
