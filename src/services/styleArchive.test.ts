import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ModelConfig } from '@/stores/config'
import { callAI } from './ai'
import { bindStyleProfile, compareStyleStats, extractArchiveStyle, measureStyle, parseArchiveStyle, styleExtractionInput } from './styleArchive'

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

describe('文风档案二期：出处、绑定快照与本地对照', () => {
  it('keeps where each anchor came from, links own chapters, and falls back when the author edited the paragraphs', () => {
    const own = [
      { label: '《雾港》第 3 章 · 段 2、5', place: '《雾港》第 3 章', text: '风从河面吹来。\n她把灯放下。', origins: ['第 2 段', '第 5 段'], link: { novelId: 'book', chapterId: 'c3' } },
      { label: '《雾港》第 4 章', text: '船靠岸了。\n远处有人喊。\n他没回头。', origins: ['第 1 段'] },
    ]
    const ownStats = measureStyle(own)
    const ownInput = styleExtractionInput('own', ownStats, own)
    const reply = JSON.stringify({ ...base, anchors: [{ fragment: 1, paragraph: 2, note: '收束' }, { fragment: 2, paragraph: 3, note: '不回头' }] })
    const profile = parseArchiveStyle(reply, ownInput.fragments, 'own', '本人', ownStats, own)
    expect(profile.anchors).toEqual([
      expect.objectContaining({ origin: '《雾港》第 3 章 · 第 5 段', link: { novelId: 'book', chapterId: 'c3' } }),
      expect.objectContaining({ origin: '《雾港》第 4 章 · 第 3 段' }),
    ])
    expect(profile.anchors[1]).not.toHaveProperty('link')
    // 参考作品不带跳转，只记出处
    const reference = parseArchiveStyle(reply, ownInput.fragments, 'reference', '参考', ownStats, own.map(item => ({ ...item, label: '《别人的书》第 1 章', place: '《别人的书》第 1 章' })))
    expect(reference.anchors[0]).toMatchObject({ origin: '《别人的书》第 1 章 · 第 5 段' })
    // 作者改过段落、段数对不上时不用逐段出处，只写素材名和段序
    const edited = parseArchiveStyle(reply, ownInput.fragments, 'own', '本人', ownStats, [{ ...own[0], origins: ['第 2 段'] }, own[1]])
    expect(edited.anchors[0]).toMatchObject({ origin: '《雾港》第 3 章 · 段 2、5 · 第 2 段' })
    expect(reference.anchors[0]).not.toHaveProperty('link')
  })

  it('snapshots stats on binding and compares a chapter locally, two tenths apart counting as close', () => {
    const profile = parseArchiveStyle(JSON.stringify(base), fragments, 'reference', '样文', stats)
    expect(bindStyleProfile(profile, []).stats).toEqual(stats)
    const chapter = measureStyle([{ label: '本章', text: '他一把推开门，大声喊着所有人的名字，却始终没有任何人回答他！！\n雨还在下，院子里的积水已经漫过了台阶。' }])
    const rows = compareStyleStats(chapter, stats)
    expect(rows.map(row => row.label)).toEqual(['平均句长', '短句占比', '长句占比', '平均段长', '每百字叹号', '每百字引号'])
    expect(rows[0]).toMatchObject({ off: true, verdict: expect.stringMatching(/^偏长 \d+%$/) })
    // 占比说差几个百分点，不说「偏少 100%」
    const shortRow = compareStyleStats({ ...stats, sentenceSharePct: { short: 0, medium: 40, long: 60 } }, { ...stats, sentenceSharePct: { short: 90, medium: 10, long: 0 } })[1]
    expect(shortRow).toMatchObject({ off: true, verdict: '偏少 90 个百分点' })
    expect(compareStyleStats(stats, stats).every(row => !row.off && row.verdict === '接近')).toBe(true)
  })

  it('档案里某项几乎为零时说差了多少，不说百分比', () => {
    const quiet = measureStyle([{ label: '样文', text: '风从河面吹来。她把灯放下。远处有人喊了一声。船靠岸了。' }])
    const talky = measureStyle([{ label: '正文', text: '“你来了。”她说。“来了。”他答。“灯呢？”“在船上。”' }])
    const quote = compareStyleStats(talky, quote0(quiet)).find(row => row.label === '每百字引号')!
    expect(quote.off).toBe(true)
    expect(quote.verdict).toMatch(/^对白偏多 每百字差 [\d.]+ 个$/)
    expect(quote.verdict).not.toContain('%')
  })
})

function quote0(stats: ReturnType<typeof measureStyle>) {
  return { ...stats, punctuationPer100Chars: { ...stats.punctuationPer100Chars, quote: 0 } }
}
