import { describe, expect, it } from 'vitest'
import { defaultWritingStyle } from '@/data/styles'
import { createNovelDraft, defaultSettings } from '@/stores/novel'
import { confirmTestContractCards } from '@/test/contractCardsFixture'
import { createCreationDraftFromNovel } from './reconstructionCreation'
import type { StoryAggregate } from './storyAggregate'
import { contractCardConfirmed, contractCardHistory, contractCardVersionValues } from './storyContract'
import { editWorldSettings } from './storyImpactTransactions'
import { readWorldSettings } from './worldSettings'

const now = '2026-12-29T10:00:00.000Z'
const id = () => 'world'
const original = ' 夜里禁行；旧街禁火; 海船不得靠岸\n 夜里禁行 '

function fixture(): StoryAggregate {
  const novel = createNovelDraft({ genre: 'urban', subGenre: 'mystery', tags: [], targetWordCountMin: 1, targetWordCountMax: 2,
    settings: defaultSettings(), writingStyle: defaultWritingStyle() }, '2026-12-28T10:00:00.000Z', 'book')
  novel.settings.protagonist.name = '林澈'
  novel.settings.worldBuilding.specialRules = original
  novel.settings.powerSystem.systemName = '潮术'
  novel.settings.coreConflict.factionConflicts = '船帮与盐商'
  novel.settings.otherSettings = '以贝为钱'
  return { novel, workspace: { candidates: [], reviewFindings: [], canonMutations: [] } }
}

function withContract() {
  const aggregate = fixture()
  const draft = createCreationDraftFromNovel(aggregate.novel, aggregate.novel.createdAt)
  draft.contract.worldRules = ['夜里禁行', '雨天封港']
  draft.contract.forbiddenTopics = ['真实地名']
  aggregate.workspace.creationDraft = draft
  return { aggregate, draft, novel: aggregate.novel }
}

describe('世界设定', () => {
  it('没有契约时读原文，改规则只写回作品', () => {
    const aggregate = fixture()
    const { form, extraRules } = readWorldSettings(aggregate.novel)
    expect(form.worldRules).toBe(original)
    expect(form.forbiddenTopics).toBeUndefined()
    expect(extraRules).toEqual([])
    expect(editWorldSettings(aggregate, { ...form, worldRules: ' 禁火；禁烟 \n\n 封港 ' }, form, now, id)).toBe(true)
    expect(aggregate.novel.settings.worldBuilding.specialRules).toBe('禁火；禁烟\n封港')
    expect(aggregate.workspace.creationDraft).toBeUndefined()
  })

  it('未确认的契约也优先，另列原文中未收录的规则', () => {
    const { novel, draft } = withContract()
    const { form, extraRules } = readWorldSettings(novel, draft)
    expect(form).toMatchObject({ worldRules: '夜里禁行\n雨天封港', forbiddenTopics: '真实地名',
      systemName: '潮术', factionConflicts: '船帮与盐商', otherSettings: '以贝为钱' })
    expect(extraRules).toEqual(['旧街禁火', '海船不得靠岸'])
    novel.settings.worldBuilding.specialRules = Array.from({ length: 21 }, (_, i) => '规则' + i).join('\n')
    const initial = createCreationDraftFromNovel(novel, now)
    expect(readWorldSettings(novel, initial).extraRules).toEqual(['规则20'])
  })

  it('没有实质修改时不保存，别处改过时整次拒绝', () => {
    const { aggregate, novel, draft } = withContract()
    const { form } = readWorldSettings(novel, draft)
    const before = JSON.stringify(aggregate)
    expect(editWorldSettings(aggregate, { ...form, worldRules: form.worldRules + '\n ' }, form, now, id)).toBe(false)
    expect(JSON.stringify(aggregate)).toBe(before)
    draft.contract.forbiddenTopics.push('真实人名')
    const changed = JSON.stringify(aggregate)
    expect(() => editWorldSettings(aggregate, { ...form, worldType: '港城' }, form, now, id))
      .toThrow('这些设定在别处改过，这次没有保存。请核对后再保存。')
    expect(JSON.stringify(aggregate)).toBe(changed)
  })

  it('只改世界类型时保留原规则、人物资料栏和其余设定', () => {
    const { aggregate, novel, draft } = withContract()
    const { form } = readWorldSettings(novel, draft)
    const settings = structuredClone(novel.settings)
    const contract = structuredClone(draft.contract)
    expect(editWorldSettings(aggregate, { ...form, worldType: '  海上城邦  ' }, form, now, id)).toBe(true)
    settings.worldBuilding.worldType = '海上城邦'
    expect(novel.settings).toEqual(settings)
    expect(draft.contract).toEqual(contract)
    expect(readWorldSettings(novel, draft).extraRules).toEqual(['旧街禁火', '海船不得靠岸'])
  })

  it('只改禁区不覆盖原规则，也不替作者确认契约卡片', () => {
    const { aggregate, novel, draft } = withContract()
    const { form } = readWorldSettings(novel, draft)
    editWorldSettings(aggregate, { ...form, forbiddenTopics: '' }, form, now, id)
    expect(draft.contract.forbiddenTopics).toEqual([])
    expect(novel.settings.worldBuilding.specialRules).toBe(original)
    expect(contractCardConfirmed(draft.contract, 'rules')).toBe(false)
    expect(draft.contract.approval).toBe('draft')
  })

  it('规则改后两处一致，保留改前版本和确认状态', () => {
    const { aggregate, novel, draft } = withContract()
    novel.chapterPlanConfirmed = true
    draft.approval = { contract: 'approved', skeleton: 'approved', 'volume-outline': 'approved' }
    draft.contract = confirmTestContractCards({ ...draft.contract, approval: 'approved' }, novel.createdAt)
    const { form } = readWorldSettings(novel, draft)
    editWorldSettings(aggregate, { ...form, worldRules: ' 雨天封港 \n\n 潮退开门 ', forbiddenTopics: ' 人名 \n\n 地名 ' }, form, now, id)
    expect(novel.settings.worldBuilding.specialRules).toBe('雨天封港\n潮退开门')
    expect(draft.contract).toMatchObject({ worldRules: ['雨天封港', '潮退开门'], forbiddenTopics: ['人名', '地名'], approval: 'approved' })
    expect(contractCardConfirmed(draft.contract, 'rules')).toBe(true)
    expect(contractCardVersionValues(contractCardHistory(draft.contract, 'rules')[0]))
      .toMatchObject({ worldRules: ['夜里禁行', '雨天封港'], forbiddenTopics: ['真实地名'] })
    expect(draft.approval).toEqual({ contract: 'approved', skeleton: 'approved', 'volume-outline': 'approved' })
    expect(novel.chapterPlanConfirmed).toBe(true)
    expect(readWorldSettings(novel, draft).extraRules).toEqual([])
  })
})
