import { SKILL_SEND_LIMIT } from '@/stores/config'

export interface ParsedSkill { name: string; description: string; instructions: string }

export function parseSkillMarkdown(text: string, filename?: string): ParsedSkill {
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n')
  const metadata = { name: '', description: '' }
  let start = 0
  if (lines[0] === '---') {
    const closing = lines.indexOf('---', 1)
    if (closing < 0) throw new Error('SKILL.md 开头的 --- 没有闭合。')
    start = closing + 1
    for (let index = 1; index < closing; index++) {
      const field = /^(name|description):[ \t]*(.*)$/.exec(lines[index])
      if (!field) continue
      const key = field[1] as keyof typeof metadata
      const value = field[2].trim()
      if (value.startsWith('|') || value.startsWith('>')) {
        const block: string[] = []
        while (index + 1 < closing && /^(?:[ \t]|$)/.test(lines[index + 1])) block.push(lines[++index])
        const indent = block.reduce((min, line) => line.trim()
          ? Math.min(min, /^[ \t]*/.exec(line)![0].length)
          : min, Infinity)
        metadata[key] = block.map(line => line.slice(indent)).join(value[0] === '|' ? '\n' : ' ').trim()
      } else {
        metadata[key] = /^(["'])(.*)\1$/.exec(value)?.[2] ?? value
      }
    }
  }

  let end = lines.length
  while (start < end && !lines[start].trim()) start++
  while (end > start && !lines[end - 1].trim()) end--
  if (start === end) throw new Error('SKILL.md 没有正文。')

  const instructions = lines.slice(start, end).join('\n')
  const heading = /^#{1,6}[ \t]+(\S.*)$/m.exec(instructions)?.[1].replace(/[ \t]+#+[ \t]*$/, '').trim()
  return { name: metadata.name || heading || filename?.replace(/\.[^.]+$/, '') || '', description: metadata.description, instructions }
}

export function skillTextStats(text: string): { chars: number; tokens: number; sentChars: number; truncated: boolean } {
  let chars = 0, words = 0, other = 0
  for (const [, word] of text.matchAll(/([A-Za-z]+)|\S/gu)) {
    if (word) {
      words++
      chars += word.length
    } else {
      other++
      chars++
    }
  }
  const length = text.trim().length
  return { chars, tokens: other + Math.ceil(13 * words / 10), sentChars: Math.min(length, SKILL_SEND_LIMIT), truncated: length > SKILL_SEND_LIMIT }
}
