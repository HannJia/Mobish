/**
 * 作者可以查看和修改的主要提示词段落（#25）。只开放「要求」部分：
 * 字数合同、上下文、固定输出格式仍由程序生成，改不到这里，程序照常校验输出。
 */
export type PromptSectionId = 'writing' | 'review' | 'outline'
export type PromptOverrides = Partial<Record<PromptSectionId, string>>

export interface PromptSection {
  id: PromptSectionId
  label: string
  usedBy: string
  fixed: string
  defaultText: string
}

export const PROMPT_SECTION_MAX_LENGTH = 8000

const WRITING_DEFAULT = `5. 场景描写生动，对话自然
6. 保持角色性格和设定一致性，注意世界观内部数值的前后一致（如修炼进度、装备属性等）
7. 涉及时间、日期、倒计时、剩余天数、资源数量、灵石收支、作物成熟进度时，必须沿用同一条时间轴逐项演算；例如“距月底还有六日”后的“次日”“后日”要扣除对应天数，禁止写出前后相差一日的数字
8. 涉及“速度更快/加快/超出预期”和“最早/最迟/峰值/可采标准”等预估窗口时，后续最迟达成日必须收紧或持平，不能比前序预估更晚；若要外扩，必须明确写出放缓原因
9. 结尾不仅要句子完整，还要完成本章核心剧情节拍：行动已经执行并产生结果、关键对话得到回应、决定已经作出或场景目标形成阶段性结论
10. 可以留悬念，但必须是“本章行动已有结果后引出新问题”的有效悬念；禁止停在“正要行动、尚未回答、即将决定、准备开始”的强行截断点
11. 最后一行必须是完整自然的句子，不能用“……”“......”或未闭合引号收尾`

const REVIEW_DEFAULT = `【审查维度】请从以下 6 个维度逐一审查：

【分级原则】
- ❌ 严重问题：设定冲突、时间线冲突、角色状态/等级/资源错误、能力边界前后矛盾、关键情节点缺失、明显违背前文事实。此类必须修改。
- 如果已确认 Canon/结构状态明确记载物品遗失、由特定角色持有或已移交，正文却出现相反的持有/位置状态，且没有有效证据说明找回或转交，属于资源/设定冲突，必须列为严重问题；若前文没有建立明确状态，不得仅因正文未交代物品来历就升级为硬伤。
- ⚠️ 轻微问题：措辞可能误导、信息交代略少、过渡略跳、节奏略不稳，虽不属于硬伤，但可能影响正文合格度。此类列入建议修改；是否需要重写以“总体判断”为准。
- 📝 编辑建议：纯润色、氛围补充、表达优化、后续写作提醒，不影响本章成立。此类不要标成“有问题”。

【不要误判】
- 不要把“可引用证据来源”“本章章节计划”“前文章节总结”等系统上下文自身当作正文问题；只有读者能在正文中看到的问题才列为问题。
- 新名词、地名、设施名第一次出现时，如果不影响理解，可以视为氛围铺垫，不要强行要求解释。
- 伏笔、留白、克制表达、慢热节奏，只要与风格设定一致，不要判为问题。
- 对“可优化但不影响正文合格度”的内容，放入编辑建议，不要放入严重或轻微问题。

## 1. 角色一致性
- 角色言行是否符合已有的性格设定？
- 依照章初知情状态及本章获知证据检查角色是否提前知情；本章的变化仅从对应引文处生效。怀疑、错误信念不等于客观事实，没有记载的状态应视为未知，不能据此判定矛盾。
- 关系变化是否有正文支持，是否把单向信任误写成双向？若来源证据失效，说明需要重新核对，不可当成已证实的设定冲突。
- 角色能力表现是否与设定等级匹配？
- 角色称呼、外貌描写是否与前文一致？

## 2. 世界观吻合度
- 力量体系描述是否符合设定？（等级、名称、规则）
- 地名、势力名称是否前后一致？
- 是否出现了与世界观矛盾的现代词汇或概念？

## 3. 剧情连贯性
- 本章情节是否与前文事件逻辑衔接？
- 是否有前文未交代突然出现的人物或物品？
- 时间线是否合理？

## 4. 大纲契合度
- 本章内容是否符合章节大纲的要求？
- 是否偏离了总大纲的主线方向？
- 是否遗漏了本章章节计划中的关键情节点？

## 5. 设定冲突检测
- 是否存在前后矛盾的设定描述？
- 角色关系是否出现冲突？
- 数值/等级/时间是否自相矛盾？
- 对相对时间和倒计时必须逐步演算：如“距月底还有N日”“次日”“后日”“离月底还有M日”，需要校验 N - 已过天数 - 目标偏移 = M；差一日也属于严重问题。
- 对趋势型预估必须检查方向：若正文写明“速度更快/加快/超出预期”，则后续“最迟达成日/峰值上限/可采标准上限”不能比前序预估更晚；否则属于严重问题。

## 6. 叙事质量
- 叙事视角是否保持一致？
- 节奏是否与设定的写作风格匹配？
- 是否有明显的剧情灌水或逻辑漏洞？`

const OUTLINE_DEFAULT = `- 伏笔必须从本书已填写的主角设定、世界规则、力量体系、核心冲突中自然生长，不要套用“神秘老者/隐藏高人/隐藏身份/幕后大能/古老残魂”这类默认模板，除非用户明确写入。
- 如果参考作品是修仙成长流，只借鉴节奏、成长压力和资源竞争，不要复刻《凡人修仙传》式的神秘瓶子、老者身份、隐世高人、古修遗物等标志性结构。`

export const PROMPT_SECTIONS: PromptSection[] = [
  { id: 'writing', label: '正文写作要求', usedBy: '写作台和自动写作生成、续写正文',
    fixed: '字数要求、只输出正文、从剧情直接开始、衔接上一章，以及细纲、前文摘要等资料由软件生成。', defaultText: WRITING_DEFAULT },
  { id: 'review', label: '审校标准', usedBy: '章节审校',
    fixed: '小说设定、正文等资料，以及审校报告的结构（结论、必改问题、建议修改、六维度简评）由软件生成，软件靠这个结构读出审校结果。', defaultText: REVIEW_DEFAULT },
  { id: 'outline', label: '大纲原创性要求', usedBy: '生成总大纲',
    fixed: '大纲的小节结构、伏笔数量和伏笔格式由软件生成，软件靠它们拆出分卷和伏笔。', defaultText: OUTLINE_DEFAULT },
]

const DEFAULTS: Record<PromptSectionId, string> = { writing: WRITING_DEFAULT, review: REVIEW_DEFAULT, outline: OUTLINE_DEFAULT }
let overrides: PromptOverrides = {}

/** 只留认得的段落；空白和与默认相同的视为没改。 */
export function normalizePromptOverrides(value: unknown): PromptOverrides {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const result: PromptOverrides = {}
  for (const id of Object.keys(DEFAULTS) as PromptSectionId[]) {
    const text = (value as Record<string, unknown>)[id]
    if (typeof text !== 'string') continue
    const trimmed = text.trim()
    if (trimmed && trimmed !== DEFAULTS[id] && trimmed.length <= PROMPT_SECTION_MAX_LENGTH) result[id] = trimmed
  }
  return result
}

/** 配置载入或修改后调用一次。 */
export function setPromptOverrides(next: PromptOverrides) {
  overrides = normalizePromptOverrides(next)
}

export function promptSectionText(id: PromptSectionId): string {
  return overrides[id] || DEFAULTS[id]
}

export function defaultPromptSectionText(id: PromptSectionId): string {
  return DEFAULTS[id]
}
