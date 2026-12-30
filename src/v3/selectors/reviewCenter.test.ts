import { describe, expect, it, vi } from 'vitest'
import { deriveReviewCenter } from './reviewCenter'
import { buildChapterReviewSourceVersion } from '@/services/chapterReviewIdentity'
import { buildChapterReviewSignature } from '@/services/chapterReviewIdentity'
import { buildAnalysisSourceVersionId } from '@/services/reconstructionCandidates'
import { createChapterSourceBinding } from '@/services/derivedSources'
import type { Chapter, Novel } from '@/types/novel'
import type { CandidateChange, ReviewFinding } from '@/types/reconstruction'

const chapter = (over: Partial<Chapter> = {}): Chapter => ({ id: 'c1', volumeIndex: -1, chapterIndex: 0, title: '第一章', content: '正文内容', summary: '', wordCount: 4, status: 'writing', createdAt: '', updatedAt: '', ...over })
const novel = (chapters: Chapter[]): Novel => ({ id: 'n1', title: '测试', genre: '', subGenre: '', genreLabel: '', subGenreLabel: '', tags: [], targetWordCountMin: 1, targetWordCountMax: 2, currentWordCount: chapters.reduce((sum, row) => sum + row.wordCount, 0), writingStyle: {} as Novel['writingStyle'], writingMode: 'manual', settings: {} as Novel['settings'], outline: '', synopsis: '', volumes: [], chapters, characters: [], chatHistory: [], knowledgeBaseIds: [], eventLog: [], storyArcs: [], chapterPlans: [], storyStateProposals: [], dataPanels: [], dataPanelChanges: [], chapterLengthPolicy: { minWords: 1, targetWords: 5, maxWords: 100 }, status: 'writing', createdAt: '', updatedAt: '' })

