import type { StyleLearningState } from '@/types/styleLearning'

export interface StyleReplacementPair {
  from: string
  to: string
  sentence: string
}

// Reconstruct the LCS with rolling rows so a long rewrite doesn't allocate a quadratic matrix.
function commonIndices<T>(left: T[], right: T[]): Array<[number, number]> {
  const result: Array<[number, number]> = []
  function row(a: number, b: number, c: number, d: number, reverse: boolean) {
    const lengths = new Uint32Array(d - c + 1)
    const step = reverse ? -1 : 1
    for (let i = reverse ? b - 1 : a; i !== (reverse ? a - 1 : b); i += step) {
      let diagonal = 0
      for (let j = 1; j < lengths.length; j++) {
        const above = lengths[j]
        const x = left[i]
        const y = right[reverse ? d - j : c + j - 1]
        lengths[j] = x === y ? diagonal + 1 : Math.max(above, lengths[j - 1])
        diagonal = above
      }
    }
    return lengths
  }
  function align(a: number, b: number, c: number, d: number) {
    while (a < b && c < d && left[a] === right[c]) result.push([a++, c++])
    let suffix = 0
    while (a < b && c < d && left[b - 1] === right[d - 1]) {
      b--; d--; suffix++
    }
    if (b - a === 1 && c < d) {
      const j = right.indexOf(left[a], c)
      if (j >= c && j < d) result.push([a, j])
    } else if (a < b && c < d) {
      const mid = a + Math.floor((b - a) / 2)
      const front = row(a, mid, c, d, false)
      const back = row(mid, b, c, d, true)
      let cut = 0
      for (let j = 1; j <= d - c; j++) {
        if (front[j] + back[d - c - j] > front[cut] + back[d - c - cut]) cut = j
      }
      align(a, mid, c, c + cut)
      align(mid, b, c + cut, d)
    }
    for (let j = 0; j < suffix; j++) result.push([b + j, d + j])
  }
  align(0, left.length, 0, right.length)
  return result
}

export function changedStyleChars(aiText: string, finalText: string): number {
  const before = [...aiText]
  const after = [...finalText]
  let a = 0
  let b = 0
  let count = 0
  for (const [x, y] of [...commonIndices(before, after), [before.length, after.length]]) {
    count += Math.max(x - a, y - b)
    a = x + 1
    b = y + 1
  }
  return count
}

function sentences(text: string): string[] {
  return (text.match(/[^。！？!?….\r\n]*[。！？!?….]+[”’」』"]*|[^。！？!?….\r\n]+/gu) || []).map(item => item.trim()).filter(Boolean)
}

export function extractReplacementPairs(aiText: string, finalText: string): StyleReplacementPair[] {
  const before = sentences(aiText)
  const after = sentences(finalText)
  const pairs: StyleReplacementPair[] = []
  let a = 0, b = 0
  for (const [x, y] of [...commonIndices(before, after), [before.length, after.length]]) {
    if (x - a === y - b) {
      while (a < x) {
        const sentence = before[a++]
        const first = [...sentence]
        const second = [...after[b++]]
        let start = 0
        let endA = first.length
        let endB = second.length
        while (start < endA && start < endB && first[start] === second[start]) start++
        while (start < endA && start < endB && first[endA - 1] === second[endB - 1]) {
          endA--; endB--
        }
        const from = endA - start
        const to = endB - start
        if (from >= 1 && from <= 12 && to >= 1 && to <= 12 && from <= first.length * 0.6 && to <= second.length * 0.6) {
          pairs.push({ from: first.slice(start, endA).join(''), to: second.slice(start, endB).join(''), sentence })
        }
      }
    }
    a = x + 1
    b = y + 1
  }
  return pairs
}

export function mergeReplacementPairs(state: StyleLearningState, pairs: StyleReplacementPair[], evidenceId: string, now: string): StyleLearningState {
  if (!pairs.length) return state
  const replacements = [...state.replacements]
  const seen = new Set<string>()
  for (const { from, to, sentence } of pairs) {
    const key = JSON.stringify([from, to])
    const index = replacements.findIndex(entry => entry.from === from && entry.to === to)
    const current = replacements[index]
    const counted = seen.has(key) || current?.evidenceIds.includes(evidenceId)
    seen.add(key)
    const count = (current?.count || 0) + Number(!counted)
    const examples = [...new Set([...(current?.sentences || []), sentence])]
    const status = current?.status || 'collecting'
    const next = { id: current?.id ?? key, from, to,
      evidenceIds: counted ? current.evidenceIds : [...(current?.evidenceIds || []), evidenceId], count, sentences: examples,
      status: status === 'collecting' && count >= 3 && examples.length >= 2 ? 'pending' as const : status, updatedAt: now }
    if (index < 0) replacements.push(next)
    else replacements[index] = next
  }
  return { ...state, replacements }
}

export function confirmedReplacements(state: StyleLearningState): Array<{ from: string; to: string }> {
  return state.replacements.filter(entry => entry.status === 'confirmed').map(({ from, to }) => ({ from, to }))
}
