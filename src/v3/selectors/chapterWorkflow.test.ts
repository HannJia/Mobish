import { describe, expect, it, vi } from 'vitest'
import { chapterDot, deriveChapterPendingCanon, deriveChapterWorkflow, derivePreviousChapterPendingCanon, finalizedRecheckReason,
  reopenedChapter, reopenedChapterIds, reopenedText, type ChapterWorkflowInput } from './chapterWorkflow'
import { createChapterSourceBinding } from '@/services/derivedSources'
import * as versions from '@/services/reconstructionCandidates'
import { buildAnalysisSourceVersionId } from '@/services/reconstructionCandidates'
import { buildChapterReviewSignature, buildChapterReviewSourceVersion } from '@/services/chapterReviewIdentity'
import type { Chapter } from '@/types/novel'
import type { CandidateChange, ChapterReview, ReviewFinding } from '@/types/reconstruction'

const content = '雨下了一夜。'
const chapter = (over: Partial<Chapter> = {}): Chapter => ({ id: 'c1', volumeIndex: -1, chapterIndex: 0, title: '一', content, summary: '', wordCount: 6,
  status: 'writing', createdAt: '', updatedAt: '', ...over })
const input = (over: Partial<ChapterWorkflowInput> = {}): ChapterWorkflowInput => ({
  chapter: chapter(), content, contextVersion: 'ctx',
  hasPlan: true, storyTimeKnown: true, findings: [], candidates: [], hasPendingRevision: false, ...over })
const review = (over: Partial<ChapterReview> = {}) => ({ id: 'r', chapterId: 'c1', sourceVersionId: buildChapterReviewSourceVersion(content, 'ctx'),
  startedAt: '', deterministicChecksPassed: true, semanticChecksPassed: true, findings: [], candidateChanges: [], status: 'ready_to_finalize', ...over }) as ChapterReview
const blocker: ReviewFinding = { id: 'f', type: 'continuity', severity: 'blocker', title: '', explanation: '', chapterId: 'c1', evidence: [],
  blocksFinalization: true, status: 'open', sourceVersionId: buildAnalysisSourceVersionId(content) }
const candidate = (type: CandidateChange['type'], over: Partial<CandidateChange> = {}): CandidateChange => ({
  id: type, novelId: 'n1', chapterId: 'c1', type, status: 'proposed', sourceVersionId: buildAnalysisSourceVersionId(content),
  proposedValue: '{}', evidence: [], createdAt: '', updatedAt: '', ...over,
})

