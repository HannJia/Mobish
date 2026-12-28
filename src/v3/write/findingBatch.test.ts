import { describe, expect, it } from 'vitest'
import { buildAnalysisSourceVersionId } from '@/services/reconstructionCandidates'
import { parseReviewFindings } from '@/services/reconstructionFindings'
import type { ReviewFinding } from '@/types/reconstruction'
import { findingBatchUsable, planFindingBatch, remainingFindingGroups, resolveFindingBatchItem, type FindingBatch, type FindingBatchItem } from './findingBatch'

const content = '甲乙丙丁戊己庚'
function finding(id: string, quotedText: string, extra: Partial<ReviewFinding> = {}): ReviewFinding {
  return { id, chapterId: 'c', type: 'style', severity: 'suggestion', title: '语气', explanation: '', evidence: [],
    status: 'open', blocksFinalization: false, sourceVersionId: buildAnalysisSourceVersionId(content), quotedText, ...extra }
}

describe('一起修改的原文分组', () => {
  it('同一句内的批注按原文位置合并，隔开一句另起一组', () => {
    const a = finding('a', '甲乙', { title: '错别字', replacementText: '别字' })
    const b = finding('b', '乙丙'), c = finding('c', '丁戊'), d = finding('d', '庚')
    const { groups } = planFindingBatch('甲乙丙丁戊。己。庚', [d, c, b, a], () => false)
    expect(groups).toEqual([
      { id: 'a', parts: ['a', 'b', 'c'], start: 0, end: 6, before: '甲乙丙丁戊。', findings: [a, b, c] },
      { id: 'd', parts: ['d'], start: 8, end: 9, before: '庚', findings: [d] },
    ])
  })

  it('片段扩到整句，保留连续标点，去掉句首尾空白，跨段只扩两端', () => {
    const body = '上句。　门开了！？…  下句没说完\n  他转过身。风停了。'
    const [first, second] = planFindingBatch(body, [finding('a', '开了'), finding('b', '说完\n  他')], () => false).groups
    expect(first).toMatchObject({ start: 4, end: 10, before: '门开了！？…' })
    expect(second.before).toBe('下句没说完\n  他转过身。')
    expect(planFindingBatch('甲'.repeat(400) + '门开了。', [finding('a', '门开')], () => false).groups[0].before).toBe('门开')
  })

  it('对白里的句号不断句，引号不成对时按标点断句', () => {
    const line = '“你走吧。”她说，“别回来了。”'
    const body = '门外有人。' + line + '\n“你先走。她站着没动。'
    const { groups } = planFindingBatch(body, [finding('a', '你走吧'), finding('b', '没动')], () => false)
    expect(groups.map(row => row.before)).toEqual([line, '她站着没动。'])
  })

  it('按正文给各处编号，相邻两句的现成改法一起用', () => {
    const body = '十一点二十。\n得在天亮以前把他送回去。\n正午的太阳照得甲板发白。\n'
      + '海风很冷，冷风从海上吹过来，吹得他身上很冷。\n他门抬起头。木箱以经泡得发胀。'
    const report = '## 建议\n4. [剧情连贯性] 夜间航行突然跳至正午\n- 原文证据：“十一点二十”“得在天亮以前把他送回去”“正午的太阳照得甲板发白”。'
      + '\n3. [叙事质量] 海风描写明显重复\n- 原文证据：“海风很冷，冷风从海上吹过来，吹得他身上很冷。”'
      + '\n- 修改建议：删除同义重复。\n- 替换正文：「海风迎面吹来，冷得他直打寒战。」'
      + '\n5. [叙事质量] 两处明显错别字\n- 原文证据：“他门抬起头”“木箱以经泡得发胀”。\n- 替换正文：「他们抬起头」「木箱已经泡得发胀」'
    const findings = parseReviewFindings({ chapterId: 'c', sourceVersionId: buildAnalysisSourceVersionId(body), content: body, report })
    const [time, wind, typo] = findings.map(row => row.id)
    const { groups, manual } = planFindingBatch(body, findings, () => true)
    expect(manual).toEqual([])
    expect(groups.map(group => [group.id, group.ready])).toEqual([
      [time, undefined], [time + '#1', undefined], [time + '#2', undefined], [wind, '海风迎面吹来，冷得他直打寒战。'],
      [typo, '他们抬起头。木箱已经泡得发胀。'],
    ])
  })

  it('同句只列一处，相邻两句只在同一条批注里合并', () => {
    const body = '他非常非常激动，心里非常激动，说不出话。心里非常难过。'
    const plan = (report: string) => planFindingBatch(body, parseReviewFindings({ chapterId: 'c', sourceVersionId: buildAnalysisSourceVersionId(body),
      content: body, report: '## 编辑建议\n' + report }), () => true).groups.map(group => group.before)
    const first = '他非常非常激动，心里非常激动，说不出话。'
    expect(plan('1. “非常非常激动”“心里非常激动”连续重复。')).toEqual([first])
    expect(plan('1. “非常非常激动”太直白。\n2. “心里非常激动”太直白。')).toEqual([first])
    expect(plan('1. “激动，说不出话”和“心里非常难过”都太直白。')).toEqual([body])
    expect(plan('1. “激动，说不出话”太直白。\n2. “心里非常难过”太直白。')).toEqual([first, '心里非常难过。'])
  })

  it('当前批注按位置区分重复引文，旧批注必须能唯一定位', () => {
    const body = '甲。甲'
    const current = finding('a', '甲', { startOffset: 2, endOffset: 3, sourceVersionId: buildAnalysisSourceVersionId(body) })
    const { groups, manual } = planFindingBatch(body, [finding('b', ''), finding('c', '丙'),
      { ...current, id: 'd' }, current], row => row.id === 'a')
    expect(groups).toMatchObject([{ start: 2, before: '甲' }])
    expect(manual.map(row => row.reason)).toEqual(['说的是整章，没有指到具体句子', '原句已经改过，重审后再看', '原句在正文里不止一处，确定不了是哪一处'])
  })

  it('当前批注的引文对不上正文时，不说成原句已经改过', () => {
    expect(planFindingBatch(content, [finding('a', '子丑')], () => true).manual[0].reason).toBe('批注引用的话和正文对不上，找不到是哪一句')
  })

  it('空白和超长原文留给作者单独处理', () => {
    const long = '甲'.repeat(12001)
    const { groups, manual } = planFindingBatch(' 乙' + long, [finding('a', ' '), finding('b', long)], () => false)
    expect(groups).toEqual([])
    expect(manual.map(row => row.reason)).toEqual(['说的是整章，没有指到具体句子', '这一处原文太长，请单独生成修改候选'])
  })

  it('只收待处理批注，单条错字直接用不同于引文的现成改法', () => {
    const typo = finding('a', '乙丙', { title: '错别字', replacementText: '乙丁' })
    const ignored = (['deferred', 'accepted', 'intentional'] as const).map(status => finding(status, '甲乙', { status }))
    expect(planFindingBatch(content, [typo, ...ignored], () => true)).toEqual({
      groups: [{ id: 'a', parts: ['a'], findings: [typo], start: 0, end: 7, before: content, ready: '甲乙丁丁戊己庚' }], manual: [],
    })
    for (const replacementText of ['乙丙', ' ']) {
      expect(planFindingBatch(content, [{ ...typo, replacementText }], () => true).groups[0].ready).toBeUndefined()
    }
  })

  it('整句套用所有现成改法，相同的只用一次，有遗漏、冲突或重叠就交给模型', () => {
    const a = finding('a', '乙丙', { replacementText: '二三' })
    const b = finding('b', '戊己', { replacementText: '五六' })
    const ready = (other: ReviewFinding) => planFindingBatch(content, [b, a, other], () => true).groups[0].ready
    expect(ready({ ...a, id: 'c' })).toBe('甲二三丁五六庚')
    expect(ready(finding('c', '庚'))).toBeUndefined()
    expect(ready({ ...a, id: 'c', replacementText: '另改' })).toBeUndefined()
    expect(ready(finding('c', '丙丁', { replacementText: '三四' }))).toBeUndefined()
  })

  it('现成改法带入引文紧邻的前后文时交给模型', () => {
    for (const replacementText of ['站在门口发抖', '发抖，手里的灯']) {
      const row = finding('a', '打颤', { replacementText })
      expect(planFindingBatch('他站在门口打颤，手里的灯灭了。', [row], () => false).groups[0].ready).toBeUndefined()
    }
  })

  it('现成改法多带了句末标点时只留一个', () => {
    const row = finding('a', '他门抬起头', { replacementText: '他们抬起头。' })
    expect(planFindingBatch('他门抬起头。', [row], () => false).groups[0].ready).toBe('他们抬起头。')
  })

  it('缺情节的批注有原文证据也不拆成改法', () => {
    const row = finding('a', '甲乙', { title: '核心对峙及关键线索缺失' })
    expect(planFindingBatch(content, [row], () => true)).toEqual({
      groups: [], manual: [{ finding: row, reason: '要补写情节，只改这几句解决不了' }],
    })
  })
})

