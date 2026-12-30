<template>
  <Teleport defer to="#v3-crumb"><router-link class="crumb-link" to="/">书架</router-link><span class="crumb-sep">/</span><span class="crumb-b">审校中心</span></Teleport>
  <Teleport defer to="#v3-tools">
    <button v-if="batchBusy" class="m-btn sm" type="button" :disabled="batchStopping" title="当前这一章审完前就会中止，已完成的章节保留" @click="stopBatchReview">{{ batchStopping ? '正在停止…' : `停止审校 ${batchIndex}/${batchTotal}` }}</button>
    <button v-else class="m-btn sm" type="button" :disabled="!reviewModel || !allTargets.length" :title="reviewModel ? '' : '尚未配置审校模型'" @click="planBatch(allTargets)">{{ allTargets.length ? `批量审校 ${allTargets.length} 章` : '批量审校' }}</button>
  </Teleport>
  <Teleport defer to="#v3-status"><span class="status-it">{{ snapshot.totals.reviewed }}/{{ snapshot.totals.chapters }} 章已审校</span><span class="status-it">{{ snapshot.totals.blockers }} 条阻塞</span><span class="status-it">{{ snapshot.totals.pendingDecisions }} 项待处理</span></Teleport>

  <div v-if="loading" class="review-loading">正在读取审校工作区…</div>
  <div v-else-if="loadError" class="review-error" role="alert">{{ loadError }}</div>
  <div v-else-if="!novel" class="review-error">作品不存在。</div>
  <div v-else class="review-page">
    <main class="review-main">
      <header class="review-head">
        <div><h1>审校中心</h1><p class="review-sub">全书 {{ snapshot.totals.chapters }} 章 · 按章查看审校状态、失效原因和待处理问题。</p></div>
        <button v-if="focusRow" class="m-btn" type="button" title="优先定位到最需要处理的章节，没有待处理项时为最后一个有正文的章节" @click="openChapter(focusRow.chapter.id)">打开第 {{ focusRow.chapter.chapterIndex + 1 }} 章</button>
      </header>

      <div class="review-pills" role="list" aria-label="审校状态概览">
        <span v-for="pill in reviewPills" :key="pill.key" class="review-pill" role="listitem" :title="pill.hint"><i :class="'d-' + pill.key" aria-hidden="true" />{{ pill.label }} <b class="num">{{ pill.value }}</b></span>
      </div>

      <template v-if="chapterGroups.length">
        <section v-for="group in chapterGroups" :key="group.key" class="heat-group">
          <h2 class="h-sec">{{ group.title }}</h2>
          <div class="heat">
            <button v-for="row in group.rows" :key="row.chapter.id" type="button" class="heat-cell" :class="['h-' + row.heat, { cur: focusRow?.chapter.id === row.chapter.id }]" :title="cellTitle(row)" :aria-label="cellTitle(row)" @click="openChapter(row.chapter.id)"><span class="num">{{ row.chapter.chapterIndex + 1 }}</span></button>
          </div>
        </section>
      </template>
      <p v-else class="empty">还没有章节。</p>

      <AdjacentChapterReview :key="novel.id" :novel="novel" :model="reviewModel" />

      <section v-if="staleRows.length" class="stale-banner" role="status">
        <V3Icon name="refresh" />
        <div>
          <b>{{ staleRows.length }} 章审校已失效</b>
          <p>{{ staleChapterText }}曾经审校过，之后正文、审校依据或剧情设定发生了变化（{{ staleReasons }}）。重新审校后才恢复有效。<template v-if="lockedStale">另有 {{ lockedStale }} 章已锁定，需先解锁。</template></p>
        </div>
        <button class="m-btn" type="button" :disabled="batchBusy || !reviewModel || !staleTargets.length" :title="reviewModel ? '' : '尚未配置审校模型'" @click="planBatch(staleTargets)">批量重审 {{ staleTargets.length }} 章</button>
      </section>
      <section v-if="recheckRows.length" class="stale-banner recheck" role="status">
        <V3Icon name="check" />
        <div>
          <b>{{ recheckRows.length }} 章已定稿，可以重审</b>
          <p>{{ recheckText }}。不重审也保持定稿；重审发现必改问题，才会回到待修订。</p>
        </div>
        <button class="m-btn" type="button" :disabled="batchBusy || !reviewModel" :title="reviewModel ? '' : '尚未配置审校模型'" @click="planBatch(recheckRows)">重审 {{ recheckRows.length }} 章</button>
      </section>
      <p v-if="batchError" class="batch-error" role="alert">{{ batchError }}</p>
      <p v-else-if="batchBusy" class="batch-note" role="status">正在审校，已到第 {{ batchIndex }}/{{ batchTotal }} 章。离开审校中心会停止，正在进行的这次请求下次要重新发。</p>
      <p v-else-if="batch && !batch.finished && allTargets.length" class="batch-note" role="status">上一轮批量审校没有做完，现在没有在运行。已用 {{ batch.calls }} 次 · {{ batch.tokens.toLocaleString() }} Token，审完的章节都已保存。点「批量审校」接着审，用量继续累计。</p>

      <RunRecordDetails v-if="reviewRun.steps.length" :record="reviewRun" />
      <h2 class="h-sec queue-title">待处理问题</h2>
      <div v-if="snapshot.queue.length" class="queue-tools">
        <button v-for="order in queueOrders" :key="order.value" type="button" class="m-chip" :class="{ on: queueOrder === order.value }" :aria-pressed="queueOrder === order.value" @click="queueOrder = order.value">{{ order.label }}</button>
        <label class="m-check"><input v-model="blockingOnly" type="checkbox">只看阻塞定稿</label>
      </div>
      <p v-if="snapshot.queue.length && !queue.length" class="empty-card">没有阻塞定稿的问题。</p>
      <div v-else-if="queue.length" class="qwrap">
        <table class="qtable">
          <thead><tr><th>级别</th><th>章</th><th>类型</th><th>问题</th><th /></tr></thead>
          <tbody>
            <tr v-for="item in queue" :key="item.id">
              <td><span class="m-tag" :class="levelTag[item.level].tone">{{ levelTag[item.level].label }}</span></td>
              <td class="num"><button type="button" class="chapter-link" :aria-label="'打开第' + (item.chapterIndex + 1) + '章'" @click="openChapter(item.chapterId)">{{ item.chapterIndex + 1 }}</button></td>
              <td>{{ item.category }}</td>
              <td>
                <strong>{{ item.title }}</strong>
                <span v-if="item.repeats > 1" class="m-tag dai">{{ item.repeats }} 章同类问题</span>
                <span v-if="item.deferred" class="m-tag line">已延后</span>
                <small v-if="item.detail">{{ item.detail }}</small>
                <small v-if="item.quote">原文：“{{ item.quote }}”</small>
              </td>
              <td class="act">
                <button v-if="item.kind === 'review'" class="m-btn sm" type="button" :disabled="batchBusy || taskStatus[item.chapterId] === 'running' || !reviewModel" :title="reviewModel ? '' : '尚未配置审校模型'" @click="reviewOne(item.chapterId)">{{ reviewLabel(item.chapterId) }}</button>
                <button v-else class="m-btn sm" type="button" @click="openQueueItem(item)">处理</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else class="empty-card">当前没有待处理项目。</p>
    </main>

    <aside class="review-guide" aria-label="五层审校与作者处理">
      <h2 class="h-sec">五层审校</h2>
      <div v-for="(layer, index) in reviewLayers" :key="layer.title" class="layer"><span class="no num">{{ index + 1 }}</span><div><b>{{ layer.title }}</b><p>{{ layer.detail }}</p></div></div>
      <h2 class="h-sec author-title">全书处理记录</h2>
      <div class="author-stats"><span>采纳修改 <b class="num">{{ authorProcessing.accepted }}</b></span><span>有意设计 <b class="num">{{ authorProcessing.intentional }}</b></span><span>延后 <b class="num">{{ authorProcessing.deferred }}</b></span><span>驳回误报 <b class="num">{{ authorProcessing.rejected }}</b></span></div>
    </aside>
  </div>

  <V3Modal :show="!!batchPlan" size="small" :title="batchPlan ? `批量审校 ${batchPlan.ids.length} 章` : ''" @update:show="batchPlan = undefined">
    <div v-if="batchPlan" class="batch-plan">
      <p>预计调用 {{ batchPlan.calls }} 次，最多预留约 {{ batchPlan.tokens.toLocaleString() }} Token。已审完的章节和分段不会重复请求。</p>
      <p v-if="batchPlan.used" class="m-muted">上一轮没有做完，已用 {{ batchPlan.used.calls }} 次 · {{ batchPlan.used.tokens.toLocaleString() }} Token，这次接着累计。</p>
      <div class="m-form-grid">
        <V3Field label="累计调用上限"><V3Number v-model:value="batchCalls" :min="1" :precision="0" /></V3Field>
        <V3Field label="累计 Token 上限"><V3Number v-model:value="batchTokens" :min="1" :precision="0" /></V3Field>
      </div>
      <p class="m-muted">到达上限会自动暂停，提高上限后可以继续。</p>
    </div>
    <template #footer>
      <button type="button" class="m-btn" @click="batchPlan = undefined">取消</button>
      <button type="button" class="m-btn pri" @click="startBatch">{{ batchPlan?.used ? '继续审校' : '开始审校' }}</button>
    </template>
  </V3Modal>
