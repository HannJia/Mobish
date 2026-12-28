/** 预览里的一小段：原样的文字，或一处替换（删掉 del、换上 ins）。 */
export type ReplacePiece = { text: string } | { del: string; ins: string }

/** 把 text 里的 query 换成 replacement；skip(n) 为真的第 n 处保留原样。 */
export function replaceOccurrences(text: string, query: string, replacement: string, skip: (nth: number, at: number) => boolean = () => false) {
  const pieces: ReplacePiece[] = []
  let after = '', from = 0, nth = 0, count = 0
  for (let at = query ? text.indexOf(query) : -1; at >= 0; at = text.indexOf(query, at + query.length), nth++) {
    if (skip(nth, at)) continue
    if (at > from) pieces.push({ text: text.slice(from, at) })
    pieces.push({ del: query, ins: replacement })
    after += text.slice(from, at) + replacement
    from = at + query.length
    count++
  }
  if (from < text.length) pieces.push({ text: text.slice(from) })
  return { text: after + text.slice(from), count, pieces }
}

export function replaceFieldOccurrences(text: string, query: string, replacement: string,
  skip: (nth: number, at: number) => boolean = () => false) {
  const urls = [...text.matchAll(/(?:https?:\/\/|www\.)[^\s<>"'，。；！？）】]+/gi)]
  let nth = 0
  return replaceOccurrences(text, query, replacement, (_, at) =>
    urls.some(url => at < url.index! + url[0].length && at + query.length > url.index!) || skip(nth++, at))
}

export function fieldOccurrences(text: string, query: string): number[] {
  const positions: number[] = []
  replaceFieldOccurrences(text, query, '', (_, at) => {
    positions.push(at)
    return true
  })
  return positions
}
