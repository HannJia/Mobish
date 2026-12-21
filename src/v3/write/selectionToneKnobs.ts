export type DialogueTone = 'keep' | 'literary' | 'colloquial'
export type ParagraphRhythm = 'keep' | 'tight' | 'relaxed'
export type EmotionExpression = 'keep' | 'restrained' | 'vivid'
export type EndingHook = 'keep' | 'gentle' | 'sharp'

export interface ToneKnobs {
  dialogueTone: DialogueTone
  paragraphRhythm: ParagraphRhythm
  emotionExpression: EmotionExpression
  endingHook: EndingHook
}

export const DEFAULT_TONE_KNOBS: ToneKnobs = {
  dialogueTone: 'keep',
  paragraphRhythm: 'keep',
  emotionExpression: 'keep',
  endingHook: 'keep',
}

export const TONE_KNOB_GROUPS = [
  { key: 'dialogueTone', label: '对白口语度', options: [{ value: 'keep', label: '保持原样' }, { value: 'literary', label: '更书面克制' }, { value: 'colloquial', label: '更自然口语' }] },
  { key: 'paragraphRhythm', label: '段落呼吸', options: [{ value: 'keep', label: '保持原样' }, { value: 'tight', label: '更紧凑短句' }, { value: 'relaxed', label: '更舒展从容' }] },
  { key: 'emotionExpression', label: '情绪外显度', options: [{ value: 'keep', label: '保持原样' }, { value: 'restrained', label: '更克制留白' }, { value: 'vivid', label: '更外放浓烈' }] },
  { key: 'endingHook', label: '章末悬念', options: [{ value: 'keep', label: '保持原样' }, { value: 'gentle', label: '平缓收束' }, { value: 'sharp', label: '强钩子留白' }] },
] as const

export function activeToneKnobCount(knobs: ToneKnobs): number {
  return Object.values(knobs).filter(value => value !== 'keep').length
}

export function buildToneKnobInstruction(knobs: ToneKnobs): string {
  const instructions: string[] = []
  if (knobs.dialogueTone === 'literary') instructions.push('对白更书面克制，保留人物身份差异，避免生硬古雅。')
  if (knobs.dialogueTone === 'colloquial') instructions.push('对白更自然口语，保留人物关系和潜台词，避免网络套话。')
  if (knobs.paragraphRhythm === 'tight') instructions.push('段落更紧凑，多用有动作的短句，删去不影响推进的空转。')
  if (knobs.paragraphRhythm === 'relaxed') instructions.push('段落更舒展从容，保留必要停顿和感官铺垫，不把句子切得过碎。')
  if (knobs.emotionExpression === 'restrained') instructions.push('情绪更克制，用动作、细节和留白承载情绪，少直接下结论。')
  if (knobs.emotionExpression === 'vivid') instructions.push('情绪更外放浓烈，让动作、语气和感官反应更鲜明，避免空泛形容。')
  if (knobs.endingHook === 'gentle') instructions.push('结尾平缓收束，留下余味和自然的下一步，不强行制造突发悬念。')
  if (knobs.endingHook === 'sharp') instructions.push('结尾留下明确而有依据的问题、变化或选择，形成有分寸的强钩子。')
  return instructions.length ? `文学向临时微调：\n${instructions.join('\n')}` : ''
}