</template>

<script setup lang="ts">
import { reviewStep, runAdvice, withRetryMargin, type RunRecord } from '@/services/runRecord'
import RunRecordDetails from '../components/RunRecordDetails.vue'
import { errorText } from '@/services/userFacingError'
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useNovelStore } from '@/stores/novel'
import { useKnowledgeStore } from '@/stores/knowledge'
import { useConfigStore } from '@/stores/config'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import { buildReviewContextVersion } from '@/services/reconstructionReviewVersion'
import { buildChapterReviewInput, buildChapterReviewSubmission } from '@/services/chapterReviewInput'
import { requestCoveredContentReview } from '@/services/chapterReview'
import { withoutCarriedOriginals } from '@/services/chapterStoryCarry'
import { estimateReviewBatch, loadReviewBatch, reviewBatchLifecycle, saveReviewBatch, type ReviewBatch } from '@/services/reviewBatch'
import type { AiRequestLifecycle } from '@/services/ai'
import type { StoredReviewCoverage } from '@/services/chapterReviewCoverage'
import V3Icon from '../components/V3Icon.vue'
import V3Modal from '../components/V3Modal.vue'
import V3Field from '../components/form/V3Field.vue'
import V3Number from '../components/form/V3Number.vue'
import { chapterNumbers } from '../write/chapterNumber'
import AdjacentChapterReview from '../review/AdjacentChapterReview.vue'
import { deriveReviewCenter, type ReviewCenterRow, type ReviewCenterSnapshot, type ReviewHeat, type ReviewQueueItem, type ReviewQueueLevel } from '../selectors/reviewCenter'

