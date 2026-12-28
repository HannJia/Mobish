import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelConfig } from '@/stores/config'
import { callAI } from './ai'
import { requestFindingBatch, splitFindingBatches } from './findingBatchAssistant'

vi.mock('./ai', () => ({ callAI: vi.fn() }))
beforeEach(() => { vi.mocked(callAI).mockReset() })

const issues = [{ id: 'finding', title: '错别字', explanation: '应为问句', suggestedFix: '改标点' }]
const group = (start: number, before = '好。') => ({ id: 'g' + start, start, end: start + before.length, before, issues })
const options = { model: { id: 'm', maxTokens: 8192 } as ModelConfig, novelId: 'n', content: '他说好。她点头。',
  groups: [group(2)], factCard: '事实', guidance: '计划', styleRules: '简短' }

describe('批注分批请求', () => {
  it('按处数、原文字数和首尾跨度分批，允许单处超限', () => {
    const sizes = (groups: ReturnType<typeof group>[]) => splitFindingBatches(groups).map(batch => batch.length)
    expect(sizes(Array.from({ length: 13 }, (_, i) => group(i * 3)))).toEqual([12, 1])
    expect(sizes([group(0, '甲'.repeat(7998)), group(7999), group(8002, '乙'.repeat(8001)), group(16004)])).toEqual([2, 1, 1])
    expect(sizes([group(0), group(23998), group(24001)])).toEqual([2, 1])
  })

  it('只发送局部原文、批注与写作依据，保留围栏内对白的弯引号', async () => {
    vi.mocked(callAI).mockResolvedValue({ content: ' ```json\n{"edits":[{"id":"1","text":"“好？”"}]}\n``` ' })
    const left = '前'.repeat(1200), right = '后'.repeat(1200)
    const result = await requestFindingBatch({ ...options, content: '外' + left + '好。' + right + '外', groups: [group(1201)] })
    expect(result).toEqual([{ id: 'g1201', text: '“好？”' }])
    const request = vi.mocked(callAI).mock.calls[0][0]
    expect(request).toMatchObject({ skillTask: 'writing', novelId: 'n', taskName: '一起修改审校批注',
      maxTokens: 8192, noAutomaticRetry: true, disableThinking: true })
    expect(JSON.parse(request.messages[1].content)).toEqual({ passage: left + '好。' + right,
      findings: [{ ...issues[0], id: 'a' }],
      items: [{ id: '1', text: '好。', before: '前'.repeat(40), after: '后'.repeat(40), findings: ['a'] }],
      styleRules: '简短', establishedFacts: '事实', approvedPlan: '计划' })
  })

  it('跨块识别转义和字符串里的括号，完整一处就交出，同一条批注只发一次', async () => {
    const onAnswer = vi.fn(), onThinking = vi.fn()
    const first = { id: '1', text: '他说：“}，"好"。”' }
    const raw = JSON.stringify(first)
    const split = raw.indexOf('\\') + 1
    vi.mocked(callAI).mockImplementation(async ({ stream, messages, onChunk, onThinking }) => {
      expect(stream).toBe(true)
      const prompt = JSON.parse(messages[1].content)
      expect(prompt.findings).toEqual([{ ...issues[0], id: 'a' }])
      expect(prompt.items.map((item: { findings: string[] }) => item.findings)).toEqual([['a'], ['a']])
      onThinking!()
      onChunk!('{"ed')
      onChunk!('its":[' + raw.slice(0, split))
      expect(onAnswer).not.toHaveBeenCalled()
      onChunk!(raw.slice(split))
      expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ id: 'g2', text: first.text })
      const tail = ',{"id":1,"delete":true},{"id":2,"skip":"这一处不用改"}]}'
      onChunk!(tail)
      return { content: '{"edits":[' + raw + tail }
    })
    const result = await requestFindingBatch({ ...options, groups: [group(2), group(5)], onAnswer, onThinking })
    expect(onThinking).toHaveBeenCalledOnce()
    expect(onAnswer.mock.calls.map(([answer]) => answer)).toEqual(result)
    expect(result).toHaveLength(2)
  })

  it('末尾损坏时保留完整改法，明确截断或断线时先交出再报错', async () => {
    const content = '{"edits":[{"id":1,"text":"好？"},{"id":2,"text":"没'
    const first = { id: 'g2', text: '好？' }
    for (const end of ['length', '断线', 'stop']) {
      const onAnswer = vi.fn()
      vi.mocked(callAI).mockImplementationOnce(async ({ onChunk }) => {
        onChunk!(content)
        if (end === '断线') throw new Error(end)
        return { content, finishReason: end }
      })
      const result = requestFindingBatch({ ...options, groups: [group(2), group(5)], onAnswer })
      expect(onAnswer).toHaveBeenCalledExactlyOnceWith(first)
      if (end === 'stop') await expect(result).resolves.toMatchObject([first, { id: 'g5', retry: true }])
      else await expect(result).rejects.toThrow(end === 'length' ? '最大输出 Token 数' : end)
    }
  })

  it('截取前后文和写作依据时不拆开代理对', async () => {
    vi.mocked(callAI).mockResolvedValue({ content: '{"edits":[]}' })
    const left = '前'.repeat(39), right = '后'.repeat(39)
    await requestFindingBatch({ ...options, content: '🌧' + left + '好。' + right + '🌧', groups: [group(41)],
      factCard: '甲'.repeat(19999) + '🌧', guidance: '乙'.repeat(7999) + '🌧' })
    const prompt = JSON.parse(vi.mocked(callAI).mock.calls[0][0].messages[1].content)
    expect(prompt.items[0]).toMatchObject({ before: left, after: right })
    expect(prompt.establishedFacts).toBe('甲'.repeat(19999))
    expect(prompt.approvedPlan).toBe('乙'.repeat(7999))
  })

  it('按传入顺序还原编号，只取第一条，忽略未知编号，区分跳过、删除和遗漏', async () => {
    const groups = Array.from({ length: 6 }, (_, i) => group(i * 3))
    const edits = [{ id: '9', text: '多余' }, { id: '3', delete: true }, { id: '2', skip: '原句成立' },
      { id: '1', text: '改\u200b\n\n好了' }, { id: '1', text: '重复' }, { id: '4', text: '好。' }, { id: '5', skip: '' }]
    vi.mocked(callAI).mockResolvedValue({ content: JSON.stringify({ edits }) })
    expect(await requestFindingBatch({ ...options, content: '好。\n'.repeat(6), groups })).toEqual([
      { id: 'g0', text: '改\n好了' }, { id: 'g3', skip: 'AI 没有改：原句成立', retry: false }, { id: 'g6', text: '' },
      { id: 'g9', skip: 'AI 给回的和原文一样', retry: false },
      { id: 'g12', skip: 'AI 没有改：批注不成立，或只改这一处解决不了', retry: false },
      { id: 'g15', skip: 'AI 漏了这一处，可以接着写', retry: true },
    ])
  })

  it('认得写成数字的编号、前后带说明的回复，空的 skip 不盖掉改好的文字', async () => {
    vi.mocked(callAI).mockResolvedValue({ content: '改好了：\n```\n{"edits":[{"id":1,"text":"“好？”","skip":null}]}\n```\n请查看。' })
    expect(await requestFindingBatch(options)).toEqual([{ id: 'g2', text: '“好？”' }])
  })

  it('非文字、空白和超长文字都可以接着写', async () => {
    for (const text of [1, ' ', '甲'.repeat(24001)]) {
      vi.mocked(callAI).mockResolvedValue({ content: JSON.stringify({ edits: [{ id: '1', text }] }) })
      expect(await requestFindingBatch(options)).toEqual([{ id: 'g2', skip: 'AI 漏了这一处，可以接着写', retry: true }])
    }
  })

  it('先报告截断原因，再检查 JSON', async () => {
    vi.mocked(callAI).mockResolvedValueOnce({ content: '{', finishReason: 'length' }).mockResolvedValueOnce({ content: '{' })
    await expect(requestFindingBatch(options)).rejects.toThrow('最大输出 Token 数')
    await expect(requestFindingBatch(options)).rejects.toThrow('AI 返回的内容不是有效的修改清单，请重试。')
  })
})

