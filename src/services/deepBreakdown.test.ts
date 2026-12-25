import { describe, expect, it } from 'vitest'
import { makeBreakdownSource } from './bookBreakdownSource'
import type { BreakdownCard } from './bookBreakdownAnalysis'
import { breakdownParts } from './bookBreakdownSource'
import { CHAPTER_FIELDS, PROFILE_FIELDS, directoryVersion, inspectDirectory, parseStructure, sourceNames, structureMessages, summaryPlan, summaryRequest } from './deepBreakdown'

const source = makeBreakdownSource('原书', [
  '第一章 开门\n门开了。\n',
  '第二章 回声\n他听见回声。\n',
  '第三章 追问\n门又开了。\n',
  '第四章 代价\n炉火未熄。\n',
  '第五章 归途\n雨停了。\n',
].join('\n'), { kind: 'file' }, undefined, true)

function chapterResult(quote = '门开了。') {
  return { content: JSON.stringify(Object.fromEntries(CHAPTER_FIELDS.map(field => [field, {
    text: field === '功能' ? '铺垫、未知标签' : '判断', block: 'P1', quote,
  }]))), finishReason: 'stop' as const }
}

function profileResult() {
  return { content: JSON.stringify(Object.fromEntries(PROFILE_FIELDS.map(field => [field, { text: '判断', refs: ['E1'] }]))), finishReason: 'stop' as const }
}