describe('原句改过后接着写', () => {
  const before = '值班室里很冷。'
  const row = finding('a', '值班室里很冷')
  function plan(baseContent: string, body: string) {
    return planFindingBatch(body, [row], () => false, [{ findingIds: ['a'], start: baseContent.indexOf(before), baseContent, before }])
  }

  it.each([['楼下传来脚步。', '窗户开着。'], ['', '窗户开着。'], ['楼下传来脚步。', '']])('用邻句或正文两端找回原句（%s，%s）', (left, right) => {
    const changed = '值班室里有点闷。'
    const { groups, manual } = plan(left + before + right, left + '　' + changed + ' ' + right)
    expect(manual).toEqual([])
    expect(groups).toMatchObject([{ start: left.length + 1, before: changed }])
  })

  it('相邻两句也改过时往外找', () => {
    const changed = '门锁上了。值班室里很闷。窗户关着。'
    const base = '楼下传来脚步。门开着。' + before + '窗户开着。电话响了。'
    expect(plan(base, '楼下传来脚步。' + changed + '电话响了。').groups.map(group => group.before)).toEqual([changed])
  })

  it('整句删掉、邻句颠倒或中间过长时仍交给作者处理', () => {
    const base = '门开着。' + before + '窗户开着。'
    for (const body of ['门开着。　\n窗户开着。', '窗户开着。门开着。', '门开着。' + '冷'.repeat(130) + '窗户开着。']) {
      expect(plan(base, body)).toEqual({ groups: [], manual: [{ finding: row, reason: '原句已经改过，重审后再看' }] })
    }
  })
})

