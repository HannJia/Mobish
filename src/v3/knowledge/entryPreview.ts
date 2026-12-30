import type { KBEntry } from '@/types/knowledge'

/** 列表里的一行说明：有摘要用摘要，否则取正文开头（去掉与标题重复的部分和 Markdown 符号）。 */
export function entryPreview(entry: KBEntry) {
  let text = (entry.summary?.trim() || entry.content)
    .replace(/^#+\s*/gm, '')
    .replace(/^\s*\|?[\s|:-]*-{3,}[\s|:-]*$/gm, '')
    .replace(/^\s*(?:[-*]|>)\s+/gm, '')
    .replace(/\|/g, ' ').replace(/[`*_]/g, '').replace(/\s+/g, ' ').trim()
  const title = entry.title.trim()
  if (title && text.startsWith(title)) text = text.slice(title.length).trim()
  return text.length > 80 ? text.slice(0, 80) + '…' : text
}
