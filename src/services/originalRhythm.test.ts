import { describe, expect, it } from 'vitest'
import { makeBreakdownSource } from './bookBreakdownSource'
import { mergeRhythm, originalReference, receiptRhythm, rhythmCycle, rhythmLabels, suggestedRhythm } from './originalRhythm'
import type { BreakdownJob } from './bookBreakdownAnalysis'
import { directoryVersion } from './deepBreakdown'

const source = makeBreakdownSource('含专名的原书', '第一章\n沈砚走进霜城。\n', { kind: 'file' }, undefined, true)
const job = {
  id: 'job', revision: 0, createdAt: '', source: { title: source.title, version: source.version, origin: source.origin }, title: source.title,
  scope: 'selected', selected: source.sections.map(s => s.key), singleBlock: null, topic: '结构精拆',
  model: { id: 'm', label: 'm', signature: 's' }, partLimit: 3800, calls: 2, tokens: 10000, attempts: 1,
  usage: { input: 1, output: 1, charged: 2, estimated: false }, status: 'complete', units: [], archive: [], handoffs: [],
  deep: { phase: 'sample', directoryVersion: directoryVersion(source), sample: source.sections.map(s => s.key), summaries: [], receipts: [] },
} as BreakdownJob

const evidence = [{ start: source.text.indexOf('沈砚'), end: source.text.indexOf('沈砚') + 2, paragraph: 1, quote: '沈砚', sectionKey: source.sections[0].key }]
const card = (id: string, title: string, observation: string) => ({ id, title, observation, interpretation: '', application: '', evidence, pendingEvidence: [] })
job.units = [{ part: { key: 'p', sectionKey: source.sections[0].key, blocks: source.sections[0].blocks, fingerprint: 'f' },
  cards: [card('1', '视角', '第三人称'), card('2', '功能', '升级、铺垫')], names: ['沈砚', '霜城'] }]

describe('脱敏原创参考', () => {
  it('初稿只有通用写法和统计，不带入书名、专名或原句', () => {
    const text = suggestedRhythm(job, source)
    expect(rhythmLabels(text)).toEqual(['铺垫', '升级', '推动力'])
    const result = originalReference(job, source).preview(text, 4)
    for (const output of [result.text, result.plan, result.skill, result.idea, JSON.stringify(result.profile('id', ''))])
      for (const secret of ['沈砚', '霜城', source.title]) expect(output).not.toContain(secret)
    expect(result.profile('id', '').sourceLabel).toBe('结构精拆')
    expect(result.plan).toContain('每 4 章一轮')
    expect(result.plan).toContain('第 1–2 章 · 铺垫：目标是')
    expect(result.plan).toContain('第 3–4 章 · 升级：目标是')
    expect(result.plan).toContain('推动力 · ')
  })

  it('改写后的文字逐行查专名、书名和原句，指出是哪一行', () => {
    const { preview } = originalReference(job, source)
    expect(preview('铺垫 · 让新主角先立一个誓言。', 0).text).toContain('让新主角先立一个誓言。')
    expect(() => preview('铺垫 · 先立誓。\n升级 · 让沈砚付出代价。', 0)).toThrow('第 2 行含有原书专名「沈砚」')
    expect(() => preview('铺垫 · 学《含专名的原书》开场。', 0)).toThrow('第 1 行含有原书书名')
    expect(() => preview(' \n', 0)).toThrow('请至少选择或写下一种方法。')
    const text = '第一章\n那盏灯在风里晃了三下才慢慢熄灭。\n', long = makeBreakdownSource('原书', text, { kind: 'file' }, undefined, true)
    const other = { ...job, units: [], source: { ...job.source, version: long.version },
      deep: { ...job.deep!, directoryVersion: directoryVersion(long), sample: long.sections.map(s => s.key) } } as BreakdownJob
    expect(() => originalReference(other, long).preview('铺垫 · 灯在风里，晃了三下才慢慢熄灭', 0)).toThrow('第 1 行有一段文字和原文相同')
  })

  it('增减方法时保留作者改过和自己加的行', () => {
    const text = '铺垫 · 我改过的写法\n对白 · 少用感叹号\n升级 · 原样'
    const next = mergeRhythm(text, ['铺垫', '反转'])
    expect(next.split('\n').slice(0, 2)).toEqual(['铺垫 · 我改过的写法', '对白 · 少用感叹号'])
    expect(next.split('\n')[2]).toMatch(/^反转 · /)
    expect(rhythmLabels(next)).toEqual(['铺垫', '反转'])
  })

  it('阶段按行排进一轮并循环，可重复，其余行每章适用', () => {
    const cycle = rhythmCycle('铺垫 · 甲\n升级 · 乙\n推动力 · 丙\n升级 · 丁\n自拟 · 戊', 2)
    expect(cycle.chapters.map(row => row.method)).toEqual(['甲', '乙', '丁'])
    expect(cycle.principles).toEqual(['推动力 · 丙', '自拟 · 戊'])
    expect(cycle.at(1)).toMatchObject({ label: '铺垫', position: 1, goal: expect.any(String), hook: expect.any(String) })
    expect(cycle.at(6)).toMatchObject({ method: '丁', position: 3 })
    expect(cycle.at(7)).toMatchObject({ method: '甲', position: 1 })
    expect(rhythmCycle('铺垫 · 甲\n升级 · 乙', 5).chapters.map(row => row.method).join('')).toBe('甲甲甲乙乙')
    expect(rhythmCycle('推动力 · 丙', 9).at(3)).toBeUndefined()
  })

  it('旧记录按当时选的方法还原默认写法', () => {
    const old = { id: 'r', kind: 'plan' as const, version: 'v', createdAt: '', target: 'n', choices: ['铺垫', '推动力'] }
    expect(receiptRhythm(old).text).toBe(mergeRhythm('', ['铺垫', '推动力']))
    expect(receiptRhythm({ ...old, text: '升级 · 我的写法', span: 6 })).toEqual({ text: '升级 · 我的写法', span: 6 })
  })
})
