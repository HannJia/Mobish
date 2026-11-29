import type { Novel } from '@/types/novel'

// 写作台「插入专名」的候选：人名与别称、势力、地点、数据面板里的物品等名称。同名只保留先出现的一条。
export interface CodexTerm { text: string; kind: string; note: string }

export function collectCodexTerms(novel: Pick<Novel, 'characters' | 'dataPanels' | 'eventLog'>): CodexTerm[] {
  const terms = new Map<string, CodexTerm>()
  const add = (text: string | undefined, kind: string, note = '') => {
    const value = text?.trim()
    if (value && !terms.has(value)) terms.set(value, { text: value, kind, note })
  }
  for (const character of novel.characters) {
    add(character.name, '人物', character.identity)
    for (const alias of character.aliases) add(alias, '别称', character.name)
  }
  for (const character of novel.characters) add(character.faction, '势力')
  for (const event of novel.eventLog) add(event.location, '地点')
  for (const item of novel.dataPanels) add(item.name, item.category)
  return [...terms.values()]
}

/** 按关键字筛选：名字以关键字开头的最前，其次名字包含关键字，最后是只有备注（如别称对应的本名）匹配的。 */
export function searchCodexTerms(terms: CodexTerm[], query: string, limit = 30): CodexTerm[] {
  const key = query.trim().toLowerCase()
  if (!key) return terms.slice(0, limit)
  const rank = (term: CodexTerm) => {
    const text = term.text.toLowerCase()
    return text.startsWith(key) ? 0 : text.includes(key) ? 1 : term.note.toLowerCase().includes(key) ? 2 : 3
  }
  return terms.map(term => ({ term, rank: rank(term) })).filter(item => item.rank < 3)
    .sort((left, right) => left.rank - right.rank).map(item => item.term).slice(0, limit)
}
