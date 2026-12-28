// @vitest-environment happy-dom
import { createRequire } from 'node:module'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { decideWindowClose, registerWindowCloseGuard, windowCloseContext } from './windowClose'
import { dialogs, dismissDialog, runDialogAction } from '@/v3/feedback'
import router from '@/router'
import { startChapterCompletion } from '@/v3/write/chapterCompletionRuns'
import type { Chapter } from '@/types/novel'

const require = createRequire(import.meta.url)
const { approveWindowUnload } = require('../../app-main/windowClose.cjs')

function openDialog() {
  expect(dialogs).toHaveLength(1)
  return dialogs[0]
}

describe('desktop close confirmation', () => {
  beforeEach(() => { dialogs.splice(0) })

  const workspaces = ['/create', '/generate/book', '/settings', '/breakdown', '/breakdown/job',
    '/write/book', '/write/book/chapter', '/plan/book', '/codex/book', '/knowledge', '/knowledge/book',
    '/review/book', '/auto/book', '/characters/book', '/data/book', '/inspiration/book', '/chapters/book', '/outline/book']
  it.each(workspaces)('asks inside the app before closing %s and keeps dirty warnings', async path => {
    const route = router.resolve(path)
    expect(route.name).not.toBe('V3NotFound')
    expect(windowCloseContext(route.path)).toEqual({ dirty: false, inspiration: false })

    const kept = decideWindowClose(route.path)
    const first = openDialog()
    expect(first).toMatchObject({ kind: 'warning', title: '退出墨笔生花？', positiveText: '退出', negativeText: '继续编辑' })
    await runDialogAction(first.id, 'negative')
    await expect(kept).resolves.toEqual({ proceed: false, confirmed: false })

    const unregister = registerWindowCloseGuard(() => ({ dirty: true }))
    try {
      const leaving = decideWindowClose(route.path)
      const second = openDialog()
      expect(second.content).toContain('未保存')
      await runDialogAction(second.id, 'positive')
      await expect(leaving).resolves.toEqual({ proceed: true, confirmed: true })
    } finally { unregister() }
  })

  it('closes the shelf without asking even if a guard from the previous page is registered', async () => {
    const unregister = registerWindowCloseGuard(() => ({ dirty: true, inspiration: true }))
    try {
      await expect(decideWindowClose(router.resolve('/').path)).resolves.toEqual({ proceed: true, confirmed: false })
      expect(dialogs).toHaveLength(0)
    } finally { unregister() }
  })

  it('后台还在完成章节时写明会停下，在书架上也要问', async () => {
    const chapter = { id: 'c3', chapterIndex: 2 } as Chapter
    const task = startChapterCompletion('book', chapter, ['summary'])
    try {
      for (const path of ['/', '/write/book']) {
        const kept = decideWindowClose(router.resolve(path).path), dialog = openDialog()
        expect(dialog.content).toBe('第 3 章还在完成，退出就会停下。做完的步骤会留着，下次打开再点「完成本章」接着做。')
        await runDialogAction(dialog.id, 'negative')
        await expect(kept).resolves.toEqual({ proceed: false, confirmed: false })
      }
    } finally { task.finish() }
    await expect(decideWindowClose('/')).resolves.toEqual({ proceed: true, confirmed: false })
    expect(dialogs).toHaveLength(0)
  })

  it('gives creation and breakdown discussion their inspiration recovery copy', async () => {
    const unregister = registerWindowCloseGuard(() => ({ inspiration: true }))
    try {
      void decideWindowClose(router.resolve('/create').path)
      expect(openDialog().content).toContain('历史会话')
    } finally { unregister() }
    dialogs.splice(0)
    expect(windowCloseContext(router.resolve('/breakdown/discuss/session').path)).toEqual({ dirty: false, inspiration: true })
    void decideWindowClose(router.resolve('/breakdown/discuss/session').path)
    expect(openDialog().content).toContain('历史会话')
  })

  it('Esc or the close button keeps the window', async () => {
    const decision = decideWindowClose('/settings')
    dismissDialog(openDialog().id)
    await expect(decision).resolves.toEqual({ proceed: false, confirmed: false })
  })

  it('shows a hidden window again before asking about a dirty unload', () => {
    const win = { isVisible: vi.fn(() => false), show: vi.fn() }
    const dialog = { showMessageBoxSync: vi.fn(() => 0) }
    const reset = vi.fn()
    approveWindowUnload({ preventDefault: vi.fn() }, win, dialog, 'saved', reset)
    expect(win.show).toHaveBeenCalledOnce()
    expect(win.show.mock.invocationCallOrder[0]).toBeLessThan(dialog.showMessageBoxSync.mock.invocationCallOrder[0])
    expect(reset).toHaveBeenCalledOnce()
  })

  it('allows a confirmed or approved update unload without prompting', () => {
    for (const approval of ['confirmed', 'update']) {
      const event = { preventDefault: vi.fn() }, dialog = { showMessageBoxSync: vi.fn() }
      approveWindowUnload(event, {}, dialog, approval, vi.fn())
      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(dialog.showMessageBoxSync).not.toHaveBeenCalled()
    }
  })
})
