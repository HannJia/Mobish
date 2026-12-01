// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ImportSummaryBar from './ImportSummaryBar.vue'
import { useManuscriptImportStore } from '@/stores/manuscriptImport'
import { useConfigStore } from '@/stores/config'
import type { ImportJob } from '@/services/manuscriptImportTask'

const job = (status: ImportJob['status'], extra: Partial<ImportJob> = {}): ImportJob => ({
  id: 'job-1', novelId: 'book-1', createdAt: '', updatedAt: '', status, concurrency: 2, effectiveConcurrency: 2,
  budgetTokens: 0, usedTokens: 0,
  source: { kind: 'manuscript', fileName: '旧稿.txt', importedAt: '', authoredBySelf: true },
  units: [{ chapterId: 'c1', status: 'pending', baseContentVersion: 'v' }, { chapterId: 'c2', status: 'done', baseContentVersion: 'v' }],
  ...extra,
})

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
  useConfigStore().addModel({ name: '审查', baseUrl: 'http://127.0.0.1:1', apiKey: 'k', modelName: 'm', maxTokens: 2000, temperature: 0, topP: 1 })
})
afterEach(() => vi.restoreAllMocks())

function mountBar(current: ImportJob) {
  const store = useManuscriptImportStore()
  store.load()
  store.jobs = [current]
  return { store, wrapper: mount(ImportSummaryBar, { props: { novelId: 'book-1' }, attachTo: document.body, global: { stubs: { RouterLink: true } } }) }
}

describe('ImportSummaryBar', () => {
  it('未开始时先预估，作者确认上限后才开始，不自动花费', async () => {
    const { store, wrapper } = mountBar(job('ready'))
    const estimate = vi.spyOn(store, 'estimate').mockReturnValue({ chapters: 2, sendChars: 4000, requests: 2, inputTokens: 3000, outputTokens: 1800, minutes: [1, 1], requestOverhead: 0 })
    const start = vi.spyOn(store, 'start').mockResolvedValue()
    expect(wrapper.text()).toContain('导入的 2 章还没有摘要')
    expect(start).not.toHaveBeenCalled()
    await wrapper.findAll('button').find(button => button.text().startsWith('预估并开始'))!.trigger('click')
    await flushPromises()
    expect(estimate).toHaveBeenCalledWith('book-1', 2)
    expect(document.body.textContent).toContain('价格未知')
    const budget = document.querySelector<HTMLInputElement>('input[aria-label="Token 上限"]')!
    expect(budget.value).toBe('10000')
    ;[...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '开始生成摘要')!.click()
    await flushPromises()
    expect(store.jobs[0].budgetTokens).toBe(10000)
    expect(start).toHaveBeenCalledWith('job-1')
    wrapper.unmount()
  })

  it('运行中可暂停；暂停后可继续；用到上限时可调高后继续', async () => {
    const { store, wrapper } = mountBar(job('running', { budgetTokens: 10000, usedTokens: 4000 }))
    const pause = vi.spyOn(store, 'pause').mockImplementation(() => {})
    const resume = vi.spyOn(store, 'resume').mockResolvedValue()
    expect(wrapper.text()).toContain('1 / 2')
    await wrapper.findAll('button').find(button => button.text() === '暂停')!.trigger('click')
    expect(pause).toHaveBeenCalledWith('job-1')
    store.jobs[0].status = 'paused'; store.jobs[0].pauseReason = '软件重开后已暂停，点「继续」接着处理'
    await flushPromises()
    expect(wrapper.text()).toContain('软件重开后已暂停')
    await wrapper.findAll('button').find(button => button.text() === '继续')!.trigger('click')
    expect(resume).toHaveBeenCalledWith('job-1')
    store.jobs[0].status = 'budget'
    await flushPromises()
    await wrapper.get('input[aria-label="Token 上限"]').setValue(20000)
    await wrapper.findAll('button').find(button => button.text() === '调高并继续')!.trigger('click')
    expect(store.jobs[0].budgetTokens).toBe(20000)
    expect(resume).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })
})