defineOptions({ name: 'V3ReviewView' })
const route = useRoute(), router = useRouter()
const novelStore = useNovelStore(), knowledge = useKnowledgeStore(), config = useConfigStore(), workspace = useReconstructionWorkspaceStore()
const novelId = computed(() => typeof route.params.novelId === 'string' ? route.params.novelId : '')
const novel = computed(() => novelStore.getNovel(novelId.value))
const loading = ref(true), loadError = ref(''), batchBusy = ref(false), batchIndex = ref(0), batchTotal = ref(0), batchError = ref('')
const taskStatus = reactive<Record<string, 'queued' | 'running' | 'done' | 'error'>>({})
const reviewModel = computed(() => config.getModelForTask('review') || config.getModelForTask('writing'))

const emptySnapshot: ReviewCenterSnapshot = { rows: [], queue: [], totals: { chapters: 0, reviewed: 0, needsReview: 0, stale: 0, blockers: 0, pendingDecisions: 0 } }
const snapshot = computed<ReviewCenterSnapshot>(() => {
  const current = novel.value
  if (!current) return emptySnapshot
  return deriveReviewCenter({ novel: current, findings: workspace.getReviewFindings(current.id), candidates: workspace.getCandidates(current.id), reviews: workspace.getChapterReviews(current.id), canonMutations: workspace.getCanonMutations(current.id), impactReports: workspace.getImpactReports(current.id),
    contextVersion: chapter => buildReviewContextVersion(current, chapter, knowledge.knowledgeBases, workspace.getCreationDraft(current.id), workspace.getCanonMutations(current.id), workspace.getStoryMemories(current.id)) })
})
const rows = computed(() => snapshot.value.rows)

