import { describe, expect, it } from 'vitest'
import { RowOffsets } from './useVirtualRows'

describe('行高前缀和', () => {
  it('和逐行累加的结果一致：查行顶、按偏移找行、改行高之后', () => {
    let seed = 7
    const random = (limit: number) => (seed = (seed * 48271) % 2147483647) % limit
    for (const size of [1, 2, 3, 7, 64, 65, 500]) {
      const heights = Array.from({ length: size }, () => 1 + random(60))
      const table = new RowOffsets(heights)
      for (let round = 0; round < 40; round++) {
        const index = random(size), height = 1 + random(90)
        heights[index] = height
        table.set(index, height)
        const top = (at: number) => heights.slice(0, at).reduce((sum, value) => sum + value, 0)
        expect(table.total).toBe(top(size))
        const probe = random(size + 1)
        expect(table.top(probe)).toBe(top(probe))
        const offset = random(top(size) + 10)
        let expected = 0
        while (expected < size - 1 && top(expected + 1) <= offset) expected++
        expect(table.indexAt(offset)).toBe(expected)
      }
    }
  })

  it('空列表不出错', () => {
    const table = new RowOffsets([])
    expect([table.total, table.top(0), table.indexAt(100)]).toEqual([0, 0, 0])
  })
})
