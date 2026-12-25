<template>
  <div v-if="job && (!dismissed || (fullJob && fullJob.status !== 'done'))" class="import-bar" role="region" aria-label="导入作品的章节摘要">
    <template v-if="job.status === 'ready'">
      <span>导入的 {{ job.units.length }} 章还没有摘要。生成摘要后，续写能更好地衔接前文（可以先接着写，摘要在后台补）。</span>
      <button type="button" class="m-btn xs pri" :disabled="!hasModel" :title="hasModel ? '' : '请先在设置页配置审查或写作模型'" @click="openPlan">预估并开始…</button>
      <button type="button" class="m-btn xs ghost" @click="dismissed = true">先不用</button>
    </template>
    <template v-else>
      <span class="import-bar-progress"><b>{{ finished }} / {{ job.units.length }}</b> 章摘要
        <template v-if="job.status === 'running'"> · 后台处理中（并发 {{ job.effectiveConcurrency }}）</template>
        <template v-else-if="job.status === 'done'"> · {{ failed && failed === job.units.length ? '生成失败' : '已完成' }}<template v-if="skipped">，跳过 {{ skipped }} 章</template><template v-if="failed">，失败 {{ failed }} 章</template></template>
        <template v-else-if="job.pauseReason"> · {{ job.pauseReason }}</template>
        · 已用约 {{ job.usedTokens.toLocaleString() }} / {{ job.budgetTokens.toLocaleString() }} Token
      </span>
      <button v-if="job.status === 'running'" type="button" class="m-btn xs" @click="store.pause(job.id)">暂停</button>
      <button v-else-if="['paused', 'failed'].includes(job.status)" type="button" class="m-btn xs pri" :disabled="!hasModel" @click="void store.resume(job.id)">继续</button>
      <template v-else-if="job.status === 'budget'">
        <label class="import-bar-budget">上限<input v-model.number="budgetDraft" class="m-in" type="number" min="0" step="10000" aria-label="Token 上限"></label>
        <button type="button" class="m-btn xs pri" :disabled="budgetDraft <= job.budgetTokens" @click="raiseBudget">调高并继续</button>
      </template>
      <button v-if="job.status === 'done' && failed" type="button" class="m-btn xs" :disabled="!hasModel" @click="void store.retryFailedSummaries(job.id)">重试失败章节</button>
      <router-link v-if="job.status === 'done'" class="m-link" :to="{ path: `/plan/${job.novelId}`, query: { view: 'workbench', plannerTab: 'memory' } }">去「记忆」生成全书前文记忆 →</router-link>
      <button v-if="job.status === 'done' && !fullJob" type="button" class="m-btn xs pri" :disabled="!hasModel" title="让 AI 反推人物、设定、大纲和未回收伏笔，逐项确认后写入" @click="fullPlanOpen = true">完整导入…</button>
      <button v-if="job.status === 'done'" type="button" class="m-btn xs ghost" @click="dismissed = true">收起</button>
    </template>
    <span v-if="fullLoadError" role="alert">{{ fullLoadError }}</span>
    <div v-if="fullJob" class="import-bar-full" role="status" aria-label="完整导入进度">
      <span class="import-bar-progress"><b>完整导入</b>
        <template v-if="fullJob.status === 'done'"> · 已完成：{{ fullJob.publishedCandidateIds.length }} 条人物与伏笔候选，{{ pendingDrafts }} 条设定与大纲待采纳</template>
        <template v-else> · {{ fullFinished }} / {{ fullJob.units.length }} 步
          <template v-if="fullJob.status === 'running'">· 后台处理中（并发 {{ fullJob.effectiveConcurrency }}）</template>
          <template v-else-if="fullJob.status === 'ready'">· 还没开始</template>
          <template v-else-if="fullJob.pauseReason">· {{ fullJob.pauseReason }}</template>
          · 已用约 {{ fullJob.usedTokens.toLocaleString() }} / {{ fullJob.options.budgetTokens.toLocaleString() }} Token</template>
      </span>
      <button v-if="fullJob.status === 'running'" type="button" class="m-btn xs" @click="void store.pauseFull(fullJob.id)">暂停</button>
      <button v-else-if="['ready', 'paused', 'failed'].includes(fullJob.status)" type="button" class="m-btn xs pri" :disabled="!hasModel" @click="void store.startFull(fullJob.id)">继续</button>
      <template v-else-if="fullJob.status === 'budget'">
        <label class="import-bar-budget">上限<input v-model.number="fullBudgetDraft" class="m-in" type="number" min="0" step="10000" aria-label="完整导入 Token 上限"></label>
        <button type="button" class="m-btn xs pri" :disabled="fullBudgetDraft <= fullJob.options.budgetTokens" @click="raiseFullBudget">调高并继续</button>
      </template>
      <template v-else>
        <button type="button" class="m-btn xs pri" @click="resultsOpen = true">查看结果</button>
        <button type="button" class="m-btn xs ghost" :disabled="!hasModel" @click="fullPlanOpen = true">重新做…</button>
      </template>
    </div>
    <RunRecordDetails v-if="fullJob" :record="importRecord(fullJob)" />
  </div>

  <FullImportPlanDialog v-if="job && fullPlanOpen" v-model:show="fullPlanOpen" :summary-job-id="job.id" :chapter-count="job.units.length" />
  <FullImportResultsDialog v-if="fullJob && resultsOpen" v-model:show="resultsOpen" :job="fullJob" />

  <V3Modal v-model:show="planOpen" title="生成导入章节的摘要" size="default">
    <div v-if="estimate" class="import-plan">
      <p>共 {{ estimate.chapters }} 章，约 {{ estimate.requests }} 次请求，发送约 {{ estimate.sendChars.toLocaleString() }} 字。</p>
      <p>预计输入约 {{ estimate.inputTokens.toLocaleString() }} Token、输出最多 {{ estimate.outputTokens.toLocaleString() }} Token；耗时约 {{ estimate.minutes[0] }}–{{ estimate.minutes[1] }} 分钟（按每次请求 20–60 秒估算）。价格未知：软件里没有该模型的单价，请按服务商价格自行估算。</p>
      <label class="import-plan-row">同时处理
        <select v-model.number="concurrency" class="m-in" aria-label="同时处理章数" @change="refreshEstimate"><option :value="2">2 章</option><option :value="3">3 章</option></select>
      </label>
      <label class="import-plan-row">Token 上限<input v-model.number="budgetDraft" class="m-in" type="number" min="0" step="10000" aria-label="Token 上限"></label>
      <p class="m-muted m-tiny">{{ estimate.requestOverhead ? `已按这个模型最近的实际用量校正：服务商每次请求额外计入约 ${estimate.requestOverhead.toLocaleString()} Token，已算进上面的输入。` : '部分中转站每次请求会额外计入一段 Token。跑过一次后，软件会按实际用量自动校正预估。' }}</p>
      <p class="m-muted m-tiny">用到上限会自动停下，已完成的章节保留。遇到限流会自动降为一次处理一章。关掉软件后不会自动继续，重开后点「继续」。</p>
    </div>
    <p v-else-if="estimateError" class="import-plan-error" role="alert">{{ estimateError }}</p>
    <template #footer>
      <button type="button" class="m-btn" @click="planOpen = false">取消</button>
      <button type="button" class="m-btn pri" :disabled="!estimate || budgetDraft <= 0" @click="startJob">开始生成摘要</button>
    </template>
  </V3Modal>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import V3Modal from '@/v3/components/V3Modal.vue'
