// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { createEmptyCreationDraft } from '@/types/reconstruction'
import { useConfigStore } from '@/stores/config'
import { callAI } from '@/services/ai'
import ContractExplorationPanel from './ContractExplorationPanel.vue'
import type { ContractExploration } from '@/types/reconstruction'
import { contractExplorationPersisters } from './contractExplorationRuns'

vi.mock('@/services/ai', () => ({ callAI: vi.fn() }))
const now = '2026-11-10T00:00:00.000Z'
beforeEach(() => { setActivePinia(createPinia()); vi.clearAllMocks() })
function fixture(flush = vi.fn(async () => {}), runKey: string = crypto.randomUUID()) {
  vi.spyOn(useConfigStore(), 'getModelForTask').mockReturnValue({ id: 'test', apiKey: 'private-test-key', modelName: 'test' } as never)
  return mount(ContractExplorationPanel, { props: { contract: createEmptyCreationDraft({ id: 'test', now }).contract, flush, runKey } })
}
function latest(wrapper: ReturnType<typeof fixture>) {
  return wrapper.emitted('change')!.slice(-1)[0][0] as ContractExploration
}
describe('contract exploration persistence boundary', () => {
  it('flushes the author message before exactly one explicit request and requires adoption', async () => {
    const flush = vi.fn(async () => {}).mockImplementationOnce(async () => { expect(callAI).not.toHaveBeenCalled() })
    const wrapper = fixture(flush)
    const content = JSON.stringify({ reply: '建议使用限知视角。', suggestions: [
      { cardId: 'voice', values: { pointOfView: '第三人称限知', explanation: '把悬疑留给读者。' } },
    ] })
    vi.mocked(callAI).mockResolvedValue({ finishReason: 'stop', content })
    await wrapper.get('textarea').setValue('从谁的视角讲？')
    expect(callAI).not.toHaveBeenCalled()
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(callAI).toHaveBeenCalledTimes(1)
    expect(vi.mocked(callAI).mock.calls[0][0].noAutomaticRetry).toBe(true)
    expect(latest(wrapper).messages[1].status).toBe('completed')
    expect(wrapper.get('.message.assistant > p').text()).toBe('建议使用限知视角。')
    expect(wrapper.get('.option-explain').text()).toBe('把悬疑留给读者。')
    expect(wrapper.text()).not.toContain(content)
    expect(wrapper.emitted('adopt')).toBeUndefined()
    await wrapper.get('.adopt-btn').trigger('click')
    expect(wrapper.emitted('adopt')).toHaveLength(1)
    expect(wrapper.emitted('adopt')![0][0]).toMatchObject({ explanation: '把悬疑留给读者。', values: { pointOfView: '第三人称限知' } })
    wrapper.unmount()
  })
  it('prevents a paid request when the recovery flush fails and keeps input in the saved conversation', async () => {
    const wrapper = fixture(vi.fn(async () => { throw new Error('磁盘失败') }))
    await wrapper.get('textarea').setValue('让主角追查旧信')
    await wrapper.get('form').trigger('submit'); await flushPromises()
    expect(callAI).not.toHaveBeenCalled()
    expect(latest(wrapper).messages[0].content).toBe('让主角追查旧信')
    expect(latest(wrapper).messages[1].status).toBe('failed')
    expect(wrapper.text()).toContain('尚未保存')
    wrapper.unmount()
  })
  it('keeps truncated output without adoptable suggestions', async () => {
    const wrapper = fixture()
    vi.mocked(callAI).mockImplementation(async options => {
      options.onChunk?.('{"reply":"未完')
      return { content: '{"reply":"未完', finishReason: 'length' }
    })
    await wrapper.get('textarea').setValue('帮我追问')
    await wrapper.get('form').trigger('submit'); await flushPromises()
    expect(latest(wrapper).messages[1]).toMatchObject({ status: 'partial', content: '{"reply":"未完' })
    expect(wrapper.find('.suggestion-groups').exists()).toBe(false)
    wrapper.unmount()
  })
  it('stops a running request and retains the partial stream', async () => {
    const wrapper = fixture()
    vi.mocked(callAI).mockImplementation(options => new Promise((_resolve, reject) => {
      options.onChunk?.('部分回复')
      options.signal!.addEventListener('abort', () => reject(new DOMException('停止', 'AbortError')))
    }))
    await wrapper.get('textarea').setValue('再问一个问题')
    await wrapper.get('form').trigger('submit'); await flushPromises()
    await wrapper.get('button').trigger('click'); await flushPromises()
    expect(latest(wrapper).messages[1]).toMatchObject({ status: 'interrupted', content: '部分回复' })
    expect(wrapper.emitted('busy')?.slice(-1)[0]).toEqual([false])
    wrapper.unmount()
  })
  it('keeps replying after the page closes, saves through the registered page and shows the reply when reopened', async () => {
    const key = 'book-left-page'
    const saved: ContractExploration[] = []
    contractExplorationPersisters.set(key, value => saved.push(value))
    let finish!: () => void, signal: AbortSignal | undefined
    const content = JSON.stringify({ reply: '离开后写完的建议。', suggestions: [] })
    vi.mocked(callAI).mockImplementation(options => {
      signal = options.signal
      options.onChunk?.('{"reply":"离开')
      return new Promise(resolve => { finish = () => resolve({ content, finishReason: 'stop' }) })
    })
    const wrapper = fixture(undefined, key)
    await wrapper.get('textarea').setValue('结局怎么收？')
    await wrapper.get('form').trigger('submit'); await flushPromises()
    wrapper.unmount()
    expect(signal?.aborted).toBe(false)

    const reopened = fixture(undefined, key)
    await flushPromises()
    expect(reopened.emitted('busy')?.slice(-1)[0]).toEqual([true])
    expect(reopened.get('.message.assistant > p').text()).toBe('正在整理建议…')
    finish(); await flushPromises()
    expect(saved.slice(-1)[0].messages[1]).toMatchObject({ status: 'completed', reply: '离开后写完的建议。' })
    expect(reopened.get('.message.assistant > p').text()).toBe('离开后写完的建议。')
    expect(reopened.emitted('busy')?.slice(-1)[0]).toEqual([false])
    reopened.unmount()
    contractExplorationPersisters.delete(key)
  })
})
