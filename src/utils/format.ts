export function countNovelWords(text: string): number {
  return text.replace(/\s/g, '').length
}

/** 目标篇幅的文字；没填过（0 或空）时返回空字符串。 */
export function wordTargetText(min?: number, max?: number, unit = '字'): string {
  return min && min === max ? `${min} ${unit}` : min && max ? `${min}~${max} ${unit}` : min ? `至少 ${min} ${unit}` : max ? `最多 ${max} ${unit}` : ''
}

/** 契约里的篇幅，参数是字数；最少和最多相同时只写一个数。 */
export function wanWordRange(min?: number, max?: number): string {
  const wan = (words: number) => `${Math.round(words / 100) / 100}万字`
  if (!min || !max) return min ? `最少 ${wan(min)}` : max ? `最多 ${wan(max)}` : ''
  return wan(min) === wan(max) ? wan(min) : `${wan(min)}至${wan(max)}`
}

export function formatWordCount(count: number, suffix = '字'): string {
  if (count >= 10000) {
    return (count / 10000).toFixed(1) + ' 万' + suffix
  }
  return count.toLocaleString() + (suffix ? ' ' + suffix : '')
}
