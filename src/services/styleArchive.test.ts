import { describe, expect, it } from 'vitest'
import { measureStyle, parseArchiveStyle, styleExtractionInput } from './styleArchive'

const material = [{ label: '样文', text: '风从河面吹来。\n她把灯放下，没有说话。\n远处有人喊了一声。\n船靠岸了。' }]
const stats = measureStyle(material)
const { fragments } = styleExtractionInput('reference', stats, material)
const sections = { overview: '克制', syntax: '短句', diction: '朴素', rhetoric: '少比喻', rhythm: '快', distance: '贴近', tone: '冷' }

describe('parseArchiveStyle', () => {
  it('接受真实模型常见写法：围栏外有说明、要点为数组、片段号为字符串、超长截断、无效锚点丢弃', () => {
    const reply = '好的，以下是档案：\n```json\n' + JSON.stringify({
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

  it('缺少分区内容或没有可用锚点时报格式错误', () => {
    const base = { name: '冷', description: '短句', sections, writingRules: 'a\nb\nc', anchors: [{ fragment: 1, paragraph: 1, note: '起笔' }] }
    expect(() => parseArchiveStyle(JSON.stringify(base), fragments, 'reference', '样文', stats)).not.toThrow()
    expect(() => parseArchiveStyle(JSON.stringify({ ...base, sections: { ...sections, tone: '' } }), fragments, 'reference', '样文', stats)).toThrow('格式有误')
    expect(() => parseArchiveStyle(JSON.stringify({ ...base, anchors: [{ fragment: 3, paragraph: 1, note: 'x' }] }), fragments, 'reference', '样文', stats)).toThrow('格式有误')
    expect(() => parseArchiveStyle('不是 JSON', fragments, 'reference', '样文', stats)).toThrow('格式有误')
  })
})
