export const styleScenes = ['对白', '动作', '心理', '环境', '过渡'] as const
export type StyleScene = typeof styleScenes[number]
export type StyleSampleKind = 'authored' | 'imported' | 'acceptedEdit' | 'rejected' | 'rerolled'

export interface StyleSample {
  id: string
  novelId: string
  chapterId?: string
  kind: StyleSampleKind
  scene?: StyleScene
  text: string
  aiText?: string
  sourceId: string
  createdAt: string
}

export interface StyleProfileEntry {
  id: string
  scene?: StyleScene
  instruction: string
  evidenceIds: string[]
  status: 'pending' | 'confirmed'
  editedByAuthor: boolean
  updatedAt: string
}

export interface StyleReplacement {
  id: string
  from: string
  to: string
  evidenceIds: string[]
  count: number
  sentences: string[]
  status: 'collecting' | 'pending' | 'confirmed' | 'disabled'
  updatedAt: string
}

export interface StyleLearningState {
  version: 1
  samples: StyleSample[]
  profile: StyleProfileEntry[]
  replacements: StyleReplacement[]
  effectiveChars: number
  totalEditCount: number
  profileUpdatedAt?: string
  extractMode: 'reminder' | 'manual'
  seenSourceIds: string[]
}

export function emptyStyleLearning(): StyleLearningState {
  return { version: 1, samples: [], profile: [], replacements: [], effectiveChars: 0,
    totalEditCount: 0, extractMode: 'reminder', seenSourceIds: [] }
}

export function isStyleScene(value: unknown): value is StyleScene {
  return styleScenes.some(scene => scene === value)
}
