export type StyleSource = 'own' | 'reference'
export const STYLE_SECTIONS = {
  overview: '整体印象',
  syntax: '句式',
  diction: '用词',
  rhetoric: '修辞',
  rhythm: '节奏',
  distance: '叙事视角与距离',
  tone: '氛围与语调',
} as const

export interface StyleStats {
  bodyChars: number
  sentenceCount: number
  meanSentenceLength: number
  sentenceLengthSD: number
  sentenceSharePct: { short: number; medium: number; long: number }
  paragraphCount: number
  meanParagraphLength: number
  punctuationPer100Chars: Record<'comma' | 'period' | 'exclaim' | 'question' | 'quote', number>
}

export interface StyleAnchor {
  fragment: number
  paragraph: number
  note: string
  excerpt?: string
  /** 出处，例如「《雾港》第 3 章 · 第 12 段」；素材原文不保存，作者靠它回看 */
  origin?: string
  /** 本人作品的段落：可以直接打开原章 */
  link?: { novelId: string; chapterId: string }
}

export interface StyleBinding {
  profileId: string
  name: string
  source: StyleSource
  writingRules: string
  ownExamples?: string[]
  /** 绑定时的统计快照：文风体检和审校里的本地对照用，不发给模型 */
  stats?: StyleStats
  boundAt: string
  profileUpdatedAt: string
}

export interface StyleProfile {
  id: string
  name: string
  description: string
  source: StyleSource
  sourceLabel: string
  stats: StyleStats
  sections: Record<keyof typeof STYLE_SECTIONS, string>
  writingRules: string
  anchors: StyleAnchor[]
  createdAt: string
  updatedAt: string
}
