import { describe, expect, it } from 'vitest'
import type { Chapter, Novel } from '@/types/novel'
import type { CandidateChange, CanonMutationRecord } from '@/types/reconstruction'
import { buildAnalysisSourceVersionId } from './reconstructionCandidates'
import { captureChapterAnalysisBaseline, chapterAnalysisCandidateIdentity, commitChapterAnalysis, type AnalysisDataProposal } from './chapterAnalysisTransactions'
import { bindAuthorDataPanelProposalSource, bindDataPanelProposalSource, carryDataPanelReferences } from './dataPanelProposalSource'
import { captureDataPanelBaseline, decideDataPanelProposals, editDataPanel } from './dataPanelTransactions'
import { dataPanelReferenceState, projectDataPanelReferences } from './dataPanelReference'
import type { StoryAggregate } from './storyAggregate'

const now = '2026-11-09T00:00:00.000Z'

function makeNovel(content = '林澈拿到了钥匙。'): Novel {
  const chapter: Chapter = {
    id: 'chapter-1', volumeIndex: -1, chapterIndex: 0, title: '雾中渡口', content,
    summary: '', wordCount: content.length, status: 'completed', createdAt: now, updatedAt: now,
  }
  return {
    id: 'novel-1', title: '接口验收', genre: 'mystery', subGenre: '', genreLabel: '', subGenreLabel: '', tags: [],
    targetWordCountMin: 1, targetWordCountMax: 2, currentWordCount: content.length,
    writingStyle: {} as Novel['writingStyle'], settings: { protagonist: { name: '林澈' } } as Novel['settings'],
    outline: '', synopsis: '', volumes: [], chapters: [chapter], characters: [], chatHistory: [], knowledgeBaseIds: [],
    eventLog: [], storyArcs: [], dataPanels: [], dataPanelChanges: [], status: 'writing', createdAt: now, updatedAt: now,
  } as Novel
}

function makeCandidate(novel: Novel, overrides: Partial<CandidateChange> = {}): CandidateChange {
  const chapter = novel.chapters[0]
  const sourceVersionId = buildAnalysisSourceVersionId(chapter.content)
  return {
    id: 'candidate-original', novelId: novel.id, chapterId: chapter.id, type: 'fact', sourceVersionId,
    proposedValue: JSON.stringify({ title: '取得钥匙', description: '主角获得关键物件', characters: ['林澈'], eventType: '主线' }),
    evidence: [{ id: 'evidence-original', sourceType: 'chapter', sourceId: chapter.id, sourceVersionId,
      quote: '林澈拿到了钥匙。' }], status: 'accepted', source: 'ai', confidence: 'confirmed', createdAt: now, updatedAt: now,
    ...overrides,
  }
}

function aggregate(novel: Novel, candidates: CandidateChange[] = [], canonMutations: CanonMutationRecord[] = []): StoryAggregate {
  return { novel, workspace: { candidates, reviewFindings: [], chapterReviews: [], aiRuns: [], canonMutations } }
}

function submission(aggregate: StoryAggregate, candidates: CandidateChange[]) {
  const chapter = aggregate.novel.chapters[0]
  return {
    chapterId: chapter.id,
    sourceVersionId: buildAnalysisSourceVersionId(chapter.content),
    baseline: captureChapterAnalysisBaseline(aggregate.novel, chapter, aggregate.workspace.canonMutations),
    candidates,
    dataProposals: [],
  }
}