import FullImportPlanDialog from './FullImportPlanDialog.vue'
import FullImportResultsDialog from './FullImportResultsDialog.vue'
import { useManuscriptImportStore } from '@/stores/manuscriptImport'
import { useConfigStore } from '@/stores/config'
import { importRecord } from '@/services/runRecord'
import RunRecordDetails from '../components/RunRecordDetails.vue'
import type { ImportEstimate } from '@/services/manuscriptImportTask'
import { errorText } from '@/services/userFacingError'

const props = defineProps<{ novelId: string }>()
const store = useManuscriptImportStore()
const config = useConfigStore()
store.load()

const job = computed(() => store.jobForNovel(props.novelId))
const fullLoadError = ref('')
watch(() => job.value?.id, async id => {
  fullLoadError.value = ''
  if (!id) return
  try {
    await store.loadFull()
  } catch (error) {
    if (job.value?.id === id) fullLoadError.value = errorText(error, '读取完整导入进度失败')
  }
}, { immediate: true })
const fullJob = computed(() => job.value && store.fullJobFor(job.value.id))
const fullFinished = computed(() => fullJob.value?.units.filter(unit => ['done', 'skipped', 'failed'].includes(unit.status)).length || 0)
const pendingDrafts = computed(() => fullJob.value?.drafts.filter(draft => draft.status === 'pending').length || 0)
const fullPlanOpen = ref(false)
const resultsOpen = ref(false)
const fullBudgetDraft = ref(0)
watch(() => fullJob.value?.status, status => { if (status === 'budget') fullBudgetDraft.value = Math.ceil(fullJob.value!.options.budgetTokens * 1.5 / 10000) * 10000 })
function raiseFullBudget() {
  const current = fullJob.value!
  void store.setFullBudget(current.id, fullBudgetDraft.value).then(() => store.startFull(current.id))
}
const hasModel = computed(() => !!(config.getModelForTask('review') || config.getModelForTask('writing')))
const finished = computed(() => job.value?.units.filter(unit => ['done', 'skipped', 'failed'].includes(unit.status)).length || 0)
const skipped = computed(() => job.value?.units.filter(unit => unit.status === 'skipped').length || 0)
const failed = computed(() => job.value?.units.filter(unit => unit.status === 'failed').length || 0)
const dismissed = ref(false)
const planOpen = ref(false)
const estimate = ref<ImportEstimate>()
const estimateError = ref('')
const concurrency = ref<2 | 3>(2)
const budgetDraft = ref(job.value?.budgetTokens || 0)

