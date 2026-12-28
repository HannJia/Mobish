import { describe, expect, it } from 'vitest'
import { buildChapterAnalysisPrompt, buildChapterEndingCheckPrompt, buildChapterEndingContinuationPrompt, buildChapterPrompt, buildOutlinePrompt, buildVolumePlanningPrompt, buildChapterWritingPlanPrompt, buildContentReviewPrompt, formatSettings } from './prompts'
import { buildReviewContext } from './context'
import { buildChapterReviewInput } from './chapterReviewInput'
import type { ChapterEndingCheck } from './chapterEnding'
import { createPinia, setActivePinia } from 'pinia'
import { useNovelStore } from '@/stores/novel'
import { createEmptyCreationDraft } from '@/types/reconstruction'

it('uses an approved short-work contract in outline and volume planning without contradictory long-form defaults', () => {
  setActivePinia(createPinia())
  const store = useNovelStore()
  const book = store.addNovel({ genre: '', subGenre: '', tags: [], targetWordCountMin: 80, targetWordCountMax: 120,
    settings: store.defaultSettings(), writingStyle: store.defaultWritingStyle() })
  const draft = createEmptyCreationDraft({ id: 'short', now: '2026-11-13T00:00:00Z' })
  Object.assign(draft.contract, { approval: 'approved', targetWordCountMin: 900, targetWordCountMax: 1100,
    genre: '古代日常', pointOfView: '第三人称限知', styleDirection: '朴素克制' })
  draft.approval.contract = 'approved'
  for (const build of [buildOutlinePrompt, buildVolumePlanningPrompt]) {
    const prompt = build(book, draft).map(item => item.content).join('\n')
    expect(prompt).toContain('900~1100 字')
    expect(prompt).toContain('单章篇幅尚未由作者设置')
    expect(prompt).not.toMatch(/百万字|800000|1200000|2200|禁止使用整数|数字避免整数/)
  }
  const unapproved = { ...draft, approval: { ...draft.approval, contract: 'draft' as const } }
  expect(buildOutlinePrompt(book, unapproved)[1].content).toContain('800000~1200000 字')
  book.chapterLengthPolicy = { minWords: 100, targetWords: 500, maxWords: 1000 }
  expect(buildOutlinePrompt(book, draft)[1].content).toContain('100~1000')
  expect(book.targetWordCountMin).toBe(80)
  Object.assign(book, { targetWordCountMin: 0, targetWordCountMax: 0 })
  expect(buildOutlinePrompt(book, unapproved)[1].content).toContain('暂不确定，等待作者确认')
  expect(buildOutlinePrompt(book, unapproved)[1].content).not.toContain('0~0')
})

it('审校和正文用同一份写作风格说明，没选过时不发空字段', () => {
  setActivePinia(createPinia())
  const store = useNovelStore()
  const book = store.addNovel({ genre: '', subGenre: '', tags: [], targetWordCountMin: 0, targetWordCountMax: 0,
    settings: store.defaultSettings(), writingStyle: store.defaultWritingStyle() })
  const chapter = store.addChapter(book.id, { volumeIndex: -1, title: '雨夜' })!
  const review = () => {
    const input = buildChapterReviewInput(store.getNovel(book.id)!, { ...chapter, content: '雨停了。' })
    return buildContentReviewPrompt(input.buildContext('雨停了。'), 0, input.styleText)[1].content
  }
  expect(review()).toContain('作者没有单独选择写作风格，以作品契约和已有正文的写法为准。')
  expect(review()).not.toContain('narrativePov')
  Object.assign(store.getNovel(book.id)!.writingStyle, { toneStyle: 'calm-calculated', dialogueStyle: 'restrained', sampleRules: '少用比喻' })
  const style = '文风基调：冷静克制\n对话风格：克制含蓄\n作者确认的本书写法：\n少用比喻'
  expect(review()).toContain(style)
  expect(buildChapterPrompt(store.getNovel(book.id)!, '', '', '', '')[0].content).toContain(style)
})

