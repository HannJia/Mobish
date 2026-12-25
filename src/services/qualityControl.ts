/** 只拦可机械认定的异常，字数、文风和正常的有意复沓交由作者判断。 */
export function draftStopReason(content: string) {
  if (!content.trim()) return '候选稿为空，请检查生成结果。'
  if (/^\s*(?:\[(?:待补充|待续写|此处省略|TODO)\]|【(?:待补充|待续写|此处省略|正文略)】|<think>|```(?:json|xml))\s*$/im.test(content))
    return '候选稿中有未完成的占位符或模型格式标记，请先编辑候选稿。'
  const seen = new Set<string>()
  for (const paragraph of content.split(/\r?\n/)) {
    const text = paragraph.trim()
    if (text.length < 80) continue
    if (seen.has(text)) return '候选稿中有完全重复的长段落，请先核对并修改。'
    seen.add(text)
  }
  if (/(.{10,96}?[。！？!?])\1{5,}/u.test(content)) return '候选稿中有连续循环的文字，请先核对并修改。'
  return ''
}
