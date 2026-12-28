export interface FindingTextEdit {
  findingIds: string[]
  start: number
  end: number
  text: string
}

/** 按原文位置一次套用多处改动；范围外的正文一字不动。 */
export function applyFindingEdits(content: string, edits: readonly FindingTextEdit[]): string {
  if (!edits.length) throw new Error('没有可以采纳的改动。')
  const splitsPair = (at: number) => /[\uD800-\uDBFF]/.test(content[at - 1]) && /[\uDC00-\uDFFF]/.test(content[at])
  let result = '', cursor = 0
  for (const { start, end, text } of [...edits].sort((a, b) => a.start - b.start)) {
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > content.length || end <= start) {
      throw new Error('改动范围无效，请重新核对原文。')
    }
    if (splitsPair(start) || splitsPair(end)) throw new Error('改动范围切开了一个字符，请重新核对原文。')
    if (start < cursor) throw new Error('有两处改动碰到同一段文字，请只保留其中一处。')
    result += content.slice(cursor, start) + text
    cursor = end
  }
  result += content.slice(cursor)
  if (result === content) throw new Error('正文没有变化。')
  return result
}
