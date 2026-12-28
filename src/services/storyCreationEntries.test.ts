// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { shallowMount } from '@vue/test-utils'
import CreationModePicker from '@/v3/create/CreationModePicker.vue'
import CreationEntrySource from '@/components/CreationEntrySource.vue'
import { createNovelDraft, defaultSettings } from '@/stores/novel'
import { defaultWritingStyle } from '@/data/styles'
import { scanOutline } from './outlineLabels'
import { buildPlotSkeletonFromOutline, createCreationDraftFromNovel } from './reconstructionCreation'
import { skeletonCompletionIssues } from './creationDraft'
import { previewQuickOutline } from './quickOutline'
import { prepareQuickStory } from './quickStoryCreation'
import { prepareStoryCreation } from './storyCreation'

describe('three creation entry contract', () => {
  const now = '2026-12-25T10:00:00.000Z'
  const text = `书名：夜渡
题材：悬疑
主角：陈江，轮渡站的修表师
小说简介：一张盖着明天日期的旧船票，让陈江重新调查十年前的停航事故。
核心冲突：陈江需要最后一名乘客作证，但那名乘客在事故当天就被登记为遇难。
第一卷 河岸
第一章 渡口：陈江发现票背面的铅笔字出自父亲。
第二章 归人：失踪的乘客带着一只停走的手表回到镇上。
第二卷 旧案
第一章 回声：陈江在旧档案里比对两份乘客名单。
结局：陈江公开原始名单，渡船没有复航。`
  function outlineForm(source = text) {
    return { workingTitle: '夜渡', genre: '', subGenre: '', tags: [], targetWordCountMin: 0, targetWordCountMax: 0,
      writingStyle: defaultWritingStyle(), settings: defaultSettings(), creationInput: { method: 'outline' as const, savedAt: now,
        outline: { source: 'paste' as const, text: source, originalText: text, capturedAt: now, savedAt: now } } }
  }

  it('从两卷三章的大纲预填契约并导入骨架，逐张确认留给作者', () => {
    const { fields, volumes, chapters } = scanOutline(text)
    expect(fields).toEqual({
      title: '夜渡', genre: '悬疑', protagonistPremise: '陈江，轮渡站的修表师',
      premise: '一张盖着明天日期的旧船票，让陈江重新调查十年前的停航事故。',
      centralConflict: '陈江需要最后一名乘客作证，但那名乘客在事故当天就被登记为遇难。',
      endingDirection: '陈江公开原始名单，渡船没有复航。',
    })
    expect(volumes.map(item => item.title)).toEqual(['河岸', '旧案'])
    expect(chapters.map(item => item.volume)).toEqual([0, 0, 1])
    const { novel, workspace } = prepareStoryCreation(outlineForm(), [], 'outline', now)
    expect(workspace.creationDraft!.contract).toMatchObject({
      genre: fields.genre, protagonistPremise: fields.protagonistPremise, protagonistGoal: '',
      centralConflict: fields.centralConflict, endingDirection: fields.endingDirection, approval: 'draft', cardConfirmations: [],
    })
    const skeleton = buildPlotSkeletonFromOutline(novel, text, now)
    expect(skeleton).toMatchObject({ title: '夜渡', premise: fields.premise, logline: fields.centralConflict,
      ending: fields.endingDirection, beats: [
        { title: '渡口', description: '陈江发现票背面的铅笔字出自父亲。', kind: 'opening' },
        { title: '归人', description: '失踪的乘客带着一只停走的手表回到镇上。', kind: 'custom' },
        { title: '回声', description: '陈江在旧档案里比对两份乘客名单。', kind: 'custom' },
      ] })
    expect(skeletonCompletionIssues(skeleton)).toEqual([])
    // 作者确认过的契约优先；标成「暂不确定」或还没确认的不带。
    const contract = { ...workspace.creationDraft!.contract, readerPromise: '看清名单为何对不上', endingDirection: '名单公开', approval: 'approved' as const }
    const noEnding = text.replace(/\n结局：.*/, '')
    expect(buildPlotSkeletonFromOutline(novel, text, now, contract)).toMatchObject({ promise: contract.readerPromise, ending: fields.endingDirection })
    expect(buildPlotSkeletonFromOutline(novel, noEnding, now, contract).ending).toBe('名单公开')
    expect(buildPlotSkeletonFromOutline(novel, noEnding, now, { ...contract, readerPromise: '暂不确定', endingDirection: '暂不确定' }))
      .toMatchObject({ promise: skeleton.promise, ending: '待你确认' })
    expect(buildPlotSkeletonFromOutline(novel, text, now, { ...contract, approval: 'draft' }).promise).toBe(skeleton.promise)
  })

  it('没填作品名称时用大纲里的书名，填了就用作者的', () => {
    const form = outlineForm()
    expect(prepareStoryCreation(form, [], 'outline', now).novel.title).toBe('夜渡')
    form.workingTitle = ' '
    const { novel, workspace } = prepareStoryCreation(form, [], 'outline', now)
    expect([novel.title, workspace.creationDraft!.contract.title]).toEqual(['夜渡', '夜渡'])
    form.workingTitle = '渡口'
    expect(prepareStoryCreation(form, [], 'outline', now).novel.title).toBe('渡口')
  })

  it('保留表单里的设定，不把主线冲突当成主角目标', () => {
    const form = outlineForm(text + '\n世界规则：船只夜航\n读者承诺：解开谜团')
    form.genre = 'urban'
    form.settings.protagonist.name = '陈河'
    form.settings.coreConflict.mainConflict = '找回失物'
    form.settings.worldBuilding.specialRules = '白天开船'
    const { workspace } = prepareStoryCreation(form, [], 'outline', now)
    expect(workspace.creationDraft!.contract).toMatchObject({ genre: '都市', protagonistPremise: '陈河',
      centralConflict: '找回失物', protagonistGoal: '', worldRules: ['白天开船'], readerPromise: '解开谜团' })
  })

  it('快速创书沿用预览修改、原始卡片历史和跨卷章号', () => {
    const preview = previewQuickOutline(text)
    preview.fields.protagonistPremise = '陈河'
    const { workspace } = prepareQuickStory(outlineForm(), preview, now, 'quick')
    const { contract } = workspace.creationDraft!
    expect(contract).toMatchObject({ approval: 'approved', protagonistPremise: '陈河', protagonistGoal: '' })
    expect(contract.cardConfirmations).toHaveLength(9)
    expect(contract.cardHistory).toContainEqual({ cardId: 'protagonist', savedAt: now,
      signature: JSON.stringify(['', preview.fields.centralConflict, '']) })
    expect(preview.chapters.map(item => item.index)).toEqual([0, 1, 2])
  })

  it.each([
    ['inspiration', 'idea', { method: 'inspiration', idea: '雾中的渡口', includeDiscussion: false }],
    ['blank', 'blank', { method: 'blank' }],
  ] as const)('persists %s source into the first atomic aggregate without granting approval', (method, entry, input) => {
    setActivePinia(createPinia())
    const novel = createNovelDraft({ genre: 'urban', subGenre: 'mystery', tags: [], targetWordCountMin: 10, targetWordCountMax: 20,
      writingMode: 'manual', writingStyle: { narrativePov: '', toneStyle: '', descriptionDensity: '', dialogueStyle: '', combatStyle: '', pacingControl: '', emotionExpression: '' },
      settings: { protagonist: { name: '', gender: '', age: '', background: '', personality: [], initialPower: '', cheatDescription: '', romanceTendency: '' },
        supportingCharacters: [], worldBuilding: { worldType: '', worldScale: '', socialStructure: '', techLevel: '', specialRules: '' },
        powerSystem: { systemName: '', levelHierarchy: '', combatStyleDesc: '', auxiliarySystems: '' }, coreConflict: { mainConflict: '', mainVillain: '', factionConflicts: '', coreSuspense: '' },
        romance: { romanceType: '', developmentPace: '', toneChanges: '', emotionalConflict: '' }, payoff: { faceSlapFrequency: '', levelUpPace: '', patterns: [] }, structure: { foreshadowingDensity: '' }, otherSettings: '' } } as never, '2026-11-02T00:00:00.000Z', method)
    const prepared = prepareStoryCreation({ ...novel, genre: 'urban', subGenre: 'mystery', tags: [], targetWordCountMin: 10, targetWordCountMax: 20,
      writingMode: 'manual', writingStyle: novel.writingStyle, settings: novel.settings, creationInput: { ...input, savedAt: '2026-11-02T00:00:00.000Z' } }, [], method as 'inspiration' | 'blank')
    expect(prepared.workspace.creationDraft).toMatchObject({ entry, initialInput: { method } })
    const draft = prepared.workspace.creationDraft!
    expect(draft.contract).toEqual(createCreationDraftFromNovel(prepared.novel, draft.updatedAt).contract)
    expect(prepared.workspace.creationDraft?.approval.contract).not.toBe('approved')
    expect(prepared.workspace.creationDraft?.selectedSkeletonId).toBeUndefined()
    const view = shallowMount(CreationEntrySource, { props: { input: prepared.workspace.creationDraft!.initialInput! } })
    expect(view.text()).toContain(method === 'blank' ? '空白' : '雾中的渡口')
    view.unmount()
  })

  it('exposes file and paste import as one selectable entry and keeps source preview separate from approval', async () => {
    const wrapper = shallowMount(CreationModePicker, { props: { setupMethod: null } })
    expect(wrapper.text()).toContain('已有大纲文件 / 粘贴')
    await wrapper.get('input[name="creation-setup-method"][value="outline"]').setValue(true)
    const emitted = wrapper.emitted('update:setupMethod') || []
    expect(emitted[emitted.length - 1]).toEqual(['outline'])
    wrapper.unmount()
  })
})