const queueOrders = [{ value: 'level', label: '严重的在前' }, { value: 'repeats', label: '反复出现的在前' }, { value: 'chapter', label: '按章节' }] as const
const queueOrder = ref<typeof queueOrders[number]['value']>('level'), blockingOnly = ref(false)
const queue = computed(() => {
  // 快照已按严重程度排好；其余排序是稳定排序，同值保持严重的在前。
  const items = snapshot.value.queue.filter(item => !blockingOnly.value || item.level === 'blocker')
  if (queueOrder.value === 'repeats') items.sort((left, right) => right.repeats - left.repeats)
  if (queueOrder.value === 'chapter') items.sort((left, right) => left.chapterIndex - right.chapterIndex)
  return items
})
const batch = ref<ReviewBatch>()
const reviewRun = computed<RunRecord>(() => {
  const steps = rows.value.filter(r => r.chapter.content.trim() && !r.workflow.locked)
    .map(r => reviewStep(r.chapter, r.workflow.reviewCurrent))
  const { calls, callLimit, tokens, tokenLimit } = batch.value ?? {}
  return { kind: '批量审校', id: novelId.value, steps, calls, callLimit, tokens, tokenLimit, checkpoint: (steps.find(s => s.status === 'failed') ?? steps.find(s => s.status !== 'done'))?.id,
    advice: runAdvice(batchError.value) }
})
const heatLabel: Record<ReviewHeat, string> = { idea: '构思', outlined: '章纲', drafting: '待审校', reviewing: '审校中', revision: '待修订', ready: '可定稿', stale: '审校失效', final: '定稿', recheck: '定稿 · 可重审' }
const heatOrder: ReviewHeat[] = ['final', 'recheck', 'ready', 'revision', 'stale', 'reviewing', 'drafting', 'outlined', 'idea']
const levelTag: Record<ReviewQueueLevel, { tone: string; label: string }> = {
  blocker: { tone: 'zhu', label: '阻塞' }, warning: { tone: 'jin', label: '提醒' }, suggestion: { tone: 'dai', label: '建议' },
  candidate: { tone: 'qing', label: '候选' }, review: { tone: 'zi', label: '重审' },
}
const reviewLayers = [
  { title: '基础检查', detail: '字数、占位符、重复段落、名称一致、事件顺序' },
  { title: '信息提取', detail: '新增人物、事件、关系、知情变化、伏笔变化' },
  { title: '连续性检查', detail: '时间、地点、人物状态、物品归属、角色知情' },
  { title: 'AI 语义审校', detail: '章纲完成度、因果、动机、视角、节奏' },
  { title: '作者确认', detail: '逐条接受、拒绝、编辑、延后或标为有意设计' },
]

const reviewPills = computed(() => {
  const counts = new Map<ReviewHeat, number>()
  for (const row of rows.value) counts.set(row.heat, (counts.get(row.heat) || 0) + 1)
  return [
    // 入典是逐条故事变化的记录数，不是按章统计；入典记录没有“章级入典”状态，所以这里不按章冒充。
    { key: 'canon', label: '入典', value: withoutCarriedOriginals(workspace.getCanonMutations(novelId.value)).length, hint: '已逐条确认入典的故事记录条数，不按章计' },
    ...heatOrder.filter(key => counts.get(key)).map(key => ({ key, label: heatLabel[key], value: counts.get(key)!, hint: '按章统计' })),
  ]
})

const authorProcessing = computed(() => {
  const findings = workspace.getReviewFindings(novelId.value)
  const candidates = workspace.getCandidates(novelId.value)
  return {
    accepted: findings.filter(item => item.status === 'accepted').length
      + candidates.filter(item => ['accepted', 'edited', 'merged'].includes(item.status)).length,
    intentional: findings.filter(item => item.status === 'intentional').length,
    deferred: findings.filter(item => item.status === 'deferred').length
      + candidates.filter(item => item.status === 'deferred').length,
    rejected: findings.filter(item => item.status === 'rejected').length
      + candidates.filter(item => item.status === 'rejected').length,
  }
})

const chapterGroups = computed(() => {
  const groups = new Map<number, { key: number; title: string; rows: ReviewCenterRow[] }>()
  const volumes = novel.value?.volumes || []
  const volumeTitle = (volumeIndex: number) => volumeIndex >= 0
    ? volumes.find(volume => volume.volumeIndex === volumeIndex)?.title || `第${volumeIndex + 1}卷`
    : '未分卷'
  for (const row of rows.value) {
    const key = row.chapter.volumeIndex
    const group = groups.get(key)
    if (group) group.rows.push(row)
    else groups.set(key, { key, title: volumeTitle(key), rows: [row] })
  }
  return [...groups.values()].sort((left, right) => left.key - right.key)
})

