// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import { emptyStyleLearning } from '@/types/styleLearning'

const key = 'mojian-style-learning-v1'

beforeEach(() => {
  localStorage.clear()
  vi.resetModules()
})

it('returns empty state on first use and round-trips saved data', async () => {
  const { loadStyleLearning, saveStyleLearning } = await import('./styleLearningStorage')
  const state = { ...emptyStyleLearning(), effectiveChars: 10000, seenSourceIds: ['save:chapter:a'] }
  expect(loadStyleLearning()).toEqual(emptyStyleLearning())
  expect(saveStyleLearning(state)).toBe(true)
  expect(loadStyleLearning()).toEqual(state)
})

it.each(['{invalid JSON', JSON.stringify({ ...emptyStyleLearning(), samples: [{ text: 12 }] })])(
  'protects an unreadable stored value from subsequent writes',
  async raw => {
    const { loadStyleLearning, saveStyleLearning } = await import('./styleLearningStorage')
    localStorage.setItem(key, raw)
    expect(loadStyleLearning()).toEqual(emptyStyleLearning())
    expect(saveStyleLearning(emptyStyleLearning())).toBe(false)
    expect(localStorage.getItem(key)).toBe(raw)
  })