function refreshEstimate() {
  try {
    estimate.value = store.estimate(props.novelId, concurrency.value)
    estimateError.value = ''
    // 默认上限：预估总量的 1.2 倍，向上取整到万。
    budgetDraft.value = Math.ceil((estimate.value.inputTokens + estimate.value.outputTokens) * 1.2 / 10000) * 10000
  } catch (cause) { estimate.value = undefined; estimateError.value = errorText(cause, '无法预估') }
}
function openPlan() { planOpen.value = true; refreshEstimate() }
function startJob() {
  const current = job.value!
  current.concurrency = concurrency.value
  current.effectiveConcurrency = concurrency.value
  store.setBudgetTokens(current.id, budgetDraft.value)
  planOpen.value = false
  void store.start(current.id)
}
function raiseBudget() {
  store.setBudgetTokens(job.value!.id, budgetDraft.value)
  void store.resume(job.value!.id)
}
</script>

<style scoped>
.import-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin: 0 0 10px; padding: 8px 12px; border: 1px solid var(--line-2); border-radius: 8px; background: var(--panel); color: var(--ink-2); font-size: 12.5px; line-height: 1.6; }
.import-bar > span { flex: 1; min-width: 220px; }
.import-bar-progress b { color: var(--ink); }
.import-bar-full { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; flex-basis: 100%; padding-top: 8px; border-top: 1px dashed var(--line-2); }
.import-bar-full > span { flex: 1; min-width: 220px; }
.import-bar-budget { display: inline-flex; gap: 6px; align-items: center; }
.import-bar-budget input { width: 110px; }
.import-plan { display: grid; gap: 10px; font-size: 13px; line-height: 1.7; color: var(--ink-2); }
.import-plan p { margin: 0; }
.import-plan-row { display: flex; gap: 8px; align-items: center; }
.import-plan-row .m-in { width: 140px; }
.import-plan-error { color: var(--zhu); font-size: 13px; }
</style>
