export type StyleSeverity = 'hint' | 'suggestion'
export type StyleMatcher = 'terms' | 'sentencePattern' | 'paragraphEnd' | 'density'

export interface StyleRule {
  id: string
  category: '套话' | '重复句式' | '段尾总结' | '修饰堆叠' | '比喻密集'
  matcher: StyleMatcher
  terms?: readonly string[]
  pattern?: RegExp
  threshold?: number
  explanation: string
  suggestion: string
  severity: StyleSeverity
}

export const STYLE_CHECK_RULES: StyleRule[] = [
  {
    id: 'stock-phrases', category: '套话', matcher: 'terms',
    terms: [
      '嘴角勾起一抹', '眼中闪过一丝', '不由得', '不禁',
      '值得一提的是', '从某种意义上说', '仿佛在诉说着', '空气仿佛凝固了',
      '心中五味杂陈', '一股莫名的', '深吸一口气', '时间仿佛静止',
    ],
    explanation: '这是常见的表达，可以看看它在这里给读者添了什么。',
    suggestion: '若动作本身已能传达反应，可删去套语，或写出此刻特有的动作。',
    severity: 'hint',
  },
  {
    id: 'repeated-contrast', category: '重复句式', matcher: 'sentencePattern', threshold: 2,
    pattern: /不是[^。！？\n]{1,30}?而是/,
    explanation: '相邻段落多次用先否定、再转折的句式。',
    suggestion: '保留确实需要纠正误认的一处，其余可直接写人物看到或听到的事。',
    severity: 'suggestion',
  },
  {
    id: 'repeated-as-if', category: '重复句式', matcher: 'sentencePattern', threshold: 2,
    pattern: /仿佛[^。！？\n]{1,30}?(?:一般|一样)/,
    explanation: '相邻段落多次用同一种比拟句式。',
    suggestion: '留下贴合人物感受的比拟，看看其他地方能否直接描写。',
    severity: 'suggestion',
  },
  {
    id: 'repeated-rather', category: '重复句式', matcher: 'sentencePattern', threshold: 2,
    pattern: /与其说[^。！？\n]{1,30}?不如说/,
    explanation: '相邻段落多次用同一种比较句式修正判断。',
    suggestion: '可以把其中一次判断落到人物的动作或对白上。',
    severity: 'suggestion',
  },
  {
    id: 'paragraph-summary', category: '段尾总结', matcher: 'paragraphEnd',
    terms: ['这让他明白', '这让她明白', '这一切意味着', '他终于明白', '她终于明白', '或许这就是', '这就是成长'],
    explanation: '段尾转入总结，可能重复了前文已经让读者明白的事。',
    suggestion: '看看能否让本段停在人物的反应或下一步行动上。',
    severity: 'hint',
  },
  {
    id: 'modifier-density', category: '修饰堆叠', matcher: 'density', threshold: 3,
    terms: ['缓慢', '迟缓', '温柔', '冰冷', '沉重', '深邃', '淡淡的', '微微', '轻轻', '静静', '默默', '缓缓'],
    explanation: '一句里有几处修饰，读者可能要等到后面才读到关键动作。',
    suggestion: '先找出承担信息的修饰，再看看哪些可以删减。',
    severity: 'hint',
  },
  {
    id: 'simile-density', category: '比喻密集', matcher: 'density', threshold: 3,
    terms: ['仿佛', '宛如', '犹如', '好像', '像是', '如同'],
    explanation: '同一段里多次出现比拟用语，画面可能频繁切换。',
    suggestion: '保留最能说明眼前情形的一处，其余可改写为具体所见。',
    severity: 'hint',
  },
]