describe('chapter analysis candidate history', () => {
  it('旧关系候选的双方编号抄错仍按同一对人物去重', () => {
    const novel = makeNovel()
    novel.characters = ['林澈', '白河'].map((name, index) => ({ id: String(index), name, aliases: ['小' + name] } as Novel['characters'][number]))
    const relation = (characterId: string, targetCharacterId: string) => JSON.stringify({
      characterId, characterName: '林澈', targetCharacterId, targetCharacterName: '白河', relation: '信任',
    })
    const original = makeCandidate(novel, { type: 'relationship', targetId: 'x', proposedValue: relation('x', 'y') })
    const retry = makeCandidate(novel, { type: 'relationship', targetId: '0', proposedValue: relation('0', '1'), status: 'proposed', id: 'retry' })
    const current = aggregate(novel, [original])
    expect(commitChapterAnalysis(current, submission(current, [retry]), now, () => 'unused').candidates).toBe(0)
    expect(current.workspace.candidates[1].status).toBe('rejected')
  })

  it('uses a stable identity when a retry changes candidate and evidence IDs', () => {
    const novel = makeNovel()
    const original = makeCandidate(novel)
    const retry = makeCandidate(novel, {
      id: 'candidate-retry',
      status: 'proposed',
      proposedValue: JSON.stringify({ eventType: '主线', characters: ['林澈'], description: '主角获得关键物件', title: '取得钥匙' }),
      evidence: [{ id: 'evidence-retry', label: '模型重新标注', sourceType: 'chapter', sourceId: 'chapter-1',
        sourceVersionId: original.sourceVersionId, quote: '林澈拿到了钥匙。' }],
    })
    expect(chapterAnalysisCandidateIdentity(original)).toBe(chapterAnalysisCandidateIdentity(retry))

    const result = commitChapterAnalysis(aggregate(novel, [original]), submission(aggregate(novel, [original]), [retry]), now, () => 'unused')
    expect(result).toEqual({ changed: false, candidates: 0, dataChanges: 0 })
  })

  it('ignores evidence ordering when the same proposition is reanalysed', () => {
    const novel = makeNovel()
    const original = makeCandidate(novel, {
      evidence: [
        { id: 'evidence-a', sourceType: 'chapter', sourceId: 'chapter-1', sourceVersionId: buildAnalysisSourceVersionId(novel.chapters[0].content), quote: '林澈拿到了钥匙。' },
        { id: 'evidence-b', sourceType: 'chapter', sourceId: 'chapter-1', sourceVersionId: buildAnalysisSourceVersionId(novel.chapters[0].content), quote: '拿到了钥匙。' },
      ],
    })
    const retry = makeCandidate(novel, {
      id: 'candidate-reordered', status: 'proposed',
      evidence: [
        { id: 'evidence-new-b', sourceType: 'chapter', sourceId: 'chapter-1', sourceVersionId: original.sourceVersionId, quote: '拿到了钥匙。' },
        { id: 'evidence-new-a', sourceType: 'chapter', sourceId: 'chapter-1', sourceVersionId: original.sourceVersionId, quote: '林澈拿到了钥匙。' },
      ],
    })
    const current = aggregate(novel, [original])
    expect(chapterAnalysisCandidateIdentity(original)).toBe(chapterAnalysisCandidateIdentity(retry))
    expect(commitChapterAnalysis(current, submission(current, [retry]), now, () => 'unused')).toEqual({ changed: false, candidates: 0, dataChanges: 0 })
  })

  it('keeps a rejected decision from reappearing after the same manuscript is reanalysed', () => {
    const novel = makeNovel()
    const rejected = makeCandidate(novel, { status: 'rejected' })
    const current = aggregate(novel, [rejected])
    const retry = makeCandidate(novel, { id: 'candidate-after-rejection', status: 'proposed' })

    const result = commitChapterAnalysis(current, submission(current, [retry]), now, () => 'unused')
    expect(result.changed).toBe(false)
    expect(current.workspace.candidates).toEqual([rejected])
  })

  it('allows the same proposition to be reconsidered when the source manuscript version changes', () => {
    const novel = makeNovel()
    const original = makeCandidate(novel)
    const current = aggregate(novel, [original])
    novel.chapters[0].content += '随后他走进渡口。'
    novel.chapters[0].wordCount = novel.chapters[0].content.length
    const retry = makeCandidate(novel, {
      id: 'candidate-new-version', status: 'proposed',
      evidence: [{ id: 'evidence-new-version', sourceType: 'chapter', sourceId: 'chapter-1',
        sourceVersionId: buildAnalysisSourceVersionId(novel.chapters[0].content), quote: '林澈拿到了钥匙。' }],
      sourceVersionId: buildAnalysisSourceVersionId(novel.chapters[0].content),
    })

    const result = commitChapterAnalysis(current, submission(current, [retry]), now, () => 'unused')
    expect(result).toMatchObject({ changed: true, candidates: 1, dataChanges: 0 })
    expect(current.workspace.candidates.map(candidate => candidate.id)).toEqual(['candidate-original', 'candidate-new-version'])
  })
})