describe('deriveChapterWorkflow', () => {
  it('derives idea / outlined for empty chapters', () => {
    expect(deriveChapterWorkflow(input({ content: '', chapter: chapter({ content: '' }), hasPlan: false })).status).toBe('idea')
    expect(deriveChapterWorkflow(input({ content: '', chapter: chapter({ content: '' }) })).status).toBe('outlined')
  })
  it('treats a review without matching coverage as not current', () => {
    const wf = deriveChapterWorkflow(input({ latestReview: review() }))
    expect(wf.reviewCurrent).toBe(false)
    expect(wf.status).toBe('drafting')
    expect(wf.primary).toBe('complete')
  })
  it('只在覆盖记录可能匹配时读取上下文；进度和可定稿状态仍分别校验', () => {
    const signature = buildChapterReviewSignature(content, 'ctx')
    const covered = chapter({ contentReviewSignature: signature, contentReviewCoverage: {
      signature, totalChunks: 1, completedChunks: 1, coveredCharacters: content.length, totalCharacters: content.length,
      globalStatus: 'not-needed', status: 'complete',
    } })
    const withoutContext = (over: Partial<ChapterWorkflowInput>) =>
      deriveChapterWorkflow({ ...input({ latestReview: review(), ...over }), get contextVersion(): string { throw new Error('不应生成审校上下文') } })
    expect(withoutContext({}).reviewCurrent).toBe(false)
    expect(withoutContext({ chapter: covered, content: content + '改' }).coverage).toBeNull()
    const matched = input({ chapter: covered, latestReview: review() })
    expect(deriveChapterWorkflow(matched)).toMatchObject({ reviewCurrent: true, status: 'ready_to_finalize' })
    expect(deriveChapterWorkflow({ ...matched, contextVersion: 'changed' })).toMatchObject({ reviewCurrent: false, coverage: null })
    expect(deriveChapterWorkflow({ ...matched, content: '雪' + content.slice(1) }).coverage).toBeNull()
    expect(deriveChapterWorkflow({ ...matched, latestReview: review({ sourceVersionId: 'old' }) }).reviewCurrent).toBe(false)
    expect(deriveChapterWorkflow({ ...matched, latestReview: undefined })).toMatchObject({ reviewCurrent: false, coverage: { completed: 1 } })
    Object.assign(covered.contentReviewCoverage!, { status: 'running', completedChunks: 0, coveredCharacters: 0 })
    expect(deriveChapterWorkflow(matched)).toMatchObject({ reviewCurrent: false, status: 'reviewing', coverage: { completed: 0 } })
  })
  it('全章审校使用当前批注，区分直接通过、建议、有意设计和未通过原因', () => {
    const signature = buildChapterReviewSignature(content, 'ctx')
    const covered = chapter({ contentReviewSignature: signature, contentReviewCoverage: {
      signature, totalChunks: 1, completedChunks: 1, coveredCharacters: content.length, totalCharacters: content.length,
      globalStatus: 'not-needed', status: 'complete',
    } })
    const gate = (over: Partial<ChapterReview>, findings: ReviewFinding[] = []) =>
      deriveChapterWorkflow(input({ chapter: covered, latestReview: review({ semanticChecksPassed: false, ...over }), findings }))
        .gate.find(row => row.key === 'review')
    expect(gate({ semanticChecksPassed: true })?.detail).toBe('当前正文已审校通过')
    expect(gate({ adviceOnly: true })?.detail).toBe('已审校，只有建议，没有必改问题')
    expect(gate({ adviceOnly: true, deterministicChecksPassed: false })?.detail).toBe('自动检查发现问题，请先修改正文后重审。')
    expect(gate({})).toMatchObject({ state: 'block', detail: '审校报告没有写清必改问题，请重审本章。' })
    const required = { requiredFindingIds: [blocker.id], findings: [blocker] }
    expect(gate(required, [{ ...blocker, status: 'intentional' }])).toMatchObject({ state: 'ok', detail: '作者确认保留 1 处有意设计' })
    expect(gate(required, [{ ...blocker, status: 'accepted' }])).toMatchObject({ state: 'block', detail: expect.stringContaining('1 条必改问题') })
    expect(gate(required)?.state).toBe('block')
    expect(gate({ requiredFindingIds: [] })?.state).toBe('block')
  })
  it('counts only current-version blockers and pending candidates', () => {
    const wf = deriveChapterWorkflow(input({ findings: [blocker, { ...blocker, id: 'old', sourceVersionId: 'x' }],
      candidates: [{ id: 'k', status: 'proposed', sourceVersionId: buildAnalysisSourceVersionId(content) } as never, { id: 'k2', status: 'proposed', sourceVersionId: 'x' } as never] }))
    expect(wf.blockers.map(f => f.id)).toEqual(['f'])
    expect(wf.pendingCandidates).toHaveLength(1)
    expect(wf.gate.find(g => g.key === 'candidates')?.state).toBe('block')
  })
  it('marks unsaved edits and finalized chapters', () => {
    expect(deriveChapterWorkflow(input({ content: content + '又' })).saved).toBe(false)
    const done = deriveChapterWorkflow(input({ chapter: chapter({ status: 'finalized' }) }))
    expect(done.status).toBe('finalized')
    expect(done.primary).toBeNull()
  })
  it('定稿后正文被替换过、故事变化还按旧正文记着时，可以再完成一次来重新提取', () => {
    const finalized = chapter({ status: 'finalized' }), old = candidate('fact', { status: 'accepted', sourceVersionId: 'old-body' })
    expect(deriveChapterWorkflow(input({ chapter: finalized, candidates: [old] }))).toMatchObject({ status: 'finalized', storyOutdated: true, primary: 'complete' })
    // 已经按现在的正文核对过、从没入过典、锁定的章都不用。
    expect(deriveChapterWorkflow(input({ chapter: finalized, candidates: [old, candidate('fact', { id: 'now', status: 'accepted' })] }))).toMatchObject({ storyOutdated: false, primary: null })
    expect(deriveChapterWorkflow(input({ chapter: finalized, candidates: [{ ...old, status: 'rejected' }] })).primary).toBeNull()
    expect(deriveChapterWorkflow(input({ chapter: chapter({ status: 'locked' }), candidates: [old] })).primary).toBeNull()
  })
  it('offers finalize once the chapter is completed with pending candidates', () => {
    expect(deriveChapterWorkflow(input({ chapter: chapter({ status: 'completed' }) })).primary).toBe('finalize')
  })
})

