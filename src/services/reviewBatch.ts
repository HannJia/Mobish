import { applySkillInstructions, type AiRequestLifecycle } from './ai'
import type { ModelConfig } from '@/stores/config'
import type { Chapter, Novel } from '@/types/novel'
import { breakdownRequestEstimate, breakdownUsage } from './bookBreakdownAnalysis'
import { buildChapterReviewInput, type ChapterReviewSources } from './chapterReviewInput'
import { splitReviewChunks } from './chapterReviewCheckpoint'
import { reviewOutputTokens } from './chapterReview'
import { buildContentReviewPrompt } from './prompts'
import { recordRequestOverhead, requestOverhead } from './requestOverhead'
import { canReserve } from './runRecord'

/** 一轮批量审校的上限和用量。断点存在章节里，这里只记账，丢了也不会重复审校。 */
export interface ReviewBatch { calls: number; callLimit: number; tokens: number; tokenLimit: number; finished: boolean }

const STORAGE_KEY = 'mojian-review-batch-v1'

function readBatches(): Record<string, ReviewBatch> {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') || {} } catch { return {} }
}

export function loadReviewBatch(novelId: string): ReviewBatch | undefined {
  const batch = readBatches()[novelId]
  return batch && [batch.calls, batch.callLimit, batch.tokens, batch.tokenLimit].every(n => Number.isSafeInteger(n) && n >= 0) ? batch : undefined
}

export function saveReviewBatch(novelId: string, batch: ReviewBatch) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...readBatches(), [novelId]: batch }))
}

/** resumable：已存的分段进度仍对应当前正文和审校依据，可以接着用；依据变了就要整章重审。 */
export interface ReviewTarget { chapter: Chapter; resumable: boolean }

/** 本章还要请求几次。 */
function remainingCalls({ chapter, resumable }: ReviewTarget) {
  const total = splitReviewChunks(chapter.content).length
  const saved = resumable ? chapter.contentReviewCoverage?.checkpoint : undefined
  return Math.max(0, total + Number(total > 1) - (saved ? saved.chunks.length + Number(!!saved.globalReport) : 0))
}

/** 按第一章的实际提示词推算每次请求，避免为了预估把整本书各拼一遍。 */
export function estimateReviewBatch(novel: Novel, targets: ReviewTarget[], model: ModelConfig, skill: string, sources: ChapterReviewSources) {
  // 超出分段上限的章会在审校时单独报错，不影响其余章节的预估。
  const calls = targets.reduce((sum, target) => { try { return sum + remainingCalls(target) } catch { return sum + 1 } }, 0)
  const first = targets.find(({ chapter }) => { try { return splitReviewChunks(chapter.content) } catch { return false } })?.chapter
  if (!first) return { calls, tokens: 0 }
  const text = splitReviewChunks(first.content)[0].text
  const input = buildChapterReviewInput(novel, first, sources)
  const messages = applySkillInstructions(buildContentReviewPrompt(input.buildContext(text), first.chapterIndex, input.styleText), skill)
  return { calls, tokens: calls * (breakdownRequestEstimate(messages, reviewOutputTokens(model)).charged + requestOverhead(model.id)) }
}

/** 每次请求前先预留额度并记下，收到回复后换成实际用量。中断的请求保留预留值。 */
export function reviewBatchLifecycle(novelId: string, onChange: (batch: ReviewBatch) => void): AiRequestLifecycle {
  let before: ReviewBatch, sent: ReturnType<typeof breakdownRequestEstimate>, modelId = ''
  const save = (batch: ReviewBatch) => { saveReviewBatch(novelId, batch); onChange(batch) }
  return {
    async beforeRequest({ messages, maxTokens, model }) {
      modelId = model.id
      before = loadReviewBatch(novelId)!
      sent = breakdownRequestEstimate(messages, maxTokens ?? model.maxTokens)
      const charged = sent.charged + requestOverhead(modelId)
      if (!canReserve(before, charged)) {
        throw new Error('已到本轮上限（调用 ' + before.calls + ' / ' + before.callLimit + ' 次，下一次需预留 ' + charged.toLocaleString() + ' Token）。')
      }
      save({ ...before, calls: before.calls + 1, tokens: before.tokens + charged })
    },
    async afterRequest({ result }) {
      if (!result?.usage) return
      const usage = breakdownUsage(result, sent)
      if (!usage.estimated) recordRequestOverhead(modelId, sent.input, usage.input)
      save({ ...before, calls: before.calls + 1, tokens: before.tokens + usage.charged })
    },
  }
}
