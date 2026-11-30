import { expect, it } from 'vitest'
import { emptyStyleLearning } from '@/types/styleLearning'
import { confirmedReplacements, extractReplacementPairs, mergeReplacementPairs } from './styleReplacements'

const now = '2026-11-30T00:00:00.000Z'

it('aligns sentences and extracts a short local replacement', () => {
  expect(extractReplacementPairs('雨停了。他缓缓推开了木门。她起身。', '他慢慢推开了木门。她起身。'))
    .toEqual([])
  expect(extractReplacementPairs('雨停了。他缓缓推开了木门。', '雨停了。他慢慢推开了木门。'))
    .toEqual([{ from: '缓缓', to: '慢慢', sentence: '他缓缓推开了木门。' }])
})

it('skips whole-sentence rewrites, insertions and deletions', () => {
  expect(extractReplacementPairs('她看山。', '风吹过。')).toEqual([])
  expect(extractReplacementPairs('他推开了木门。', '他缓缓推开了木门。')).toEqual([])
  expect(extractReplacementPairs('他缓缓推开了木门。', '他推开了木门。')).toEqual([])
})

it('needs three revisions and at least two original sentences', () => {
  const first = { from: '缓缓', to: '慢慢', sentence: '他缓缓推开了木门。' }
  let state = mergeReplacementPairs(emptyStyleLearning(), [first, first], 'a', now)
  state = mergeReplacementPairs(state, [first], 'a', now)
  expect(state.replacements[0].count).toBe(1)
  state = mergeReplacementPairs(state, [first], 'b', now)
  state = mergeReplacementPairs(state, [first], 'c', now)
  expect(state.replacements[0]).toMatchObject({ count: 3, status: 'collecting' })
  state = mergeReplacementPairs(state, [{ ...first, sentence: '她缓缓起身。' }], 'd', now)
  expect(state.replacements[0]).toMatchObject({ count: 4, status: 'pending', evidenceIds: ['a', 'b', 'c', 'd'] })
  expect(confirmedReplacements(state)).toEqual([])
})

it('preserves the disabled status even with more evidence', () => {
  const pair = { from: '缓缓', to: '慢慢', sentence: '他缓缓推开了木门。' }
  const initial = mergeReplacementPairs(emptyStyleLearning(), [pair], 'a', now)
  const state = { ...initial, replacements: [{ ...initial.replacements[0], count: 3, status: 'disabled' as const }] }
  expect(mergeReplacementPairs(state, [{ ...pair, sentence: '她缓缓起身。' }], 'b', now).replacements[0].status).toBe('disabled')
})