describe('定稿后可以重审', () => {
  it('先看本章正文，再看前章的修改和入典时间', () => {
    const completedAt = '2026-01-02', appliedAt = '2026-01-03'
    const first = chapter({ id: 'first', updatedAt: completedAt })
    const current = chapter({ status: 'finalized', chapterIndex: 1, updatedAt: appliedAt })
    const later = chapter({ id: 'later', chapterIndex: 2, updatedAt: appliedAt })
    const novel = { chapters: [later, current, first] }, latest = review({ completedAt })
    expect(finalizedRecheckReason(novel, current, false, latest, [
      { chapterId: first.id, appliedAt: completedAt }, { chapterId: current.id, appliedAt }, { chapterId: later.id, appliedAt },
    ])).toBe('设定或资料改过')
    expect(finalizedRecheckReason(novel, current, false, latest, [{ chapterId: first.id, appliedAt }])).toBe('前面改过')
    first.updatedAt = appliedAt
    expect(finalizedRecheckReason(novel, current, false, latest, [])).toBe('前面改过')
    current.content += '雨停了。'
    expect(finalizedRecheckReason(novel, current, false, latest, [])).toBe('正文替换过')
  })

  it('只提示有正文、审校过且审校已失效的定稿章', () => {
    const row = chapter({ status: 'finalized' }), novel = { chapters: [row] }
    expect(finalizedRecheckReason(novel, row, true, review(), [])).toBe('')
    expect(finalizedRecheckReason(novel, row, false, undefined, [])).toBe('')
    expect(finalizedRecheckReason(novel, { ...row, content: ' ' }, false, review(), [])).toBe('')
    expect(finalizedRecheckReason(novel, { ...row, status: 'locked' }, false, review(), [])).toBe('')
    expect(finalizedRecheckReason(novel, { ...row, status: 'completed' }, false, review(), [])).toBe('')
    expect(chapterDot(row)).toBe('recheck')
    expect(chapterDot({ ...row, contentReviewSignature: 'current' })).toBe('done')
    expect(chapterDot({ ...row, content: ' ' })).toBe('done')
    expect(chapterDot({ ...row, status: 'locked' })).toBe('lock')
  })
})

