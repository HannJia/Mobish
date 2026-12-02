import type { ChatMessage } from './ai'
import type { StyleLearningState, StyleScene } from '@/types/styleLearning'
import type { StyleBinding } from '@/types/styleProfile'
import { guessScene } from './styleLearning'

export const PERSONAL_STYLE_PRIORITY = '作品事实、知情状态、已确认计划、本次操作范围与输出格式优先于【作者写法】。'
const BOUND_STYLE_PRIORITY = '表达方式冲突时依次采用本书规则、绑定文风、作者个人习惯、通用写作技巧。'
export function personalStylePriority(block?: string) {
  return PERSONAL_STYLE_PRIORITY + (block?.includes('【绑定文风】\n') ? BOUND_STYLE_PRIORITY : '')
}

export function appendPersonalStyle(messages: ChatMessage[], personalStyle?: string): ChatMessage[] {
  if (!personalStyle) return messages
  const index = messages.length - 1
  messages[index] = { ...messages[index], content: messages[index].content + `\n\n${personalStylePriority(personalStyle)}\n【作者写法】\n${personalStyle}` }
  return messages
}

export function buildPersonalStyleBlock(options: {
  state: StyleLearningState; bookRules?: string; binding?: StyleBinding; novelId: string; scene?: StyleScene; context?: string
}): string {
  const { state, bookRules = '', binding, novelId, context = '' } = options
  const scene = options.scene ?? guessScene(context)
  const sections: string[] = []
  const seen = new Set<string>()
  const size = (text: string) => [...text].length
  let remaining = binding ? 4000 : 3000

  function bodyBudget(title: string, limit: number) {
    return Math.min(limit, remaining - size(title) - 1 - (sections.length ? 2 : 0))
  }

  function addSection(title: string, lines: string[]) {
    const section = title + '\n' + lines.join('\n')
    remaining -= size(section) + (sections.length ? 2 : 0)
    sections.push(section)
  }

  function addRules(title: string, sources: string[], limit: number, truncate = false) {
    const lines: string[] = []
    let budget = bodyBudget(title, limit)
    for (const source of sources) {
      const line = source.trim()
      if (!line || seen.has(line)) continue
      const gap = Number(lines.length > 0)
      const available = budget - gap
      if (available <= 0) break
      const chars = [...line]
      if (chars.length > available && !truncate) continue
      const text = chars.slice(0, available).join('').trimEnd()
      if (seen.has(text) || !text) continue
      seen.add(text)
      lines.push(text)
      budget -= size(text) + gap
    }
    if (lines.length) addSection(title, lines)
  }

  addRules('【本书规则】', bookRules.split(/\r?\n/), 1600, true)
  if (binding) addRules('【绑定文风】', binding.writingRules.split(/\r?\n/), 1500)
  const score = (tag?: StyleScene) => tag === scene ? 2 : tag === undefined ? 1 : 0
  const profile = state.profile.filter(entry => entry.status === 'confirmed').sort((a, b) => score(b.scene) - score(a.scene))
  addRules('【作者档案】', profile.flatMap(entry => entry.instruction.split(/\r?\n/)), 600)
  const replacements = state.replacements.filter(entry => entry.status === 'confirmed')
    .sort((a, b) => Number(context.includes(b.from)) - Number(context.includes(a.from)))
  addRules('【个人替换】', replacements.map(entry => `${entry.from} → ${entry.to}`), 200)

  const label = '【文风示例】只借鉴节奏、措辞和叙述距离，不要照搬人物、情节或原句。'
  if (scene || binding?.source === 'own') {
    const samples = state.samples.filter(item => scene && item.scene === scene && item.text && item.kind !== 'rejected' && item.kind !== 'rerolled')
      .sort((a, b) => Number(b.novelId === novelId) - Number(a.novelId === novelId) || b.createdAt.localeCompare(a.createdAt))
    const texts: string[] = []
    let budget = bodyBudget(label, 600)
    const examples = binding?.source === 'own' ? (binding.ownExamples || []) : []
    for (const text of [...examples.slice(0, 2), ...samples.map(item => item.text)]) {
      const cost = size(text) + Number(texts.length > 0)
      if (cost > budget) continue
      if (binding && texts.includes(text)) continue
      texts.push(text)
      budget -= cost
      if (texts.length === 2) break
    }
    if (texts.length) addSection(label, texts)
  }
  return sections.join('\n\n')
}
