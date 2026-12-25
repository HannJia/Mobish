import type { CreateWizardForm } from '@/types/novel'
import type { PlotSkeleton, StoryContract } from '@/types/reconstruction'
import { genres } from '@/data/genres'
import { buildChapter } from '@/stores/novel'
import { prepareStoryCreation } from './storyCreation'
import type { QuickOutline } from './quickOutline'
import { contractCards, toggleContractCard } from './storyContract'
import { applyCreationEdit, captureCreationBaseline, type CreationEdit } from './creationTransactions'
import { saveSkeletonRevision } from './creationDraft'
import { editVolumeCollectionWithImpact } from './storyImpactTransactions'
import { applyChapterPlanEdit, chapterPlanningSourceVersion, type ChapterPlanInput } from './storyPlanTransactions'

export function quickOutlineIssue({ fields, chapters, volumes }: QuickOutline) {
  if (!fields.title.trim()) return '请填写书名'
  if (!fields.genre.trim()) return '请填写作品类型'
  if (!fields.centralConflict.trim()) return '请填写主线冲突'
  if (!fields.premise.trim()) return '请填写故事主线'
  if (!volumes.length || volumes.some(item => !item.title.trim())) return '请检查分卷名称'
  if (!chapters.length || chapters.some((item, i) => !item.title.trim() || (!item.objective.trim() && i > 0))) return '请补齐章节名称和目标'
  return ''
}

export function quickSkeleton(preview: QuickOutline, now: string, id: string): PlotSkeleton {
  const f = preview.fields
  const premise = f.premise.trim()
  const nodes = preview.defaultVolume && !preview.defaultChapter
    ? preview.chapters.slice(0, 12).map(item => ({ title: item.title, description: item.objective }))
    : preview.volumes.slice(0, 12).map(item => ({ title: item.title, description: item.summary || item.theme }))
  return {
    id, title: f.title.trim(), premise, logline: f.centralConflict.trim(),
    promise: f.readerPromise.trim() || '暂不确定', ending: f.endingDirection.trim() || '暂不确定',
    beats: nodes.map((item, index) => ({
      id: id + ':beat:' + index, title: item.title.trim(), kind: index === 0 ? 'opening' : 'custom',
      description: (item.description.trim() || (index === 0 ? premise : item.title)).slice(0, 1200),
      relatedPlotlineIds: [], relatedCharacterIds: [],
    })),
    approval: 'draft', updatedAt: now,
  }
}

// Only called by the explicit combined confirmation. Until persistInitialCreation succeeds
// this is a private, new aggregate with no store mutations and no published approvals.
export function prepareQuickStory(form: CreateWizardForm, preview: QuickOutline, now: string, novelId: string) {
  if (form.creationInput?.outline?.text !== preview.source) throw new Error('大纲已变化，请重新预览')
  const issue = quickOutlineIssue(preview)
  if (issue) throw new Error(issue)
  const f = preview.fields
  const genre = genres.find(item => item.label === f.genre.trim())?.value || f.genre.trim()
  const aggregate = prepareStoryCreation({ ...form, workingTitle: f.title.trim(), genre, subGenre: '',
    targetWordCountMin: 0, targetWordCountMax: 0,
    settings: { ...form.settings, coreConflict: { ...form.settings.coreConflict, mainConflict: f.centralConflict.trim() },
      worldBuilding: { ...form.settings.worldBuilding, specialRules: f.worldRules.trim() } },
  }, [], 'outline', now, novelId)
  const { novel, workspace } = aggregate
  const id = () => crypto.randomUUID()
  const commit = (edit: CreationEdit) => applyCreationEdit(aggregate, edit, captureCreationBaseline(novel, workspace.creationDraft), now, id)
  const initial = workspace.creationDraft!
  let contract: StoryContract = {
    ...initial.contract, title: f.title.trim(), genre: f.genre.trim(), audience: f.audience.trim(),
    pacingDirection: f.pacingDirection.trim(), pointOfView: '', styleDirection: f.styleDirection.trim(),
    coreTheme: f.coreTheme.trim(), readerPromise: f.readerPromise.trim(),
    protagonistPremise: f.protagonistPremise.trim(), protagonistGoal: f.protagonistGoal.trim(),
    centralConflict: f.centralConflict.trim(), romanceDirection: f.romanceDirection.trim(),
    worldRules: f.worldRules.split(/\r?\n/).map(item => item.trim()).filter(Boolean), endingDirection: f.endingDirection.trim(),
  }
  for (const card of contractCards) contract = toggleContractCard(contract, card.id, now)
  commit({ action: 'contract', contract, confirm: true })
  workspace.creationDraft = saveSkeletonRevision(workspace.creationDraft!, quickSkeleton(preview, now, id()), 'import', now, id)
  commit({ action: 'confirm-skeleton' })
  commit({ action: 'outline-candidate', content: preview.source, source: 'author' })
  commit({ action: 'accept-outline', content: preview.source })
  const volumes = preview.volumes.map((item, index) => ({
    ...item, title: item.title.trim(), id: novel.volumes[index]?.id || item.id,
  }))
  editVolumeCollectionWithImpact(aggregate, volumes, JSON.stringify(novel.volumes), now, id)
  const first = buildChapter(novel, { title: preview.chapters[0].title.trim(), volumeIndex: 0 }, now)
  novel.chapters.push(first)
  const plans = preview.chapters.map((chapter): ChapterPlanInput => ({
    title: chapter.title, objective: chapter.objective.trim() || f.premise.trim(), summary: '', beats: [],
    targetChapterStart: chapter.index, targetChapterEnd: chapter.index, source: 'user', status: 'planned',
    horizon: 'next', relatedArcIds: [], relatedEventIds: [], ...(chapter.index === 0 ? { chapterId: first.id } : {}),
  }))
  applyChapterPlanEdit(aggregate, { action: 'create-batch', plans,
    planningSourceVersion: chapterPlanningSourceVersion(novel, workspace.storyMemories, []) }, now, id, [])
  applyChapterPlanEdit(aggregate, { action: 'confirm-planning', confirmCreation: true,
    expectedPlans: JSON.stringify(novel.chapterPlans), expectedVolumes: JSON.stringify(novel.volumes) }, now, id, [])
  return aggregate
}