describe('退回写作中', () => {
  const completedAt = '2026-01-02', createdAt = '2026-01-03'
  function summarized(id: string, chapterIndex: number) {
    const row = chapter({ id, chapterIndex, summary: '下雨了。' })
    row.summarySource = createChapterSourceBinding(row, row.summary, 'author', completedAt)
    return row
  }
  const row = summarized('c1', 3), latest = review({ completedAt })
  const reports = [{ createdAt, reviewChapterIds: [row.id] }]

  it('只认正文、总结和最近一次已结束的审校都匹配，且后来受影响的章', () => {
    const novel = { chapters: [row] }
    expect(reopenedChapter(novel, row, latest, reports)).toEqual({ earlier: [] })
    expect(reopenedChapter(novel, { ...row, status: 'completed' }, latest, reports)).toBeNull()
    expect(reopenedChapter(novel, { ...row, content: ' ' }, latest, reports)).toBeNull()
    expect(reopenedChapter(novel, { ...row, contentReviewSignature: '有效' }, latest, reports)).toBeNull()
    expect(reopenedChapter(novel, { ...row, summary: '换了总结' }, latest, reports)).toBeNull()
    expect(reopenedChapter(novel, row, undefined, reports)).toBeNull()
    expect(reopenedChapter(novel, row, review(), reports)).toBeNull()
    expect(reopenedChapter(novel, row, { ...latest, status: 'failed' }, reports)).toBeNull()
    expect(reopenedChapter(novel, row, { ...latest, sourceVersionId: '旧正文' }, reports)).toBeNull()
    expect(reopenedChapter(novel, row, latest, [{ createdAt: completedAt, reviewChapterIds: [row.id] },
      { createdAt, reviewChapterIds: ['其他章'] }])).toBeNull()
  })

  it('前章只刷新时间而正文总结未变不算改过', () => {
    const earlier = summarized('earlier', 0)
    earlier.updatedAt = createdAt
    const current = summarized('current', 1)
    const novel = { chapters: [earlier, current] }
    const latest = review({ chapterId: current.id, completedAt })
    const reports = [{ createdAt, reviewChapterIds: [current.id] }]
    expect(reopenedChapter(novel, current, latest, reports)).toEqual({ earlier: [] })
    expect(finalizedRecheckReason(novel, { ...current, status: 'finalized' }, false, latest)).toBe('设定或资料改过')
    expect(reopenedChapter(novel, current, latest, reports, [{ chapterId: earlier.id, appliedAt: createdAt }])).toEqual({ earlier: [0] })
  })

  it('正文变了或总结之后重写仍算前章改过', () => {
    const changedBody = summarized('changed-body', 0)
    changedBody.updatedAt = createdAt
    changedBody.content += '正文改了。'
    const rewrittenSummary = summarized('rewritten-summary', 1)
    rewrittenSummary.updatedAt = createdAt
    rewrittenSummary.summarySource = createChapterSourceBinding(rewrittenSummary, rewrittenSummary.summary, 'author', createdAt)
    const current = summarized('current', 2)
    const novel = { chapters: [changedBody, rewrittenSummary, current] }
    const latest = review({ chapterId: current.id, completedAt })
    expect(reopenedChapter(novel, current, latest, [{ createdAt, reviewChapterIds: [current.id] }]))
      .toEqual({ earlier: [0, 1] })
  })

  it('前面的章内容没变时，正文指纹只算一次', () => {
    const chapters = Array.from({ length: 40 }, (_, index) => {
      const item = chapter({ id: `c${index}`, chapterIndex: index, content: `第${index}章正文`, summary: `第${index}章总结`,
        updatedAt: index < 20 ? createdAt : '' })
      item.summarySource = createChapterSourceBinding(item, item.summary, 'author', completedAt)
      return item
    })
    const earlierBodies = new Set(chapters.slice(0, 20).map(item => item.content))
    const version = vi.spyOn(versions, 'buildAnalysisSourceVersionId')
    for (const current of chapters.slice(20)) {
      const latest = review({ chapterId: current.id,
        sourceVersionId: buildChapterReviewSourceVersion(current.content, 'ctx'), completedAt })
      expect(reopenedChapter({ chapters }, current, latest, [{ createdAt, reviewChapterIds: [current.id] }]))
        .toEqual({ earlier: [] })
    }
    const earlierCalls = version.mock.calls.filter(([value]) => earlierBodies.has(value))
    expect([...earlierBodies].map(body => earlierCalls.filter(([value]) => value === body).length))
      .toEqual(Array(20).fill(1))

    chapters[0].content += '改过。'
    const current = chapters[20]
    const latest = review({ chapterId: current.id,
      sourceVersionId: buildChapterReviewSourceVersion(current.content, 'ctx'), completedAt })
    expect(reopenedChapter({ chapters }, current, latest, [{ createdAt, reviewChapterIds: [current.id] }]))
      .toEqual({ earlier: [0] })
    version.mockRestore()
  })

  it('按章序合并前章修改和入典，超过五章只写总数', () => {
    const first = summarized('first', 0)
    first.updatedAt = createdAt
    const third = chapter({ id: 'third', chapterIndex: 2, updatedAt: createdAt })
    const novel = { chapters: [row, third, first, chapter({ id: 'later', chapterIndex: 4, updatedAt: createdAt })] }
    expect(reopenedChapter(novel, row, latest, reports)).toEqual({ earlier: [2] })
    const result = reopenedChapter(novel, row, latest, reports, [third, first, row].map(item => ({ chapterId: item.id, appliedAt: createdAt })))
    expect(result).toEqual({ earlier: [0, 2] })
    expect(reopenedText(result!)).toBe('前面第 1、3 章改过，本章退回写作中，正文没变')
    expect(reopenedText({ earlier: [0, 1, 2, 3, 4, 5] })).toBe('前面 6 章改过，本章退回写作中，正文没变')
    expect(reopenedText({ earlier: [] })).toBe('设定或资料改过，本章退回写作中，正文没变')
  })

  it('按每章最近一次审校的时间判断，不读更早的影响范围', () => {
    const second = summarized('second', 1), third = summarized('third', 2)
    const reviews = [review({ chapterId: second.id, completedAt: createdAt }), latest,
      review({ chapterId: second.id, completedAt }), review({ chapterId: third.id, completedAt }),
      review({ chapterId: third.id, startedAt: createdAt, status: 'running' })]
    const ids = reopenedChapterIds({ chapters: [row, second, third] }, reviews, [
      { createdAt: '2026-01-01', get reviewChapterIds(): string[] { throw new Error('不应读取旧记录') } },
      { createdAt, reviewChapterIds: [row.id, second.id, third.id] },
    ])
    expect(ids).toEqual(new Set([row.id]))
  })

  it('没有候选章时不算正文版本', () => {
    const chapters = [chapter(), { ...row, contentReviewSignature: '有效' }, { ...row, status: 'completed' as const }]
    const version = vi.spyOn(versions, 'buildAnalysisSourceVersionId')
    expect(reopenedChapterIds({ chapters }, [latest], reports)).toEqual(new Set())
    expect(version).not.toHaveBeenCalled()
    version.mockRestore()
  })
})

