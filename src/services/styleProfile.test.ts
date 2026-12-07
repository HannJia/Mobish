import { afterEach, expect, it, vi } from 'vitest'
import type { ModelConfig } from '@/stores/config'
import { emptyStyleLearning, type StyleSample, type StyleLearningState } from '@/types/styleLearning'
import { callAI } from './ai'
import { extractStyleProfile, mergeExtractedProfile, planProfileExtraction } from './styleProfile'

vi.mock('./ai', () => ({ callAI: vi.fn() }))
afterEach(() => vi.resetAllMocks())
const now = '2026-11-30T00:00:00.000Z'
const model = { maxTokens: 16_384 } as ModelConfig
const signal = new AbortController().signal
function sample(id: string, kind: StyleSample['kind'] = 'authored', scene?: StyleSample['scene']): StyleSample {
  return { id, novelId: 'book', kind, scene, text: '他把椅子搬到门口。', sourceId: id, createdAt: now }
}
function input(samples: StyleSample[]): StyleLearningState {
  return { ...emptyStyleLearning(), samples, effectiveChars: 10000 }
}

it('plans within both limits, starting with paired edits and rotating through scenes', () => {
  const edits = Array.from({ length: 21 }, (_, i) => ({ ...sample('e' + i, 'acceptedEdit'), text: '甲'.repeat(300), aiText: '乙'.repeat(300) }))
  const plan = planProfileExtraction(input([sample('a'), ...edits, { ...edits[0], id: 'latest', createdAt: '2026-12-01' }]))
  expect(plan.samples[0].id).toBe('latest')
  expect(plan.sendChars).toBe(6000)
  expect(plan.outputTokens).toBe(2000)
  const balanced = planProfileExtraction(input([sample('edit', 'acceptedEdit'), sample('a1', 'authored', '动作'),
    sample('a2', 'authored', '动作'), sample('d', 'imported', '对白'), ...Array.from({ length: 3 }, (_, i) => sample('r' + i, 'rejected'))]))
  expect(balanced.samples.map(item => item.id)).toEqual(['edit', 'a1', 'd', 'a2', 'r0', 'r1'])
  expect(planProfileExtraction(input(Array.from({ length: 21 }, (_, i) => sample(String(i))))).samples).toHaveLength(20)
})

it('adds pending entries, labels unclassified samples and resets progress in one request', async () => {
  const state = input([sample('a'), sample('b', 'acceptedEdit', '动作')])
  vi.mocked(callAI).mockResolvedValue({ content: '以下是档案：\n```json\n' + JSON.stringify({
    entries: [{ scene: '对白', instruction: '用动作承接对白。', evidenceIds: ['a', 'b'] }],
    sceneLabels: [{ sampleId: 'a', scene: '对白' }, { sampleId: 'b', scene: '心理' }],
  }) + '\n```\n归纳完成。' } as Awaited<ReturnType<typeof callAI>>)
  const output = await extractStyleProfile(model, state, planProfileExtraction(state), now, signal)
  expect(callAI).toHaveBeenCalledTimes(1)
  expect(vi.mocked(callAI).mock.calls[0][0]).toMatchObject({ noAutomaticRetry: true, disableThinking: true, maxTokens: 16_384 })
  expect(vi.mocked(callAI).mock.calls[0][0]).not.toHaveProperty('skillTask')
  expect(output).toMatchObject({ effectiveChars: 0, profileUpdatedAt: now, profile: [{ status: 'pending', evidenceIds: ['a', 'b'] }] })
  expect(output.samples.map(item => item.scene)).toEqual(['对白', '动作'])
  expect(mergeExtractedProfile({ ...state, effectiveChars: 10003, samples: [state.samples[1]] }, state, output))
    .toMatchObject({ effectiveChars: 3, profile: [{ evidenceIds: ['b'] }] })
})

it('discards unsupported entries and scene labels from a valid envelope', async () => {
  const state = input([sample('a'), sample('r', 'rejected')])
  vi.mocked(callAI).mockResolvedValue({ content: JSON.stringify({
    entries: [
      { instruction: '虚构依据。', evidenceIds: ['missing'] },
      { instruction: '字'.repeat(121), evidenceIds: ['a'] },
      { instruction: '场景无效。', scene: '打斗', evidenceIds: ['a'] },
      { instruction: '只用反例。', evidenceIds: ['r'] },
      { instruction: '有效建议。', evidenceIds: ['a'] },
    ], sceneLabels: [{ sampleId: 'a', scene: '不存在的场景' }],
  }) } as Awaited<ReturnType<typeof callAI>>)
  const next = await extractStyleProfile(model, state, planProfileExtraction(state), now, signal)
  expect(next.profile.map(item => item.instruction)).toEqual(['有效建议。'])
  expect(next.samples[0].scene).toBeUndefined()
})

it.each([undefined, {}])('accepts entries without an array of scene labels (%j)', async sceneLabels => {
  const state = input([sample('a')])
  vi.mocked(callAI).mockResolvedValue({ content: JSON.stringify({
    entries: [{ instruction: '用动作开场。', evidenceIds: ['a'] }],
    sceneLabels,
  }) } as Awaited<ReturnType<typeof callAI>>)
  const next = await extractStyleProfile(model, state, planProfileExtraction(state), now, signal)
  expect(next).toMatchObject({ profile: [{ instruction: '用动作开场。' }], samples: state.samples })
})

it('accepts an empty entries array when the model found no evidence', async () => {
  const state = input([sample('a')])
  vi.mocked(callAI).mockResolvedValue({ content: '{"entries":[]}' } as Awaited<ReturnType<typeof callAI>>)
  const next = await extractStyleProfile(model, state, planProfileExtraction(state), now, signal)
  expect(next.profile).toEqual(state.profile)
})

it.each([
  [{ content: '{' }, '没有读到完整的文风档案，请重新提取。'],
  [{ content: '{"sceneLabels":[]}' }, '返回的文风档案结构无效，请重新提取。'],
  [{ content: '{"entries":[{"instruction":"虚构依据。","evidenceIds":["missing"]}],"sceneLabels":[]}' }, '返回的规则都缺少有效的样本依据，请重新选择样本后提取。'],
  [{ content: '{"entries":[],"sceneLabels":[]}', finishReason: 'length' },
    '文风档案没写完：模型输出达到上限。请在模型设置里调高「最大输出」，或减少本次素材后重新提取。'],
  [{ content: '', finishReason: 'content_filter' }, '模型提前结束输出（原因：content_filter），请重试或换一个模型。'],
])('preserves state on invalid output (%j)', async (result, message) => {
  const state = input([sample('a')])
  vi.mocked(callAI).mockResolvedValue(result as Awaited<ReturnType<typeof callAI>>)
  await expect(extractStyleProfile(model, state, planProfileExtraction(state), now, signal)).rejects.toThrow(message)
  expect(state).toEqual(input([sample('a')]))
})
