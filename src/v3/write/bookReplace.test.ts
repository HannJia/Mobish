import { describe, expect, it } from 'vitest'
import type { Chapter } from '@/types/novel'
import { hitKey, planBookReplace, previewPlace, replaceOccurrences } from './bookReplace'
import { nthIndex } from './writeFind'

const none = { chapters: new Set<string>(), hits: new Set<string>() }
const chapter = (id: string, content: string, status: Chapter['status'] = 'writing') => ({ id, content, status })

describe('全书替换', () => {
  it('按查找的数法逐处替换，跳过取消勾选的第 n 处', () => {
    const text = '甲在门外。\n乙说：甲来了，甲又走了。'
    expect(replaceOccurrences(text, '甲', '丙').text).toBe('丙在门外。\n乙说：丙来了，丙又走了。')
    const kept = replaceOccurrences(text, '甲', '丙', nth => nth === 1)
    expect(kept).toMatchObject({ text: '丙在门外。\n乙说：甲来了，丙又走了。', count: 2 })
    // 跳过的那处和查找结果里的第 1 处是同一个位置
    expect(text.slice(nthIndex(text, '甲', 1), nthIndex(text, '甲', 1) + 4)).toBe('甲来了，')
    expect(replaceOccurrences('甲甲甲', '甲甲', '乙').text).toBe('乙甲')
    expect(replaceOccurrences('林澈', '林澈', '').text).toBe('')
  })

  it('资料预览里保留的那处是普通文字', () => {
    const key = 'outline', before = '白河渡口的巡河使白河。', after = '白河渡口的巡河使白砚。'
    const preview = previewPlace({ key, area: 'outline', label: '总纲', before, after, count: 1, separable: true,
      copies: [{ key, before, after }] }, '白河', '白砚', nth => nth === 0)
    expect(preview.count).toBe(1)
    expect(preview.paragraphs).toEqual([[{ text: '白河渡口的巡河使' }, { del: '白河', ins: '白砚' }, { text: '。' }]])
  })

  it('只列有替换的段落，长段落只留替换处前后一截', () => {
    const long = '风'.repeat(40)
    const [plan] = planBookReplace([chapter('c1', `开头一段。\n${long}甲${'风'.repeat(60)}甲。\n结尾`)], '甲', '丙', none)
    expect(plan.count).toBe(2)
    expect(plan.paragraphs).toEqual([[
      { text: '…' + '风'.repeat(24) }, { del: '甲', ins: '丙' }, { text: '风'.repeat(24) + '…' + '风'.repeat(24) }, { del: '甲', ins: '丙' }, { text: '。' },
    ]])
  })

  it('跳过已锁定、取消勾选的章和没有命中的章；查找与替换相同时不替换', () => {
    const chapters = [chapter('c1', '甲'), chapter('c2', '甲甲', 'locked'), chapter('c3', '乙'), chapter('c4', '甲。甲'), chapter('c5', '甲')]
    const skips = { chapters: new Set(['c5']), hits: new Set([hitKey('c4', 0)]) }
    expect(planBookReplace(chapters, '甲', '丁', skips).map(plan => [plan.chapterId, plan.before, plan.after, plan.count]))
      .toEqual([['c1', '甲', '丁', 1], ['c4', '甲。甲', '甲。丁', 1]])
    expect(planBookReplace(chapters, '甲', '甲', none)).toEqual([])
    expect(planBookReplace(chapters, '', '丁', none)).toEqual([])
  })
})
