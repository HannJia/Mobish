// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { mount } from '@vue/test-utils'
import { createEmptyCreationDraft, type StoryContract } from '@/types/reconstruction'
import StoryContractEditor from './StoryContractEditor.vue'
import ContractExplorationPanel from './ContractExplorationPanel.vue'
import { confirmTestContractCards } from '@/test/contractCardsFixture'

beforeEach(() => setActivePinia(createPinia()))
describe('contract card author confirmation', () => {
  it('saves a numeric story day without breaking the contract editor and keeps a cleared day pending', async () => {
    const { contract } = createEmptyCreationDraft({ id: 'origin-test', now: '2026-11-30T00:00:00.000Z' })
    const wrapper = mount(StoryContractEditor, { props: { runKey: 'book', contract } })
    const openOrigin = () => wrapper.get('[aria-controls="contract-origin-drawer"]').trigger('click')
    const saveOrigin = () => wrapper.get('#contract-origin-drawer .drawer-action').trigger('click')
    await openOrigin()
    await wrapper.get('[aria-label="故事起点名称"]').setValue('旧信送达当天')
    await wrapper.get('[aria-label="故事起始日"]').setValue('7.25')
    expect(wrapper.get('.project-subtitle').text()).toContain('第 7.25 天')
    await saveOrigin()
    await openOrigin()
    await wrapper.get('[aria-label="故事起始日"]').setValue('')
    await saveOrigin()
    expect(wrapper.emitted('update-origin')).toEqual([
      [{ day: 7.25, label: '旧信送达当天' }],
      [{ day: undefined, label: '旧信送达当天' }],
    ])
    wrapper.unmount()
  })

  it('uses compact cards, expands editing and revokes only the changed card until explicitly confirmed', async () => {
    const contract = createEmptyCreationDraft({ id: 'test', now: '2026-11-10T00:00:00.000Z' }).contract
    Object.assign(contract, { approval: 'approved', title: '渡口', genre: '悬疑', centralConflict: '查信', endingDirection: '离开' })
    Object.assign(contract, confirmTestContractCards(contract, contract.updatedAt))
    const wrapper = mount(StoryContractEditor, { props: { runKey: 'book', contract, cancelable: true } })
    await wrapper.get('footer .cancel').trigger('click')
    expect(wrapper.emitted('cancel')).toHaveLength(1)
    expect(wrapper.emitted('confirm')).toBeUndefined()
    expect(wrapper.findAll('.card-summary')).toHaveLength(9)
    expect(wrapper.text()).toContain('已确认 9 / 9')
    await wrapper.get('[aria-label="编辑视角与文风"]').trigger('click')
    await wrapper.get('[aria-label="叙事视角"]').setValue('第一人称')
    expect(wrapper.text()).toContain('已确认 8 / 9')
    const changed = wrapper.emitted('change')!.slice(-1)[0][0] as StoryContract
    expect(changed.cardConfirmations).toHaveLength(8)
    expect(changed.cardConfirmations!.some(item => item.cardId === 'theme')).toBe(true)
    await wrapper.get('[aria-label="确认视角与文风"]').trigger('click')
    expect(wrapper.text()).toContain('已确认 9 / 9')
    expect(wrapper.findAll('.card-summary')).toHaveLength(9)
    await wrapper.get('.story-contract > form').trigger('submit')
    expect(wrapper.emitted('confirm')).toHaveLength(1)
    wrapper.unmount()
  })

  it('formats word count in wan when collapsed and prompts before filling undecided on blank romance/ending', async () => {
    const contract = createEmptyCreationDraft({ id: 'test-2', now: '2026-11-10T00:00:00.000Z' }).contract
    Object.assign(contract, { targetWordCountMin: 803201, targetWordCountMax: 1200000, romanceDirection: '', endingDirection: '' })
    const wrapper = mount(StoryContractEditor, { props: { runKey: 'book', contract } })
    expect(wrapper.get('[aria-label="编辑篇幅与节奏"]').text()).toContain('80.32万字至120万字')
    const same = mount(StoryContractEditor, { props: { runKey: 'same', contract: { ...contract, format: 'complete', targetWordCountMin: 40000, targetWordCountMax: 40000 } } })
    expect(same.get('[aria-label="编辑篇幅与节奏"]').text()).toMatch(/完结作品 · 4万字$/)
    same.unmount()
    await wrapper.get('[aria-label="编辑篇幅与节奏"]').trigger('click')
    expect((wrapper.get('input[aria-label="最少字数"]').element as HTMLInputElement).value).toBe('803201')
    await wrapper.get('[aria-label="确认结局方向"]').trigger('click')
    expect(wrapper.find('.blank-confirm').text()).toContain('是否暂不确定')
    await wrapper.get('.blank-confirm .blank-accept').trigger('click')
    const latest = wrapper.emitted('change')!.slice(-1)[0][0] as StoryContract
    expect(latest.endingDirection).toBe('暂不确定')
    expect(wrapper.text()).toContain('已确认 1 / 9')
    wrapper.unmount()
  })

  it('别处有变化时说明原因，核对按钮交出当前内容；核对前不能保存', async () => {
    const { contract } = createEmptyCreationDraft({ id: 'conflict-test', now: '2026-12-26T00:00:00.000Z' })
    const wrapper = mount(StoryContractEditor, { props: { runKey: 'book', contract: { ...contract, coreTheme: '还没保存的主题' }, conflicts: ['人物', '作品契约'] } })
    expect(wrapper.get('.contract-workspace').attributes('data-mobile')).toBe('contract')
    const notice = wrapper.get('.contract-conflict')
    expect(notice.text()).toContain('人物、作品契约有变化')
    expect(notice.text()).toContain('历史版本')
    expect(wrapper.get('.save-btn').attributes('disabled')).toBeDefined()
    expect(wrapper.get('.save-btn').attributes('title')).toContain('核对')
    await notice.get('button').trigger('click')
    expect((wrapper.emitted('resolve')![0][0] as StoryContract).coreTheme).toBe('还没保存的主题')
    await wrapper.setProps({ conflicts: undefined })
    expect(wrapper.find('.contract-conflict').exists()).toBe(false)
    expect(wrapper.get('.save-btn').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('探索对话回复期间写明卡片为什么点不动', async () => {
    const { contract } = createEmptyCreationDraft({ id: 'exploring-test', now: '2026-12-26T00:00:00.000Z' })
    const wrapper = mount(StoryContractEditor, { props: { runKey: 'book', contract } })
    expect(wrapper.get('.contract-footer').text()).not.toContain('AI 正在回复')
    wrapper.getComponent(ContractExplorationPanel).vm.$emit('busy', true)
    await wrapper.vm.$nextTick()
    expect(wrapper.get('.contract-footer').text()).toContain('AI 正在回复探索对话，卡片和保存先锁住')
    expect(wrapper.get('.save-btn').attributes('title')).toContain('回复完再保存')
    wrapper.unmount()
  })
})
