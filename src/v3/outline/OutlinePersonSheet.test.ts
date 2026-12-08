// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import type { ChapterPlan, Novel } from '@/types/novel'
import { useNovelStore } from '@/stores/novel'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import OutlinePersonSheet from './OutlinePersonSheet.vue'

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }))
vi.mock('@/v3/feedback', async importOriginal => ({ ...await importOriginal<object>(), useMessage: () => toast }))
const snapshot = vi.hoisted(() => vi.fn())
const projection = vi.hoisted(() => vi.fn())
vi.mock('@/services/reconstructionCharacterState', () => ({ getCharacterStateSnapshot: snapshot }))
vi.mock('@/services/relationshipProjection', () => ({ getRelationshipProjection: projection }))

const people = [{ id: 'p1', name: '沈砚', identity: '盐运司书吏', personality: '', status: '活跃' }, { id: 'p2', name: '顾听澜', identity: '', personality: '', status: '活跃' }]
const plan: ChapterPlan = { id: 'plan-49', horizon: 'near', title: '城门前的潮声', objective: '', summary: '', beats: [], targetChapterStart: 48, targetChapterEnd: 48,
  relatedArcIds: [], relatedEventIds: [], status: 'planned', source: 'user', createdAt: '', updatedAt: 'u49',
  outline: { plot: '剧情。', keyEvents: [], endingState: '', viewpointCharacterId: 'p1', castCharacterIds: ['p1'], mustHappen: [], withheldReveals: [] } }
const book = () => ({ id: 'book', settings: {}, chapters: [], characters: people.map(item => ({ ...item })), chapterPlans: [plan] }) as unknown as Novel

describe('结构页右栏的人物卡', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    Object.values(toast).forEach(fn => fn.mockReset())
    snapshot.mockReturnValue({ knowledge: [
      { id: 'k1', characterId: 'p2', state: 'does_not_know', fact: '旧账缺了一页', knownSinceChapter: 40 },
      { id: 'k2', characterId: 'p2', state: 'knows', fact: '沈砚回了城', knownSinceChapter: 46 },
      { id: 'k3', characterId: 'p1', state: 'knows', fact: '别人的事', knownSinceChapter: 1 },
    ] })
    projection.mockReturnValue({ edges: [{ source: people[0], target: people[1], relation: '旧识' }] })
  })

  const mountSheet = (novel: Novel, personId = 'p2') => mount(OutlinePersonSheet, {
    props: { novel, person: novel.characters.find(item => item.id === personId)!, chapterNumber: 49 },
    global: { stubs: { RouterLink: RouterLinkStub, CharacterAvatar: true } },
  })

  it('按截至本章开始前显示关系和知情，知道的排在还不知道的前面', () => {
    const wrapper = mountSheet(book())
    expect(snapshot).toHaveBeenCalledWith(expect.anything(), expect.anything(), 48)
    expect(projection).toHaveBeenCalledWith(expect.anything(), expect.anything(), 48, 'before')
    expect(wrapper.get('.ps-rel').text()).toBe('沈砚旧识')
    expect(wrapper.findAll('.ps-know li').map(item => item.text())).toEqual(['知道沈砚回了城第 47 章起', '还不知道旧账缺了一页第 41 章起'])
    expect(wrapper.text()).toContain('截至第 49 章开始前')
  })

  it('可以把不出场的人物加进本章，视角人物不能移出', async () => {
    const save = vi.spyOn(useReconstructionWorkspaceStore(), 'saveChapterOutline').mockResolvedValue({} as ChapterPlan)
    const novel = book()
    const wrapper = mountSheet(novel)
    await wrapper.findAll('button').find(item => item.text() === '加进本章出场')!.trigger('click')
    await flushPromises()
    expect(save).toHaveBeenCalledWith('book', expect.objectContaining({ planId: 'plan-49', chapterNumber: 49, expectedUpdatedAt: 'u49',
      outline: expect.objectContaining({ castCharacterIds: ['p1', 'p2'] }) }))
    expect(mountSheet(novel, 'p1').findAll('button').find(item => item.text() === '本章不出场')!.attributes('disabled')).toBeDefined()
  })

  it('就地改资料并保存到典籍', async () => {
    const update = vi.spyOn(useNovelStore(), 'updateCharacter').mockResolvedValue(undefined)
    const wrapper = mountSheet(book())
    await wrapper.findAll('button').find(item => item.text() === '改资料')!.trigger('click')
    await wrapper.get('input[placeholder^="一句话"]').setValue('潮州来的女账房')
    await wrapper.findAll('button').find(item => item.text() === '保存到典籍')!.trigger('click')
    await flushPromises()
    expect(update).toHaveBeenCalledWith('book', 'p2', { identity: '潮州来的女账房', personality: '', status: '活跃' })
    expect(wrapper.find('input').exists()).toBe(false)
  })
})
