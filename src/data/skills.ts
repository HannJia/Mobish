import type { WritingSkill } from '@/types/skill'
import { STYLE_CHECKLIST } from './styleChecklist'

const CREATED_AT = '2026-01-01T00:00:00.000Z'

const builtInWritingSkills: WritingSkill[] = [
  {
    id: 'builtin-scene-causality',
    name: '场景因果链',
    description: '让每个场景有目标、阻力和结果，结束时局势有所变化。',
    task: 'writing',
    instructions: '写场景前先想清楚：视角人物此刻想要什么，什么在阻碍他，他为此做了什么，这一场结束后局势或人物关系有何不同。阻力来自人物、环境或代价；关键转折由人物的选择和行动推动，不用巧合或突然出现的外力解决主要矛盾。过渡场景可以短，但也要带出新的信息或压力。不要在正文里点明“目标”“阻力”这类结构，也不要在场景结尾总结意义。',
    enabled: true,
    builtIn: true,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
  },
  {
    id: 'builtin-dialogue-subtext',
    name: '对话潜台词',
    description: '减少说明式对白，让人物通过立场、试探和回避传递信息。',
    task: 'writing',
    instructions: '对白符合人物身份、关系和当下处境，每个人说话都有自己的目的。不要让角色向对方复述双方都知道的信息，也不要让角色直接说出完整的心理分析；重要情绪通过措辞、停顿、动作、转移话题和没说出口的话体现。读者必须知道的信息仍要交代清楚，不为含蓄而含糊。少用“他愤怒地说”这类副词去解释对白。',
    enabled: true,
    builtIn: true,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
  },
  {
    id: 'builtin-pacing',
    name: '节奏控制',
    description: '控制信息释放、冲突升级和章节收束。',
    task: 'planning',
    instructions: '规划时交替安排推进、反应和转折，不连续堆叠同一种冲突。每个关键节点都要改变人物的选择、处境或关系，冲突的代价逐步升高。信息分批释放，伏笔先埋后收，远期节点不提前用掉。章节结尾留下新的问题、选择或悬念，不在一章内把矛盾全部解决。',
    enabled: true,
    builtIn: true,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
  },
  {
    id: 'builtin-continuity-review',
    name: '连续性审校',
    description: '审查时间、地点、角色状态和资源变化。',
    task: 'review',
    instructions: '重点核对时间顺序、人物所在位置、伤势和能力边界、物品与资源数量、称谓和关系，以及已经发生的事件。每指出一处冲突，都同时给出正文原句和与之矛盾的设定或前文。只报告有证据的冲突，文风和情节好坏不算连续性问题；没有发现冲突时不要为了凑数而报告。',
    enabled: true,
    builtIn: true,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
  },
  {
    id: 'builtin-evidence-analysis',
    name: '证据优先分析',
    description: '结构化提取时只记录正文明确支持的事实。',
    task: 'analysis',
    instructions: '只提取输入文本中明确出现的事实。推测、可能性和写作建议不能写成已发生的事件或角色状态；人物的谎言、猜测和传闻也不能当作已确认的事实。缺少证据时返回空结果，不用常识或类型套路补全。',
    enabled: true,
    builtIn: true,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
  },
  {
    id: 'builtin-prose-style',
    name: '文风清单（内置）',
    description: '减少套话和腔调，贴近中文小说正文的写法。可逐行增删。',
    task: 'writing',
    instructions: STYLE_CHECKLIST.map(item => item.instruction).join('\n'),
    enabled: true,
    builtIn: true,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
  },
  {
    id: 'builtin-scene-detail',
    name: '场景描写',
    description: '选中一段，补足感官和具体细节，让场景立得起来。',
    task: 'writing',
    instructions: '只写视角人物此刻能看到、听到、闻到或摸到的东西，挑两三样有分量的具体细节，不要罗列。细节和人物的处境、情绪有关：同一间屋子，紧张时注意到门锁，疲惫时注意到椅子。多用名词和动词，少堆形容词和比喻；写完描写不要解释它象征什么。原有的动作和对话保留，不为描写拖慢情节。',
    enabled: true,
    onDemand: true,
    builtIn: true,
    createdAt: '2026-12-14T00:00:00.000Z',
    updatedAt: '2026-12-14T00:00:00.000Z',
  },
  {
    id: 'builtin-chapter-hook',
    name: '章末钩子',
    description: '章节结尾留下新的变化或问题，让读者想翻下一章。',
    task: 'writing',
    instructions: '一章快结束时，用一个新的变化收尾：冒出新信息、计划受阻、人物做了一个有代价的决定，或者留下一个还没回答的问题。这个变化要从本章已经发生的事里长出来，不凭空插入和前文无关的意外。不用「他不知道的是……」这类旁白预告，也不在结尾总结本章或抒发感慨。',
    enabled: false,
    builtIn: true,
    createdAt: '2026-12-14T00:00:00.000Z',
    updatedAt: '2026-12-14T00:00:00.000Z',
  },
  {
    id: 'builtin-module-opening',
    name: '开篇定调',
    description: '让开篇尽快交代视角、即时目标、可见冲突和本段承诺。',
    task: 'writing',
    instructions: '检查开篇段落的信息投放、主角即时目标、立即可见的冲突和对读者的开篇承诺。优先用正在发生的动作、选择或阻碍建立现场，削减背景说明书式铺陈；必要背景只保留会影响眼前判断的部分。改写时保留原剧情、人物语气和已经给出的事实，不用夸张口号替代具体冲突。',
    enabled: true,
    onDemand: true,
    builtIn: true,
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
  },
  {
    id: 'builtin-module-transition',
    name: '场景转场',
    description: '让时间、地点和视角切换有承接，避免流水账式硬切。',
    task: 'writing',
    instructions: '修补时间、地点或视角切换时的承接感。用人物正在做的事、携带的目标、环境变化或一个可感知的线索连接前后场景，删去流水账式报时和硬切；只保留推进所需的必要信息。不要为补过渡而添加原文没有依据的新事件，也不要重复解释读者已经知道的内容。',
    enabled: true,
    onDemand: true,
    builtIn: true,
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
  },
  {
    id: 'builtin-module-dialogue-polish',
    name: '对白打磨',
    description: '区分人物声线，用潜台词和动作反应减少说明式对白。',
    task: 'writing',
    instructions: '强化人物之间的声线差异，让措辞、停顿、回避和动作反应带出潜台词。删除说明式复述和解释情绪的副词标签，保留读者需要知道的事实。每句对白都应符合人物身份、关系和当下目的，不让角色替对方重复双方都知道的信息。',
    enabled: true,
    onDemand: true,
    builtIn: true,
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
  },
  {
    id: 'builtin-module-plot-logic',
    name: '剧情逻辑核查',
    description: '核对因果动机、时间资源和人物当时的知情边界。',
    task: 'writing',
    instructions: '核对选中段落里的因果动机、时间资源和人物当时的知情边界。找出行动缺少动机、时间或资源对不上、人物知道了不该知道的事等问题，并补齐合理过渡；不要替作者安排后文未确定的答案，不改变既定剧情和人物选择。',
    enabled: true,
    onDemand: true,
    builtIn: true,
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
  },
  {
    id: 'builtin-module-de-ai',
    name: '去 AI 腔精修',
    description: '把抽象总结和模板连接词改回具体动作、感官细节与当下视角。',
    task: 'writing',
    instructions: '去除抽象总结、模板连接词、整齐排比和空泛情绪形容，把表达改回具体动作、感官细节与人物当下视角。保留原剧情、事实和作者语气，不承诺任何外部评判结果；只对确实影响阅读的句子做必要改动，避免把自然的重复或人物口头禅一并抹掉。',
    enabled: true,
    onDemand: true,
    builtIn: true,
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
  },
]

