// 把渲染进程排好的书稿 HTML 印成 PDF。
// 在隐藏窗口里渲染：关掉脚本、单独的临时会话、只许读这一份临时文件，印完即删。
const path = require('path')
const crypto = require('crypto')
const { fileURLToPath } = require('url')

const MAX_HTML_BYTES = 64 * 1024 * 1024
const FOOTER = '<div style="width:100%;text-align:center;font-size:9px;color:#888;"><span class="pageNumber"></span></div>'

/** 隐藏窗口只许读取这一份临时文件；网址解析不了的一律拦下。 */
function isExportFile(url, file) {
  if (!url.startsWith('file:')) return false
  try { return path.resolve(fileURLToPath(url)) === path.resolve(file) } catch { return false }
}

const SAFE_COVER_DATA_URL = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/

/** 只放行临时书稿 HTML 和安全的内嵌封面图片。 */
function isAllowedPdfRequest(url, file) {
  return typeof url === 'string' && (isExportFile(url, file) || SAFE_COVER_DATA_URL.test(url))
}

function createPdfRenderer({ BrowserWindow, session, fs, tempDir }) {
  return async function renderPdf(html) {
    if (typeof html !== 'string' || !html.startsWith('<!DOCTYPE html>') || Buffer.byteLength(html) > MAX_HTML_BYTES) throw new Error('无效的导出内容')
    const file = path.join(tempDir, `mobish-pdf-${crypto.randomUUID()}.html`)
    const partition = `pdf-export-${crypto.randomUUID()}`
    session.fromPartition(partition).webRequest.onBeforeRequest((details, callback) => callback({ cancel: !isAllowedPdfRequest(details.url, file) }))
    await fs.promises.writeFile(file, html, 'utf8')
    const win = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false, partition } })
    try {
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      win.webContents.on('will-navigate', event => event.preventDefault())
      await win.loadFile(file)
      return await win.webContents.printToPDF({
        pageSize: 'A4', margins: { top: 1, bottom: 0.9, left: 1.1, right: 1.1 },
        displayHeaderFooter: true, headerTemplate: '<span></span>', footerTemplate: FOOTER,
        generateDocumentOutline: true, generateTaggedPDF: true,
      })
    } finally {
      win.destroy()
      await fs.promises.rm(file, { force: true })
    }
  }
}

module.exports = { createPdfRenderer, isExportFile, isAllowedPdfRequest }
