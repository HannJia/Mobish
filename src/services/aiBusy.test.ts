import { afterEach, describe, expect, it, vi } from 'vitest'
import { aiWorkBusy } from './aiBusy'
import { activeAiCount } from './aiActivity'
import { activeAutonomousRunCount, activeMemoryRunCount } from './appLifecycle'

const queue = vi.hoisted(() => ({ pendingCount: 0 }))
vi.mock('./aiTaskQueue', () => ({ chapterBackgroundQueue: queue }))
afterEach(() => { activeAiCount.value = 0; activeAutonomousRunCount.value = 0; activeMemoryRunCount.value = 0; queue.pendingCount = 0 })

describe('AI 是否还在忙', () => {
  it('四类任务任何一类没结束都算忙，全部结束才不忙', () => {
    expect(aiWorkBusy()).toBe(false)
    for (const start of [() => { activeAiCount.value = 1 }, () => { activeAutonomousRunCount.value = 1 },
      () => { activeMemoryRunCount.value = 1 }, () => { queue.pendingCount = 1 }]) {
      start()
      expect(aiWorkBusy()).toBe(true)
      activeAiCount.value = 0; activeAutonomousRunCount.value = 0; activeMemoryRunCount.value = 0; queue.pendingCount = 0
      expect(aiWorkBusy()).toBe(false)
    }
  })
})
