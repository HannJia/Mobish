import { expect, it } from 'vitest'
import { placeSelectionToolbar } from './selectionToolbar'
const bounds = { left: 364, right: 884, top: 60, bottom: 862 }
it('选中第二段时优先放在第三段后面，避开短章全部正文', () => {
  const result = placeSelectionToolbar({ left: 490, right: 760, top: 345, bottom: 410 }, bounds,
    { width: 520, height: 106 }, { top: 290, bottom: 472 })
  expect(result.top).toBe('482px')
})
it('长文优先避开可见正文，窄窗展开后贴到离选区更远的一边', () => {
  const selection = { left: 420, right: 550, top: 290, bottom: 330 }
  const text = { top: 240, bottom: 800 }
  expect(placeSelectionToolbar(selection, bounds, { width: 500, height: 120 }, text).top).toBe('60px')
  expect(placeSelectionToolbar(selection, bounds, { width: 530, height: 270 }, text))
    .toEqual({ top: '592px', left: '364px', maxWidth: '520px' })
})
it('centers the compact toolbar while keeping it inside the writing column', () => {
  expect(placeSelectionToolbar({ left: 790, right: 880, top: 300, bottom: 330 }, bounds, { width: 368, height: 40 }))
    .toEqual({ maxWidth: '520px', left: '516px', top: '250px' })
})
it('places a wrapped narrow toolbar below a selection near the top', () => {
  expect(placeSelectionToolbar({ left: 100, right: 200, top: 70, bottom: 100 }, { left: 90, right: 350, top: 60, bottom: 862 }, { width: 260, height: 78 }))
    .toEqual({ maxWidth: '260px', left: '90px', top: '110px' })
})
