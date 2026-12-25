type Rect = { left: number; right: number; top: number; bottom: number }
export function placeSelectionToolbar(selection: Rect, bounds: Rect, size: { width: number; height: number },
  text?: Pick<Rect, 'top' | 'bottom'>) {
  const maxWidth = Math.max(0, bounds.right - bounds.left)
  const width = Math.min(size.width || 368, maxWidth), height = size.height || 40
  const left = Math.max(bounds.left, Math.min((selection.left + selection.right - width) / 2, bounds.right - width))
  const gap = 10
  const above = Math.min(text?.top ?? selection.top, selection.top) - height - gap
  const below = Math.max(text?.bottom ?? selection.bottom, selection.bottom) + gap
  let preferredTop = above >= bounds.top ? above : below
  if (text) {
    // 短章用末段下方的空白。长章贴上沿，尽量留出章名和正文；展开面板后放不下时选较远的一侧。
    const moreRoomAbove = selection.top - bounds.top > bounds.bottom - selection.bottom
    if (below + height <= bounds.bottom) preferredTop = below
    else if (above >= bounds.top || moreRoomAbove) preferredTop = bounds.top
    else preferredTop = bounds.bottom - height
  }
  const top = Math.max(bounds.top, Math.min(preferredTop, bounds.bottom - height))
  return { maxWidth: maxWidth + 'px', left: left + 'px', top: top + 'px' }
}
