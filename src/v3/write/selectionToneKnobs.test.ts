import { describe, expect, it } from 'vitest'
import { activeToneKnobCount, buildToneKnobInstruction, DEFAULT_TONE_KNOBS } from './selectionToneKnobs'

describe('selectionToneKnobs', () => {
  it('默认不向普通改写增加指导', () => {
    expect(activeToneKnobCount(DEFAULT_TONE_KNOBS)).toBe(0)
    expect(buildToneKnobInstruction(DEFAULT_TONE_KNOBS)).toBe('')
  })

  it('统计生效项并生成中文约束', () => {
    const knobs = { ...DEFAULT_TONE_KNOBS, dialogueTone: 'colloquial' as const, paragraphRhythm: 'tight' as const }
    expect(activeToneKnobCount(knobs)).toBe(2)
    const instruction = buildToneKnobInstruction(knobs)
    expect(instruction).toContain('对白更自然口语')
    expect(instruction).toContain('段落更紧凑')
    expect(instruction).not.toContain('AI 检测')
  })
})