describe('pending canon reminders', () => {
  it('has no reminder when candidates are settled, stale, or owned by another chapter or book', () => {
    const settled = (['accepted', 'edited', 'merged', 'rejected', 'stale'] as const).map(status => candidate('state', { status, id: status }))
    expect(deriveChapterPendingCanon('n1', chapter(), [...settled, candidate('fact', { sourceVersionId: 'other-body' }),
      candidate('timeline', { chapterId: 'other-chapter' }), candidate('knowledge', { novelId: 'other-book' })]))
      .toEqual({ chapterId: 'c1', total: 0, byType: [], summary: '', route: null })
    expect(deriveChapterPendingCanon('n1', chapter(), []).summary).toBe('')
  })

  it('groups distinct changes for the previous chapter and links directly to its writing desk', () => {
    const current = chapter({ id: 'c3', chapterIndex: 2 })
    const book = { id: 'n1', chapters: [current, chapter()] }
    const character = candidate('fact', { proposedValue: '{"kind":"character","name":"林澈"}' })
    const reminder = derivePreviousChapterPendingCanon(book, current.id, [character, character, candidate('relationship'),
      candidate('knowledge', { status: 'deferred', sourceVersionId: undefined }), candidate('foreshadowing'),
      candidate('state', { chapterId: current.id })])
    expect(reminder).toEqual({ chapterId: 'c1', total: 4, byType: [
      { type: 'character', label: '人物', count: 1 }, { type: 'relationship', label: '关系', count: 1 },
      { type: 'knowledge', label: '知情状态', count: 1 }, { type: 'foreshadowing', label: '伏笔', count: 1 },
    ], summary: '上一章还有 4 条人物/关系/知情状态/伏笔变化未确认入典。确认后，AI 可在后续写作中参考。',
    route: { name: 'V3Write', params: { novelId: 'n1', chapterId: 'c1' }, query: { tab: 'candidate' } } })
    expect(derivePreviousChapterPendingCanon(book, 'c1', [])).toBeNull()
  })
})