it('没选过的文风不写进正文提示词，选过的照写', () => {
  setActivePinia(createPinia())
  const store = useNovelStore()
  const book = store.addNovel({ genre: '', subGenre: '', tags: [], targetWordCountMin: 10, targetWordCountMax: 20, settings: store.defaultSettings(), writingStyle: store.defaultWritingStyle() })
  const writing = () => buildChapterPrompt(book, '', '', '', '')[0].content
  expect(writing()).toContain('作者没有单独选择写作风格')
  expect(writing()).not.toMatch(/热血|文风基调：/)
  book.writingStyle.toneStyle = 'calm-calculated'
  expect(writing()).toContain('文风基调：冷静克制')
  expect(writing()).not.toMatch(/战斗描写：|作者没有单独选择/)
})

it('uses the same custom length policy in outline, volume, writing and beat planning', () => {
  setActivePinia(createPinia())
  const store = useNovelStore()
  const book = store.addNovel({ genre: '', subGenre: '', tags: [], targetWordCountMin: 10, targetWordCountMax: 20, settings: store.defaultSettings(), writingStyle: store.defaultWritingStyle() })
  book.chapterLengthPolicy = { minWords: 3000, targetWords: 3500, maxWords: 4000 }
  // 自动写作的篇幅合同：建议写到 max(下限, 0.85×目标)～目标，上限只作参考并在超出时精简一次。
  const writing = buildChapterPrompt(book, '', '', '', '').map(message => message.content).join('\n')
  expect(writing).toContain('建议写到 3000～3500 字')
  expect(writing).toContain('4000 字是参考上限')
  expect(writing).toContain('先确定章末状态')
  for (const prompt of [buildOutlinePrompt(book), buildVolumePlanningPrompt(book), buildChapterWritingPlanPrompt(book, '', '')]) {
    const text = prompt.map(message => message.content).join('\n')
    expect(text).toContain('3500')
    expect(text).toContain('3000~4000')
    expect(text).not.toContain('2000~2500')
    expect(text).not.toContain('2000~2200')
  }
})

it('reviews narrative closure without judging the chapter word count', () => {
  setActivePinia(createPinia())
  const store = useNovelStore()
  const book = store.addNovel({ genre: '', subGenre: '', tags: [], targetWordCountMin: 1, targetWordCountMax: 1, settings: store.defaultSettings(), writingStyle: store.defaultWritingStyle() })
  book.chapterLengthPolicy = { minWords: 100, targetWords: 500, maxWords: 1000 }
  const chapter = { id: 'test-chapter', chapterIndex: 0, volumeIndex: 0, title: '验收', content: '雨。\n'.repeat(243), summary: '', wordCount: 486, status: 'draft' as const, createdAt: '', updatedAt: '' }
  const context = buildReviewContext(book, chapter, chapter.content)
  expect(context).not.toHaveProperty('lengthPolicy')
  expect(context).not.toHaveProperty('chapterWordCount')
  const prompt = buildContentReviewPrompt(context, 0)[1].content
  expect(prompt).toContain('篇幅由作者决定。不评价字数')
  expect(prompt).toContain('结尾是否收束按剧情判断')
  expect(prompt).not.toContain('篇幅政策')
  expect(prompt).not.toContain('确定性统计')
  expect(prompt).toContain('整份报告尽量控制在 1600 个中文字符以内')
  expect(prompt).toContain('不要输出思考过程、推理草稿、分析草稿')
  expect(prompt).toContain('- 改法类型：改原句 / 补情节\n   - 修改建议：')
  expect(prompt).toContain('正文却出现相反的持有/位置状态')
  expect(prompt).toContain('必须列为严重问题')
})

it('requests the explicit fields displayed on volume cards', () => {
  setActivePinia(createPinia())
  const store = useNovelStore()
  const book = store.addNovel({ genre: '', subGenre: '', tags: [], targetWordCountMin: 1, targetWordCountMax: 1,
    settings: store.defaultSettings(), writingStyle: store.defaultWritingStyle() })
  const prompt = buildVolumePlanningPrompt(book).map(message => message.content).join('\n')
  for (const label of ['目标：', '冲突：', '收束：']) expect(prompt).toContain(label)
})

