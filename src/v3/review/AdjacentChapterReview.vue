<template>
  <section v-if="chapterId && pair" class="chapter-link">
    <div class="chapter-link-head"><strong>和上一章的衔接</strong>
      <button type="button" class="m-btn ghost sm" :disabled="!model || busy || disabled" :title="model ? undefined : '先在设置里选好审校模型'" :aria-busy="busy" @click="run">
        {{ busy ? '核对中…' : checked || findings.length ? '重新检查' : '检查衔接' }}</button></div>
    <p v-if="error" class="chapter-link-error" role="alert">{{ error }}</p>
    <p v-else-if="openFindings.length" role="status">查出 {{ openFindings.length }} 处对不上，列在下面的批注里。<button type="button" class="m-link" @click="emit('show', openFindings[0])">去看</button></p>
    <p v-else-if="findings.length" role="status">查出的 {{ findings.length }} 处都处理过了。</p>
    <p v-else-if="checked" role="status">没有发现对不上的地方。</p>
    <p v-else>拿第 {{ pair.before.chapterIndex + 1 }} 章结尾和本章开头对一遍，全章审校不看这个。</p>
  </section>
  <details v-else-if="!chapterId && pairs.length" class="paper-panel chapter-continuity">
    <summary>章与章衔接审校</summary>
    <div class="pair-tools">
      <label>相邻章节
        <select v-model="selected" class="m-input" :disabled="busy">
          <option v-for="{ before, after } in pairs" :key="after.id" :value="after.id">
            {{ chapterLabel(before) }} → {{ chapterLabel(after) }}
          </option>
        </select>
      </label>
      <button type="button" class="m-btn sm" :disabled="!model || busy || !pair" @click="run">{{ busy ? '核对中…' : '检查章尾和章首' }}</button>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-else-if="checked && !findings.length" role="status">本次读取的章尾和章首未发现可证实的衔接矛盾。</p>
    <article v-for="finding in findings" :key="finding.id" class="continuity-finding">
      <h3>{{ plainFindingTitle(finding.title) }}</h3>
      <p>{{ stripEmphasis(finding.explanation) }}</p>
      <div class="source-pair">
        <div v-for="(source, index) in finding.evidence" :key="source.id">
          <b>{{ index === 0 ? '前章结尾' : '后章开头' }}</b>
          <blockquote>{{ source.quote }}</blockquote>
          <RouterLink :to="{ name: 'V3Write', params: { novelId: novel.id, chapterId: source.sourceId } }">打开正文</RouterLink>
        </div>
      </div>
      <p v-if="finding.suggestedFix">{{ finding.suggestedFix }}</p>
      <p v-if="finding.status === 'intentional'">有意留白{{ finding.authorNote ? ' · ' + finding.authorNote : '' }}</p>
      <div v-else class="pair-tools">
        <input class="m-input" v-model="notes[finding.id]" aria-label="留白原因" placeholder="留白原因（可选）" />
        <button type="button" class="m-btn sm" :disabled="deciding" @click="intentional(finding)">标记有意留白</button>
      </div>
    </article>
  </details>
</template>

<script lang="ts">
import { reactive } from 'vue'
/** 按两章的正文版本记，切标签、换章再回来仍能看到正在查和查过的结果；重启软件后不留。 */
const running = reactive(new Set<string>())
const reviewed = reactive(new Set<string>())
const failures = reactive(new Map<string, string>())
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'
import type { Chapter, Novel } from '@/types/novel'
import type { ReviewFinding } from '@/types/reconstruction'
import { plainFindingTitle, stripEmphasis } from '@/services/reconstructionFindings'
import type { ModelConfig } from '@/stores/config'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import { adjacentChapterPairs, adjacentSourcesCurrent, isAdjacentFinding, replaceAdjacentFindings } from '@/services/adjacentFindings'
import { reviewAdjacentChapters } from '@/services/chapterContinuity'
import { buildAnalysisSourceVersionId } from '@/services/reconstructionCandidates'
import { safeAiErrorMessage } from '@/services/aiDiagnostics'

/** 传了 chapterId 就是写作台里的样子：只查这一章和上一章，查出来的问题由写作台的批注列表显示。 */
const props = defineProps<{ novel: Novel; model: ModelConfig | null; chapterId?: string; disabled?: boolean; saveContent?: () => Promise<unknown> }>()
const emit = defineEmits<{ show: [finding: ReviewFinding] }>()
const workspace = useReconstructionWorkspaceStore()
const pairs = computed(() => adjacentChapterPairs(props.novel))
const selected = ref('')
watch([pairs, () => props.chapterId], ([rows, chapterId]) => {
  if (chapterId) selected.value = chapterId
  else if (!rows.some(row => row.after.id === selected.value)) selected.value = rows[0]?.after.id || ''
}, { immediate: true })
const pair = computed(() => pairs.value.find(row => row.after.id === selected.value))
const pairVersion = computed(() => pair.value && version(pair.value.before, pair.value.after))
const findings = computed(() => workspace.getReviewFindings(props.novel.id).filter(finding => finding.chapterId === selected.value
  && isAdjacentFinding(finding) && finding.status !== 'stale' && adjacentSourcesCurrent(props.novel, finding)))
