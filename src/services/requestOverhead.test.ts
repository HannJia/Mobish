// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { recordRequestOverhead, requestOverhead } from './requestOverhead'

describe('requestOverhead', () => {
  beforeEach(() => localStorage.clear())

  it('没有记录时为 0，按模型分别记中位数', () => {
    expect(requestOverhead('relay')).toBe(0)
    recordRequestOverhead('relay', 300, 5400)
    recordRequestOverhead('relay', 280, 5300)
    recordRequestOverhead('relay', 310, 9000)
    recordRequestOverhead('direct', 300, 260)
    expect(requestOverhead('relay')).toBe(5100)
    expect(requestOverhead('direct')).toBe(0)
  })

  it('只保留最近 10 次，偶数个取中间两个的平均', () => {
    for (let index = 0; index < 12; index++) recordRequestOverhead('relay', 0, index * 100)
    expect(JSON.parse(localStorage.getItem('mojian-request-overhead-v1')!).relay).toHaveLength(10)
    expect(requestOverhead('relay')).toBe(650)
  })

  it('存储内容损坏或格式不对时当作没有记录', () => {
    localStorage.setItem('mojian-request-overhead-v1', '{oops')
    expect(requestOverhead('relay')).toBe(0)
    localStorage.setItem('mojian-request-overhead-v1', JSON.stringify({ relay: [-5, 'x'], ok: [100] }))
    expect(requestOverhead('relay')).toBe(0)
    expect(requestOverhead('ok')).toBe(100)
  })
})
