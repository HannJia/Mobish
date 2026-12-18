import { describe, expect, it } from 'vitest'
import { lexicalRelevance, resetSemanticCacheStats, resetSemanticTextCaches, retrieveSemanticEvidence, semanticCacheStats, type SemanticRecord } from './semanticIndex'

/** 改成整数双字之前的写法，原样留作对照。 */
function referenceLexicalRelevance(terms: string[], text: string): number {
  if (terms.length === 0) return 0
  const normalized = text.toLowerCase()
  const bigrams = new Set<string>()
  for (let i = 0; i < normalized.length - 1; i++) bigrams.add(normalized.slice(i, i + 2))
  const pairs = new Set(terms.filter(term => term.length === 2))
  const others = terms.filter(term => term.length !== 2)
  let matched = others.filter(term => normalized.includes(term)).length
  for (const pair of pairs) if (bigrams.has(pair)) matched++
  return matched / terms.length
}

function random(seed: number) {
  return () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
}

describe('语义检索的按文本缓存', () => {
  it('双字改成整数后，词面得分和原来的字符串集合写法逐字相同', () => {
    const next = random(7)
    // 常用汉字、大写字母、标点、换行、四字节字符（两个码元）和单独的半个代理对
    const alphabet = [...'星河照过旧城远山与潮声沈砚赤月剑王府密库春祭之夜', ...'ABCabc', ...'，。！？ \n', '😀', '𠀋', '\ud83d']
    const pick = (length: number) => Array.from({ length }, () => alphabet[Math.floor(next() * alphabet.length)]).join('')
    for (let round = 0; round < 400; round++) {
      const text = pick(Math.floor(next() * 300))
      // 查询词：双字、长词，故意有重复和取自正文的片段
      const terms = Array.from({ length: 1 + Math.floor(next() * 40) }, () => {
        if (next() < 0.3 && text.length > 4) { const at = Math.floor(next() * (text.length - 4)); return text.slice(at, at + 2 + Math.floor(next() * 3)).toLowerCase() }
        return pick(2 + Math.floor(next() * 3)).toLowerCase()
      })
      expect(lexicalRelevance(terms, text)).toBe(referenceLexicalRelevance(terms, text))
      expect(lexicalRelevance([...new Set(terms)], text)).toBe(referenceLexicalRelevance([...new Set(terms)], text))
    }
  })

  it('一次检索的记录多于默认上限时，缓存跟着放大，第二次检索全部命中、不整体清空', () => {
    resetSemanticTextCaches()
    const records: SemanticRecord[] = Array.from({ length: 9000 }, (_, index) => ({
      id: 'record-' + index, novelId: 'novel', sourceType: 'chapter', sourceId: 'chapter-' + index,
      title: '第' + (index + 1) + '章 片段', content: '星河照过旧城第' + index + '段，远山与潮声。',
    }))
    const first = retrieveSemanticEvidence('远山与潮声 星河', records, 8)
    resetSemanticCacheStats()
    const second = retrieveSemanticEvidence('远山与潮声 星河', records, 8)
    expect(second).toEqual(first)
    const stats = semanticCacheStats()
    expect(stats.embeddings).toMatchObject({ misses: 0, clears: 0 })
    expect(stats.textBigrams).toMatchObject({ misses: 0, clears: 0 })
    resetSemanticTextCaches()
  })
})