// “当前章”：最需要处理的章节（队列已按严重程度排序）；没有待处理项时取最后一个有正文的章节。
const focusRow = computed(() => {
  const first = snapshot.value.queue[0]
  return (first && rows.value.find(row => row.chapter.id === first.chapterId))
    || [...rows.value].reverse().find(row => row.chapter.content.trim())
    || rows.value[0]
})
function cellTitle(row: ReviewCenterRow) {
  const reason = (row.reviewStale || row.recheckReason) && row.invalidationReason ? ` · ${row.invalidationReason}` : ''
  return `第${row.chapter.chapterIndex + 1}章 · ${heatLabel[row.heat]}${reason} · ${row.chapter.wordCount.toLocaleString()} 字`
}

const staleRows = computed(() => rows.value.filter(row => row.reviewStale))
/** 定稿以后前面或资料改过的章：定稿不撤，要不要重审由作者决定，所以不算进「批量审校」。 */
const recheckRows = computed(() => rows.value.filter(row => row.heat === 'recheck'))
const recheckText = computed(() => [...new Set(recheckRows.value.map(row => row.recheckReason))]
  .map(reason => chapterNumbers(recheckRows.value.filter(row => row.recheckReason === reason).map(row => row.chapter)) + (reason || '上次的审校已过期')).join('，'))
const staleTargets = computed(() => staleRows.value.filter(row => !row.workflow.locked))
const lockedStale = computed(() => staleRows.value.length - staleTargets.value.length)
// 需要（重新）审校：从未审校、上次中断没审完，或审核已失效；已定稿且审核仍有效的章、已有当前审校结果的章不重复请求模型。
const allTargets = computed(() => rows.value.filter(row => row.chapter.content.trim() && !row.workflow.locked && (row.status === 'needs_review' || row.status === 'reviewing' || row.reviewStale)))
const staleChapterText = computed(() => chapterNumbers(staleRows.value.map(row => row.chapter)))
const staleReasons = computed(() => {
  const groups = new Map<string, { chapterIndex: number }[]>()
  for (const row of staleRows.value) {
    const reason = row.invalidationReason || '审校已不再对应当前内容'
    groups.set(reason, [...(groups.get(reason) || []), row.chapter])
  }
  // 只有一种原因时，前半句已经写了是哪几章。
  if (groups.size === 1) return [...groups.keys()][0]
  return [...groups].map(([reason, chapters]) => `${chapterNumbers(chapters)}：${reason}`).join('；')
})
function reviewLabel(chapterId: string) { return taskStatus[chapterId] === 'running' ? '审校中' : taskStatus[chapterId] === 'error' ? '重试' : '审校' }

async function hydrate() {
  loading.value = true; loadError.value = ''
  try { if (!novelId.value) throw new Error('审校中心缺少作品编号。'); await workspace.hydrateFromPersistence(novelId.value); batch.value = loadReviewBatch(novelId.value) }
  catch (error) { loadError.value = errorText(error, String(error)) }
  finally { loading.value = false }
}
onMounted(() => { void hydrate() })
function openChapter(chapterId: string) { router.push(`/write/${novelId.value}/${chapterId}`) }
/** “处理”直接打开写作台对应标签，并定位到这条批注或候选。 */
function openQueueItem(item: ReviewQueueItem) {
  const query = item.kind === 'finding' ? { tab: 'review', finding: item.id.slice('finding:'.length) } : { tab: 'candidate' }
  router.push({ path: `/write/${novelId.value}/${item.chapterId}`, query })
}

const reviewSources = (id: string) => ({ knowledge: knowledge.knowledgeBases, creationDraft: workspace.getCreationDraft(id),
  canonMutations: workspace.getCanonMutations(id), storyMemories: workspace.getStoryMemories(id), reviewFindings: workspace.getReviewFindings(id) })