/** 内置技能的旧版默认文字。用户没有改过的旧文字在载入时换成当前版本；改过的保持不变。 */
const PREVIOUS_DEFAULTS: Record<string, Array<{ description: string; instructions: string }>> = {
  'builtin-scene-causality': [{
    description: '确保每个场景由目标、阻力、行动和结果组成。',
    instructions: '组织场景时明确角色当下目标，让阻力迫使角色采取行动，并让行动产生可追踪的结果。禁止用偶然事件替代关键因果。',
  }],
  'builtin-dialogue-subtext': [{
    description: '减少说明式对白，让人物通过立场和回避传递信息。',
    instructions: '对白必须符合人物身份和关系。避免角色直接复述双方都知道的信息；重要情绪优先通过措辞、停顿、动作和回避表达。',
  }],
  'builtin-pacing': [{
    description: '控制信息释放、冲突升级和章节收束。',
    instructions: '规划时交替安排推进、反应和转折，不连续堆叠同质冲突。每个关键节点必须改变人物选择或局势，远期节点不得被提前消费。',
  }],
  'builtin-continuity-review': [{
    description: '审查时间、地点、角色状态和资源变化。',
    instructions: '优先核对时间顺序、人物位置、能力边界、资源数量、称谓和已发生事件。指出冲突时必须给出正文证据与既有设定证据。',
  }],
  'builtin-evidence-analysis': [{
    description: '结构化提取时只记录正文明确支持的事实。',
    instructions: '只提取输入文本明确出现的事实；推测、可能性和写作建议不得写成已发生事件或角色状态。缺少证据时返回空结果。',
  }],
}

export function createBuiltInSkills(): WritingSkill[] {
  return builtInWritingSkills.map(skill => ({ ...skill }))
}

/** 已保存的内置技能：说明和规则仍是旧版默认文字时，返回当前版本的文字；用户改过的字段原样保留。 */
export function upgradeSavedBuiltInSkill(saved: WritingSkill): WritingSkill {
  const current = builtInWritingSkills.find(skill => skill.id === saved.id)
  const previous = PREVIOUS_DEFAULTS[saved.id]
  if (!current || !previous) return saved
  const upgraded = { ...saved }
  if (previous.some(item => item.instructions === saved.instructions)) upgraded.instructions = current.instructions
  if (previous.some(item => item.description === saved.description)) upgraded.description = current.description
  return upgraded
}
