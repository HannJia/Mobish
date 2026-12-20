// 导出 PDF：版式和 Word 导出一致（书名页 → 简介、总纲 → 每章另起一页，正文首行缩进两字）。
// 桌面版由主进程在隐藏窗口里印成 PDF，带页码和章节书签；浏览器版打开打印窗口，由作者选「另存为 PDF」。
import type { Novel } from '@/types/novel'
import { docxBlocks } from './exportDocx'
import { cleanNovelForExport } from './invisibleChars'
import { isSafeCoverDataUrl, resolveBookCoverForExport } from './coverCanvas'

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]!)

// 印刷用的独立页面，不在软件界面里显示，所以字体和颜色直接写死。
const STYLE = `@page { size: A4; }
html { font: 12pt/1.9 "Songti SC", STSong, SimSun, "Noto Serif CJK SC", "Source Han Serif SC", serif; color: #111; }
body { margin: 0; }
p { margin: 0; text-indent: 2em; text-align: justify; orphans: 2; widows: 2; }
h1, h2, h3, .subtitle { font-family: "PingFang SC", "Heiti SC", "Microsoft YaHei", SimHei, "Noto Sans CJK SC", sans-serif; text-indent: 0; }
h1 { margin: 0 0 18pt; font-size: 22pt; text-align: center; }
h1.cover { margin-top: 28%; }
.subtitle { margin-bottom: 24pt; font-size: 11pt; color: #555; text-align: center; }
h2 { margin: 0 0 18pt; font-size: 16pt; text-align: center; break-after: avoid; }
h2:not(.page) { margin-top: 24pt; }
h3 { margin: 12pt 0 6pt; font-size: 13pt; break-after: avoid; }
.page { break-before: page; }
.cover-page { height: 94vh; max-height: 245mm; box-sizing: border-box; display: flex; align-items: center; justify-content: center; break-after: page; }
.cover-img { display: block; max-width: 100%; max-height: 100%; object-fit: contain; }`

/**
 * 排好版的完整 HTML 文档；书名进 h1，简介、总纲和各章进 h2，总纲里的小标题进 h3，PDF 书签按这三级生成。
 * 含总纲时书名单独成页；只导出正文时书名紧接第一章。
 */
export function pdfHtml(novel: Novel, options: { bodyOnly?: boolean; coverDataUrl?: string } = {}): string {
  let firstSection = !options.bodyOnly
  const body = docxBlocks(novel, options).map(block => {
    const text = escapeHtml(block.text)
    const page = block.pageBreakBefore || (block.style === 'Heading1' && firstSection) ? ' class="page"' : ''
    if (block.style === 'Heading1') firstSection = false
    if (block.style === 'Title') return options.bodyOnly ? `<h1>${text}</h1>` : `<h1 class="cover">${text}</h1>`
    if (block.style === 'Subtitle') return `<p class="subtitle">${text}</p>`
    if (block.style === 'Heading1') return `<h2${page}>${text}</h2>`
    if (block.style === 'Heading2') return `<h3>${text}</h3>`
    return `<p>${text}</p>`
  }).join('\n')
  const cover = !options.bodyOnly && options.coverDataUrl && isSafeCoverDataUrl(options.coverDataUrl)
    ? `<section class="cover-page"><img class="cover-img" src="${options.coverDataUrl}" alt="作品封面" /></section>\n`
    : ''
  return `<!DOCTYPE html>\n<html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(novel.title)}</title><style>${STYLE}</style></head><body>\n${cover}${body}\n</body></html>`
}

async function printInBrowser(html: string) {
  const frame = document.createElement('iframe')
  frame.setAttribute('aria-hidden', 'true')
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0'
  frame.srcdoc = html
  const loaded = new Promise(resolve => frame.addEventListener('load', resolve, { once: true }))
  document.body.appendChild(frame)
  await loaded
  frame.contentWindow!.print()
  frame.remove()
}

/** 返回清理掉的隐形字符数，以及是否改走了打印窗口。 */
export async function exportToPdf(sourceNovel: Novel, options: { bodyOnly?: boolean } = {}): Promise<{ removed: number; viaPrint: boolean }> {
  const { novel, removed } = cleanNovelForExport(sourceNovel)
  let coverDataUrl: string | undefined
  if (!options.bodyOnly) {
    try { coverDataUrl = (await resolveBookCoverForExport(novel, 'image/jpeg'))?.dataUrl } catch { coverDataUrl = undefined }
  }
  const html = pdfHtml(novel, { ...options, coverDataUrl })
  const render = window.electronAPI?.exportPdf
  if (!render) { await printInBrowser(html); return { removed, viaPrint: true } }
  const bytes = await render(html)
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/pdf' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `${novel.title}.pdf`
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
  return { removed, viaPrint: false }
}
