import { describe, expect, it } from 'vitest'
import { chapterDot, deriveChapterPendingCanon, deriveChapterWorkflow, derivePreviousChapterPendingCanon, finalizedRecheckReason, type ChapterWorkflowInput } from './chapterWorkflow'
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
