import { beforeEach, describe, expect, it } from 'vitest'
import liveV5 from '@/test/fixtures/longform-v5-no-issues.json'
import { buildLongformFixture } from '@/test/longformEvalFixture'
import { buildLongformReviewCase, LONGFORM_REVIEW_CASES } from '@/test/longformEval'
import { createPinia, setActivePinia } from 'pinia'
import { characterStateFixture } from '@/test/characterStateFixture'
import { useKnowledgeStore } from '@/stores/knowledge'
import { buildChapterReviewInput, buildChapterReviewResult, buildChapterReviewSubmission } from './chapterReviewInput'
import { saveChapterReviewSnapshot } from './chapterReviewTransactions'
import { buildContentReviewPrompt } from './prompts'
import { activeDecisions, DEFAULT_INTENTIONAL_NOTE, describeDecisions, mergeDecisions } from './reviewDecisions'
import { canFinalizeChapter, isFindingBlocking } from './reconstructionReview'
import { buildAnalysisSourceVersionId } from './reconstructionCandidates'
import type { StoryAggregate } from './storyAggregate'
import { reopenStoryFinding, resolveStoryFinding } from './storyDecisions'
import { selectKnowledgeEntries } from './knowledgeSelection'
import { createEntrySummarySource } from './knowledgeSources'
import { buildReviewContextVersion } from './reconstructionReviewVersion'
import { splitReviewChunks } from './chapterReviewCheckpoint'

beforeEach(() => setActivePinia(createPinia()))
function fixture() {
  const { novel } = characterStateFixture()
  novel.outline = '石桥通行规则核对'
  const store = useKnowledgeStore(), base = store.createKB('石桥规则')
  const entry = store.addEntry(base.id, { title: '石桥通行', category: '规则',
    content: '石桥只准持蓝色通行证者通过。', summary: '', tags: ['石桥'] })!
  novel.knowledgeBaseIds = [base.id]
  const chapter = novel.chapters[2]
  chapter.title = '石桥通行'
  return { novel, chapter, base, entry, store }
}

