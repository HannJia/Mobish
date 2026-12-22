// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { moveRailItem, railPrefs, resetRailPrefs, setRailItemPinned, visibleRailItems } from './railPrefs'

describe('rail preferences', () => {
  beforeEach(() => {
    localStorage.clear()
    resetRailPrefs()
  })

  it('uses the five-item default layout and filters cloud entries', () => {
    const desktop = visibleRailItems(true)
    expect(desktop.pinned.map(item => item.id)).toEqual(['shelf', 'write', 'plan', 'codex', 'review'])
    expect(desktop.overflow.map(item => item.id)).toEqual(['auto', 'breakdown', 'style', 'cloud'])
    expect(visibleRailItems(false).overflow.map(item => item.id)).toEqual(['auto', 'breakdown', 'style'])
  })

  it('keeps shelf pinned and persists sorting and visibility', () => {
    setRailItemPinned('write', false)
    moveRailItem('style', 'up')
    expect(railPrefs.items.find(item => item.id === 'shelf')?.pinned).toBe(true)
    expect(visibleRailItems(true).pinned.map(item => item.id)).toEqual(['shelf', 'plan', 'codex', 'review'])
    expect(JSON.parse(localStorage.getItem('mojian-v3-rail-prefs')!).items).toEqual(expect.arrayContaining([{ id: 'write', pinned: false }]))
  })
})