describe('deriveReviewCenter', () => {
  it('opens a long unreviewed book without projecting every prompt, while checking stored reports and partial coverage', () => {
    const chapters = Array.from({ length: 200 }, (_, index) => chapter({ id: 'chapter-' + index, chapterIndex: index }))
    chapters[1].contentReviewSignature = buildChapterReviewSignature(chapters[1].content, 'previous-context')
    const signature = buildChapterReviewSignature(chapters[2].content, 'current-context')
    chapters[2].contentReviewCoverage = { signature, status: 'running', totalChunks: 1, completedChunks: 0,
      coveredCharacters: 0, totalCharacters: chapters[2].content.length, globalStatus: 'not-needed' }
    const contextVersion = vi.fn((_chapter: Chapter) => 'current-context')
    const result = deriveReviewCenter({ novel: novel(chapters), findings: [], candidates: [], impactReports: [], contextVersion,
      reviews: [{ id: 'stored', chapterId: chapters[1].id, sourceVersionId: buildChapterReviewSourceVersion(chapters[1].content, 'previous-context'),
        startedAt: '2026-11-13T00:00:00.000Z', deterministicChecksPassed: true, semanticChecksPassed: true,
        findings: [], candidateChanges: [], status: 'approved' }] })
    expect(result.rows).toHaveLength(200)
    expect(contextVersion.mock.calls.map(([row]) => row.id)).toEqual(['chapter-1', 'chapter-2'])
    expect(result.rows[0]).toMatchObject({ status: 'needs_review', reviewStale: false })
    expect(result.rows[1]).toMatchObject({ status: 'needs_review', reviewStale: true })
    expect(result.rows[2]).toMatchObject({ status: 'reviewing', coveragePercent: 0 })
  })

  it('groups chapters into review states and queue items', () => {
    const first = chapter(), second = chapter({ id: 'c2', chapterIndex: 1, content: '', wordCount: 0 })
    const result = deriveReviewCenter({ novel: novel([first, second]), findings: [], candidates: [], reviews: [], impactReports: [], contextVersion: () => 'ctx' })
    expect(result.rows.map(row => row.status)).toEqual(['needs_review', 'empty'])
    expect(result.queue[0]).toMatchObject({ kind: 'review', chapterId: 'c1' })
    expect(result.totals.needsReview).toBe(1)
  })

  it('marks a current review ready and keeps pending findings in the queue', () => {
    const row = chapter({ content: '足够的正文', wordCount: 5 })
    const version = buildChapterReviewSourceVersion(row.content, 'ctx')
    row.contentReviewSignature = buildChapterReviewSignature(row.content, 'ctx')
    row.contentReviewCoverage = { signature: row.contentReviewSignature, totalChunks: 1, completedChunks: 1, coveredCharacters: row.content.length, totalCharacters: row.content.length, globalStatus: 'not-needed', status: 'complete' }
    const result = deriveReviewCenter({ novel: novel([row]), findings: [], candidates: [], impactReports: [], contextVersion: () => 'ctx', reviews: [{ id: 'r', chapterId: row.id, sourceVersionId: version, startedAt: '2026-01-01', completedAt: '2026-01-02', deterministicChecksPassed: true, semanticChecksPassed: true, findings: [], candidateChanges: [], status: 'ready_to_finalize' }] })
    expect(result.rows[0].status).toBe('ready')
    expect(result.totals.reviewed).toBe(1)
  })

  it('does not show an old impact reason after the chapter is reviewed against the current context', () => {
    const row = chapter({ content: '设定更新后的正文', wordCount: 8 })
    const version = buildChapterReviewSourceVersion(row.content, 'ctx')
    row.contentReviewSignature = buildChapterReviewSignature(row.content, 'ctx')
    row.contentReviewCoverage = { signature: row.contentReviewSignature, totalChunks: 1, completedChunks: 1, coveredCharacters: row.content.length, totalCharacters: row.content.length, globalStatus: 'not-needed', status: 'complete' }
    const result = deriveReviewCenter({
      novel: novel([row]), findings: [], candidates: [], contextVersion: () => 'ctx',
      reviews: [{ id: 'current', chapterId: row.id, sourceVersionId: version, startedAt: '2026-01-01', completedAt: '2026-01-02', deterministicChecksPassed: true, semanticChecksPassed: true, findings: [], candidateChanges: [], status: 'ready_to_finalize' }],
      impactReports: [{ id: 'impact-1', novelId: 'n1', version: 1, createdAt: '2025-12-01', beforeVersion: 'before', afterVersion: 'after', changes: [], affected: [], mentions: [], reviewPolicy: 'all-written', reviewChapterIds: [row.id] }],
    })
    expect(result.rows[0].status).toBe('ready')
    expect(result.rows[0].invalidationReason).toBe('')
  })

  const reviewedChapter = (content: string, ctx: string, over: Partial<Chapter> = {}) => {
    const row = chapter({ content, wordCount: content.length, ...over })
    row.contentReviewSignature = buildChapterReviewSignature(content, ctx)
    row.contentReviewCoverage = { signature: row.contentReviewSignature, totalChunks: 1, completedChunks: 1, coveredCharacters: content.length, totalCharacters: content.length, globalStatus: 'not-needed', status: 'complete' }
    const review = { id: 'r-' + row.id, chapterId: row.id, sourceVersionId: buildChapterReviewSourceVersion(content, ctx), startedAt: '2026-01-01', completedAt: '2026-01-02', deterministicChecksPassed: true, semanticChecksPassed: true, findings: [], candidateChanges: [], status: 'ready_to_finalize' as const }
    return { row, review }
  }

  it('退回写作中的原因同时显示在章节和审校队列里', () => {
    const { row, review } = reviewedChapter('雨停了。', '旧资料', { chapterIndex: 1, summary: '雨停' })
    row.summarySource = createChapterSourceBinding(row, row.summary, 'author', review.completedAt)
    row.contentReviewSignature = ''
    row.contentReviewCoverage = undefined
    const first = chapter({ id: 'first', updatedAt: '2026-01-03' })
    const center = () => deriveReviewCenter({ novel: novel([first, row]), findings: [], candidates: [], reviews: [review], contextVersion: () => '新资料',
      impactReports: [{ id: 'impact', novelId: 'n1', version: 1, createdAt: '2026-01-03', beforeVersion: 'a', afterVersion: 'b',
        changes: [], affected: [], mentions: [], reviewPolicy: 'changed-inputs', reviewChapterIds: [row.id] }] })
    const result = center()
    expect(result.rows[1].invalidationReason).toBe('前面第 1 章改过，本章退回写作中，正文没变')
    expect(result.queue.find(item => item.chapterId === row.id)?.detail).toBe(result.rows[1].invalidationReason)
    first.updatedAt = review.completedAt
    expect(center().rows[1].invalidationReason).toBe('设定或资料改过，本章退回写作中，正文没变')
  })

  it('does not show coverage left over from an earlier version of the text as current', () => {
    const { row, review } = reviewedChapter('修改之前的正文', 'ctx')
    row.content = '修改之后的完全不同的正文内容'
    row.wordCount = row.content.length
    const result = deriveReviewCenter({ novel: novel([row]), findings: [], candidates: [], impactReports: [], contextVersion: () => 'ctx', reviews: [review] })
    expect(result.rows[0].coveragePercent).toBe(0)
    expect(result.rows[0].reviewStale).toBe(true)
    expect(result.rows[0].heat).toBe('stale')
  })

  it('separates a chapter that was never reviewed from one whose review has gone stale', () => {
    const never = chapter({ id: 'never', chapterIndex: 0, content: '从未审校的正文', wordCount: 7 })
    const { row: stale, review } = reviewedChapter('曾经审校过的正文', 'old-ctx', { id: 'stale', chapterIndex: 1 })
    const result = deriveReviewCenter({ novel: novel([never, stale]), findings: [], candidates: [], impactReports: [], contextVersion: () => 'new-ctx', reviews: [review] })
    expect(result.rows.map(row => row.reviewStale)).toEqual([false, true])
    expect(result.rows.map(row => row.heat)).toEqual(['drafting', 'stale'])
    expect(result.rows[0].status).toBe('needs_review')
    expect(result.rows[1].status).toBe('needs_review')
    expect(result.totals.needsReview).toBe(2)
    expect(result.totals.stale).toBe(1)
    expect(result.queue.map(item => item.title)).toEqual(['本章尚未审校', '审校已失效，需要重新审校'])
  })

  it('定稿章可以重审，不计入失效或待处理', () => {
    const { row, review } = reviewedChapter('已经定稿的正文', 'old-ctx', { status: 'finalized' })
    const result = deriveReviewCenter({ novel: novel([row]), findings: [], candidates: [], impactReports: [], contextVersion: () => 'new-ctx', reviews: [review] })
    expect(result.rows[0].status).toBe('finalized')
    expect(result.rows[0].reviewStale).toBe(false)
    expect(result.rows[0].heat).toBe('recheck')
    expect(result.rows[0].recheckReason).toBe('设定或资料改过')
    expect(result.rows[0].invalidationReason).toBe(result.rows[0].recheckReason)
    expect(result.queue).toEqual([])
    expect(result.totals.stale).toBe(0)
    expect(result.totals.needsReview).toBe(0)
  })

  it('可以重审的定稿章，没处理的意见仍在待处理里', () => {
    const { row, review } = reviewedChapter('已经定稿的正文', 'old-ctx', { status: 'finalized' })
    const finding: ReviewFinding = { id: 'left', chapterId: row.id, sourceVersionId: buildAnalysisSourceVersionId(row.content), type: 'style', severity: 'suggestion',
      title: '称呼', explanation: '前后称呼不一', evidence: [], blocksFinalization: false, status: 'open' }
    const result = deriveReviewCenter({ novel: novel([row]), findings: [finding], candidates: [], impactReports: [], contextVersion: () => 'new-ctx', reviews: [review] })
    expect(result.rows[0].heat).toBe('recheck')
    expect(result.queue.map(item => item.id)).toEqual(['finding:left'])
  })

  it('前章入典后说明重审原因，锁定章仍按原来的规则标记', () => {
    const first = chapter({ id: 'first', chapterIndex: 0, content: '' })
    const done = reviewedChapter('已经定稿。', 'old', { chapterIndex: 1, status: 'finalized' })
    const locked = reviewedChapter('已经锁定。', 'old', { id: 'locked', chapterIndex: 2, status: 'locked' })
    const result = deriveReviewCenter({ novel: novel([first, done.row, locked.row]), findings: [], candidates: [],
      reviews: [done.review, locked.review], impactReports: [], contextVersion: () => 'new',
      canonMutations: [{ id: 'm', novelId: 'n1', candidateId: 'k', chapterId: first.id, appliedAt: '2026-01-03', type: 'fact', summary: '收到信' }] })
    expect(result.rows[1]).toMatchObject({ heat: 'recheck', recheckReason: '前面改过', invalidationReason: '前面改过' })
    expect(result.rows[2]).toMatchObject({ heat: 'stale', reviewStale: true, recheckReason: '' })
    expect(result.totals.stale).toBe(1)
  })

  it('does not say a never-reviewed chapter was invalidated just because an impact report mentions it', () => {
    const never = chapter({ id: 'never', content: '从未审校的正文', wordCount: 7 })
    const { row: reviewed, review } = reviewedChapter('审校过的正文', 'old-ctx', { id: 'reviewed', chapterIndex: 1 })
    const impact = { id: 'impact-1', novelId: 'n1', version: 1 as const, createdAt: '2025-12-01', beforeVersion: 'before', afterVersion: 'after', changes: [], affected: [], mentions: [], reviewPolicy: 'all-written' as const, reviewChapterIds: ['never', 'reviewed'] }
    const result = deriveReviewCenter({ novel: novel([never, reviewed]), findings: [], candidates: [], impactReports: [impact], contextVersion: () => 'new-ctx', reviews: [review] })
    expect(result.rows[0].reviewStale).toBe(false)
    expect(result.rows[0].invalidationReason).toBe('尚未完成本章审校')
    expect(result.rows[1].reviewStale).toBe(true)
    expect(result.rows[1].invalidationReason).not.toBe('')
    expect(result.queue.find(item => item.chapterId === 'never')?.detail).toBe('尚未完成本章审校')
  })

  it('does not mark a current finalized chapter or an empty chapter stale', () => {
    const { row, review } = reviewedChapter('已经定稿的正文', 'ctx', { id: 'done', status: 'finalized' })
    const empty = chapter({ id: 'blank', chapterIndex: 1, content: '', wordCount: 0 })
    const planned = chapter({ id: 'plan', chapterIndex: 2, content: '', wordCount: 0, sceneNotes: [{ id: 's', title: '场景', summary: '' }] as unknown as Chapter['sceneNotes'] })
    const result = deriveReviewCenter({ novel: novel([row, empty, planned]), findings: [], candidates: [], impactReports: [], contextVersion: () => 'ctx', reviews: [review] })
    expect(result.rows.map(item => item.heat)).toEqual(['final', 'idea', 'outlined'])
    expect(result.totals.stale).toBe(0)
  })

  it('orders the queue by severity, then chapter, and labels each item with its real level and type', () => {
    const first = chapter({ id: 'a', chapterIndex: 0, content: '甲章正文内容', wordCount: 6 })
    const second = chapter({ id: 'b', chapterIndex: 1, content: '乙章正文内容', wordCount: 6 })
    const finding = (id: string, chapterId: string, severity: 'blocker' | 'warning' | 'suggestion', type: 'knowledge' | 'timeline' | 'pacing', title: string) => ({
      id, chapterId, type, severity, title, explanation: '说明', sourceVersionId: buildAnalysisSourceVersionId(chapterId === 'a' ? first.content : second.content),
      evidence: [], blocksFinalization: severity === 'blocker', status: 'open' as const,
    })
    const result = deriveReviewCenter({
      novel: novel([first, second]), candidates: [], reviews: [], impactReports: [], contextVersion: () => 'ctx',
      findings: [finding('f1', 'b', 'suggestion', 'pacing', '节奏问题'), finding('f2', 'b', 'blocker', 'knowledge', '知情问题'), finding('f3', 'a', 'warning', 'timeline', '时间问题')],
    })
    const findings = result.queue.filter(item => item.kind === 'finding')
    expect(findings.map(item => [item.level, item.chapterIndex, item.category])).toEqual([
      ['blocker', 1, '知情冲突'], ['warning', 0, '时间线'], ['suggestion', 1, '节奏'],
    ])
    expect(result.queue[result.queue.length - 1].kind).toBe('review')
  })

  it('counts how many chapters share a finding and quotes the text only while it is still there', () => {
    const chapters = ['a', 'b', 'c'].map((id, chapterIndex) => chapter({ id, chapterIndex, content: '今夜月明。明天有雨。' }))
    const finding = (id: string, chapterId: string, title: string, over: Partial<ReviewFinding> = {}): ReviewFinding => ({
      id, chapterId, type: 'continuity', severity: 'warning', title, explanation: '说明', evidence: [], quotedText: '今夜月明。',
      sourceVersionId: buildAnalysisSourceVersionId('今夜月明。明天有雨。'), blocksFinalization: false, status: 'open', ...over })
    chapters[1].content = '今夜无月。明天有雨。'
    const { queue } = deriveReviewCenter({ novel: novel(chapters), candidates: [], reviews: [], impactReports: [], contextVersion: () => 'ctx',
      findings: [finding('1', 'a', '天气 不符'), finding('2', 'a', '天气不符'), finding('3', 'b', '天气不符', { status: 'deferred' }),
        finding('4', 'c', '天气不符', { type: 'timeline' }), finding('5', 'c', '天气不符', { status: 'accepted' })] })
    expect(queue.filter(item => item.kind === 'finding').map(item => [item.id, item.repeats, item.quote, item.deferred])).toEqual([
      ['finding:1', 2, '今夜月明。', false], ['finding:2', 2, '今夜月明。', false],
      ['finding:3', 2, '', true], ['finding:4', 1, '今夜月明。', false],
    ])
  })

  it('不同标题的叙事质量批注仍按类别统计，旧存档也显示具体标题', () => {
    const chapters = [chapter(), chapter({ id: 'c2', chapterIndex: 1 })]
    const findings = chapters.map(({ id, content }, index): ReviewFinding => ({
      id, chapterId: id, type: 'style', severity: 'warning', title: index ? '两处明显错别字' : '叙事质量',
      explanation: index ? '[叙事质量] 两处明显错别字\n说明二' : '[叙事质量] 海风描写明显重复\n**说明一**',
      evidence: [], sourceVersionId: buildAnalysisSourceVersionId(content), blocksFinalization: false, status: 'open',
    }))
    const { queue } = deriveReviewCenter({ novel: novel(chapters), findings, candidates: [], reviews: [], impactReports: [], contextVersion: () => 'ctx' })
    expect(queue.filter(item => item.kind === 'finding')).toMatchObject([
      { title: '海风描写明显重复', detail: '说明一', repeats: 2 },
      { title: '两处明显错别字', detail: '说明二', repeats: 2 },
    ])
  })

  it('shows readable event titles for causality candidates without exposing serialized IDs', () => {
    const row = chapter({ content: '火灾导致盐价上涨', wordCount: 8 })
    const data = novel([row])
    data.eventLog = [
      { id: 'event-fire', chapterIndex: 0, title: '盐仓失火', description: '', characters: [], type: '主线', timestamp: '' },
      { id: 'event-price', chapterIndex: 0, title: '盐价上涨', description: '', characters: [], type: '主线', timestamp: '' },
    ]
    const candidate: CandidateChange = {
      id: 'cause-candidate', novelId: data.id, chapterId: row.id, type: 'event_causality',
      proposedValue: JSON.stringify({ fromEventId: 'event-fire', toEventId: 'event-price', relation: 'causes', explanation: '火灾导致盐价上涨' }),
      evidence: [], status: 'proposed', createdAt: '', updatedAt: '',
    }
    const malformed = { ...candidate, id: 'malformed-candidate', proposedValue: '{"fromEventId":"internal-event-id"' }

    const result = deriveReviewCenter({ novel: data, findings: [], candidates: [candidate, malformed], reviews: [], impactReports: [], contextVersion: () => 'ctx' })
    const detail = result.queue.find(item => item.kind === 'candidate')?.detail || ''
    const malformedDetail = result.queue.find(item => item.id === 'candidate:malformed-candidate')?.detail || ''

    expect(detail).toContain('盐仓失火')
    expect(detail).toContain('盐价上涨')
    expect(detail).toContain('导致')
    expect(detail).not.toContain('event-fire')
    expect(detail).not.toContain('event-price')
    expect(detail).not.toContain('fromEventId')
    expect(malformedDetail).toBe('候选内容无法解析，请在写作台核对。')
    expect(malformedDetail).not.toContain('internal-event-id')
  })
})
