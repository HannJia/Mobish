// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import EventCausalityPanel from './EventCausalityPanel.vue'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import type { Novel } from '@/types/novel'
import type { CandidateChange } from '@/types/reconstruction'

// 草稿恢复要等工作区读取完成，这里只看界面。
vi.mock('@/composables/useEditorRecovery', () => ({ useEditorRecovery: () => ({ begin: () => ({ identity: {} }), queue: vi.fn(),
  restore: vi.fn(), flushSession: vi.fn(), discard: vi.fn(), consume: vi.fn().mockResolvedValue(undefined) }) }))

const novel = (): Novel => ({
  id: 'novel-causality-preview', title: '测试作品', genre: '', subGenre: '', genreLabel: '', subGenreLabel: '', tags: [],
  targetWordCountMin: 1, targetWordCountMax: 2, currentWordCount: 8, writingStyle: {} as Novel['writingStyle'],
  writingMode: 'manual', settings: {} as Novel['settings'], outline: '', synopsis: '', volumes: [],
  chapters: [{ id: 'chapter-1', volumeIndex: -1, chapterIndex: 0, title: '第一章', content: '火灾导致盐价上涨', summary: '', wordCount: 8, status: 'writing', createdAt: '', updatedAt: '' }],
  characters: [], chatHistory: [], knowledgeBaseIds: [],
  eventLog: [
    { id: 'event-fire', chapterIndex: 0, title: '盐仓失火', description: '', characters: [], type: '主线', timestamp: '' },
    { id: 'event-price', chapterIndex: 0, title: '盐价上涨', description: '', characters: [], type: '主线', timestamp: '' },
  ],
  storyArcs: [], chapterPlans: [], storyStateProposals: [], dataPanels: [], dataPanelChanges: [], status: 'writing', createdAt: '', updatedAt: '',
})

const candidate = (book: Novel): CandidateChange => ({
  id: 'candidate-causality-preview', novelId: book.id, chapterId: 'chapter-1', type: 'event_causality',
  proposedValue: JSON.stringify({ fromEventId: 'event-fire', toEventId: 'event-price', relation: 'causes', explanation: '火灾导致盐价上涨' }),
  evidence: [], status: 'proposed', createdAt: '', updatedAt: '',
})

beforeEach(() => setActivePinia(createPinia()))

describe('EventCausalityPanel', () => {
  it('renders readable event titles and relation details without serialized candidate payloads', () => {
    const book = novel()
    const store = useReconstructionWorkspaceStore()
    store.replaceCandidates(book.id, [candidate(book)])

    const wrapper = mount(EventCausalityPanel, {
      props: { novel: book },
      global: { stubs: { EditorRecoveryPicker: true } },
    })

    const text = wrapper.text()
    expect(text).toContain('盐仓失火')
    expect(text).toContain('盐价上涨')
    expect(text).toContain('导致')
    expect(text).toContain('火灾导致盐价上涨')
    expect(text).toContain('待你核对，尚未确认')
    expect(text).not.toContain('event-fire')
    expect(text).not.toContain('event-price')
    expect(text).not.toContain('fromEventId')
    expect(text).not.toContain('proposedValue')
  })

  it('手动新增因果时自动找到原句位置，屏幕上不露编号和位置数字', async () => {
    const book = novel()
    const store = useReconstructionWorkspaceStore()
    vi.spyOn(store, 'captureEventCausalityOpenBaseline').mockReturnValue('opened')
    const save = vi.spyOn(store, 'saveEventCausality').mockResolvedValue(undefined as never)
    const wrapper = mount(EventCausalityPanel, { props: { novel: book }, global: { stubs: { EditorRecoveryPicker: true } } })
    await wrapper.findAll('button').find(button => button.text() === '新增因果决定')!.trigger('click')
    expect(wrapper.text()).toContain('盐仓失火（第 1 章）')
    expect(wrapper.text()).not.toContain('event-fire')
    expect(wrapper.find('input[type="number"]').exists()).toBe(false)
    const [from, to] = wrapper.findAll('select')
    await from.setValue('event-fire'); await to.setValue('event-price')
    const [explanation, quote] = wrapper.findAll('textarea')
    await explanation.setValue('盐少了，价就涨'); await quote.setValue('正文里没有的话')
    await wrapper.get('input[type="checkbox"]').setValue(true)
    await wrapper.get('form').trigger('submit')
    expect(save).not.toHaveBeenCalled()
    expect(wrapper.get('[role="alert"]').text()).toContain('照抄')
    await quote.setValue('盐价上涨')
    await wrapper.get('form').trigger('submit'); await flushPromises()
    expect(save).toHaveBeenCalledWith(book.id, expect.objectContaining({ draft: expect.objectContaining({ quote: '盐价上涨', startOffset: 4 }) }))
  })
})
