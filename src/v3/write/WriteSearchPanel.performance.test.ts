// @vitest-environment happy-dom
// 全书查找的基准和次数检查（1.3.1）：B 组规模（1,650 章、570 万字），记下查找、改当前章、勾选、换章各花多久、
// 实际查了几章正文（writeFind 的 findCacheStats）。次数不受机器快慢影响，直接拦截：
// 改当前章只查这一章，勾选不查，换章（面板重新挂载）最多重查刚离开的那一章。毫秒数只记录。
// 优化前（2026-12-15，提交 0cc1a67）每一步都查其余 1,649 章，数字见 docs/performance-baseline.md。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import type { Chapter } from '@/types/novel'
import WriteSearchPanel from './WriteSearchPanel.vue'
import { findCacheStats, useFindState } from './writeFind'

// 两个用例共用全局的查找状态：上一个面板不卸载，会跟着下一个用例一起重算，数字就偏大。
enableAutoUnmount(afterEach)

vi.mock('@/v3/feedback', async original => ({ ...await original<object>(), useMessage: () => ({ success: vi.fn(), warning: vi.fn(), info: vi.fn(), error: vi.fn() }) }))

const CHAPTERS = 1_650
const TOTAL = 5_700_000
// 与 scripts/benchmark-project-kernel.cjs 的合成正文相同：「远山」每 20 字出现一次，「章节」只在每章开头出现一次。
const SEED = '星河照过旧城，远山与潮声在纸上缓慢交汇。'

function book() {
  const length = Math.floor(TOTAL / CHAPTERS)
  const chapters = Array.from({ length: CHAPTERS }, (_, index) => ({ id: `c${index}`, chapterIndex: index, title: `第${index + 1}章`, status: 'writing',
    content: (`章节${index + 1}` + SEED.repeat(Math.ceil(length / SEED.length))).slice(0, length) }) as Chapter)
  return { chapters, current: chapters[CHAPTERS >> 1] }
}

async function measure(step: () => Promise<unknown>) {
  const before = findCacheStats().scans
  const start = performance.now()
  await step()
  return { ms: Math.round(performance.now() - start), scanned: findCacheStats().scans - before }
}

describe('全书查找基准（B 组：1,650 章、570 万字）', () => {
  it('低频词：每章一处，结果全部展开（和写作台默认一样）', async () => {
    useFindState('bench-low')
    const { chapters, current } = book()
    const props = { chapters, volumeChapterIds: [], currentChapterId: current.id, currentContent: current.content }
    const wrapper = mount(WriteSearchPanel, { props })
    const search = await measure(() => wrapper.find('input').setValue('章节'))
    expect(wrapper.find('.find-sum').text()).toContain(`分布在 ${CHAPTERS} 章`)
    const edited = current.content + '远'
    const edit = await measure(() => wrapper.setProps({ currentContent: edited }))
    await wrapper.findAll('.find-toggle')[0].trigger('click')
    const pick = await measure(() => wrapper.findAll('.find-pick.hit input')[0].trigger('change'))
    // 换章：写作台换章时面板重新挂载，当前章换成另一章
    wrapper.unmount()
    const next = chapters[0]
    const switched = await measure(async () => { mount(WriteSearchPanel, { props: { ...props, currentChapterId: next.id, currentContent: next.content } }) })
    console.info('SEARCH_BENCHMARK', JSON.stringify({ query: '章节', hits: CHAPTERS, search, edit, pick, switched }))
    expect(search.scanned).toBe(CHAPTERS)
    expect(edit.scanned).toBe(1)
    expect(pick.scanned).toBe(0)
    expect(switched.scanned).toBeLessThanOrEqual(1)
  }, 180_000)

  it('高频词：每章约 170 处，章节全部收起只看查找本身', async () => {
    const state = useFindState('bench-high')
    const { chapters, current } = book()
    for (const chapter of chapters) state.closed.add(chapter.id)
    const wrapper = mount(WriteSearchPanel, { props: { chapters, volumeChapterIds: [], currentChapterId: current.id, currentContent: current.content } })
    const search = await measure(() => wrapper.find('input').setValue('远山'))
    const hits = Number(wrapper.find('.find-sum b').text().replace(/,/g, ''))
    expect(hits).toBeGreaterThan(250_000)
    const edited = current.content + '远山'
    const edit = await measure(() => wrapper.setProps({ currentContent: edited }))
    await wrapper.findAll('.find-toggle')[0].trigger('click')
    const pick = await measure(async () => { state.skipHits.add(`${chapters[0].id}:0`); await wrapper.vm.$nextTick() })
    console.info('SEARCH_BENCHMARK', JSON.stringify({ query: '远山', hits, search, edit, pick }))
    expect(search.scanned).toBe(CHAPTERS)
    expect(edit.scanned).toBe(1)
    expect(pick.scanned).toBe(0)
  }, 180_000)
})
