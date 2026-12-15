import { describe, expect, it } from 'vitest'
import { parseSkillMarkdown, skillFileName, skillTextStats, skillToMarkdown } from './skillImport'

describe('parseSkillMarkdown', () => {
  it('reads plain Markdown and retains a delimiter inside the body', () => {
    expect(parseSkillMarkdown('\n# 场景\n\n保留正文。\n---\n继续。\n')).toEqual({
      name: '场景', description: '', instructions: '# 场景\n\n保留正文。\n---\n继续。',
    })
  })

  it('handles BOM, CRLF, and quoted values with a colon', () => {
    const text = '\uFEFF---\r\nname: \'示例\'\r\ndescription: "含: 冒号"\r\n---\r\n\r\n规则一\r\n规则二\r\n'
    expect(parseSkillMarkdown(text)).toEqual({ name: '示例', description: '含: 冒号', instructions: '规则一\n规则二' })
  })

  it.each([
    ['>', '第一行 第二行'],
    ['|', '第一行\n第二行'],
  ])('reads a %s description block', (indicator, description) => {
    expect(parseSkillMarkdown(`---\nname: 普通名称\ndescription: ${indicator}\n  第一行\n  第二行\n---\n规则`)).toEqual({
      name: '普通名称', description, instructions: '规则',
    })
  })

  it('ignores nested metadata and preserves indentation in the body', () => {
    const text = '---\nmetadata:\n  name: x\n  description: y\n---\n\n    规则\n'
    expect(parseSkillMarkdown(text, 'skill.md')).toEqual({ name: 'skill', description: '', instructions: '    规则' })
  })

  it('falls back to the first heading, then the filename stem, then an empty name', () => {
    expect(parseSkillMarkdown('引言\n\n## 第一标题\n# 第二标题', 'skill.md').name).toBe('第一标题')
    expect(parseSkillMarkdown('规则', 'style.notes.md').name).toBe('style.notes')
    expect(parseSkillMarkdown('规则').name).toBe('')
  })

  it('rejects an unclosed header and an empty body', () => {
    expect(() => parseSkillMarkdown('---\nname: 技能')).toThrow('SKILL.md 开头的 --- 没有闭合。')
    expect(() => parseSkillMarkdown('---\nname: 技能\n---\n \n')).toThrow('SKILL.md 没有正文。')
    expect(() => parseSkillMarkdown('\n\t\n')).toThrow('SKILL.md 没有正文。')
  })
})

describe('skillTextStats', () => {
  it('counts non-whitespace code points and estimates tokens by English word or other character', () => {
    expect(skillTextStats(' 你好 one two! 😀 ')).toEqual({ chars: 10, tokens: 7, sentChars: 14, truncated: false })
  })

  it('reports truncation when the trimmed instructions exceed 4000 characters', () => {
    expect(skillTextStats(' ' + '字'.repeat(4001) + '\n')).toEqual({ chars: 4001, tokens: 4001, sentChars: 4000, truncated: true })
  })
})

describe('skillToMarkdown', () => {
  it('round-trips names, multi-line or quoted descriptions and the body', () => {
    for (const skill of [
      { name: '章末钩子', description: '结尾留下新的变化。', instructions: '一章快结束时……\n\n---\n第二段规则' },
      { name: '"引号开头"', description: '第一行\n  缩进的第二行', instructions: '# 标题\n规则' },
      { name: '| 竖线', description: '', instructions: '规则' },
    ]) {
      expect(parseSkillMarkdown(skillToMarkdown(skill))).toEqual(skill)
    }
  })

  it('makes a safe file name', () => {
    expect(skillFileName('拆书/写法:对白?')).toBe('拆书_写法_对白_.md')
    expect(skillFileName('  ')).toBe('写作技能.md')
  })
})
