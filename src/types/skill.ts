export type WritingSkillTask = 'planning' | 'writing' | 'review' | 'analysis' | 'all'

export interface WritingSkill {
  id: string
  name: string
  description: string
  task: WritingSkillTask
  instructions: string
  enabled: boolean
  /** 从仓库导入时记下的来源：origin 是仓库地址或本机文件夹 / ZIP 名，path 是 SKILL.md 在其中的路径 */
  source?: { origin: string; path: string }
  builtIn: boolean
  createdAt: string
  updatedAt: string
}