async function reviewOne(chapterId: string, signal?: AbortSignal, requestLifecycle?: AiRequestLifecycle) {
  const currentNovel = novelStore.getNovel(novelId.value), currentChapter = currentNovel?.chapters.find(chapter => chapter.id === chapterId), model = reviewModel.value
  if (!currentNovel || !currentChapter || !model || !currentChapter.content.trim() || currentChapter.status === 'locked') return
  taskStatus[chapterId] = 'running'; batchError.value = ''
  try {
    const source = currentChapter.content
    const input = buildChapterReviewInput(currentNovel, currentChapter, reviewSources(currentNovel.id))
    const signature = input.signature
    const ensureCurrent = () => {
      const latestNovel = novelStore.getNovel(currentNovel.id), latestChapter = latestNovel?.chapters.find(chapter => chapter.id === chapterId)
      if (!latestNovel || !latestChapter || latestChapter.status === 'locked' || latestChapter.content !== source || buildChapterReviewInput(latestNovel, latestChapter, reviewSources(latestNovel.id)).signature !== signature) throw new Error('正文或审校依据已变化，未采用旧版本审校结果。')
    }
    let coverage: StoredReviewCoverage | undefined
    const reviewText = await requestCoveredContentReview({ source, chapterIndex: currentChapter.chapterIndex, novelId: currentNovel.id, model, buildContext: input.buildContext, styleText: input.styleText, ensureCurrent, checkpoint: currentChapter.contentReviewCoverage?.checkpoint, checkpointKey: signature, signal, requestLifecycle,
      onProgress: value => { coverage = { ...value, signature }; novelStore.updateChapter(currentNovel.id, chapterId, { contentReviewCoverage: coverage }) },
      onCheckpoint: async value => { ensureCurrent(); const next = { ...value, signature }; novelStore.updateChapter(currentNovel.id, chapterId, { contentReviewCoverage: next }); await novelStore.saveNovelNow(currentNovel.id); ensureCurrent() } })
    ensureCurrent()
    if (!coverage) throw new Error('审校覆盖进度缺失。')
    await workspace.commitChapterReview(currentNovel.id, buildChapterReviewSubmission(input, reviewText, coverage, workspace.getChapterReviews(currentNovel.id, chapterId), workspace.getCandidates(currentNovel.id), new Date().toISOString()), signal)
    taskStatus[chapterId] = 'done'
  } catch (error) {
    if (signal?.aborted) { delete taskStatus[chapterId]; return }
    taskStatus[chapterId] = 'error'; batchError.value = errorText(error, String(error))
  }
}

// 批量审校先看预计用量、定好上限再开始；上一轮没做完就接着累计，不从零重算。
const batchPlan = ref<{ ids: string[]; calls: number; tokens: number; used?: ReviewBatch }>()
const batchCalls = ref(1), batchTokens = ref(1)
function planBatch(targets: ReviewCenterRow[]) {
  const current = novel.value, model = reviewModel.value
  if (batchBusy.value || !current || !model || !targets.length) return
  const estimate = estimateReviewBatch(current, targets.map(row => ({ chapter: row.chapter, resumable: !!row.workflow.coverage })), model, config.getSkillPrompt('review', current.id),
    reviewSources(current.id))
  const saved = loadReviewBatch(current.id), used = saved && !saved.finished ? saved : undefined
  batchCalls.value = Math.max(used?.callLimit ?? 0, (used?.calls ?? 0) + withRetryMargin(estimate.calls))
  batchTokens.value = Math.max(used?.tokenLimit ?? 0, (used?.tokens ?? 0) + withRetryMargin(estimate.tokens))
  // 先固定要审校的章节：逐章提交会改变快照，不能边审边重新计算范围。
  batchPlan.value = { ids: targets.map(row => row.chapter.id), ...estimate, used }
}
function startBatch() {
  const plan = batchPlan.value
  if (!plan) return
  batchPlan.value = undefined
  batch.value = { calls: plan.used?.calls ?? 0, tokens: plan.used?.tokens ?? 0, callLimit: batchCalls.value, tokenLimit: batchTokens.value, finished: false }
  saveReviewBatch(novelId.value, batch.value)
  void runBatchReview(plan.ids)
}

let batchController: AbortController | undefined
const batchStopping = ref(false)
async function runBatchReview(ids: string[]) {
  const controller = new AbortController(), id = novelId.value
  const lifecycle = reviewBatchLifecycle(id, value => { batch.value = value })
  batchController = controller
  batchBusy.value = true; batchStopping.value = false; batchIndex.value = 0; batchTotal.value = ids.length; batchError.value = ''
  try {
    for (const chapterId of ids) {
      if (controller.signal.aborted) break
      batchIndex.value++
      await reviewOne(chapterId, controller.signal, lifecycle)
      if (taskStatus[chapterId] === 'error') {
        batchError.value = '批量审校已暂停，已完成的章节已保留。' + batchError.value
        break
      }
    }
    if (controller.signal.aborted) batchError.value = `批量审校已停止：完成 ${Math.max(0, batchIndex.value - 1)}/${ids.length} 章，已完成的结果已保存。`
    else if (!batchError.value && batch.value) {
      batch.value = { ...batch.value, finished: true }
      saveReviewBatch(id, batch.value)
    }
  } finally {
    if (batchController === controller) batchController = undefined
    batchBusy.value = false; batchStopping.value = false
  }
}
function stopBatchReview() {
  if (!batchController) return
  batchStopping.value = true
  batchController.abort()
}
// 离开审校中心时中止批量审校，避免在后台继续消耗模型调用。
onBeforeUnmount(() => batchController?.abort())
</script>

