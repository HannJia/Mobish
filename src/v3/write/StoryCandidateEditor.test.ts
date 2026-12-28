// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { mount } from '@vue/test-utils'
import StoryCandidateEditor from '@/v3/write/StoryCandidateEditor.vue'
import type { CandidateChange, KnowledgeEdge } from '@/types/reconstruction'
import { characterStateFixture, knowledgeCandidate, stateTestTime as now } from '@/test/characterStateFixture'
import { acceptCandidateChange } from '@/services/reconstructionReview'
import { applyCandidateChangeToCanon } from '@/services/reconstructionCanon'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
const candidate: CandidateChange = { id: 'event', type: 'fact', proposedValue: JSON.stringify({ title: '取得钥匙', description: '旧提案' }),
  evidence: [{ id: 'evidence', sourceType: 'chapter', sourceId: 'chapter', quote: '林澈拿到了钥匙。' }], status: 'proposed', createdAt: '', updatedAt: '' }
beforeEach(() => setActivePinia(createPinia()))
describe('author candidate editor', () => {
  it('keeps the opening baseline and draft across same-id refresh and failed-save retry', async () => {
    const wrapper = mount(StoryCandidateEditor, { props: { candidate } })
    await wrapper.get('[aria-label="事件标题"]').setValue('作者确认的钥匙')
    await wrapper.get('[aria-label="候选修改说明"]').setValue('证据只是取得，没有使用')
    await wrapper.setProps({ candidate: { ...candidate, proposedValue: JSON.stringify({ title: '另一次分析' }) }, busy: true })
    expect(wrapper.get<HTMLButtonElement>('[type="submit"]').element.disabled).toBe(true)
    await wrapper.get('form').trigger('submit')
    expect(wrapper.emitted('confirm')).toBeUndefined()
    await wrapper.setProps({ busy: false })
    expect(wrapper.get<HTMLInputElement>('[aria-label="事件标题"]').element.value).toBe('作者确认的钥匙')
    await wrapper.get('form').trigger('submit')
    const result = wrapper.emitted('confirm')![0]
    expect(result[0]).toEqual(candidate)
    expect(JSON.parse(result[1] as string).title).toBe('作者确认的钥匙')
    expect(result[2]).toBe('证据只是取得，没有使用')
    expect(wrapper.find('form').exists()).toBe(true)
    wrapper.unmount()
  })
  it('resets only on a different candidate and blocks invalid or disabled confirmation', async () => {
    const wrapper = mount(StoryCandidateEditor, { props: { candidate } })
    await wrapper.get('[aria-label="事件标题"]').setValue(' ')
    expect(wrapper.get('[role="alert"]').text()).toContain('标题')
    expect(wrapper.get<HTMLButtonElement>('[type="submit"]').element.disabled).toBe(true)
    await wrapper.setProps({ candidate: { ...candidate, id: 'other', type: 'timeline', proposedValue: '{"elapsedDays":2}' }, disabled: true })
    expect(wrapper.find('[aria-label="事件标题"]').exists()).toBe(false)
    expect(wrapper.get<HTMLInputElement>('[aria-label="故事推进天数"]').element.value).toBe('2')
    await wrapper.get('form').trigger('submit')
    expect(wrapper.emitted('confirm')).toBeUndefined()
    wrapper.unmount()
  })
  it('已有人物：描述先放人物卡里写好的内容，提取到的写在旁边', () => {
    const { novel } = characterStateFixture()
    Object.assign(novel.characters[0], { description: '左耳听不见。', identity: '灯楼看守' })
    const wrapper = mount(StoryCandidateEditor, { props: { candidate: { ...candidate, novelId: novel.id, chapterId: novel.chapters[0].id,
      proposedValue: JSON.stringify({ kind: 'character', name: novel.characters[0].name, identity: '守灯人', description: '拒绝了二十块灵石' }) } } })
    expect(wrapper.get<HTMLTextAreaElement>('[aria-label="角色说明"]').element.value).toBe('左耳听不见。')
    expect(wrapper.get<HTMLInputElement>('[aria-label="身份"]').element.value).toBe('守灯人')
    expect(wrapper.get('.edit-kept').text()).toContain('拒绝了二十块灵石')
    wrapper.unmount()
  })
  it('lets the author pick the same matter by chapter and quote, without internal ids', async () => {
    const { novel } = characterStateFixture()
    novel.characters.push({ ...novel.characters[1], id: 'person-2', firstAppearChapter: 1 })
    const record = applyCandidateChangeToCanon(novel, acceptCandidateChange(knowledgeCandidate(novel, 0), now), now).record
    useReconstructionWorkspaceStore().recordCanonMutation(novel.id, record)
    const wrapper = mount(StoryCandidateEditor, { props: { candidate: knowledgeCandidate(novel, 1) } })
    const subject = wrapper.get('select[aria-label="说的是谁（还没确认可留空）"]').findAll('option').map(option => option.text())
    expect(subject).toEqual(['未指定', '林澈', '苏禾（第 1 章出场）', '苏禾（第 2 章出场）'])
    const label = '城主仍然在世 · 第 1 章「林澈以为城主已经死了。」 · 待核对'
    expect(wrapper.get('.same-wording button').text()).toBe('是同一件：' + label)
    await wrapper.get('.same-wording button').trigger('click')
    const target = wrapper.get('.proposition-choice label:nth-of-type(2) select')
    expect((target.element as HTMLSelectElement).value).toBe((record.characterState!.after as KnowledgeEdge).factId)
    expect(target.findAll('option').map(option => option.text())).toContain(label)
    expect(wrapper.text()).not.toMatch(/命题|proposition:|character-state:|person-\d|\[/)
    wrapper.unmount()
  })
  it('shows malformed payload errors instead of a writable raw JSON field', () => {
    const wrapper = mount(StoryCandidateEditor, { props: { candidate: { ...candidate, proposedValue: 'not json' } } })
    expect(wrapper.get('[role="alert"]').text()).toContain('重新分析')
    expect(wrapper.get<HTMLButtonElement>('[type="submit"]').element.disabled).toBe(true)
    expect(wrapper.find('input').exists()).toBe(false)
    wrapper.unmount()
  })
})
