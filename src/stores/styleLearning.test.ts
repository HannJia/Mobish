import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, expect, it, vi } from 'vitest'
import { emptyStyleLearning } from '@/types/styleLearning'
import { loadStyleLearning, saveStyleLearning } from '@/services/styleLearningStorage'
import { useStyleLearningStore } from './styleLearning'

vi.mock('@/services/styleLearningStorage', () => ({ loadStyleLearning: vi.fn(), saveStyleLearning: vi.fn() }))

beforeEach(() => {
  setActivePinia(createPinia())
  vi.mocked(loadStyleLearning).mockImplementation(emptyStyleLearning)
  vi.mocked(saveStyleLearning).mockReset().mockReturnValue(true)
})

it('keeps the durable state on a write failure and exposes the error separately', () => {
  const store = useStyleLearningStore()
  expect(store.setExtractMode('manual')).toBe(true)
  vi.mocked(saveStyleLearning).mockReturnValueOnce(false)
  expect(store.setExtractMode('reminder')).toBe(false)
  expect(store.state.extractMode).toBe('manual')
  expect(store.lastError).toMatch(/^文风学习记录未能保存：/)
  expect(store.setExtractMode('reminder')).toBe(true)
  expect(store.lastError).toBe('')
})

it('requires an authorship confirmation before collecting an imported work', () => {
  const store = useStyleLearningStore()
  expect(store.collectAuthorSamples('book', [{ id: 'chapter', content: '字'.repeat(60) }], false)).toBe(false)
  expect(saveStyleLearning).not.toHaveBeenCalled()
  expect(store.state.samples).toEqual([])
})
