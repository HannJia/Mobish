import type { BreakdownJob } from '@/services/bookBreakdownAnalysis'
import type { DeepReceipt } from '@/services/deepBreakdown'
import { originalReference, rhythmLabels } from '@/services/originalRhythm'
import { loadBreakdownSource } from '@/services/bookBreakdownDb'
import { addQuickNote } from '@/services/quickNotes'
import { useBookBreakdownStore } from '@/stores/bookBreakdown'
import { useConfigStore } from '@/stores/config'
import { useNovelStore } from '@/stores/novel'
import { useStyleArchiveStore } from '@/stores/styleArchive'
import { useKnowledgeStore } from '@/stores/knowledge'

export const destinationNames = { style: '存入文风库', skill: '存为按需写作技能', create: '存为灵感并新建作品', plan: '带到逐章细纲' }

export function structureDestination(receipt: DeepReceipt) {
  switch (receipt.kind) {
    case 'style': return { path: '/style' }
    case 'skill': return { name: 'Settings', query: { section: 'skills', skill: receipt.target } }
    case 'create': return { path: '/create', query: { quickNote: receipt.target, rhythm: receipt.id } }
    case 'plan': return { name: 'V3Plan', params: { novelId: receipt.target }, query: { view: 'outlines' } }
  }
}

export async function publishStructure(job: BreakdownJob, kind: DeepReceipt['kind'], text: string, span: number, novelId: string) {
  const store = useBookBreakdownStore()
  if (!job.deep || store.busy || store.runningId) throw new Error('请等待当前分析结束。')
  const receipt: DeepReceipt = { id: crypto.randomUUID(), kind, version: job.source.version, choices: rhythmLabels(text), text, span,
    target: '', createdAt: new Date().toISOString() }
  store.busy = true
  try {
    const source = await loadBreakdownSource(job.id, job.source.version)
    store.assertSourceVersion(job)
    if (!source || store.jobs.find(row => row.id === job.id)?.revision !== job.revision
      || (store.currentSource(job)?.version || source.version) !== source.version) throw new Error('原文或分析已变化，请重新核对。')
    const preview = originalReference(job, source).preview(text, span)
    if (kind === 'style') {
      receipt.target = useStyleArchiveStore().save(preview.profile(receipt.id, receipt.createdAt)).id
    } else if (kind === 'skill') {
      const config = useConfigStore()
      receipt.target = config.addSkill({ name: '原创冲突与节奏', description: '结构精拆 · 已确认的抽象方法', task: 'writing',
        source: { origin: '结构精拆', path: job.id + '/' + receipt.id }, instructions: preview.skill, onDemand: true }).id
      await config.saveConfig()
    } else if (kind === 'create') {
      const knowledge = useKnowledgeStore()
      receipt.target = addQuickNote(knowledge, preview.idea).id
      await knowledge.flushPendingSaves()
    } else {
      const novel = useNovelStore().getNovel(novelId)
      if (!novel || novel.status === 'trash') throw new Error('请重新选择目标作品。')
      receipt.target = novel.id
    }
    await store.save({ ...job, deep: { ...job.deep, receipts: [...job.deep.receipts, receipt] } })
    return receipt
  } finally { store.busy = false }
}

const plansFor = (job: BreakdownJob, novelId: string) => (job.deep?.receipts || []).filter(r => r.kind === 'plan' && r.target === novelId)

/** 这本书正在用的节奏参考：取最近带来的一份。 */
export function rhythmFor(jobs: BreakdownJob[], novelId: string) {
  return jobs.flatMap(job => plansFor(job, novelId).map(receipt => ({ job, receipt })))
    .sort((a, b) => b.receipt.createdAt.localeCompare(a.receipt.createdAt))[0]
}

async function saveReceipts(job: BreakdownJob, receipts: DeepReceipt[]) {
  const store = useBookBreakdownStore()
  if (store.busy || store.runningId === job.id) throw new Error('这本拆书正在分析，请暂停或等它结束后再试。')
  await store.save({ ...job, deep: { ...job.deep!, receipts } })
}

/** 按参考节奏新建的作品保存后，把同一份节奏接到它的逐章细纲。 */
export async function followRhythm(receiptId: string, novelId: string) {
  const store = useBookBreakdownStore()
  await store.initialize()
  const job = store.jobs.find(row => row.deep?.receipts.some(r => r.id === receiptId))
  const receipt = job?.deep?.receipts.find(r => r.id === receiptId)
  if (!job || !receipt) throw new Error('找不到这份节奏参考。')
  if (plansFor(job, novelId).length) return
  await saveReceipts(job, [...job.deep!.receipts, { ...receipt, id: crypto.randomUUID(), kind: 'plan', target: novelId, createdAt: new Date().toISOString() }])
}

export async function dropRhythm(novelId: string) {
  for (const job of useBookBreakdownStore().jobs.filter(row => plansFor(row, novelId).length))
    await saveReceipts(job, job.deep!.receipts.filter(r => r.kind !== 'plan' || r.target !== novelId))
}
