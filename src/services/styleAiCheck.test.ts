import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelConfig } from '@/stores/config'
import { callAI, type ChatCompletionResult } from './ai'
import { breakdownRequestEstimate } from './bookBreakdownAnalysis'
import { buildAnalysisSourceVersionId } from './reconstructionCandidates'
import { estimateStyleAiCheck, runStyleAiCheck } from './styleAiCheck'

vi.mock('./ai', () => ({ callAI: vi.fn() }))

const request = vi.mocked(callAI)
const model = {} as ModelConfig
const options = { model, chapterId: 'c1', styleRules: '保留对白中的改口。' }
const finding = { paragraph: 1, category: '套话', quote: '不禁', reason: '后面的动作已经体现反应。', suggestion: '可以直接写动作。', severity: 'hint' }

function response(content: string, finishReason = 'stop'): ChatCompletionResult {
  return { content, finishReason } as ChatCompletionResult
}

beforeEach(() => request.mockReset())

describe('styleAiCheck', () => {
  it('每批最多八段，估算基于实际消息，首尾附只读上下文', async () => {
    const content = Array.from({ length: 9 }, (_, index) => `第${index}段`).join('\n')
    const paragraphIndexes = Array.from({ length: 9 }, (_, index) => index)
    request.mockResolvedValue(response('{"findings":[]}'))
    const onBatch = vi.fn()
    const estimate = estimateStyleAiCheck(content, paragraphIndexes, options.styleRules)
    const result = await runStyleAiCheck({ ...options, content, paragraphIndexes, onBatch })
    expect(estimate).toEqual({
      batches: 2,
      inputTokens: request.mock.calls.reduce((sum, [call]) => sum + breakdownRequestEstimate(call.messages).input, 0),
      outputTokens: 3000,
    })
    expect(request).toHaveBeenCalledTimes(2)
    const [first, second] = request.mock.calls.map(([call]) => JSON.parse(call.messages[1].content))
    expect(first.targets.map((target: { paragraph: number }) => target.paragraph)).toEqual(paragraphIndexes.slice(0, 8))
    expect(first.context).toEqual({ instruction: '仅供参考，不要检查', paragraphs: [{ paragraph: 8, text: '第8段' }] })
    expect(second.targets).toEqual([{ paragraph: 8, text: '第8段' }])
    expect(second.context.paragraphs).toEqual([{ paragraph: 7, text: '第7段' }])
    expect(request.mock.calls[0][0]).toMatchObject({ maxTokens: 1500, noAutomaticRetry: true, disableThinking: true, taskName: '文风体检' })
    expect(request.mock.calls[0][0]).not.toHaveProperty('skillTask')
    expect(onBatch.mock.calls).toEqual([[1, 2], [2, 2]])
    expect(result).toMatchObject({ findings: [], failedBatches: [] })
  })

  it('超长段优先按句号拆分，并切开超过上限的单句', async () => {
    const first = '甲'.repeat(2995) + '。'
    const content = '头。\r\n' + first + '😀不禁回头。' + '乙'.repeat(3001) + '\r\n尾。'
    request.mockResolvedValue(response('{"findings":[]}'))
    request.mockResolvedValueOnce(response('{"findings":[]}'))
      .mockResolvedValueOnce(response(JSON.stringify({ findings: [finding] })))
    const { findings } = await runStyleAiCheck({ ...options, content, paragraphIndexes: [1] })
    const targets = request.mock.calls.map(([call]) => JSON.parse(call.messages[1].content).targets[0])
    expect(targets).toEqual([
      { paragraph: 1, text: first },
      { paragraph: 1, text: '😀不禁回头。' },
      { paragraph: 1, text: '乙'.repeat(3000) },
      { paragraph: 1, text: '乙' },
    ])
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({ paragraphIndex: 1, start: content.indexOf(finding.quote) })
    expect(content.slice(findings[0].start, findings[0].end)).toBe(finding.quote)
  })

  it('定位段内第一次逐字引文并丢弃非法发现', async () => {
    const content = '先前。\r\n😀不禁回头，不禁笑了。'
    request.mockResolvedValueOnce(response(JSON.stringify({ findings: [
      finding,
      { ...finding, quote: '没有出现的文字' },
      { ...finding, paragraph: 0, quote: '先前' },
      { ...finding, paragraph: 2 },
      { ...finding, category: '非法分类' },
      { ...finding, severity: 'blocker' },
      { ...finding, quote: '' },
    ] })))
    const result = await runStyleAiCheck({ ...options, content, paragraphIndexes: [1] })
    expect(result.sourceVersionId).toBe(buildAnalysisSourceVersionId(content))
    expect(result.failedBatches).toEqual([])
    expect(result.findings).toHaveLength(1)
    const { start, end, paragraphIndex } = result.findings[0]
    expect(paragraphIndex).toBe(1)
    expect(start).toBe(content.indexOf('不禁'))
    expect(content.slice(start, end)).toBe('不禁')
  })

  it('在无效 JSON 和未完整结束后保留其他批的结果', async () => {
    const content = Array.from({ length: 3 }, () => '甲'.repeat(1600) + '。不禁回头。').join('\n')
    request.mockResolvedValueOnce(response('{'))
      .mockResolvedValueOnce(response('{"findings":[]}', 'length'))
      .mockResolvedValueOnce(response(JSON.stringify({ findings: [{ ...finding, paragraph: 2 }] })))
    const result = await runStyleAiCheck({ ...options, content, paragraphIndexes: [0, 1, 2] })
    expect(request).toHaveBeenCalledTimes(3)
    expect(result.failedBatches).toEqual([0, 1])
    expect(result.findings.map(item => item.paragraphIndex)).toEqual([2])
  })

  it('取消进行中的检查后不报告该批或发出后续请求', async () => {
    const controller = new AbortController()
    const onBatch = vi.fn()
    request.mockImplementationOnce(async () => {
      controller.abort()
      return response('{"findings":[]}')
    })
    const content = '甲'.repeat(1600) + '\n' + '乙'.repeat(1600)
    await expect(runStyleAiCheck({ ...options, content, paragraphIndexes: [0, 1], signal: controller.signal, onBatch }))
      .rejects.toMatchObject({ name: 'AbortError' })
    expect(request).toHaveBeenCalledTimes(1)
    expect(request.mock.calls[0][0].signal).toBe(controller.signal)
    expect(onBatch).not.toHaveBeenCalled()
  })
})
