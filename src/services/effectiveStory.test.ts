import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Novel } from '@/types/novel'
import * as dataPanelReference from './dataPanelReference'
import * as entityProvenance from './entityProvenance'
import { createProjectionScope, formatEntitySourceWarnings, withCurrentStoryEntities, withProjectionScope } from './effectiveStory'

describe('story projection scope', () => {
  const novel = { id: 'novel-1', characters: [], eventLog: [], storyArcs: [], dataPanels: [], chapters: [] } as unknown as Novel

  afterEach(() => { vi.restoreAllMocks() })

  it('shares projections for the same source and boundary across story views and warnings', () => {
    const entities = vi.spyOn(entityProvenance, 'projectCanonicalEntities')
    const panels = vi.spyOn(dataPanelReference, 'projectDataPanelReferences')
    withProjectionScope(createProjectionScope(), () => {
      withCurrentStoryEntities(novel, 0)
      const caller = { ...novel, chapterPlans: [] }
      const projected = withCurrentStoryEntities(caller, 0)
      expect(projected.chapterPlans).toBe(caller.chapterPlans)
      formatEntitySourceWarnings(projected, 0)
    })
    expect(entities).toHaveBeenCalledTimes(1)
    expect(panels).toHaveBeenCalledTimes(1)
  })

  it('keeps exact boundaries and different source references separate', () => {
    const entities = vi.spyOn(entityProvenance, 'projectCanonicalEntities')
    const other = { ...novel, chapters: [...novel.chapters] }
    withProjectionScope(createProjectionScope(), () => {
      withCurrentStoryEntities(novel, 0)
      withCurrentStoryEntities(novel, 1)
      withCurrentStoryEntities(novel)
      withCurrentStoryEntities(other, 0)
      withCurrentStoryEntities(novel, 0)
    })
    expect(entities).toHaveBeenCalledTimes(4)
  })

  it('projects each time outside a scope', () => {
    const entities = vi.spyOn(entityProvenance, 'projectCanonicalEntities')
    withProjectionScope(createProjectionScope(), () => { withCurrentStoryEntities(novel, 0) })
    withCurrentStoryEntities(novel, 0)
    withCurrentStoryEntities(novel, 0)
    expect(entities).toHaveBeenCalledTimes(3)
  })
})
