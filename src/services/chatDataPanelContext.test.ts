import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { characterStateFixture, stateTestTime } from '@/test/characterStateFixture'
import type { DataPanelChange, DataPanelItem, Novel } from '@/types/novel'
import { buildChatDataPanelContext, CHAT_DATA_PANEL_CONTEXT_LIMIT } from './chatDataPanelContext'
import { applyDataPanelProposal } from './dataPanelProposalMutations'
import { bindDataPanelProposalSource } from './dataPanelProposalSource'

beforeEach(() => { setActivePinia(createPinia()) })

function item(name: string, extra: Partial<DataPanelItem> = {}): DataPanelItem {
  return { id: name, name, category: '资源', fields: [], relatedKeywords: [], createdAt: stateTestTime, updatedAt: stateTestTime, ...extra }
}

function backpack() {
  const { novel } = characterStateFixture()
  novel.dataPanels = [item('背包', { fields: [{ id: 'stones', name: '灵石', value: '20', unit: '块', note: '' }] })]
  return novel
}

function propose(novel: Novel, chapterIndex: number, oldValue: string, newValue: string) {
  const chapter = novel.chapters[chapterIndex]
  const change: DataPanelChange = { id: 'change-' + newValue, itemId: '背包', itemName: '背包', fieldId: 'stones', fieldName: '灵石',
    oldValue, newValue, chapterIndex, reason: chapter.content, status: 'pending', createdAt: stateTestTime }
  change.sourceBinding = bindDataPanelProposalSource(novel, chapter, change, 'chapter')
  novel.dataPanelChanges.push(change)
  return change
}

describe('书内对话的数据面板', () => {
  it('先看名称，再看关键词、字段、归属人物和持有人，其余先列角色和最近变化', () => {
    const { novel } = characterStateFixture()
    novel.dataPanels = [
      item('库房'), item('掌柜', { category: '角色', lastMentionChapterIndex: 2, relatedKeywords: ['青锋剑'] }),
      item('渡客', { category: '角色' }), item('青锋剑', { category: '装备', ownerItemId: '渡客' }),
      item('行囊', { relatedKeywords: ['路上盘缠'] }), item('账本', { characterId: novel.characters[0].id }),
      item('修为', { lastMentionChapterIndex: 1, fields: [{ id: 'level', name: '境界', value: '金丹', unit: '', note: '' }] }),
    ]
    const rows = (query: string) => buildChatDataPanelContext(novel, undefined, query).split('\n').filter(row => row.startsWith('• '))
    expect(rows('青锋剑在哪')[0]).toContain('青锋剑：')
    expect(rows('还有多少盘缠')[0]).toContain('行囊：')
    expect(rows('他现在什么境界')[0]).toContain('修为：境界=金丹')
    expect(rows('林澈的呢')[0]).toContain('账本：')
    expect(rows('渡客带着什么')[1]).toContain('青锋剑：暂无字段，渡客 · 持有 / 未装备')
    expect(rows('随便看看').slice(0, 3).map(row => row.split('] ')[1].split('：')[0])).toEqual(['掌柜', '渡客', '修为'])
  })

  it('包含本章的变化，排除后章，正文改过后不把失效字段当成空白或退回旧值', () => {
    const novel = backpack()
    for (const [index, oldValue, newValue] of [[1, '20', '13'], [2, '13', '8']] as const) {
      const change = propose(novel, index, oldValue, newValue)
      expect(applyDataPanelProposal(novel, change.id, undefined, stateTestTime, () => change.id)).toBe(true)
    }
    const current = buildChatDataPanelContext(novel, 2, '灵石')
    expect(current).toContain('截至第 2 章')
    expect(current).toContain('灵石=13块')
    expect(current).not.toContain('灵石=8块')
    expect(buildChatDataPanelContext(novel, undefined, '灵石')).toContain('灵石=8块')

    novel.chapters[1].content = '他没有打开背包。'
    const changed = buildChatDataPanelContext(novel, 2, '灵石')
    expect(changed).toContain('背包：有字段待核对')
    expect(changed).toContain('背包：来源正文或章节位置已变化')
    expect(changed).not.toContain('暂无字段')
    expect(changed).not.toContain('灵石=')
  })

  it('长字段给其他字段和其他项留位置，标题和没列出的名称都算进上限', () => {
    const { novel } = characterStateFixture()
    novel.dataPanels = Array.from({ length: 80 }, (_, i) => item('库房' + i, { fields: [
      { id: 'note', name: '说明', value: '很长'.repeat(2000), unit: '', note: '' },
      { id: 'count', name: '灵石', value: String(i), unit: '块', note: '' },
    ] }))
    const result = buildChatDataPanelContext(novel, undefined, '灵石')
    expect(result.length).toBeLessThanOrEqual(CHAT_DATA_PANEL_CONTEXT_LIMIT)
    expect(result).toContain('灵石=0块')
    expect(result).toContain('灵石=1块')
    const shown = result.split('\n').filter(row => row.startsWith('• ')).length
    const names = novel.dataPanels.slice(shown, shown + 20).map(row => row.name)
    expect(result).toContain(`还有 ${80 - shown} 项没列出（${names.join('、')}等）`)
  })

  it('只报范围内仍有效的待确认条数，包括要依次确认的变化', () => {
    const novel = backpack()
    propose(novel, 0, '20', '91')
    novel.chapters[0].content = '依据已改。'
    propose(novel, 1, '20', '92').status = 'rejected'
    propose(novel, 1, '20', '93')
    propose(novel, 1, '93', '94')
    propose(novel, 1, '50', '95')
    propose(novel, 2, '20', '96')
    const result = buildChatDataPanelContext(novel, 2, '灵石')
    expect(result).toContain('另有 2 条数据变化还没确认，没有算进来')
    expect(result).toContain('灵石=20块')
    expect(result).not.toMatch(/9[1-6]|出示书信/)
    expect(buildChatDataPanelContext(novel, undefined, '灵石')).toContain('另有 3 条数据变化还没确认')
  })

  it('没有面板时不加任何提示', () => {
    expect(buildChatDataPanelContext(characterStateFixture().novel, undefined, '灵石')).toBe('')
  })
})
