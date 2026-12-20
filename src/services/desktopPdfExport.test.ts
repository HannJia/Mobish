// @vitest-environment node
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
const require = createRequire(import.meta.url)
const { createPdfRenderer, isExportFile, isAllowedPdfRequest } = require('../../app-main/pdfExport.cjs')

function fakes(print: () => Promise<Uint8Array>) {
  const files = new Map<string, string>()
  const fs = { promises: {
    writeFile: vi.fn(async (file: string, text: string) => { files.set(file, text) }),
    rm: vi.fn(async (file: string) => { files.delete(file) }),
  } }
  let filter: ((details: { url: string }, callback: (result: { cancel: boolean }) => void) => void) | undefined
  const session = { fromPartition: vi.fn(() => ({ webRequest: { onBeforeRequest: (listener: typeof filter) => { filter = listener } } })) }
  const windows: Array<{ options: unknown; destroy: ReturnType<typeof vi.fn>; loaded?: string }> = []
  class BrowserWindow {
    options: unknown; destroy = vi.fn(); loaded?: string
    webContents = { setWindowOpenHandler: vi.fn(), on: vi.fn(), printToPDF: vi.fn(print) }
    constructor(options: unknown) { this.options = options; windows.push(this) }
    async loadFile(file: string) { this.loaded = file; expect(files.has(file)).toBe(true) }
  }
  return { files, fs, session, windows, BrowserWindow, filter: () => filter! }
}

describe('desktop pdf export', () => {
  it('prints from a script-free hidden window that can only read the temp file, then removes it', async () => {
    const env = fakes(async () => new Uint8Array([1, 2]))
    const render = createPdfRenderer({ ...env, tempDir: path.resolve('tmp-test') })
    expect(await render('<!DOCTYPE html><p>正文</p>')).toEqual(new Uint8Array([1, 2]))
    const [win] = env.windows
    expect(win.options).toMatchObject({ show: false, webPreferences: { javascript: false, sandbox: true, nodeIntegration: false } })
    expect(win.destroy).toHaveBeenCalledOnce()
    expect(env.files.size).toBe(0)
    const decide = (url: string) => { let cancel; env.filter()({ url }, result => { cancel = result.cancel }); return cancel }
    expect(decide(pathToFileURL(win.loaded!).href)).toBe(false)
    expect(decide('https://example.com/track.png')).toBe(true)
    expect(decide(pathToFileURL(path.resolve('tmp-test/other.html')).href)).toBe(true)
  })

  it('cleans up when printing fails and refuses anything but a full HTML document', async () => {
    const env = fakes(async () => { throw new Error('打印失败') })
    const render = createPdfRenderer({ ...env, tempDir: path.resolve('tmp-test') })
    await expect(render('<!DOCTYPE html><p>正文</p>')).rejects.toThrow('打印失败')
    expect(env.windows[0].destroy).toHaveBeenCalledOnce()
    expect(env.files.size).toBe(0)
    for (const bad of [null, '<p>x</p>', 'https://example.com']) await expect(render(bad)).rejects.toThrow('无效的导出内容')
    expect(env.windows).toHaveLength(1)
  })

  it('matches only the export file itself', () => {
    const file = path.resolve('tmp-test/a.html')
    expect(isExportFile(pathToFileURL(file).href, file)).toBe(true)
    expect(isExportFile('file://remote-host/share/a.html', file)).toBe(false)
    expect(isExportFile('data:text/html,x', file)).toBe(false)
  })

  it('allows only safe image data URLs in addition to the temporary HTML', () => {
    const file = path.resolve('tmp-test/a.html')
    expect(isAllowedPdfRequest('data:image/png;base64,AA==', file)).toBe(true)
    expect(isAllowedPdfRequest('data:image/webp;base64,AA==', file)).toBe(true)
    expect(isAllowedPdfRequest('data:text/html;base64,AA==', file)).toBe(false)
    expect(isAllowedPdfRequest('data:image/svg+xml;base64,AA==', file)).toBe(false)
    expect(isAllowedPdfRequest('file:///other.html', file)).toBe(false)
  })
})