describe('结构精拆的固定字段与校准', () => {
  it('只接受当前段落的唯一引文，并把未知功能标签标为待核对', () => {
    const part = breakdownParts(source, [source.sections[0].key], null, 3800)[0]
    const cards = parseStructure(chapterResult(), source, part)
    expect(cards).toHaveLength(CHAPTER_FIELDS.length)
    expect(cards.find(card => card.title === '功能')?.pendingEvidence).toContain('请核对功能标签')
    const bad = parseStructure(chapterResult('不存在的引文'), source, part)
    expect(bad.every(card => card.pendingEvidence.length)).toBe(true)
  })

  it('专名只留本段原文里确实出现的，模型编造、过短或不是文字的不算', () => {
    const part = breakdownParts(source, [source.sections[1].key], null, 3800)[0]
    const names = (list: unknown) => sourceNames(JSON.stringify({ 专名: list }), source, part)
    expect(names([' 回声 ', '回声', '沈砚', '他', 3, null])).toEqual(['回声'])
    expect(names('回声')).toEqual([])
    expect(sourceNames('不是 JSON', source, part)).toEqual([])
  })

  it('样本与全书分开生成调用计划，分卷和全书归并覆盖全部分析单元', () => {
    const units = source.sections.map(section => ({ part: breakdownParts(source, [section.key], null, 3800)[0] }))
    const plans = summaryPlan(source, units)
    expect(plans.length).toBeGreaterThanOrEqual(2)
    expect(plans[plans.length - 1].label).toContain('全书')
    expect(new Set(plans.flatMap(plan => plan.children))).toEqual(new Set(units.map(unit => unit.part.key).concat(
      plans.filter(plan => plan.label.includes('卷')).map(plan => plan.id),
    )))
    const selectedPlan = plans.find(plan => plan.children.includes(units[0].part.key))!
    const request = summaryRequest(selectedPlan, new Map(units.map(unit => [unit.part.key, chapterResultCards()])), 1200)
    expect(request.messages[1].content.length).toBeLessThan(5000)
    expect(request.parse(profileResult())).toHaveLength(PROFILE_FIELDS.length)
  })

  it('汇总把一项拆成几条或多包一层时照收，依据仍逐条核对；读不出判断时说明是哪种问题', () => {
    const plan = { id: 'vol:0', label: '第一卷', from: 1, to: 1, children: ['a'] }
    const request = summaryRequest(plan, new Map([['a', chapterResultCards()]]))
    const parse = (value: unknown) => request.parse({ content: typeof value === 'string' ? value : JSON.stringify(value), finishReason: 'stop' })
    const all = (item: unknown) => Object.fromEntries(PROFILE_FIELDS.map(field => [field, item]))
    const split = parse(all([{ text: '欠条逼主角下井', refs: ['E1', 'E2'] }, { text: '灯灭留下疑问', refs: ['E2'] }]))
    expect(split.map(card => card.observation)).toEqual(PROFILE_FIELDS.map(() => '欠条逼主角下井；灯灭留下疑问'))
    // 两条判断引的是同一句，只列一次。
    expect(split.every(card => card.evidence.length === 1 && !card.pendingEvidence.length)).toBe(true)
    const partly = parse(all([{ text: '有依据', refs: ['E1'] }, { text: '没有依据', refs: [] }]))
    expect(partly.every(card => card.pendingEvidence.includes('证据不足'))).toBe(true)
    const wrapped = parse({ 结构档案: { ...all({ text: '判断', refs: ['E1'] }), 疑点: [{ 类型: '主线矛盾', 说明: '前后不一致', refs: ['E1', 'E2'] }] } })
    expect(wrapped.map(card => card.title)).toEqual([...PROFILE_FIELDS, '主线矛盾'])

    expect(() => parse(all('只有一句话'))).toThrow('分析项没有写成「判断加依据」')
    expect(() => parse(JSON.stringify(all({ text: '判断', refs: ['E1'] })).slice(0, -30))).toThrow('回复不完整')
    expect(() => parse({ 总结: '这一卷写得不错' })).toThrow('缺少需要的分析项')
  })

  it('全书汇总从引用的卷里挑和结论对得上的原句，不总是第一条，也不重复或配上无关的句子', () => {
    const quotes = ['门开了。', '他听见回声。', '门又开了。', '炉火未熄。', '雨停了。']
    const claims = ['主角推门入局', '追查回声来源', '识破假门', '以寿命换炉火', '认出归人']
    const at = (index: number) => ({ start: source.text.indexOf(quotes[index]), end: source.text.indexOf(quotes[index]) + quotes[index].length,
      paragraph: 1, quote: quotes[index], sectionKey: source.sections[index].key })
    const card = (title: string, observation: string, evidence: number[]): BreakdownCard => ({ id: title + observation, title, observation,
      interpretation: '', application: '', evidence: evidence.map(at), pendingEvidence: [] })
    const results = new Map<string, BreakdownCard[]>([...claims.map((claim, index): [string, BreakdownCard[]] => ['ch' + index, [card('目标', claim, [index])]]),
      ['vol:0', [card('核心卖点', '入局后追查', [0, 1])]], ['vol:1', [card('核心卖点', '真相逐层揭开', [2, 3, 4])]]])
    const request = summaryRequest({ id: 'book:0', label: '全书', from: 1, to: 5, children: ['vol:0', 'vol:1'] }, results)
    const pick = (text: string, refs: string[]) => request.parse({ finishReason: 'stop',
      content: JSON.stringify(Object.fromEntries(PROFILE_FIELDS.map(field => [field, { text, refs }]))) })[0].evidence.map(e => e.quote)
    expect(pick('追查回声，识破假门后认出归人', ['E1', 'E2'])).toEqual(['他听见回声。', '门又开了。', '雨停了。'])
    expect(pick('代价是以寿命换炉火', ['E2'])).toEqual(['炉火未熄。'])
    // 完全对不上字词时，每份引用的材料仍留一句可以核对。
    expect(pick('甲乙丙丁', ['E1', 'E2'])).toEqual(['门开了。', '门又开了。'])
  })

  it('逐章分析要求写出人物姓名，免得汇总把身份和姓名当成两个人', () => {
    const part = breakdownParts(source, [source.sections[0].key], null, 3800)[0]
    expect(structureMessages(source, part)[0].content).toContain('提到人物时写原文里的姓名')
  })

  it('目录版本变化会被识别，空章和章号跳号会进入体检结果', () => {
    const check = inspectDirectory(makeBreakdownSource('原书', '第一章\n第三章\n' + '长文'.repeat(120), { kind: 'file' }, undefined, true))
    expect(check.rows.some(row => row.issues.includes('空章'))).toBe(true)
    expect(check.rows.some(row => row.issues.includes('章号不连续'))).toBe(true)
    const changed = { ...source, sections: source.sections.map((section, index) => index === 0 ? { ...section, title: '改过的标题' } : section) }
    expect(directoryVersion(changed)).not.toBe(directoryVersion(source))
  })
})

function chapterResultCards(): BreakdownCard[] {
  return CHAPTER_FIELDS.map(title => ({ id: title, title, observation: '判断', interpretation: '', application: '',
    evidence: [{ start: source.text.indexOf('门开了。'), end: source.text.indexOf('门开了。') + 4, paragraph: 1, quote: '门开了。', sectionKey: source.sections[0].key }], pendingEvidence: [] }))
}
