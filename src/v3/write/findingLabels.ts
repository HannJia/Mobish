import type { ReviewFinding } from '@/types/reconstruction'

/** 批注轻重的叫法和标签颜色，审校面板与「一起修改」清单共用。 */
export const severityLabel = { blocker: '阻塞', warning: '提醒', suggestion: '建议' } as const

export function findingTagClass(severity: ReviewFinding['severity']) {
  return severity === 'blocker' ? 'zhu' : severity === 'warning' ? 'jin' : 'dai'
}