describe('explicit chapter review inputs', () => {
  it('replays the unchanged live V5 report without fabricating a blocker from its passing explanation', () => {
    const { fixture: corpus, chapter } = buildLongformReviewCase(buildLongformFixture('large'), LONGFORM_REVIEW_CASES.find(row => row.id === 'V5')!)
    expect(chapter.content.length).toBe(liveV5.sourceCharacters)
    expect(liveV5.finishReason).toBe('stop')
    const input = buildChapterReviewInput(corpus.novel, chapter, { knowledge: [], canonMutations: corpus.records, storyMemories: [] })
    const { review } = buildChapterReviewResult(input, liveV5.report, [], [], '2026-11-10T00:00:00.000Z')
    expect(review.semanticChecksPassed).toBe(true)
    expect(review.findings.filter(row => row.blocksFinalization)).toEqual([])
    expect(review.status).toBe('ready_to_finalize')
  }, 30_000) // 构造 200 章样例并回放 V5 审稿报告，并行时约 2.2 秒，机器繁忙时接近 5 秒限时。

  it('ignores a setting outside every actual prompt budget', () => {
    const { novel, chapter } = fixture()
    novel.settings.protagonist.background = '背景'.repeat(2000)
    const before = buildChapterReviewInput(novel, chapter)
    novel.settings.coreConflict.coreSuspense = '预算外的未使用内容'
    const after = buildChapterReviewInput(novel, chapter)
    expect(after.buildContext(chapter.content)).toEqual(before.buildContext(chapter.content))
    expect(after.signature).toBe(before.signature)
  })
  it('shares the per-chapter input with signatures and includes author scene notes', () => {
    const { novel, chapter } = fixture()
    const before = buildChapterReviewInput(novel, chapter)
    chapter.sceneNotes = [{ id: 'note', title: '作者要求', content: '本章不得提前揭晓守门人的身份。', source: 'user', createdAt: novel.createdAt, updatedAt: novel.createdAt }]
    const after = buildChapterReviewInput(novel, chapter)
    expect(after.buildContext(chapter.content).chapterGuidance).toContain(chapter.sceneNotes[0].content)
    expect(after.signature).not.toBe(before.signature)
    expect(after.contextVersion).toBe(buildReviewContextVersion(novel, chapter))
  })
  it('binds local findings even when a data value is absent from model context', () => {
    const { novel, chapter } = fixture()
    chapter.content = '无关计数器的数字为5。'
    novel.dataPanels = Array.from({ length: 24 }, (_, index) => ({ id: 'panel-' + index, name: '无关计数器' + index, category: '资源' as const,
      fields: [{ id: 'number', name: '数字', value: '5', unit: '', note: '', type: 'number' as const }],
      relatedKeywords: [], createdAt: novel.createdAt, updatedAt: novel.createdAt }))
    const before = buildChapterReviewInput(novel, chapter)
    novel.dataPanels[23].fields[0].value = '8'
    const after = buildChapterReviewInput(novel, chapter)
    expect(after.alerts).not.toEqual(before.alerts)
    expect(after.signature).not.toBe(before.signature)
  })
  it('retains every original review slice and does not allow mutation of captured contexts', () => {
    const { novel, chapter } = fixture()
    chapter.content = '甲'.repeat(3300) + '林澈走进桥头。' + '乙'.repeat(3300)
    const input = buildChapterReviewInput(novel, chapter)
    for (const chunk of splitReviewChunks(chapter.content)) {
      const before = input.buildContext(chunk.text)
      expect(before.chapterContent).toBe(chunk.text)
      const original = JSON.parse(JSON.stringify(before))
      before.settings = '被调用方覆盖'; before.chapterContent = '不是原文'
      expect(input.buildContext(chunk.text)).toEqual(original)
    }
  })
  it('keeps plan progress and later chapters outside the current review while retaining author constraints', () => {
    const { novel, chapter } = fixture()
    novel.chapterPlans = [{ id: 'plan', horizon: 'next', status: 'awaiting_review', title: '当前计划', objective: '先验证通行证',
      summary: '', beats: [], targetChapterStart: chapter.chapterIndex, targetChapterEnd: chapter.chapterIndex,
      relatedArcIds: [], relatedEventIds: [], source: 'user', versions: [], createdAt: novel.createdAt, updatedAt: novel.createdAt }]
    const before = buildChapterReviewInput(novel, chapter)
    novel.chapterPlans[0].status = 'completed'
    novel.chapterPlans.push({ ...novel.chapterPlans[0], id: 'later-plan', title: '下一章计划', objective: '未来才揭露的秘密',
      status: 'planned', targetChapterStart: chapter.chapterIndex + 1, targetChapterEnd: chapter.chapterIndex + 1 })
    const after = buildChapterReviewInput(novel, chapter)
    expect(after.signature).toBe(before.signature)
    expect(JSON.stringify(after.buildContext(chapter.content))).not.toContain('未来才揭露的秘密')
    expect(novel.chapterPlans[0].status).toBe('completed')
    novel.chapterPlans[0].objective = '必须保密并原路返回'
    expect(buildChapterReviewInput(novel, chapter).signature).not.toBe(before.signature)
  })
  it('does not inject live knowledge absent from the supplied review sources', () => {
    const { novel, chapter } = fixture()
    const input = buildChapterReviewInput(novel, chapter, { knowledge: [] })
    expect(JSON.stringify(input.buildContext(chapter.content))).not.toContain('石桥只准持蓝色通行证者通过。')
  })

  it('freezes the prompt together with the request signature when author and knowledge inputs change', () => {
    const { novel, chapter, entry, store } = fixture()
    const input = buildChapterReviewInput(novel, chapter, { knowledge: store.knowledgeBases })
    const before = input.buildContext(chapter.content), signature = input.signature
    expect(JSON.stringify(before)).toContain('石桥只准持蓝色通行证者通过。')
    entry.content = '石桥只准持红色通行证者通过。'
    novel.settings.worldBuilding.specialRules = '新的世界规则'
    expect(input.buildContext(chapter.content)).toEqual(before)
    expect(input.signature).toBe(signature)
    const current = buildChapterReviewInput(novel, chapter, { knowledge: store.knowledgeBases })
    expect(current.signature).not.toBe(signature)
    expect(JSON.stringify(current.buildContext(chapter.content))).toContain('石桥只准持红色通行证者通过。')
  })

  it('constructs explicit knowledge context without an active UI store', () => {
    const { novel, chapter, base } = fixture()
    const snapshot = JSON.parse(JSON.stringify({ novel, chapter, knowledge: [base] }))
    setActivePinia(undefined)
    const input = buildChapterReviewInput(snapshot.novel, snapshot.chapter, { knowledge: snapshot.knowledge })
    expect(JSON.stringify(input.buildContext(snapshot.chapter.content))).toContain('石桥只准持蓝色通行证者通过。')
  })

  it('keeps equal-score knowledge selection stable after a different storage row order', () => {
    const { novel, chapter, base, entry } = fixture()
    base.entries = ['c', 'b', 'a'].map(id => ({ ...entry, id, title: '石桥规则', content: '石桥规则' + id }))
    const first = buildChapterReviewInput(novel, chapter, { knowledge: [base] })
    const selected = selectKnowledgeEntries([base], [base.id], ['石桥'], 2).map(row => row.id)
    expect(selected).toEqual(['a', 'b'])
    base.entries.reverse()
    expect(selectKnowledgeEntries([base], [base.id], ['石桥'], 2).map(row => row.id)).toEqual(selected)
    expect(buildChapterReviewInput(novel, chapter, { knowledge: [base] }).signature).toBe(first.signature)
  })

  it('uses a confirmed summary only while its original source is current', () => {
    const { novel, chapter, base, entry } = fixture()
    entry.summary = '桥头只验蓝证的压缩规则。'
    entry.summarySource = createEntrySummarySource(base.id, entry, entry.summary, 'author', novel.createdAt)
    const before = buildChapterReviewInput(novel, chapter, { knowledge: [base] })
    expect(JSON.stringify(before.buildContext(chapter.content))).toContain(entry.summary)
    entry.content = '石桥只准持红色通行证者通过。'
    const after = buildChapterReviewInput(novel, chapter, { knowledge: [base] })
    const context = JSON.stringify(after.buildContext(chapter.content))
    expect(after.signature).not.toBe(before.signature)
    expect(context).not.toContain(entry.summary)
    expect(context).toContain(entry.content)
    expect(entry.summary).toBe('桥头只验蓝证的压缩规则。')
  })
})

