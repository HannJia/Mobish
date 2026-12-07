import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ModelConfig } from '@/stores/config'
import { callAI } from './ai'
import { extractArchiveStyle, measureStyle, parseArchiveStyle, styleExtractionInput } from './styleArchive'

vi.mock('./ai', () => ({ callAI: vi.fn() }))
afterEach(() => vi.resetAllMocks())

const material = [{ label: '样文', text: '风从河面吹来。\n她把灯放下，没有说话。\n远处有人喊了一声。\n船靠岸了。' }]
const stats = measureStyle(material)
const input = styleExtractionInput('reference', stats, material)
const { fragments } = input
const sections = { overview: '克制', syntax: '短句', diction: '朴素', rhetoric: '少比喻', rhythm: '快', distance: '贴近', tone: '冷' }
const base = { name: '冷', description: '短句', sections, writingRules: 'a\nb\nc', anchors: [{ fragment: 1, paragraph: 1, note: '起笔' }] }

describe('parseArchiveStyle', () => {
  it('接受真实模型常见写法：围栏外有说明、要点为数组、片段号为字符串、超长截断、无效锚点丢弃', () => {
    const reply = '<thinking>{"draft":true}</thinking>\n好的，以下是档案：\n```json\n' + JSON.stringify({
      name: '冷'.repeat(40),
      description: '短句推进',
      sections: { ...sections, syntax: '句'.repeat(700) },
      writingRules: ['1. 动作先行', '2. 对白不加修饰', '3. 环境一句带过', '4. 情绪靠动作', '5. 段落短'],
      anchors: [
        { fragment: '1', paragraph: '2', note: '动作代替情绪' },
        { fragment: 1, paragraph: 2, note: '重复' },
        { fragment: 1, paragraph: 99, note: '越界' },
        { fragment: 1, paragraph: 4, note: '短句收束' },
      ],
    }) + '\n```\n希望有帮助。'
    const profile = parseArchiveStyle(reply, fragments, 'reference', '样文', stats)
    expect([...profile.name]).toHaveLength(30)
    expect([...profile.sections.syntax]).toHaveLength(600)
    expect(profile.writingRules.split('\n')).toEqual(['动作先行', '对白不加修饰', '环境一句带过', '情绪靠动作', '段落短'])
    expect(profile.anchors.map(anchor => [anchor.fragment, anchor.paragraph])).toEqual([[1, 2], [1, 4]])
    expect(profile.anchors[0].excerpt).toBe('她把灯放下，没有说话。')
  })

  it('接受缺少一段分析和只有一条规则的档案，并补全名称和简介', () => {
    const profile = parseArchiveStyle(JSON.stringify({ sections: { ...sections, tone: undefined },
      writingRules: ['1. 动作先行'], anchors: base.anchors }), fragments, 'reference', '样'.repeat(40), stats)
    expect(profile).toMatchObject({ name: '样'.repeat(30), description: '动作先行', writingRules: '动作先行', sections: { tone: '' } })
  })

  it('拒绝没有任何分析、规则或有效锚点的档案，并区分无法解析的输出', () => {
    expect(() => parseArchiveStyle(JSON.stringify({ ...base, sections: undefined }), fragments, 'reference', '样文', stats)).toThrow('返回的档案缺少文风分析，请重新提取。')
    expect(() => parseArchiveStyle(JSON.stringify({ ...base, writingRules: [] }), fragments, 'reference', '样文', stats)).toThrow('返回的档案没有写作规则，请重新提取。')
    expect(() => parseArchiveStyle(JSON.stringify({ ...base, anchors: [{ fragment: 3, paragraph: 1, note: 'x' }] }), fragments, 'reference', '样文', stats)).toThrow('返回的档案没有可对应原文的示例段落，请选择至少三段风格明显的素材后重试。')
    expect(() => parseArchiveStyle('不是 JSON', fragments, 'reference', '样文', stats)).toThrow('没有读到完整的文风档案，请重新提取。')
  })
})

it.each([[16_384, 16_384], [4_096, 5_000]])('accepts a complete response without a finish reason with model maxTokens %i',
  async (maxTokens, expected) => {
    vi.mocked(callAI).mockResolvedValue({ content: JSON.stringify(base) } as Awaited<ReturnType<typeof callAI>>)
    const profile = await extractArchiveStyle({ maxTokens } as ModelConfig, 'reference', '样文', stats, input, new AbortController().signal)
    expect(profile.name).toBe(base.name)
    expect(callAI).toHaveBeenCalledWith(expect.objectContaining({ maxTokens: expected, disableThinking: true }))
  })

it.each([
  ['length', '文风档案没写完：模型输出达到上限。请在模型设置里调高「最大输出」，或减少本次素材后重新提取。'],
  ['content_filter', '模型提前结束输出（原因：content_filter），请重试或换一个模型。'],
])('reports the explicit finish reason %s', async (finishReason, message) => {
  vi.mocked(callAI).mockResolvedValue({ finishReason, content: JSON.stringify(base) } as Awaited<ReturnType<typeof callAI>>)
  await expect(extractArchiveStyle({ maxTokens: 4_096 } as ModelConfig, 'reference', '样文', stats, input, new AbortController().signal))
    .rejects.toThrow(message)
})
