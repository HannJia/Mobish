// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Novel } from '@/types/novel'
import { exportToPdf, pdfHtml } from './exportPdf'

afterEach(() => { vi.restoreAllMocks(); delete (window as { electronAPI?: unknown }).electronAPI })

const novel = {
  title: '驿路<春>', genreLabel: '历史', subGenreLabel: '架空', synopsis: '一个驿卒的故事。', outline: '# 第一卷\n- **起**：入驿',
  chapters: [
    { chapterIndex: 0, title: '第一章 入驿', content: '晨雾未散。\n<script>alert(1)</script>​' },
    { chapterIndex: 1, title: '风起', content: '' },
  ],
} as unknown as Novel

describe('pdf export', () => {
  it('lays out the same structure as the Word export, with headings for bookmarks and a page per chapter', () => {
    const html = pdfHtml(novel)
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true)
    expect(html).toContain('<title>驿路&lt;春&gt;</title>')
    expect(html).toContain('<h1 class="cover">《驿路&lt;春&gt;》</h1>\n<p class="subtitle">历史 · 架空</p>\n<h2 class="page">内容简介</h2>')
    expect(html).toContain('<h2>总大纲</h2>\n<h3>第一卷</h3>')
    expect(html).toContain('<h2 class="page">第1章 入驿</h2>\n<p>晨雾未散。</p>\n<p>&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).toContain('<h2 class="page">第2章 风起</h2>\n<p>（本章暂无正文）</p>')
    expect(html).not.toContain('<script>')
  })

  it('puts the first chapter right after the title when exporting the body only', () => {
    const html = pdfHtml(novel, { bodyOnly: true })
    expect(html).not.toContain('内容简介')
    expect(html).toContain('<h1>《驿路&lt;春&gt;》</h1>\n<h2>第1章 入驿</h2>')
  })

  it('adds a validated standalone cover page to the complete PDF HTML', () => {
    const html = pdfHtml(novel, { coverDataUrl: 'data:image/jpeg;base64,AA==' })
    expect(html).toContain('<section class="cover-page"><img class="cover-img" src="data:image/jpeg;base64,AA==" alt="作品封面" /></section>')
    expect(pdfHtml(novel, { coverDataUrl: 'data:text/html;base64,AA==' })).not.toContain('<section class="cover-page">')
    expect(pdfHtml(novel, { bodyOnly: true, coverDataUrl: 'data:image/jpeg;base64,AA==' })).not.toContain('<section class="cover-page">')
  })

  it('has the desktop app print the cleaned manuscript and downloads the result', async () => {
    const exportPdf = vi.fn().mockResolvedValue(new Uint8Array([37, 80, 68, 70]))
    ;(window as { electronAPI?: unknown }).electronAPI = { exportPdf }
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { expect(this.download).toBe('驿路<春>.pdf') })
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:pdf')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    expect(await exportToPdf(novel)).toEqual({ removed: 1, viaPrint: false })
    expect(exportPdf.mock.calls[0][0]).not.toContain('​')
    expect(click).toHaveBeenCalledOnce()
  })
})
