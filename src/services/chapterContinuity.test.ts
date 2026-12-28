import { describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { characterStateFixture } from '@/test/characterStateFixture'
import type { ModelConfig } from '@/stores/config'
import type { Chapter, Novel } from '@/types/novel'
import { callAI } from './ai'
import { replaceAdjacentFindings } from './adjacentFindings'
import { reviewAdjacentChapters } from './chapterContinuity'
import { buildChapterReviewInput, buildChapterReviewSubmission } from './chapterReviewInput'
import { saveChapterReviewSnapshot } from './chapterReviewTransactions'

vi.mock('./ai', () => ({ callAI: vi.fn() }))

const model = { id: 'review' } as ModelConfig
const before = { id: 'c1', chapterIndex: 0, content: '顾青一转身。\n陆三爷正站在库房后门口。' } as Chapter
const after = { id: 'c2', chapterIndex: 1, content: '昨夜库房里没有别人来过。\n顾青锁好门就回去睡了。' } as Chapter
const finding = {
  title: '陆三爷是否来过', explanation: '顾青看到了陆三爷，后文却说无人来过。', suggestedFix: '交代两人在后门的相遇。',
  endingQuote: '陆三爷正站在库房后门口。', openingQuote: '昨夜库房里没有别人来过。',
}

describe('章与章衔接审校', () => {
  it('优先核对前章最后一幕，区分省略与否认', async () => {
    vi.mocked(callAI).mockResolvedValueOnce({ content: '{"findings":[]}' })
    await reviewAdjacentChapters(before, after, model)
    const prompt = vi.mocked(callAI).mock.lastCall![0].messages[0].content
    expect(prompt).toContain('lastScene 写前章最后一幕')
    expect(prompt).toContain('有人在场却说没人来过')
    expect(prompt).toContain('能勉强解释也算')
    expect(prompt).toContain('略过不提、换场或隔了一段时间，不算接不上')
    expect(prompt).toContain('只引一句，不跨段')
  })

  it('把两处原句作为后章批注的依据', async () => {
    vi.mocked(callAI).mockResolvedValueOnce({ content: JSON.stringify({ findings: [finding] }) })
    expect(await reviewAdjacentChapters(before, after, model)).toMatchObject([{
      chapterId: after.id, type: 'continuity', title: finding.title, quotedText: finding.openingQuote,
      evidence: [{ sourceId: before.id, quote: finding.endingQuote }, { sourceId: after.id, quote: finding.openingQuote }],
    }])
  })

  it('引文和原文对不上时报错', async () => {
    vi.mocked(callAI).mockResolvedValueOnce({ content: JSON.stringify({ findings: [{ ...finding, endingQuote: '后门口空无一人。' }] }) })
    await expect(reviewAdjacentChapters(before, after, model)).rejects.toThrow('审校引文无法在本次读取范围内唯一定位')
  })
})

describe('重新检查衔接', () => {
  const otherEnding = { ...finding, endingQuote: '顾青一转身。' }
  const otherOpening = { ...finding, openingQuote: '顾青锁好门就回去睡了。' }

  async function check(first: Chapter, second: Chapter, ...findings: (typeof finding)[]) {
    vi.mocked(callAI).mockResolvedValueOnce({ content: JSON.stringify({ findings }) })
    return reviewAdjacentChapters(first, second, model)
  }

  it('全章审校只清掉原句已变且未经处理的衔接意见', async () => {
    setActivePinia(createPinia())
    const { novel } = characterStateFixture()
    const [first, second] = novel.chapters
    first.content = before.content
    second.content = after.content
    const [intentional, rejected, outdated] = await check(first, second, finding, otherEnding, otherOpening)
    intentional.status = 'intentional'
    intentional.authorNote = '顾青在说谎'
    rejected.status = 'rejected'
    first.content = first.content.replace(finding.endingQuote, '后门口站着两个人。')
    const [current] = await check(first, second, { ...finding, endingQuote: '后门口站着两个人。' })
    const workspace = { reviewFindings: [intentional, rejected, outdated, current], candidates: [], canonMutations: [] }
    const input = buildChapterReviewInput(novel, second, workspace)
    const length = second.content.length
    const submission = buildChapterReviewSubmission(input, '总体判断：可通过\n必改数量：0', {
      signature: input.signature, status: 'complete', globalStatus: 'not-needed',
      totalChunks: 1, completedChunks: 1, totalCharacters: length, coveredCharacters: length,
    }, [], [], novel.createdAt)
    const save = () => saveChapterReviewSnapshot({ novel, workspace }, submission, novel.createdAt)
    const { review } = save()
    expect(workspace.reviewFindings).toEqual([intentional, rejected, current])
    expect(review.findings).toEqual([])
    expect(review.status).toBe('ready_to_finalize')
    expect(review.requiredFindingIds).toBeUndefined()
    expect(save().changed).toBe(false)
  })

  it('改过开头就去掉旧意见，处理过的问题再查出来也要重新看', async () => {
    const saved = await check(before, after, finding, otherEnding, otherOpening)
    saved[1].status = 'deferred'
    saved[2].status = 'accepted'
    const changed = { ...after, content: after.content.replace(finding.openingQuote, '库房里熄了灯。') }
    const novel = { chapters: [before, changed] } as Novel
    const result = await check(before, changed, otherOpening)
    expect(replaceAdjacentFindings(novel, saved, before, changed, result)).toEqual(result)
  })

  it('正文没改，重报的保留处理状态，漏报的仍然保留', async () => {
    const novel = { chapters: [before, after] } as Novel
    const [first, second] = await check(before, after, finding, otherOpening)
    first.status = 'deferred'
    const result = await check(before, after, { ...finding, title: '后门有人' })
    expect(replaceAdjacentFindings(novel, [first, second], before, after, result)).toEqual([first, second])
  })

  it('前章改过后，只有两处原句都相同才带上有意设计和作者说明', async () => {
    const [old] = await check(before, after, finding)
    old.status = 'intentional'
    old.authorNote = '顾青在说谎'
    const changed = { ...before, content: '门响了。' + before.content }
    const novel = { chapters: [changed, after] } as Novel
    const result = await check(changed, after, finding, otherEnding, otherOpening)
    expect(replaceAdjacentFindings(novel, [old], changed, after, result)).toEqual([
      { ...result[0], status: 'intentional', authorNote: old.authorNote }, result[1], result[2],
    ])
  })

  it('检查结果为空也只清理这一对，保留其他章节对和普通意见的顺序', async () => {
    const [old] = await check(before, after, finding)
    const [left] = await check({ ...before, id: 'c0' }, after, finding)
    const [right] = await check(before, { ...after, id: 'c3' }, finding)
    const ordinary = { ...old, id: 'report:1', evidence: [] }
    const changed = { ...after, content: '天亮了。' }
    const novel = { chapters: [before, changed] } as Novel
    expect(replaceAdjacentFindings(novel, [left, old, ordinary, right], before, changed, [])).toEqual([left, ordinary, right])
  })
})
