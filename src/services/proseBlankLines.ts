// 正文里一行就是一段，段距由「正文排版」控制，所以段落之间的空行都是多余的。
// 规则：段落之间单个空行去掉；连续两个以上空行合并成一个，当作场景分隔保留；只有空格的行算空行。

/** 整章清理：段落间多余空行合并，首尾空行去掉。removed 是去掉的空行数。 */
export function tidyBlankLines(text: string): { text: string; removed: number } {
  const lines: string[] = []
  let removed = 0
  let blanks = 0
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (!line.trim()) { blanks += 1; continue }
    if (blanks >= 2 && lines.length) { lines.push(''); removed += blanks - 1 } else removed += blanks
    blanks = 0
    lines.push(line)
  }
  return { text: lines.join('\n'), removed: removed + blanks }
}

/**
 * AI 生成片段（续写、改写、补结尾）：内部按同样规则合并；
 * 片段开头或结尾的换行表示另起一段，各保留一个换行，不留空行。
 */
export function tidyGeneratedFragment(text: string): string {
  const core = tidyBlankLines(text).text
  if (!core) return text
  return (/^\s*\n/.test(text) ? '\n' : '') + core + (/\n\s*$/.test(text) ? '\n' : '')
}

/**
 * 从别处粘进正文的文字：段落之间大多隔着空行（AI 回复、网页都这样），空行就只是段距，按上面的规则去掉；
 * 只有少数地方有空行的，那是作者留的场景分隔，原样保留。
 */
export function tidyPastedText(text: string): string {
  const core = text.replace(/\r\n?/g, '\n').trim()
  const gaps = core.match(/\n\s*/g) ?? []
  const spaced = gaps.filter(gap => gap.indexOf('\n', 1) > 0).length
  return spaced * 2 > gaps.length ? tidyGeneratedFragment(text) : text
}

/**
 * 手机发布格式：每段段首两个全角空格，段与段之间空一行；原文里的场景分隔（连续空行）多空一行保留。
 * 只用于复制出去和导出的文字，编辑器里的正文不变。
 */
export function mobilePublishText(text: string): string {
  return tidyBlankLines(text).text.split('\n\n')
    .map(scene => scene.split('\n').map(line => '　　' + line.replace(/^[\s　]+/, '').trimEnd()).join('\n\n'))
    .join('\n\n\n')
}
