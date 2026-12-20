// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import CreationUpstreamReminder from './CreationUpstreamReminder.vue'
import { useNovelStore } from '@/stores/novel'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import { createEmptyCreationDraft } from '@/types/reconstruction'
import { recordCreationUpstreamCheck } from '@/services/creationUpstreamChecks'

const now = '2026-12-19T12:00:00.000Z'
describe('CreationUpstreamReminder', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('renders the gentle reminder, acknowledges it durably, and keeps downstream content', async () => {
    const novels = useNovelStore()
    const novel = novels.addNovel({ genre: 'urban', subGenre: 'mystery', tags: [], targetWordCountMin: 1, targetWordCountMax: 2,
      writingStyle: novels.defaultWritingStyle(), settings: novels.defaultSettings() })
    const workspace = useReconstructionWorkspaceStore()
    let draft = createEmptyCreationDraft({ id: `creation:${novel.id}`, now })
    draft.contract = { ...draft.contract, title: '旧标题', genre: '悬疑', centralConflict: '旧冲突', endingDirection: '真相' }
    draft.approval = { contract: 'approved' }
    draft.skeletons = [{ id: 's1', title: '骨架', premise: '旧前提', logline: '主线', promise: '承诺', ending: '结局', beats: [], approval: 'approved', updatedAt: now }]
    draft.selectedSkeletonId = 's1'
    draft = recordCreationUpstreamCheck(draft, novel, 'skeleton', now)
    draft.contract = { ...draft.contract, title: '新标题' }
    workspace.setCreationDraft(novel.id, draft)
    const commit = vi.spyOn(workspace, 'commitCreationEdit').mockImplementation(async (_id, _edit) => {
      draft = recordCreationUpstreamCheck(draft, novel, 'skeleton', now)
      workspace.setCreationDraft(novel.id, draft)
      return { baseline: '', changed: true } as never
    })
    const wrapper = mount(CreationUpstreamReminder, { props: { novelId: novel.id, stage: 'skeleton' } })
    expect(wrapper.text()).toContain('作品契约有新的改动')
    expect(wrapper.text()).toContain('下游已有内容已保留，你可以按需微调或重新生成')
    await wrapper.get('button:last-of-type').trigger('click')
    await flushPromises()
    expect(commit).toHaveBeenCalledOnce()
    expect(wrapper.find('.creation-upstream-reminder').exists()).toBe(false)
    expect(workspace.getCreationDraft(novel.id)?.skeletons[0].premise).toBe('旧前提')
    wrapper.unmount()
  })

  it('emits the first changed upstream when asked to view it', async () => {
    const novels = useNovelStore()
    const novel = novels.addNovel({ genre: 'urban', subGenre: 'mystery', tags: [], targetWordCountMin: 1, targetWordCountMax: 2,
      writingStyle: novels.defaultWritingStyle(), settings: novels.defaultSettings() })
    const workspace = useReconstructionWorkspaceStore()
    let draft = createEmptyCreationDraft({ id: `creation:${novel.id}`, now })
    draft.contract = { ...draft.contract, title: '旧标题', genre: '悬疑', centralConflict: '旧冲突', endingDirection: '真相' }
    draft.approval = { contract: 'approved' }
    draft.skeletons = [{ id: 's1', title: '骨架', premise: '前提', logline: '主线', promise: '承诺', ending: '结局', beats: [], approval: 'approved', updatedAt: now }]
    draft.selectedSkeletonId = 's1'
    draft = recordCreationUpstreamCheck(draft, novel, 'skeleton', now)
    draft.contract = { ...draft.contract, title: '新标题' }
    workspace.setCreationDraft(novel.id, draft)
    const wrapper = mount(CreationUpstreamReminder, { props: { novelId: novel.id, stage: 'skeleton' } })
    await wrapper.get('button:first-of-type').trigger('click')
    expect(wrapper.emitted('navigate')?.[0]).toEqual(['contract'])
  })
})
