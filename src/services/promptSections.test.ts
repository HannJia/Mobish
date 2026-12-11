import { afterEach, describe, expect, it } from 'vitest'
import { PROMPT_SECTIONS, defaultPromptSectionText, normalizePromptOverrides, promptSectionText, setPromptOverrides } from './promptSections'
import { buildChapterPrompt, buildContentReviewPrompt, buildOutlinePrompt } from './prompts'
import { buildLongformFixture } from '@/test/longformEvalFixture'
import type { ReviewContext } from './context'

afterEach(() => setPromptOverrides({}))

describe('主要提示词', () => {
  it('keeps the defaults byte-for-byte where the program still fixes the format', () => {
    const { novel } = buildLongformFixture()
    const writing = buildChapterPrompt(novel, '总纲', '细纲', '', '').map(item => item.content).join('\n')
    expect(writing).toContain('【写作要求】\n1. 目标')
    expect(writing).toContain('3. 正文必须直接从第一段剧情开始\n4. 衔接上一章结尾（如有），推进本章情节\n5. 场景描写生动，对话自然')
    expect(writing).toContain('11. 最后一行必须是完整自然的句子')
    const review = buildContentReviewPrompt({ settings: '', style: '', characters: '', outline: '', chapterGuidance: '', recentEvents: '', previousSummary: '',
      semanticEvidence: '', chapterContent: '正文' } as ReviewContext, 0)[1].content
    expect(review).toContain('【审查维度】请从以下 6 个维度逐一审查：')
    expect(review).toContain('- 是否有明显的剧情灌水或逻辑漏洞？\n\n【输出格式】')
    const outline = buildOutlinePrompt(novel)[1].content
    expect(outline).toContain('【原创性与去模板化要求】\n- 伏笔必须从本书已填写的')
    expect(outline).toContain('古修遗物等标志性结构。\n- 每条伏笔都必须有互不重复的名称')
    for (const section of PROMPT_SECTIONS) expect(section.defaultText).not.toContain('${')
  })

  it('uses the author version in place of the editable part only, and keeps output formats and data blocks', () => {
    const { novel } = buildLongformFixture()
    setPromptOverrides({ writing: '5. 多写对话，少写心理活动。', review: '只看人物有没有崩。', outline: '- 不要系统流。' })
    const writing = buildChapterPrompt(novel, '总纲', '细纲', '', '')[1].content
    expect(writing).toContain('4. 衔接上一章结尾（如有），推进本章情节\n5. 多写对话，少写心理活动。')
    expect(writing).not.toContain('场景描写生动')
    expect(writing).toContain('【本章章节计划】\n细纲')
    const review = buildContentReviewPrompt({ chapterContent: '正文' } as ReviewContext, 2)[1].content
    expect(review).toContain('只看人物有没有崩。\n\n【输出格式】')
    expect(review).toContain('# 第 3 章全维度审查报告')
    expect(review).not.toContain('【分级原则】')
    const outline = buildOutlinePrompt(novel)[1].content
    expect(outline).toContain('【原创性与去模板化要求】\n- 不要系统流。\n- 每条伏笔都必须有互不重复的名称')
    expect(outline).toContain('## 分卷建议')
  })

  it('treats blank, unchanged, unknown and oversized edits as not changed', () => {
    expect(normalizePromptOverrides({ writing: '  ', review: defaultPromptSectionText('review'), outline: 'x'.repeat(8001), other: '注入' })).toEqual({})
    expect(normalizePromptOverrides({ writing: '  要求  ' })).toEqual({ writing: '要求' })
    expect(normalizePromptOverrides('坏数据')).toEqual({})
    setPromptOverrides({ writing: '要求' })
    expect(promptSectionText('writing')).toBe('要求')
    expect(promptSectionText('review')).toBe(defaultPromptSectionText('review'))
  })
})
