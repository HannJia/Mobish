import type { CreationOutlineFormat, CreationOutlineInput } from '@/types/creationEntry'
import { assertCreationOutlineInput, CREATION_OUTLINE_LIMITS, validateCreationOutlineText } from './creationEntryInput'
import { decodeTextBytes } from './textBytes'

/** Reads only a user-selected local file. No model, upload, PDF/OCR or URL path. */
export async function readCreationOutlineFile(file: File): Promise<CreationOutlineInput> {
  const format = file.name.split('.').pop()?.toLowerCase()
  if (!format || !['txt', 'md', 'markdown', 'docx'].includes(format)) throw new Error('只支持 TXT、Markdown（.md / .markdown）和 DOCX；不支持 DOC、PDF 或 JSON 设定')
  if (!file.size) throw new Error('文件为空，请重新选择')
  if (file.size > CREATION_OUTLINE_LIMITS.fileBytes) throw new Error('大纲文件不能超过 10 MB')
  let text: string
  if (format === 'docx') {
    // Reuse the bounded ZIP reader and Mammoth extractor. The extension is already fixed to DOCX.
    const { readKnowledgeFile } = await import('./knowledgeImport')
    text = await readKnowledgeFile(file)
  } else {
    text = decodeTextBytes(await file.arrayBuffer())
  }
  validateCreationOutlineText(text)
  const input: CreationOutlineInput = { source: 'file', fileName: file.name, format: format as CreationOutlineFormat, fileBytes: file.size,
    originalText: text, text, capturedAt: new Date().toISOString() }
  assertCreationOutlineInput(input)
  return input
}
