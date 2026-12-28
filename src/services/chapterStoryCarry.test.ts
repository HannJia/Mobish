import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { characterStateFixture, stateTestTime } from '@/test/characterStateFixture'
import { createTestProjectBackup, emptyProjectWorkspace } from '@/test/projectBackupFixture'
import { parseProjectBackup } from './projectBackup'
import { applyEntityDefinitionEdit } from './entityDefinitionEditing'
import { projectCanonicalEntities } from './entityProvenance'
import { carryConfirmedStoryChanges, withoutCarriedOriginals } from './chapterStoryCarry'
import { captureChapterAnalysisBaseline, commitChapterAnalysis } from './chapterAnalysisTransactions'
import { buildAnalysisSourceVersionId, buildChapterAnalysisCandidates, hasSavedChapterAnalysis, withAnalysisPayloadId,
  type ChapterAnalysisCandidatePayload } from './reconstructionCandidates'
import { applyCandidateChangeToCanon } from './reconstructionCanon'
import { acceptCandidateChange } from './reconstructionReview'
import { getCharacterStateSnapshot, getPropositionCatalog } from './reconstructionCharacterState'
import { buildChapterAnalysisPrompt } from './prompts'

const now = '2026-10-28T05:00:00.000Z'
const payload = {
  events: [{ title: '雨停', evidence: '雨停了。' }],
  characters: [{ name: '老周', identity: '船夫', evidence: '老周摇橹。' }],
  knowledgeChanges: [{ characterId: 'person-0', state: 'knows', fact: '船到了', evidence: '林澈看见船靠了岸。' }],
}

function fixture(initial: ChapterAnalysisCandidatePayload = payload) {
  const { novel } = characterStateFixture()
  const chapter = novel.chapters[0], workspace = emptyProjectWorkspace(novel.id)
  chapter.content = '夜深了。雨停了。老周摇橹。林澈看见船靠了岸。苏禾挥手。'
  const version = () => buildAnalysisSourceVersionId(chapter.content)
  const build = (input: ChapterAnalysisCandidatePayload) => buildChapterAnalysisCandidates(novel, chapter, version(), input).map(withAnalysisPayloadId)
  for (const row of build(initial)) {
    const edited = row.type === 'knowledge' ? JSON.stringify({ ...JSON.parse(row.proposedValue), fact: '船已靠岸' }) : undefined
    const candidate = acceptCandidateChange(row, stateTestTime, edited)
    candidate.authorNote = '已核对'
    workspace.candidates.push(candidate)
    workspace.canonMutations.push(applyCandidateChangeToCanon(novel, candidate, stateTestTime, workspace.canonMutations).record)
  }
  const aggregate = { novel, workspace }
  const carry = (at = now) => carryConfirmedStoryChanges(aggregate, chapter.id, at)
  const submit = (input: ChapterAnalysisCandidatePayload) => commitChapterAnalysis(aggregate, {
    chapterId: chapter.id, sourceVersionId: version(), candidates: build(input), dataProposals: [],
    baseline: captureChapterAnalysisBaseline(novel, chapter, workspace.canonMutations),
  }, now, () => 'unused')
  return { novel, chapter, workspace, version, carry, submit, build }
}