describe('采纳前逐处核对', () => {
  const open = finding('a', '乙')
  const item: FindingBatchItem = { id: 'a', findingIds: ['a', 'b'], baseContent: '甲乙乙', start: 2, before: '乙',
    suggested: '丙', text: '丙', checked: true }

  it('正文没变用原位，变了只接受唯一引文，并去掉已处理的批注', () => {
    const findings = [open, finding('b', '乙', { status: 'accepted' })]
    expect(resolveFindingBatchItem('甲乙乙', findings, item)).toEqual({ state: 'ready', start: 2, end: 3, findingIds: ['a'] })
    const single = { ...item, baseContent: '甲乙', start: 1 }
    expect(resolveFindingBatchItem('前文甲乙', findings, single)).toMatchObject({ state: 'ready', start: 3, end: 4 })
    expect(resolveFindingBatchItem('甲丁', findings, single)).toEqual({ state: 'moved' })
    expect(resolveFindingBatchItem('甲乙乙', findings, single)).toEqual({ state: 'moved' })
    expect(resolveFindingBatchItem('甲乙', findings, { ...single, text: '乙' }).state).toBe('same')
  })

  it('接着写按新位置避开已保留的改法，给撞号的下一处换个编号', () => {
    const row = finding('report:a', '', { explanation: '- 原文证据：“甲乙”“丙丁”“戊己”' })
    const kept = { ...item, id: row.id + '#1', findingIds: [row.id],
      baseContent: '甲乙。\n丙丁。\n戊己', start: 4, before: '丙丁。', checked: false }
    const body = '改过的开头。\n丙丁。\n戊己'
    const { groups } = planFindingBatch(body, [row], () => false)
    const next = remainingFindingGroups(body, [row], groups, [kept], [])
    expect(next.map(group => group.before)).toEqual(['戊己'])
    expect(next[0].id).not.toBe(kept.id)
  })

  it('全部处理或重审换了一批时不能采纳', () => {
    expect(resolveFindingBatchItem('甲乙乙', [{ ...open, status: 'deferred' }], item)).toEqual({ state: 'handled' })
    expect(resolveFindingBatchItem('甲乙乙', [finding('new', '乙')], item)).toEqual({ state: 'handled' })
  })

  it('能找回改过的原句时清单仍可用，整句删掉或重审换了一批时清单失效', () => {
    const batch: FindingBatch = { status: 'done', startedAt: Date.now(), phase: 'writing', total: 1, completed: 1,
      items: [{ ...item, start: 0, before: '甲乙乙' }], unwritten: [], skipped: [], error: '', stopped: false, controller: new AbortController() }
    expect(findingBatchUsable('甲乙乙', [open], batch)).toBe(true)
    expect(findingBatchUsable('甲丁', [open], batch)).toBe(true)
    expect(findingBatchUsable('', [open], batch)).toBe(false)
    expect(findingBatchUsable('', [open], { ...batch, unwritten: [item], total: 2 })).toBe(true)
    expect(findingBatchUsable('甲乙乙', [finding('new', '乙')], batch)).toBe(false)
    expect(findingBatchUsable('', [open], { ...batch, skipped: [{ findingIds: ['a'], before: '乙', reason: '', retry: false }] })).toBe(true)
    expect(findingBatchUsable('', [open], { ...batch, status: 'running' })).toBe(true)
    expect(findingBatchUsable('甲丁', [open], { ...batch, items: [], completed: 0, error: '连接中断' })).toBe(true)
  })

  it('删除整段带走后面的换行，段内删除不带走，连着删到文末也不重叠', () => {
    const remove = { ...item, text: '' }
    expect(resolveFindingBatchItem('甲\n乙\n丙', [open], remove)).toMatchObject({ start: 2, end: 4 })
    expect(resolveFindingBatchItem('甲\n\n乙\n\n丙', [open], { ...remove, start: 3 })).toMatchObject({ start: 3, end: 6 })
    expect(resolveFindingBatchItem('甲\n乙\n丙', [open], { ...remove, start: 4, before: '丙', baseContent: '甲\n乙\n丙' })).toMatchObject({ start: 4, end: 5 })
    expect(resolveFindingBatchItem('甲乙\n丙', [open], remove)).toMatchObject({ start: 1, end: 2 })
  })
})
