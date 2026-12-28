const closing: Record<string, string> = { '“': '”', '‘': '’', '「': '」', '『': '』', '"': '"', "'": "'" }

export function trimRange(content: string, start: number, end: number) {
  while (start < end && /\s/.test(content[start])) start++
  while (start < end && /\s/.test(content[end - 1])) end--
  return { start, end }
}

/** 只扫描命中的段落。引号不成对时，段内所有句末标点都算边界。 */
function paragraphSentences(content: string, at: number) {
  let start = at, end = at
  while (start && !/[\r\n]/.test(content[start - 1])) start--
  while (end < content.length && !/[\r\n]/.test(content[end])) end++
  const stack: string[] = [], all: number[] = [], outside: number[] = []
  let paired = true
  for (const match of content.slice(start, end).matchAll(/[。！？!?…]+|[“”‘’「」『』"']/g)) {
    const token = match[0]
    if (token === stack[stack.length - 1]) stack.pop()
    else if (closing[token]) stack.push(closing[token])
    else if ('”’」』'.includes(token)) paired = false
    else {
      const stop = start + match.index! + token.length
      all.push(stop)
      if (!stack.length) outside.push(stop)
    }
  }
  const stops = paired && !stack.length ? outside : all
  stops.push(end)
  const sentences = []
  for (const stop of stops) {
    const range = trimRange(content, start, stop)
    if (range.start < range.end) sentences.push(range)
    start = stop
  }
  return sentences
}

export function sentenceAt(content: string, at: number) {
  return paragraphSentences(content, at).find(row => row.end > at)!
}

export function trimRepeatedNeighbors(content: string, start: number, end: number, text: string) {
  function boundary(left: boolean) {
    const edge = left ? 0 : text.length
    const body = paragraphSentences(content, left ? start : end)
    const edit = paragraphSentences(text, edge)
    // 从右往左看，结尾写重和开头写重就能用同一条规则。
    if (!left) {
      body.reverse()
      edit.reverse()
    }
    const at = body.findIndex(row => left ? row.start === start : row.end === end)
    function matches(offset: number, count: number) {
      for (let i = 0; i < count; i++) {
        const a = body[offset + i], b = edit[i]
        if (content.slice(a.start, a.end) !== text.slice(b.start, b.end)) return false
      }
      return true
    }
    for (let count = Math.min(at, edit.length); count > 0; count--) {
      if (!matches(at - count, count)) continue
      // 原文自己就重复的句子要留下。
      const last = body[at + count - 1]
      if (last && last.start >= start && last.end <= end && matches(at, count)) break
      if (count < edit.length) return left ? edit[count].start : edit[count].end
      return left ? edit[count - 1].end : edit[count - 1].start
    }
    return edge
  }
  return text.slice(boundary(true), boundary(false))
}