it('lists every filled setting from the inspiration discussion, including supporting cast and power system', () => {
  setActivePinia(createPinia())
  const store = useNovelStore()
  const settings = store.defaultSettings()
  settings.protagonist.cheatDescription = '能看见他人寿命的眼睛'
  settings.supportingCharacters = [{ name: '沈青', relationship: '师姐', personality: '嘴硬心软', role: '引路人' }, { name: '', relationship: '', personality: '', role: '' }]
  settings.worldBuilding.techLevel = '蒸汽时代'
  settings.powerSystem.combatStyleDesc = '以契约换取力量'
  settings.coreConflict.factionConflicts = '教会与工会对立'
  settings.romance.emotionalConflict = '身份不对等'
  settings.structure.foreshadowingDensity = '高'
  settings.otherSettings = '每卷结尾留一个悬念'
  const book = store.addNovel({ genre: '', subGenre: '', tags: [], targetWordCountMin: 10, targetWordCountMax: 20, settings, writingStyle: store.defaultWritingStyle() })
  const text = formatSettings(book)
  for (const expected of ['金手指/外挂：能看见他人寿命的眼睛', '沈青：师姐；嘴硬心软；引路人', '科技水平：蒸汽时代', '战斗风格：以契约换取力量',
    '势力对立：教会与工会对立', '情感核心冲突：身份不对等', '伏笔密度：高', '【其他设定】\n每卷结尾留一个悬念']) expect(text).toContain(expected)
  expect(text).not.toContain('【感情线】\n类型')
  expect(formatSettings(store.addNovel({ genre: '', subGenre: '', tags: [], targetWordCountMin: 10, targetWordCountMax: 20, settings: store.defaultSettings(), writingStyle: store.defaultWritingStyle() }))).toBe('【结构设计】\n伏笔密度：中等')
})

describe('章节结构化分析 Prompt', () => {
  it('要求一次返回事件、角色、全书规划和数据变化', () => {
    const messages = buildChapterAnalysisPrompt('正文', '数据面板', '全书规划')
    const content = messages[1].content
    expect(content).toContain('"events"')
    expect(content).toContain('"characters"')
    expect(content).toContain('"globalPlans"')
    expect(content).toContain('"dataChanges"')
  })
})

describe('章节结尾 Prompt', () => {
  it('不把字数或完整句误判为完整章节', () => {
    const content = buildChapterEndingCheckPrompt('林澈准备启动手动导航。', '启动导航并确认结果')[1].content
    expect(content).toContain('达到目标字数或末尾有句号，都不能单独证明章节完整')
    expect(content).toContain('有效悬念')
    expect(content).toContain('强行截断')
    expect(content).toContain('"isComplete"')
  })

  it('计划中从未写到的事件交给全文审核', () => {
    const content = buildChapterEndingCheckPrompt('顾青锁门回家。', '取出半张焦票核对墨号')[1].content
    expect(content).toContain('正文从头到尾没写到的事件属于漏写，由后续全文审核指出')
    expect(content).toContain('不能据此判定结尾不完整，也不要填进 openAction')
    expect(content).toContain('正文已经写到一半就停住的行动仍判不完整')
  })

  it('收尾续写只完成当前剧情节拍', () => {
    const check: ChapterEndingCheck = {
      isComplete: false,
      isValidCliffhanger: false,
      openAction: '导航尚未启动',
      reason: '动作停在执行之前',
      continuationInstruction: '启动导航并形成结果',
    }
    const content = buildChapterEndingContinuationPrompt('他抬起手。', check)[1].content
    expect(content).toContain('导航尚未启动')
    expect(content).toContain('只补完当前未完成的动作、对话或决定，并自然收束本章；不开启新场景或新冲突')
    expect(content).not.toContain('150~400 字')
  })
})