describe('重新分析本章的数据变化', () => {
  const later = '2026-11-10T00:00:00.000Z'
  function create(category: '资源' | '道具', reason: string): AnalysisDataProposal {
    return { itemId: 'new:' + category + ':鲛脂', itemName: '鲛脂', fieldId: '__create__', fieldName: '新增对象',
      oldValue: '未记录', newValue: category, reason, chapterIndex: 0,
      mutation: { kind: 'create', item: { name: '鲛脂', category, fields: [], relatedKeywords: [] } } }
  }
  const resin = create('资源', '拾起鲛脂')
  const first: AnalysisDataProposal = { itemId: 'pack', itemName: '背包', fieldId: 'coins', fieldName: '铜钱',
    oldValue: '100', newValue: '88', reason: '铜钱先剩八十八枚，又剩五十枚', chapterIndex: 0 }
  const second = { ...first, oldValue: '88', newValue: '50' }

  function setup() {
    const novel = makeNovel('林澈拾起鲛脂。铜钱先剩八十八枚，又剩五十枚。')
    novel.dataPanels = [{ id: 'pack', name: '背包', category: '自定义', relatedKeywords: [], createdAt: now, updatedAt: now,
      fields: [{ id: 'coins', name: '铜钱', value: '100', unit: '枚', note: '' }] }]
    const state = aggregate(novel)
    let sequence = 0
    const id = () => 'data-' + ++sequence
    const submit = (dataProposals: AnalysisDataProposal[], at = now) =>
      commitChapterAnalysis(state, { ...submission(state, []), dataProposals }, at, id)
    const decide = (decision: 'accept' | 'reject') =>
      decideDataPanelProposals(state, [novel.dataPanelChanges[0].id], decision, {}, later, id)
    return { novel, chapter: novel.chapters[0], submit, decide, state, id }
  }

  function roleAndKey() {
    const { novel, chapter, submit, state, id } = setup()
    chapter.content = '宋迟又叫阿迟，是个船夫。钥匙归宋迟。'
    submit([
      { ...resin, itemId: 'new:角色:宋迟', itemName: '宋迟', newValue: '角色', reason: '宋迟又叫阿迟，是个船夫',
        mutation: { kind: 'create', item: { name: '宋迟', category: '角色', relatedKeywords: ['阿迟', '宋迟'],
          fields: [{ id: 'job', name: '身份', value: '船夫', unit: '', note: '' }] } } },
      { ...resin, itemId: 'new:道具:钥匙', itemName: '钥匙', newValue: '道具', reason: '钥匙归宋迟',
        mutation: { kind: 'create', item: { name: '钥匙', category: '道具', relatedKeywords: [], fields: [], ownerItemName: '宋迟' } } },
    ])
    const [key, role] = novel.dataPanelChanges
    const accept = (changeId: string) => decideDataPanelProposals(state, [changeId], 'accept', {}, later, id)
    return { novel, chapter, state, id, key, role, accept }
  }

  it('分别应用角色和道具，先后顺序不影响归属和后章可用的资料', () => {
    function apply(keyFirst: boolean) {
      const { novel, chapter, role, key, accept } = roleAndKey()
      for (const change of keyFirst ? [key, role] : [role, key]) expect(accept(change.id)).toBe(1)
      const owners = novel.dataPanels.filter(item => item.name === '宋迟')
      expect(owners).toHaveLength(1)
      expect(owners[0]).toMatchObject({ id: role.itemId, relatedKeywords: ['宋迟', '阿迟'], fields: [{ value: '船夫' }] })
      expect(novel.dataPanels.find(item => item.id === key.itemId)!.ownerItemId).toBe(role.itemId)
      if (keyFirst) expect(JSON.parse(owners[0].versions![0].snapshot).fields).toEqual([])
      const projection = projectDataPanelReferences(novel, 1)
      expect(projection.issues).toEqual([])
      chapter.content = chapter.content.replace('钥匙归宋迟', '钥匙丢了')
      expect(carryDataPanelReferences(novel, chapter)).toBe(true)
      expect(projectDataPanelReferences(novel, 1).items.find(item => item.id === role.itemId)).toMatchObject({
        name: '宋迟', relatedKeywords: ['宋迟', '阿迟'], fields: [{ value: '船夫' }],
      })
      return projection.items.map(dataPanelReferenceState)
    }
    expect(apply(true)).toEqual(apply(false))
  })

  it('先应用钥匙后，不能覆盖作者给持有人填写的字段', () => {
    const { novel, state, id, role, key, accept } = roleAndKey()
    expect(accept(key.id)).toBe(1)
    const owner = novel.dataPanels.find(item => item.name === '宋迟')!
    editDataPanel(state, { action: 'update', itemId: owner.id, item: {
      fields: [{ id: 'author', name: '身份', value: '掌柜', unit: '', note: '' }],
    } }, captureDataPanelBaseline(novel, owner.id), later, id)
    expect(accept(role.id)).toBe(0)
    expect(owner.fields).toMatchObject([{ value: '掌柜' }])
  })

  it('提取后作者手动新增同名角色，钥匙归到这个角色', () => {
    const { novel, state, id, key, accept } = roleAndKey()
    const owner = editDataPanel(state, { action: 'create', item: { name: '宋迟', category: '角色' } },
      captureDataPanelBaseline(novel), later, id).item!
    expect(accept(key.id)).toBe(1)
    expect(novel.dataPanels.find(item => item.id === key.itemId)!.ownerItemId).toBe(owner.id)
  })

  it('改字后重新提取到同一对象，只保留新提案并能应用', () => {
    const { novel, chapter, submit, decide } = setup()
    submit([resin])
    chapter.content += '天亮了。'
    expect(submit([resin], later).dataChanges).toBe(1)
    expect(novel.dataPanelChanges).toMatchObject([{ id: 'data-2', createdAt: later, status: 'pending' }])
    expect(decide('accept')).toBe(1)
    expect(novel.dataPanels[1].name).toBe('鲛脂')
  })

  it('没有再提取到时，沿用旧编号和创建时间，按当前原句应用', () => {
    const { novel, chapter, submit, decide } = setup()
    submit([resin])
    const old = novel.dataPanelChanges[0]
    chapter.content = chapter.content.replace('拾起', '拾起\n ')
    expect(submit([], later)).toEqual({ changed: true, candidates: 0, dataChanges: 0 })
    expect(novel.dataPanelChanges).toMatchObject([{ id: old.id, createdAt: now, sourceBinding: { quote: '拾起\n 鲛脂' } }])
    expect(old.sourceBinding).toMatchObject({ quote: '拾起鲛脂' })
    expect(novel.updatedAt).toBe(later)
    expect(decide('accept')).toBe(1)
  })

  it.each(['林澈点亮长明灯。', '拾起鲛脂，又拾起鲛脂。'])('原句消失或不再唯一时去掉旧提案（%s）', content => {
    const { novel, chapter, submit } = setup()
    submit([resin])
    chapter.content = content
    expect(submit([])).toMatchObject({ changed: true, dataChanges: 0 })
    expect(novel.dataPanelChanges).toEqual([])
  })

  it.each([
    { prefix: '', extract: false, expected: 'data-1' },
    { prefix: '夜深了。', extract: false, expected: 'data-2' },
    { prefix: '夜深了。', extract: true, expected: 'data-3' },
  ])('两版正文各留一条时只保留 $expected', ({ prefix, extract, expected }) => {
    const { novel, chapter, submit } = setup()
    const original = chapter.content
    submit([resin])
    const old = novel.dataPanelChanges.pop()!
    chapter.content = '起风了。' + original
    submit([create('道具', '拾起鲛脂')])
    novel.dataPanelChanges.push(old)
    chapter.content = prefix + original
    expect(submit(extract ? [resin] : []).dataChanges).toBe(extract ? 1 : 0)
    expect(novel.dataPanelChanges).toMatchObject([{ id: expected }])
  })

  it('同一原句中同一字段连续变化两次，整批沿用或替换', () => {
    const { novel, chapter, submit } = setup()
    expect(submit([first, second]).dataChanges).toBe(2)
    chapter.content += '天亮了。'
    expect(submit([])).toMatchObject({ changed: true, dataChanges: 0 })
    expect(novel.dataPanelChanges.map(row => row.id)).toEqual(['data-2', 'data-1'])
    chapter.content += '船靠岸了。'
    expect(submit([first, second]).dataChanges).toBe(2)
    expect(novel.dataPanelChanges).toMatchObject([{ id: 'data-4', newValue: '50' }, { id: 'data-3', newValue: '88' }])
  })

  it('忽略过的新增只在原句改掉后再提', () => {
    const { novel, chapter, submit, decide } = setup()
    submit([resin])
    expect(decide('reject')).toBe(1)
    chapter.content = '林澈拾起 鲛脂。'
    expect(submit([create('道具', '鲛脂')]).dataChanges).toBe(0)
    chapter.content = '林澈买下鲛脂。'
    expect(submit([create('道具', '买下鲛脂')]).dataChanges).toBe(1)
    expect(novel.dataPanelChanges.map(row => row.status)).toEqual(['pending', 'rejected'])
  })

  it('忽略过的字段变化在原句还在时只再提不同的新值', () => {
    const { novel, chapter, submit, decide } = setup()
    submit([first])
    expect(decide('reject')).toBe(1)
    chapter.content += '天亮了。'
    expect(submit([first, { ...first, newValue: '50' }]).dataChanges).toBe(1)
    expect(novel.dataPanelChanges[0].newValue).toBe('50')
  })

  it('已应用的对象还在，原句和分类都变了也不再新增', () => {
    const { novel, chapter, submit, decide } = setup()
    submit([resin])
    expect(decide('accept')).toBe(1)
    chapter.content = '林澈买下鲛脂。'
    expect(submit([create('道具', '买下鲛脂')]).dataChanges).toBe(0)
    expect(novel.dataPanelChanges).toMatchObject([{ status: 'accepted' }])
  })

  it('手动新增了同名对象或改了字段名后，不沿用旧提案', () => {
    const { novel, chapter, submit } = setup()
    submit([resin, first])
    chapter.content += '天亮了。'
    novel.dataPanels.push({ id: 'resin', name: '鲛脂', category: '资源', fields: [], relatedKeywords: [], createdAt: now, updatedAt: now })
    novel.dataPanels[0].fields[0].name = '银钱'
    submit([])
    expect(novel.dataPanelChanges).toEqual([])
  })

  it('保留其他章节、作者和没有来源的记录及其顺序', () => {
    const { novel, chapter, submit } = setup()
    submit([resin])
    const old = novel.dataPanelChanges[0]
    const other = { ...chapter, id: 'chapter-2', chapterIndex: 1 }
    novel.chapters.push(other)
    const next = { ...old, id: 'next', chapterIndex: 1 }
    next.sourceBinding = bindDataPanelProposalSource(novel, other, next, 'chapter')
    const author = { ...old, id: 'author', sourceBinding: bindAuthorDataPanelProposalSource(novel, old) }
    const legacy = { ...old, id: 'legacy', sourceBinding: undefined }
    novel.dataPanelChanges.push(next, author, legacy)
    chapter.content = '林澈买下鲛脂。'
    other.content = '船靠岸了。'
    submit([create('道具', '买下鲛脂')])
    expect(novel.dataPanelChanges.slice(1)).toEqual([next, author, legacy])
  })

  it('新提案有一条依据不唯一时，整批不写回，也不改旧记录', () => {
    const { novel, chapter, submit } = setup()
    submit([resin])
    const before = novel.dataPanelChanges, saved = JSON.stringify(before)
    chapter.content += '他收好鲛脂。'
    expect(() => submit([first, { ...resin, reason: '鲛脂' }], later)).toThrow('唯一')
    expect(novel.dataPanelChanges).toBe(before)
    expect(JSON.stringify(before)).toBe(saved)
    expect(novel.updatedAt).toBe(now)
  })

  it('同一正文重试或换了分类和原句，不改列表和更新时间', () => {
    const { novel, submit } = setup()
    submit([resin])
    const before = novel.dataPanelChanges
    expect(submit([resin], later)).toEqual({ changed: false, candidates: 0, dataChanges: 0 })
    expect(submit([create('道具', '鲛脂')], later).changed).toBe(false)
    expect(novel.dataPanelChanges).toBe(before)
    expect(novel.updatedAt).toBe(now)
  })
})