describe('重审时保留作者确认的有意设计', () => {
  const required = '总体判断：必须修改\n必改数量：1\n## 必改问题\n1. 年份矛盾\n   - 原文证据：「老梁说是五年前」'
  const advice = '总体判断：建议修改\n必改数量：0\n## 必改问题\n无。\n## 建议修改\n1. 补充环境细节'
  const reason = '老梁故意说错年份。'

  function setupDecision() {
    const { novel } = characterStateFixture()
    const chapter = novel.chapters[2]
    chapter.content = '老梁说是五年前。林澈没有拆信。'
    const now = novel.createdAt
    const aggregate: StoryAggregate = { novel, workspace: { reviewFindings: [], candidates: [], canonMutations: [] } }
    const input = () => buildChapterReviewInput(novel, chapter, aggregate.workspace)
    function save(report: string) {
      const source = input()
      const coverage = { totalChunks: 1, completedChunks: 1, coveredCharacters: chapter.content.length,
        totalCharacters: chapter.content.length, globalStatus: 'not-needed' as const, status: 'complete' as const, signature: source.signature }
      return saveChapterReviewSnapshot(aggregate, buildChapterReviewSubmission(source, report, coverage,
        aggregate.workspace.chapterReviews || [], [], now), now)
    }
    const first = save(required).review
    const finding = first.findings[0]
    resolveStoryFinding(aggregate, finding.id, 'intentional', now, [],
      { expectedRecord: finding, expectedSourceVersionId: first.sourceVersionId, authorNote: reason })
    return { novel, chapter, aggregate, input, save, finding, now }
  }

  it.each(['', '雨停了。'])('同一正文和改动别处后，决定只进入提示词，连续重审仍然保留（%s）', prefix => {
    const { novel, chapter, input, save, finding } = setupDecision()
    chapter.content = prefix + chapter.content
    const plain = buildChapterReviewInput(novel, chapter)
    const source = input()
    expect(source.contextVersion).toBe(plain.contextVersion)
    expect(source.signature).toBe(plain.signature)
    expect(source.sourceVersionId).toBe(plain.sourceVersionId)
    const prompt = buildContentReviewPrompt(source.buildContext(chapter.content), chapter.chapterIndex)[1].content
    expect(prompt).toContain('- 原文「老梁说是五年前」：年份矛盾。作者的理由：' + reason)
    expect(prompt).toMatch(/======== 作者已确认的有意设计 ========[\s\S]*======== 待审查正文/)
    const { review } = save(advice)
    expect(review.findings.map(row => row.status)).toEqual(['open', 'intentional'])
    expect(review.findings[1]).toMatchObject({ id: finding.id, authorNote: reason,
      sourceVersionId: buildAnalysisSourceVersionId(chapter.content), startOffset: prefix.length,
      evidence: [{ quote: '老梁说是五年前', startOffset: prefix.length }] })
    expect(input().buildContext(chapter.content).authorDecisions).toContain(reason)
    expect(save(advice).changed).toBe(false)
    expect(save('总体判断：可通过\n必改数量：0').review.findings).toEqual([review.findings[1]])
    chapter.content = '老梁没提年份。林澈没有拆信。'
    expect(input().buildContext(chapter.content)).not.toHaveProperty('authorDecisions')
    expect(save('总体判断：可通过\n必改数量：0').review.findings).toEqual([])
  })

  it('只继承同标题且原句位置相交的问题，其他必改照常核对数量', () => {
    const { chapter, save, finding } = setupDecision()
    chapter.content += '雨停了。'
    const repeated = required.replace('年份矛盾', '年 份矛盾').replace('老梁说是五年前', '说是五年前')
    const { review } = save(repeated)
    expect(review.findings).toHaveLength(1)
    expect(review.findings[0]).toMatchObject({ status: 'intentional', authorNote: reason })
    expect(review.findings[0].id).not.toBe(finding.id)
    const other = required.replace('年份矛盾', '语气突兀')
    const different = save(other).review
    expect(different.findings.map(row => row.status)).toEqual(['open', 'intentional'])
    expect(different.requiredFindingIds).toEqual([different.findings[0].id])
    expect(save(other.replace('数量：1', '数量：2')).review.requiredFindingIds).toBeUndefined()
  })

  it('带过来的必改不妨碍只有建议的报告定稿，撤回后重新阻止定稿', () => {
    const { save, aggregate, finding, now, input, chapter } = setupDecision()
    const { review } = save(advice)
    expect(review.adviceOnly).toBe(true)
    expect(review.requiredFindingIds).toBeUndefined()
    expect(canFinalizeChapter(review, review.sourceVersionId)).toBe(true)
    reopenStoryFinding(aggregate, finding.id, now, [], { expectedRecord: review.findings[1], expectedSourceVersionId: review.sourceVersionId })
    expect(review.findings[1].status).toBe('open')
    expect(review.findings[1]).not.toHaveProperty('authorNote')
    expect(isFindingBlocking(review.findings[1])).toBe(true)
    expect(canFinalizeChapter(review, review.sourceVersionId)).toBe(false)
    expect(input().buildContext(chapter.content)).not.toHaveProperty('authorDecisions')
    expect(() => reopenStoryFinding(aggregate, finding.id, now)).toThrow('有意设计')
  })

  it('只保留能重新定位的证据，整章决定不需要引文，默认说明不发给模型', () => {
    const { finding, chapter } = setupDecision()
    const content = '雨停了。林澈没有拆信。'
    const evidence = [...finding.evidence, { ...finding.evidence[0], id: 'second', quote: '林澈没有拆信' }]
    const multi = { ...finding, evidence, explanation: finding.explanation + '「林澈没有拆信」', carriedReviewVersion: 'old' }
    const whole = { ...finding, id: 'report:whole', title: '节奏慢', explanation: '节奏慢', quotedText: undefined,
      evidence: [], authorNote: DEFAULT_INTENTIONAL_NOTE }
    const decisions = [multi, whole, { ...whole, id: 'continuity:local' }, { ...whole, chapterId: 'other' }]
    expect(activeDecisions(content, chapter.id, decisions)).toEqual([multi, whole])
    const { kept } = mergeDecisions(content, 'new', decisions, [], chapter.id)
    expect(kept[0]).not.toHaveProperty('carriedReviewVersion')
    expect(kept[0]).toMatchObject({ quotedText: '林澈没有拆信', evidence: [{ id: 'second', sourceVersionId: 'new', startOffset: 4 }] })
    expect(describeDecisions(content, chapter.id, kept).split('\n')[1]).toBe('- 节奏慢。')
  })

  it('没有有效决定时各段上下文和提示词逐字不变', () => {
    const { novel, chapter, finding } = setupDecision()
    chapter.content = '雨'.repeat(4200)
    const plain = buildChapterReviewInput(novel, chapter)
    const inactive = buildChapterReviewInput(novel, chapter, { reviewFindings: [finding] })
    for (const text of [...splitReviewChunks(chapter.content).map(part => part.text), '']) {
      const context = inactive.buildContext(text)
      expect(JSON.stringify(context)).toBe(JSON.stringify(plain.buildContext(text)))
      const prompt = buildContentReviewPrompt(context, chapter.chapterIndex)
      expect(prompt).toEqual(buildContentReviewPrompt(plain.buildContext(text), chapter.chapterIndex))
      expect(prompt[1].content).toContain(context.structuredState + '\n\n======== 待审查正文（第 3 章） ========\n' + text)
    }
  })
})