describe('一起修改时去掉写重的邻句', () => {
  async function answer(left: string, before: string, right: string, text: string) {
    vi.mocked(callAI).mockResolvedValueOnce({ content: JSON.stringify({ edits: [{ id: 1, text }] }) })
    const groups = [group(left.length, before)]
    const [result] = await requestFindingBatch({ ...options, content: left + before + right, groups })
    return result
  }

  it('去掉白河笑了一下这一整句', async () => {
    const left = '白河笑了一下，没有戳破。'
    const before = '白河心里清楚得很，拆灯的银子他上个月就收了……这个小子知道。'
    const right = '他背着手走到窗边，往下看了看。'
    const text = '他目光在匣子上停了一瞬……算盘珠子。'
    expect(await answer(left, before, right, left + text)).toEqual({ id: 'g' + left.length, text })
  })

  it.each([
    ['结尾写重', '', '旧。', '门开了。', '新。 门开了。', '新。'],
    ['两端各写重两句', '甲。　乙。', '旧。', '丙。 丁。', '甲。乙。 新。丙。丁。', '新。'],
    ['原文有意重复', '叮。', '叮。旧。叮。', '叮。', '叮。新。叮。', '叮。新。叮。'],
    ['不同段不去掉', '甲。\n', '旧。', '\n乙。', '甲。新。乙。', '甲。新。乙。'],
    ['只重了半句不动', '他推开门。', '旧。', '', '推开门。  他笑了。', '推开门。  他笑了。'],
  ])('%s', async (_, left, before, right, text, expected) => {
    expect(await answer(left, before, right, text)).toMatchObject({ text: expected })
  })

  it('只写了邻句可以接着写，去掉邻句后和原文相同则不用接着写', async () => {
    expect(await answer('甲。', '乙。', '丙。', '甲。 丙。')).toEqual({ id: 'g2', skip: 'AI 只是重复了旁边的句子', retry: true })
    expect(await answer('甲。', '乙。', '丙。', '甲。乙。')).toEqual({ id: 'g2', skip: 'AI 给回的和原文一样', retry: false })
  })

  it('流式交出改法前就去重，同批正在改的邻句也按原文比', async () => {
    const onAnswer = vi.fn()
    vi.mocked(callAI).mockImplementationOnce(async ({ onChunk }) => {
      const head = '{"edits":[{"id":1,"text":"改。"},{"id":2,"text":"甲。新。"}'
      onChunk!(head)
      expect(onAnswer).toHaveBeenLastCalledWith({ id: 'g2', text: '新。' })
      return { content: head + ']}' }
    })
    const groups = [group(0, '甲。'), group(2, '乙。')]
    const result = await requestFindingBatch({ ...options, content: '甲。乙。', groups, onAnswer })
    expect(result).toEqual([{ id: 'g0', text: '改。' }, { id: 'g2', text: '新。' }])
  })
})
