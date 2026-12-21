import { describe, expect, it } from 'vitest'
import type { Novel } from '@/types/novel'
import { areaPath } from '../shell'
import { shelfBookPath, shelfResumeActionLabel, shelfResumeNeedsContract } from './shelf'

function novel(overrides: Partial<Novel> = {}): Novel {
  return { id: 'book', status: 'writing', chapters: [], ...overrides } as Novel
}

describe('shelf resume navigation', () => {
  it('uses the contract flow and copy for unfinished works', () => {
    const creating = novel({ status: 'creating' })
    const emptyWriting = novel({ status: 'writing', chapters: [] })

    expect(shelfResumeNeedsContract(creating)).toBe(true)
    expect(shelfBookPath(creating)).toBe('/generate/book')
    expect(shelfResumeActionLabel(creating)).toBe('继续构思')
    expect(shelfBookPath(emptyWriting)).toBe('/generate/book')
    expect(shelfResumeActionLabel(emptyWriting)).toBe('继续构思')
  })

  it('uses chapter navigation and copy for works with chapters', () => {
    const writing = novel({ chapters: [{ id: 'chapter-1', chapterIndex: 0 } as any] })

    expect(shelfResumeNeedsContract(writing)).toBe(false)
    expect(shelfBookPath(writing, 'chapter-1')).toBe(areaPath('write', 'book', 'chapter-1'))
    expect(shelfResumeActionLabel(writing, writing.chapters[0])).toBe('回到第1章')
  })
})
