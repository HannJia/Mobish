import { expect, it } from 'vitest'
import type { EventLogEntry, StoryArc } from '@/types/novel'
import type { CandidateChange } from '@/types/reconstruction'
import { candidatePreview } from './candidatePreview'

const plotline = (targetId: string): CandidateChange => ({ id: 'c', type: 'plotline', targetId, proposedValue: '{"status":"developing","note":"灯又灭了一次"}',
  evidence: [], status: 'proposed', createdAt: '', updatedAt: '' })

it('情节线候选用所指事件或剧情线的标题', () => {
  const events = [{ id: 'e1', title: '河契上的指印' }] as EventLogEntry[], arcs = [{ id: 'a1', title: '守灯线' }] as StoryArc[]
  expect(candidatePreview(plotline('e1'), [], events, arcs).title).toBe('河契上的指印')
  expect(candidatePreview(plotline('a1'), [], events, arcs).title).toBe('守灯线')
  expect(candidatePreview(plotline('gone'), [], events, arcs).title).toBe('故事变化候选')
})
