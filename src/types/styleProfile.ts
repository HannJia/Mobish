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
}

export interface StyleBinding {
  profileId: string
  name: string
  source: StyleSource
  writingRules: string
  ownExamples?: string[]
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
