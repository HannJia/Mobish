import type { WritingStyle } from '@/types/novel'

// 写作风格选项数据

interface StyleOption {
  label: string
  value: string
}

export interface StyleDimension {
  label: string
  key: string
  options: StyleOption[]
}

export const styleDimensions: StyleDimension[] = [
  {
    label: '叙事视角',
    key: 'narrativePov',
    options: [
      { label: '第一人称', value: 'first-person' },
      { label: '第三人称限知', value: 'third-limited' },
      { label: '第三人称全知', value: 'third-omniscient' },
      { label: '多视角切换', value: 'multi-pov' },
    ]
  },
  {
    label: '文风基调',
    key: 'toneStyle',
    options: [
      { label: '热血燃文', value: 'hot-blooded' },
      { label: '轻松幽默', value: 'humorous' },
      { label: '暗黑压抑', value: 'dark' },
      { label: '古典文雅', value: 'classical' },
      { label: '现代白话', value: 'modern' },
      { label: '温馨治愈', value: 'healing' },
      { label: '悲壮史诗', value: 'epic' },
      { label: '冷静克制', value: 'calm-calculated' },
    ]
  },
  {
    label: '描写密度',
    key: 'descriptionDensity',
    options: [
      { label: '精细描写', value: 'detailed' },
      { label: '适中平衡', value: 'balanced' },
      { label: '简洁明快', value: 'concise' },
    ]
  },
  {
    label: '对话风格',
    key: 'dialogueStyle',
    options: [
      { label: '简洁利落', value: 'crisp' },
      { label: '生活化口语', value: 'colloquial' },
      { label: '古风文言', value: 'classical-chinese' },
      { label: '幽默吐槽', value: 'humorous-retort' },
      { label: '正式严肃', value: 'formal' },
      { label: '克制含蓄', value: 'restrained' },
    ]
  },
  {
    label: '战斗描写',
    key: 'combatStyle',
    options: [
      { label: '热血燃爆', value: 'explosive' },
      { label: '策略智斗', value: 'strategic' },
      { label: '写实残酷', value: 'realistic' },
      { label: '飘逸流畅', value: 'elegant' },
      { label: '战术博弈', value: 'tactical' },
    ]
  },
  {
    label: '节奏控制',
    key: 'pacingControl',
    options: [
      { label: '快节奏', value: 'fast' },
      { label: '正常节奏', value: 'normal' },
      { label: '慢节奏', value: 'slow' },
      { label: '慢热铺垫', value: 'slow-burn' },
    ]
  },
  {
    label: '情感表达',
    key: 'emotionExpression',
    options: [
      { label: '内敛含蓄', value: 'restrained' },
      { label: '直接强烈', value: 'intense' },
      { label: '细腻层次丰富', value: 'nuanced' },
    ]
  },
]

export function styleLabel(key: string, value: string): string {
  return styleDimensions.find(item => item.key === key)?.options.find(item => item.value === value)?.label || value
}

/** 给模型看的写作风格：只列作者选过的，正文和审校提示词共用。 */
export function formatWritingStyle(style: WritingStyle): string {
  const chosen = styleDimensions.flatMap(({ key, label }) => {
    const value = style[key as Exclude<keyof WritingStyle, 'styleBinding'>]
    return value ? [`${label}：${styleLabel(key, value)}`] : []
  })
  return [
    ...chosen.length ? chosen : ['作者没有单独选择写作风格，以作品契约和已有正文的写法为准。'],
    style.sampleRules ? `作者确认的本书写法：\n${style.sampleRules}` : '',
  ].filter(Boolean).join('\n')
}

// 新作品的写作风格留空，只有作者选过的才写进契约和提示词。
export function defaultWritingStyle(): WritingStyle {
  return {
    narrativePov: '',
    toneStyle: '',
    descriptionDensity: '',
    dialogueStyle: '',
    combatStyle: '',
    pacingControl: '',
    emotionExpression: '',
  }
}

// 1.3.4 及更早版本替作者预填的写作风格，只用来清理那时存下的灵感设定。
export const LEGACY_PRESET_STYLE: Record<string, string> = {
  narrativePov: 'third-limited',
  toneStyle: 'hot-blooded',
  descriptionDensity: 'balanced',
  dialogueStyle: 'colloquial',
  combatStyle: 'explosive',
  pacingControl: 'normal',
  emotionExpression: 'nuanced',
}

// 性格标签选项（用于角色设定）
export const personalityTags: string[] = [
  '冷静', '热血', '腹黑', '善良', '狡诈', '正直', '沉稳',
  '暴躁', '温柔', '果断', '优柔', '幽默', '高冷', '傲慢',
  '谦逊', '坚韧', '敏感', '乐观', '悲观', '理性',
]

// 爽点模式选项
export const payoffPatterns: string[] = [
  '扮猪吃老虎', '终极反转', '天降奇遇', '以弱胜强',
  '装逼打脸', '意外觉醒', '逆境翻盘', '一鸣惊人',
  '隐藏实力', '关键时刻爆发',
]