<style scoped>
.review-page { position: absolute; inset: 0; display: grid; grid-template-columns: minmax(0, 1fr) 340px; min-height: 0; background: var(--desk); }
.review-main { min-width: 0; overflow: auto; padding: 22px 28px 40px; }
.review-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; margin-bottom: 14px; }
.review-head h1 { margin: 0 0 3px; font: 600 18px var(--f-serif); letter-spacing: .06em; }
.review-sub { margin: 0; color: var(--ink-3); font-size: 13px; line-height: 1.6; }
.num { font-family: var(--f-num); font-variant-numeric: tabular-nums; }

.review-pills { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 12px; }
.review-pill { display: inline-flex; align-items: center; gap: 6px; height: 26px; padding: 0 10px; border: 1px solid var(--line); border-radius: 13px; background: var(--paper); color: var(--ink-3); font-size: 12px; }
.review-pill b { color: var(--ink-2); font-weight: 600; }
.review-pill i { flex: none; width: 7px; height: 7px; border-radius: 50%; }
.d-canon { background: var(--ink-2); box-shadow: 0 0 0 2px var(--zhu-soft); }
.d-final { background: var(--qing); }
.d-recheck { background: linear-gradient(135deg, var(--qing) 50%, var(--zi) 50%); }
.d-ready { background: color-mix(in srgb, var(--qing) 30%, var(--paper)); box-shadow: inset 0 0 0 1.5px var(--qing); }
.d-revision { background: var(--zhu-solid); }
.d-stale { background: var(--zi); }
.d-reviewing { background: var(--jin); }
.d-drafting { background: var(--dai); }
.d-outlined { border: 1.5px solid var(--ink-4); }
.d-idea { border: 1.5px dashed var(--ink-4); }

.heat-group .h-sec { margin-top: 14px; }
.heat { display: grid; grid-template-columns: repeat(24, minmax(0, 1fr)); gap: 5px; margin: 8px 0 6px; }
.heat-cell { position: relative; display: grid; place-items: center; aspect-ratio: 1; border: 1px solid transparent; border-radius: 4px; color: var(--on-solid); font-size: 11px; cursor: pointer; transition: transform .15s; }
.heat-cell:hover { transform: scale(1.15); z-index: 2; }
.heat-cell:focus-visible { outline: 2px solid var(--zhu); outline-offset: 2px; z-index: 2; }
.h-idea { background: var(--panel-2); color: var(--ink-4); border: 1px dashed var(--line-2); }
.h-outlined { background: var(--panel-2); color: var(--ink-3); border: 1px solid var(--line-2); }
.h-drafting { background: var(--dai-solid); }
.h-reviewing { background: var(--jin-solid); }
.h-revision { background: var(--zhu-solid); }
.h-ready { background: color-mix(in srgb, var(--qing) 22%, var(--paper)); color: var(--qing); border-color: var(--qing); }
.h-stale { background: var(--zi-solid); }
.h-final { background: var(--qing-solid); }
.h-recheck { background: linear-gradient(to bottom, var(--qing-solid) 78%, var(--zi-solid) 78%); }
.heat-cell.cur { box-shadow: 0 0 0 2px var(--paper), 0 0 0 4px var(--zhu); }

.stale-banner { display: flex; align-items: center; gap: 12px; margin: 18px 0; padding: 14px 16px; border: 1px solid var(--zi-soft); border-radius: var(--r-m); background: var(--zi-soft); }
.stale-banner > svg { flex: none; width: 20px; height: 20px; color: var(--zi); }
.stale-banner.recheck { border-color: var(--line); background: var(--paper); }.stale-banner.recheck > svg { color: var(--qing); }
.stale-banner > div { flex: 1; min-width: 0; }
.stale-banner p { margin: 3px 0 0; color: var(--ink-2); font-size: 13px; line-height: 1.7; }
.batch-plan { display: grid; gap: var(--space-md); font-size: 13px; line-height: 1.7; }
.batch-plan p { margin: 0; }
.batch-note { margin: 10px 0; padding: 10px 13px; border-radius: 7px; background: var(--jin-soft); color: var(--ink-2); font-size: 13px; line-height: 1.7; }
.batch-error { margin: 10px 0; padding: 10px 13px; border-radius: 7px; background: var(--zhu-soft); color: var(--zhu); font-size: 12px; }