const openFindings = computed(() => findings.value.filter(finding => finding.status === 'open' || finding.status === 'deferred'))
const notes = ref<Record<string, string>>({})
const checked = computed(() => !!pairVersion.value && reviewed.has(pairVersion.value))
const decisionError = ref('')
const error = computed(() => decisionError.value || pairVersion.value && failures.get(pairVersion.value) || '')
const starting = ref(false)
const busy = computed(() => starting.value || !!pairVersion.value && running.has(pairVersion.value))
const deciding = ref(false)
let request: AbortController | undefined
// 写作台里切个标签就会卸载，让它在后台查完；审校页离开就停。
onBeforeUnmount(() => { if (!props.chapterId) request?.abort() })

function chapterLabel(chapter: Chapter) {
  return `第 ${chapter.chapterIndex + 1} 章 ${chapter.title}`
}

function version(before: Chapter, after: Chapter) {
  return JSON.stringify([before.id, after.id, buildAnalysisSourceVersionId(before.content), buildAnalysisSourceVersionId(after.content)])
}

async function run() {
  const chosen = selected.value
  if (busy.value) return
  decisionError.value = ''
  starting.value = true
  try { if (await props.saveContent?.() === false) throw new Error('正文尚未保存。') }
  catch (cause) { if (pairVersion.value) failures.set(pairVersion.value, safeAiErrorMessage(cause)); return }
  finally { starting.value = false }
  // 保存时换了章，就不替作者去查另一章。
  if (selected.value !== chosen) return
  const opened = pair.value
  const model = props.model
  if (!opened || !model) return
  const novelId = props.novel.id
  const before = { ...opened.before }, after = { ...opened.after }
  const source = version(before, after)
  const controller = new AbortController()
  request = controller
  failures.delete(source)
  running.add(source)
  try {
    const result = await reviewAdjacentChapters(before, after, model, controller.signal)
    controller.signal.throwIfAborted()
    await workspace.transactStory(novelId, aggregate => {
      controller.signal.throwIfAborted()
      const current = adjacentChapterPairs(aggregate.novel).find(item => item.after.id === after.id)
      if (!current || version(current.before, current.after) !== source) throw new Error('两章正文或顺序已变化，请重新检查')
      const { workspace: stored } = aggregate
      stored.reviewFindings = replaceAdjacentFindings(aggregate.novel, stored.reviewFindings, current.before, current.after, result)
    })
    reviewed.add(source)
  } catch (cause) {
    if (!controller.signal.aborted) failures.set(source, safeAiErrorMessage(cause, [model.apiKey]))
  } finally {
    request = undefined
    running.delete(source)
  }
}

async function intentional(finding: ReviewFinding) {
  if (deciding.value) return
  deciding.value = true
  decisionError.value = ''
  try {
    const note = notes.value[finding.id]?.trim()
    await workspace.transactStory(props.novel.id, aggregate => {
      const saved = aggregate.workspace.reviewFindings.find(item => item.id === finding.id)
      if (!saved || saved.status !== finding.status || !adjacentSourcesCurrent(aggregate.novel, saved)) throw new Error('原文或处理状态已变化，请重新核对')
      saved.status = 'intentional'
      saved.authorNote = note || undefined
    })
  } catch (cause) {
    decisionError.value = safeAiErrorMessage(cause)
  } finally {
    deciding.value = false
  }
}
</script>

<style scoped>
.chapter-link { margin-bottom: 12px; padding: 10px 14px; border: 1px solid var(--line); border-radius: var(--r-m); background: var(--paper); }
.chapter-link-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 13px; }
.chapter-link p { margin: 2px 0 0; color: var(--ink-3); font-size: 12px; line-height: 1.6; }
.chapter-link .chapter-link-error { color: var(--zhu); }
.chapter-continuity { padding: 12px 16px; margin-block: 18px; }
summary { cursor: pointer; font-weight: 650; }
.pair-tools { display: flex; flex-wrap: wrap; gap: 8px; align-items: end; margin-top: 12px; }
.pair-tools label { display: grid; gap: 4px; min-width: 0; }
select { max-width: min(440px, 100%); }
.continuity-finding { border-top: 1px solid var(--line); margin-top: 12px; padding-top: 10px; }
h3, p { margin-block: 6px; }
.source-pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.source-pair > div { background: var(--desk); padding: 10px; }
blockquote { margin: 8px 0; white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