describe('沿用本章已核对的故事变化', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('人物改名后，写着旧名字的认知不沿用，其余照常沿用，摘要换成新名字', () => {
    const renamed = (learnedFrom: string) => {
      const item = fixture({ knowledgeChanges: [...payload.knowledgeChanges, { characterId: 'person-1', state: 'knows', fact: '船到了', evidence: '苏禾挥手。' }] })
      const { novel, chapter, workspace } = item, person = novel.characters.find(row => row.name === '苏禾')!, [first] = workspace.canonMutations
      if (first.characterState?.kind === 'knowledge') first.characterState.after.learnedFrom = learnedFrom
      applyEntityDefinitionEdit(novel, { action: 'update', kind: 'character', entityId: person.id,
        expectedEntity: JSON.stringify(person), updates: { name: '苏禾禾' } }, now, () => 'rename')
      chapter.content = '江上，' + chapter.content
      return item
    }
    const { workspace, carry } = renamed('苏禾告诉他')
    expect(workspace.canonMutations.map(row => row.summary)).toEqual(['林澈：已知「船已靠岸」', '苏禾：已知「船已靠岸」'])
    expect(carry()).toBe(1)
    expect(workspace.canonMutations.slice(2).map(row => row.summary)).toEqual(['苏禾禾：已知「船已靠岸」'])
    // 新名字里带着旧名字的，不能把新名字也当成旧的。
    expect(renamed('苏禾禾告诉他').carry()).toBe(2)
  })

  it('入典只数最后一次沿用，原句改掉的旧记录仍在', () => {
    const { chapter, workspace, carry } = fixture()
    const records = workspace.canonMutations
    expect(withoutCarriedOriginals(records)).toBe(records)
    chapter.content = chapter.content.replace('雨停了。', '雨还在下。')
    expect(carry()).toBe(2)
    expect(withoutCarriedOriginals(records)).toEqual([records[0], records[3], records[4]])
    chapter.content += '日出。'
    expect(carry()).toBe(2)
    expect(withoutCarriedOriginals(records)).toEqual([records[0], records[5], records[6]])
  })

  it('只改无关的字，保留作者决定、知情身份和可导入的入典历史', () => {
    const { novel, chapter, workspace, version, carry } = fixture()
    const original = workspace.candidates.slice()
    chapter.content = chapter.content.replace('夜', '更')
    expect(carry()).toBe(3)
    expect(workspace.canonMutations).toHaveLength(6)
    workspace.candidates.slice(3).forEach((row, i) => {
      const old = original[i]
      expect(row).toMatchObject({ status: old.status, proposedValue: old.proposedValue, authorNote: old.authorNote, sourceVersionId: version() })
      expect(row.evidence[0].sourceVersionId).toBe(version())
      expect(old.sourceVersionId).not.toBe(version())
      const record = workspace.canonMutations[i + 3]
      expect(record.candidateId).toBe(row.id)
      expect(record.characterState?.after.evidence[0] || record.entityChanges![0].source).toMatchObject({ sourceVersionId: version() })
    })
    expect(novel.characters.filter(row => row.name === '老周')).toHaveLength(1)
    expect(novel.eventLog).toHaveLength(1)
    const backup = createTestProjectBackup([novel], [], [], [], [workspace])
    const restored = parseProjectBackup(JSON.stringify(backup))
    expect(restored.reconstructionWorkspaces[0]).toEqual(backup.reconstructionWorkspaces[0])
    const state = getCharacterStateSnapshot(restored.novels[0], restored.reconstructionWorkspaces[0].canonMutations, 0, 'through')
    expect(state.knowledge.map(row => row.fact)).toEqual(['船已靠岸'])
    expect(state.invalid).toEqual([])
  })

  it('沿用后仍保留作者改过的人物身份和事件说明', () => {
    const { novel, chapter, carry } = fixture()
    const person = novel.characters.find(row => row.name === '老周')!, event = novel.eventLog[0]
    applyEntityDefinitionEdit(novel, { action: 'update', kind: 'character', entityId: person.id,
      expectedEntity: JSON.stringify(person), updates: { identity: '船主' } }, now, () => 'person')
    applyEntityDefinitionEdit(novel, { action: 'update', kind: 'event', entityId: event.id,
      expectedEntity: JSON.stringify(event), updates: { description: '渡口放晴' } }, now, () => 'event')
    chapter.content = '江上，' + chapter.content
    expect(carry()).toBe(3)
    const projected = projectCanonicalEntities(novel)
    expect(novel.characters.find(row => row.id === person.id)!.identity).toBe('船主')
    expect(projected.characters.find(row => row.id === person.id)!.identity).toBe('船主')
    expect(novel.eventLog[0].description).toBe('渡口放晴')
    expect(projected.events[0].description).toBe('渡口放晴')
    expect(projected.issues).toEqual([])
  })

  it('第一章改字后沿用推进中的伏笔，不撤销第二章的收回', () => {
    const { novel, chapter, workspace, carry } = fixture({
      events: [{ type: '伏笔', title: '暗号', status: 'developing', evidence: '苏禾挥手。' }],
    })
    const second = novel.chapters[1]
    second.content = '苏禾说，挥手就是暗号。'
    const [row] = buildChapterAnalysisCandidates(novel, second, buildAnalysisSourceVersionId(second.content), {
      globalPlans: [{ id: novel.eventLog[0].id, status: 'resolved', evidence: second.content }],
    })
    const resolved = acceptCandidateChange(row, stateTestTime)
    workspace.candidates.push(resolved)
    workspace.canonMutations.push(applyCandidateChangeToCanon(novel, resolved, stateTestTime, workspace.canonMutations).record)
    chapter.content = chapter.content.replace('夜', '更')
    expect(carry()).toBe(1)
    expect(withoutCarriedOriginals(workspace.canonMutations)).toEqual(workspace.canonMutations.slice(1))
    expect(novel.eventLog[0].status).toBe('resolved')
    expect(projectCanonicalEntities(novel, 1)).toMatchObject({ events: [{ status: 'developing' }], issues: [] })
    expect(projectCanonicalEntities(novel, 2)).toMatchObject({ events: [{ status: 'resolved' }], issues: [] })
  })

  it('正文改了又改回原样，核对过的内容重新接上，正在等核对的版本不插入', () => {
    const { novel, chapter, workspace, version, carry } = fixture()
    const original = chapter.content
    chapter.content = '江上，' + original
    expect(carry()).toBe(3)
    chapter.content = original
    expect(getCharacterStateSnapshot(novel, workspace.canonMutations, 0, 'through').knowledge).toEqual([])
    expect(carry('2026-12-27T00:00:00.000Z')).toBe(3)
    expect(getCharacterStateSnapshot(novel, workspace.canonMutations, 0, 'through')).toMatchObject({ knowledge: [{ fact: '船已靠岸' }], invalid: [] })
    expect(projectCanonicalEntities(novel)).toMatchObject({ issues: [] })
    expect(new Set(workspace.candidates.map(row => row.id)).size).toBe(9)
    expect(() => parseProjectBackup(JSON.stringify(createTestProjectBackup([novel], [], [], [], [workspace])))).not.toThrow()
    chapter.content = '又一版。' + original
    workspace.candidates.push({ ...workspace.candidates[0], id: 'waiting', status: 'proposed', sourceVersionId: version() })
    expect(carry()).toBe(0)
  })

  it('原句改过或出现两次的留给重新提取，其余按新位置沿用', () => {
    const { chapter, workspace, carry } = fixture()
    chapter.content = '天亮了。老周摇橹。老周摇橹。林澈看见船靠了岸。'
    expect(carry()).toBe(1)
    expect(workspace.candidates[3]).toMatchObject({ type: 'knowledge', evidence: [{ startOffset: chapter.content.indexOf('林澈') }] })
  })

  it('目标已删的情节线和归并过的知情都不沿用，失败不留下候选', () => {
    const { novel, chapter, workspace, build, carry } = fixture()
    const [target] = getPropositionCatalog(novel, workspace.canonMutations, 0)
    const [plan, linked] = build({
      globalPlans: [{ id: novel.eventLog[0].id, status: 'resolved', evidence: '老周摇橹。' }],
      knowledgeChanges: [{ characterId: 'person-1', state: 'knows', fact: '船已靠岸', evidence: '苏禾挥手。' }],
    }).map(row => acceptCandidateChange(row, stateTestTime))
    workspace.candidates.push(plan, linked)
    workspace.canonMutations.push(applyCandidateChangeToCanon(novel, plan, stateTestTime, workspace.canonMutations).record)
    workspace.canonMutations.push(applyCandidateChangeToCanon(novel, linked, stateTestTime, workspace.canonMutations,
      { action: 'link', confirmed: true, targetId: target.proposition.id, targetSignature: target.signature }).record)
    novel.eventLog = []
    chapter.content = chapter.content.replace('雨停了', '雨下着')
    expect(carry()).toBe(2)
    expect(workspace.candidates.slice(5).map(row => row.type)).toEqual(['fact', 'knowledge'])
    expect(workspace.canonMutations).toHaveLength(7)
    expect(novel.eventLog).toHaveLength(0)
  })

  it('方向相同且原句重叠达到一半才去重，自动略过的引文不扩大范围', () => {
    const { workspace, submit, build } = fixture()
    const pair = { characterId: 'person-0', targetCharacterId: 'person-1' }
    const [old] = build({ relationshipChanges: [{ ...pair, evidence: '夜深了。' }] })
    workspace.candidates.push({ ...old, status: 'rejected' })
    expect(submit({ relationshipChanges: [
      { ...pair, evidence: '了。雨停' },
      { characterId: 'person-1', targetCharacterId: 'person-0', evidence: '了。雨停' },
    ] }).candidates).toBe(1)
    expect(submit({ relationshipChanges: [{ ...pair, evidence: '。雨停了' }] }).candidates).toBe(1)
  })

  it('两版正文分别核对了不同的事，第三版只沿用第二版的记录', () => {
    const { novel, chapter, workspace, build, carry } = fixture()
    chapter.content += '风起。'
    const [row] = build({ events: [{ title: '起风', evidence: '风起。' }] })
    const accepted = acceptCandidateChange(row, now)
    workspace.candidates.push(accepted)
    workspace.canonMutations.push(applyCandidateChangeToCanon(novel, accepted, now, workspace.canonMutations).record)
    chapter.content += '日出。'
    expect(carry()).toBe(1)
    expect(workspace.candidates[4].proposedValue).toBe(accepted.proposedValue)
  })

  it('同次提取只保留一份，同版正文换编号重提也不重复记录事件、因果和故事时间', () => {
    const { workspace, submit } = fixture({})
    const event = { title: '挥手', evidence: '苏禾挥手。' }
    const input = { events: [event, event], timeAdvanceDays: 1, eventCausalityChanges: [
      { fromEventId: 'arrival', toEventId: 'wave', relation: 'causes', explanation: '船到岸后苏禾挥手致意', evidence: '苏禾挥手。' },
    ] }
    expect(submit(input).candidates).toBe(3)
    expect(workspace.candidates.map(row => row.type)).toEqual(['fact', 'event_causality', 'timeline'])
    for (const row of workspace.candidates) {
      row.id += ':first'
      row.status = 'rejected'
    }
    expect(submit(input)).toMatchObject({ changed: false, candidates: 0 })
    expect(workspace.candidates).toHaveLength(3)
  })

  it('每版只沿用最近一次，再次调用不新增，全部重复的提取也记为已完成', () => {
    const { chapter, workspace, carry, submit } = fixture()
    chapter.content += '风起。'
    expect(carry()).toBe(3)
    expect(carry()).toBe(0)
    workspace.candidates[3].authorNote = '第二次核对'
    chapter.content += '日出。'
    expect(carry()).toBe(3)
    expect(workspace.candidates[6].authorNote).toBe('第二次核对')
    expect(workspace.canonMutations).toHaveLength(9)
    expect(hasSavedChapterAnalysis(chapter, workspace.candidates)).toBe(false)
    expect(submit(payload)).toMatchObject({ changed: true, candidates: 0 })
    expect(workspace.candidates.slice(9).map(row => row.status)).toEqual(['rejected', 'rejected', 'rejected'])
    expect(hasSavedChapterAnalysis(chapter, workspace.candidates)).toBe(true)
  })

  it('同一人的知情、作者驳回过的事件才去重，新证据和其他人仍需核对', () => {
    const { chapter, workspace, build, carry, submit } = fixture()
    const [rejected] = build({ events: [{ title: '挥手致意', evidence: '苏禾挥手。' }] })
    workspace.candidates.push({ ...rejected, status: 'rejected' })
    chapter.content = '清早，' + chapter.content
    carry()
    const result = submit({
      events: [{ type: '伏笔', title: '挥手告别', evidence: '苏禾挥手' }],
      knowledgeChanges: [
        { characterId: 'person-0', fact: '船来了', evidence: '看见船靠了岸' },
        { characterId: 'person-1', fact: '船来了', evidence: '看见船靠了岸' },
        { characterId: 'person-0', fact: '苏禾在岸边', evidence: '苏禾挥手。' },
      ],
    })
    expect(result.candidates).toBe(2)
    expect(workspace.candidates.slice(-4).map(row => row.status)).toEqual(['rejected', 'rejected', 'proposed', 'proposed'])
    expect(workspace.candidates.slice(-4)[0].authorNote).toBe('和之前核对过的是同一件事，不用再核对。')
  })

  it('人物新资料能补空项时保留，换位置或换栏重复已有资料时略过', () => {
    const { submit, workspace } = fixture()
    expect(submit({ characters: [
      { name: '老 周', description: '船夫', evidence: '雨停了。' },
      { name: '老周', faction: '船帮', evidence: '老周摇橹。' },
    ] }).candidates).toBe(1)
    expect(workspace.candidates.slice(-2).map(row => row.status)).toEqual(['rejected', 'proposed'])
  })

  it('同一人的实力在别处变化时留给作者核对，原句换个说法时略过', () => {
    const { chapter, workspace, carry, submit } = fixture({
      characters: [{ name: '老周', powerLevel: '一重', evidence: '老周摇橹。' }],
    })
    chapter.content += '老周突破到了二重。'
    expect(carry()).toBe(1)
    expect(submit({ characters: [
      { name: '老周', powerLevel: '二重', evidence: '老周突破到了二重。' },
      { name: '老周', powerLevel: '第一重', evidence: '老周摇橹' },
    ] }).candidates).toBe(1)
    expect(workspace.candidates.slice(-2).map(row => row.status)).toEqual(['proposed', 'rejected'])
  })

  it('只在有已核对内容时提示模型，每条不超过一百字', () => {
    const heading = '【本章已核对过的故事变化】'
    expect(buildChapterAnalysisPrompt('正文', '', '')[1].content).not.toContain(heading)
    const prompt = buildChapterAnalysisPrompt('正文', '', '', '', '', '', '', '雨'.repeat(101) + '\n船靠岸')[1].content
    expect(prompt).toContain(heading)
    expect(prompt).toContain('雨'.repeat(100) + '\n船靠岸')
    expect(prompt).not.toContain('雨'.repeat(101))
  })
})
