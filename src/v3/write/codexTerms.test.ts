import { describe, expect, it } from 'vitest'
import { collectCodexTerms, searchCodexTerms } from './codexTerms'
import type { Novel } from '@/types/novel'

const novel = {
  characters: [
    { name: '沈砚', aliases: ['砚哥', ''], identity: '钟表匠', faction: '城南会' },
    { name: '林照', aliases: [], identity: '记者', faction: '城南会' },
  ],
  eventLog: [{ location: '废弃钟楼' }, { location: ' ' }],
  dataPanels: [{ name: '铜怀表', category: '道具' }, { name: '沈砚', category: '角色' }],
} as unknown as Pick<Novel, 'characters' | 'dataPanels' | 'eventLog'>

describe('插入专名候选', () => {
  it('汇总人名、别称、势力、地点和数据面板名称，同名只留一条', () => {
    expect(collectCodexTerms(novel).map(term => `${term.kind}:${term.text}`)).toEqual([
      '人物:沈砚', '别称:砚哥', '人物:林照', '势力:城南会', '地点:废弃钟楼', '道具:铜怀表',
    ])
  })

  it('按关键字筛选，名字以关键字开头的排前面，也能按备注找到别称', () => {
    const terms = collectCodexTerms(novel)
    expect(searchCodexTerms(terms, '钟').map(term => term.text)).toEqual(['废弃钟楼', '沈砚'])
    expect(searchCodexTerms(terms, '沈砚').map(term => term.text)).toEqual(['沈砚', '砚哥'])
    expect(searchCodexTerms(terms, '')).toHaveLength(6)
  })
})