.queue-title { margin-top: 22px; }
.queue-tools { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-sm); margin-bottom: var(--space-sm); }
.qwrap { overflow-x: auto; border: 1px solid var(--line); border-radius: var(--r-m); background: var(--paper); }
.qtable { width: 100%; min-width: 560px; border-collapse: collapse; font-size: 13px; }
.qtable th { padding: 9px 12px; background: var(--panel); color: var(--ink-3); font-size: 12px; font-weight: 600; letter-spacing: .05em; text-align: left; }
.qtable td { padding: 10px 12px; border-top: 1px solid var(--line); vertical-align: top; line-height: 1.55; }
.qtable tbody tr:hover td { background: var(--panel); }
.qtable td strong { font-weight: 500; }
.qtable td small { display: -webkit-box; margin-top: 2px; overflow: hidden; color: var(--ink-3); font-size: 12px; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.qtable td.act { text-align: right; white-space: nowrap; }
.chapter-link { min-width: 24px; min-height: 24px; padding: 0 4px; color: var(--ink); font: inherit; }
.chapter-link:hover { color: var(--zhu); text-decoration: underline; }
.empty-card { margin: 0; padding: 16px; border: 1px solid var(--line); border-radius: var(--r-m); background: var(--paper); color: var(--ink-3); font-size: 13px; }

.review-guide { min-width: 0; overflow: auto; padding: 20px; border-left: 1px solid var(--line); background: var(--panel); }
.layer { display: flex; gap: 12px; padding: 12px 0; border-bottom: 1px dashed var(--line); }
.layer:last-of-type { border-bottom: 0; }
.layer .no { flex: none; display: grid; place-items: center; width: 26px; height: 26px; border-radius: 50%; background: var(--panel-2); font-size: 12px; font-weight: 600; }
.layer b { display: block; font-size: 13.5px; }
.layer p { margin: 2px 0 0; color: var(--ink-3); font-size: 13px; line-height: 1.6; }
.author-title { margin-top: 20px; }
.author-stats { display: flex; flex-wrap: wrap; gap: 4px 12px; color: var(--ink-2); font-size: 12px; line-height: 2; }
.author-stats span { white-space: nowrap; }
.author-stats b { margin-left: 2px; color: var(--ink); }

.empty, .review-loading, .review-error { padding: 40px; color: var(--ink-3); }
.review-error { color: var(--zhu); }

@media (max-width: 1100px) {
  .review-page { display: block; overflow: auto; }
  .review-main { overflow: visible; }
  .review-guide { overflow: visible; border-top: 1px solid var(--line); border-left: 0; }
}
@media (max-width: 680px) {
  .review-main { padding: 18px 14px 32px; }
  .review-guide { padding: 16px; }
  .heat { grid-template-columns: repeat(12, minmax(0, 1fr)); }
  .stale-banner { flex-wrap: wrap; }
  .stale-banner .m-btn { flex: 1 0 100%; }
  /* 窄屏把表格改成一行一张卡片：级别、章、类型排在一行，问题与“处理”各占一行，不再横向滚动。 */
  .qwrap { overflow: visible; border: 0; background: transparent; }
  .qtable, .qtable tbody { display: block; min-width: 0; }
  .qtable thead { display: none; }
  .qtable tr { display: grid; grid-template-columns: auto auto minmax(0, 1fr); align-items: center; gap: 4px 10px; margin-bottom: 8px; padding: 10px 12px; border: 1px solid var(--line); border-radius: var(--r-m); background: var(--paper); }
  .qtable td { padding: 0; border: 0; }
  .qtable tbody tr:hover td { background: transparent; }
  .qtable td:nth-child(4) { grid-column: 1 / -1; }
  .qtable td.act { grid-column: 1 / -1; text-align: left; }
  .qtable td:nth-child(2)::before { content: '第'; }
  .qtable td:nth-child(2)::after { content: '章'; }
}
</style>
