<template>
  <V3Modal :show="show" title="完整导入结果" size="wide" @update:show="emit('update:show', $event)">
    <div class="fr-body">
      <section class="fr-summary" aria-label="结果概况">
        <div class="fr-stat"><b class="m-num">{{ job.publishedCandidateIds.length }}</b><span>条人物与伏笔候选</span>
          <RouterLink v-if="job.publishedCandidateIds.length" class="m-link" :to="`/review/${job.novelId}`" @click="emit('update:show', false)">去审校中心确认 <V3Icon name="chevR" size="s" /></RouterLink>
        </div>
        <div class="fr-stat"><b class="m-num">{{ pending.length }}</b><span>条设定与大纲待采纳</span></div>
        <div v-if="job.unverified" class="fr-stat muted"><b class="m-num">{{ job.unverified }}</b><span>条在原文里找不到对应句子，已丢弃</span></div>
        <div v-if="skipped" class="fr-stat muted"><b class="m-num">{{ skipped }}</b><span>步跳过或失败</span></div>
      </section>

      <div v-if="!visible.length" class="m-empty">
        <b>{{ job.drafts.length ? '设定与大纲都处理完了' : '没有需要采纳的设定或大纲' }}</b>
        <p>{{ job.drafts.length ? '采纳的内容已写入作品，可以在「结构」和作品设置里继续修改。' : '人物和伏笔候选请到审校中心逐条确认。' }}</p>
      </div>

      <section v-for="group in groups" :key="group.key" class="fr-group" :aria-label="group.label">
        <h3 class="m-h">{{ group.label }}</h3>
        <article v-for="draft in group.drafts" :key="draft.id" class="fr-draft" :class="draft.status">
          <header class="fr-head">
            <strong>{{ draftLabel(draft) }}</strong>
            <span v-if="draft.status === 'applied'" class="m-tag qing">已采纳</span>
            <span v-else-if="draft.status === 'discarded'" class="m-tag line">已丢弃</span>
            <span v-else-if="conflicts.has(draft.id)" class="m-tag jin">你改过这一项</span>
            <span v-else class="m-tag zhu">待采纳</span>
            <small v-if="draft.chapterIds.length" class="fr-src">依据 {{ chapterRange(draft.chapterIds) }}</small>
          </header>
          <template v-if="draft.status === 'pending'">
            <div class="fr-compare" :class="{ single: !currentValue(draft) }">
              <div v-if="currentValue(draft)" class="fr-col">
                <span class="fr-col-label">现在的内容</span>
                <div class="fr-text current">{{ currentValue(draft) }}</div>
              </div>
              <label class="fr-col">
                <span class="fr-col-label">建议{{ currentValue(draft) ? '改为' : '' }}（可以先改再采纳）</span>
                <textarea v-model="edits[draft.id]" class="m-textarea fr-text" :rows="rows(draft)" :aria-label="draftLabel(draft) + '建议内容'" />
              </label>
            </div>
            <details v-if="draft.evidence.length" class="fr-evidence">
              <summary>原文依据（{{ draft.evidence.length }}）</summary>
              <blockquote v-for="item in draft.evidence" :key="item.id"><span class="m-num">第 {{ item.chapterNumber }} 章</span>{{ item.quote }}</blockquote>
            </details>
            <p v-if="conflicts.has(draft.id)" class="fr-conflict" role="status">导入期间你改过这一项，上面已换成现在的内容。确认后点「覆盖采纳」。</p>
            <div class="fr-actions">
              <button type="button" class="m-btn sm ghost danger" :disabled="busy === draft.id" @click="discard(draft)">丢弃</button>
              <button type="button" class="m-btn sm pri" :disabled="busy === draft.id || !edits[draft.id]?.trim()" :aria-busy="busy === draft.id" @click="apply(draft)">
                {{ busy === draft.id ? '正在写入…' : conflicts.has(draft.id) ? '覆盖采纳' : '采纳' }}
              </button>
            </div>
          </template>
        </article>
      </section>
    </div>
    <template #footer>
      <label v-if="job.drafts.some(draft => draft.status !== 'pending')" class="m-check fr-toggle"><input v-model="showDone" type="checkbox">显示已处理</label>
      <button type="button" class="m-btn" @click="emit('update:show', false)">关闭</button>
    </template>
  </V3Modal>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import V3Modal from '@/v3/components/V3Modal.vue'
import V3Icon from '@/v3/components/V3Icon.vue'
import { useManuscriptImportStore } from '@/stores/manuscriptImport'
import { useNovelStore } from '@/stores/novel'
import { SETTING_LABELS, type FullImportJob, type ImportDraft } from '@/services/manuscriptFullImport'
import { useDialog, useMessage } from '@/v3/feedback'
import { errorText } from '@/services/userFacingError'

const props = defineProps<{ show: boolean; job: FullImportJob }>()
const emit = defineEmits<{ 'update:show': [value: boolean] }>()
const store = useManuscriptImportStore()
const novels = useNovelStore()
const dialog = useDialog()
const message = useMessage()

const edits = reactive<Record<string, string>>({})
const conflicts = ref(new Set<string>())
const busy = ref('')
const showDone = ref(false)

const novel = computed(() => novels.getNovel(props.job.novelId)!)
const pending = computed(() => props.job.drafts.filter(draft => draft.status === 'pending'))
const visible = computed(() => showDone.value ? props.job.drafts : pending.value)
const skipped = computed(() => props.job.units.filter(unit => unit.status === 'skipped' || unit.status === 'failed').length)
const groups = computed(() => [
  { key: 'setting', label: '世界设定', drafts: visible.value.filter(draft => draft.target.kind === 'setting') },
  { key: 'outline', label: '全书总纲', drafts: visible.value.filter(draft => draft.target.kind === 'outline') },
  { key: 'volume', label: '分卷', drafts: visible.value.filter(draft => draft.target.kind === 'volume') },
].filter(group => group.drafts.length))

watch(() => props.job.drafts, drafts => {
  for (const draft of drafts) edits[draft.id] ??= draft.proposedValue
}, { immediate: true, deep: true })

const VOLUME_FIELDS = { summary: '概要', keyTurningPoints: '关键转折', characterChanges: '人物变化' } as const

function draftLabel(draft: ImportDraft): string {
  const target = draft.target
  if (target.kind === 'setting') return SETTING_LABELS[target.path]
  if (target.kind === 'outline') return '全书前文总纲'
  const volume = novel.value.volumes.find(item => item.id === target.volumeId)
  return `${volume?.title || '分卷'} · ${VOLUME_FIELDS[target.field]}`
}

function currentValue(draft: ImportDraft): string {
  const target = draft.target, n = novel.value
  if (target.kind === 'outline') return n.outline
  if (target.kind === 'volume') return n.volumes.find(item => item.id === target.volumeId)?.[target.field] ?? ''
  if (target.path === 'otherSettings') return n.settings.otherSettings
  const [group, key] = target.path.split('.') as ['worldBuilding' | 'powerSystem' | 'coreConflict', string]
  return (n.settings[group] as unknown as Record<string, string>)[key]
}

function chapterRange(ids: string[]): string {
  const numbers = ids.map(id => novel.value.chapters.find(chapter => chapter.id === id)?.chapterIndex).filter((index): index is number => index !== undefined).map(index => index + 1).sort((a, b) => a - b)
  if (!numbers.length) return ''
  if (numbers.length === 1) return `第 ${numbers[0]} 章`
  return numbers.length > 3 ? `第 ${numbers[0]}–${numbers[numbers.length - 1]} 章等 ${numbers.length} 章` : `第 ${numbers.join('、')} 章`
}

function rows(draft: ImportDraft) { return draft.target.kind === 'outline' ? 10 : draft.target.kind === 'volume' ? 5 : 3 }

async function apply(draft: ImportDraft) {
  busy.value = draft.id
  try {
    const overwrite = conflicts.value.has(draft.id)
    const result = await store.applyFullDraft(props.job.id, draft.id, edits[draft.id], overwrite)
    if (result === 'conflict') {
      conflicts.value = new Set(conflicts.value).add(draft.id)
      return
    }
    conflicts.value.delete(draft.id)
    message.success(`已采纳「${draftLabel(draft)}」`)
  } catch (cause) { message.error(errorText(cause, '写入失败，请重试')) }
  finally { busy.value = '' }
}

function discard(draft: ImportDraft) {
  dialog.warning({
    title: `丢弃「${draftLabel(draft)}」的建议？`, content: '丢弃后这条建议不再显示，作品内容不变。', positiveText: '丢弃', negativeText: '保留',
    onPositiveClick: () => { void store.discardFullDraft(props.job.id, draft.id) },
  })
}
</script>

<style scoped>
.fr-body { display: grid; gap: 18px; font-size: 13px; color: var(--ink-2); }
.fr-summary { display: flex; flex-wrap: wrap; gap: 10px; }
.fr-stat { display: flex; align-items: baseline; gap: 6px; padding: 8px 12px; border: 1px solid var(--line); border-radius: var(--r-s); background: var(--paper); }
.fr-stat b { color: var(--ink); font-size: 18px; }
.fr-stat.muted b { color: var(--ink-3); font-size: 14px; }
.fr-stat .m-link { display: inline-flex; align-items: center; margin-left: 4px; }
.fr-group { display: grid; gap: 10px; }
.fr-group h3 { margin: 0; }
.fr-draft { display: grid; gap: 10px; padding: 12px 14px; border: 1px solid var(--line); border-radius: var(--r-m); background: var(--paper); }
.fr-draft.applied, .fr-draft.discarded { background: var(--panel); }
.fr-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; }
.fr-head strong { color: var(--ink); font: 600 14px var(--f-serif); }
.fr-src { margin-left: auto; color: var(--ink-3); font-size: 12px; }
.fr-compare { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.fr-compare.single { grid-template-columns: minmax(0, 1fr); }
.fr-col { display: grid; gap: 4px; align-content: start; }
.fr-col-label { color: var(--ink-3); font-size: 12px; }
.fr-text { font: 13px/1.75 var(--f-serif); color: var(--ink-2); white-space: pre-wrap; overflow-wrap: anywhere; }
.fr-text.current { max-height: 220px; overflow: auto; padding: 8px 10px; border: 1px dashed var(--line-2); border-radius: var(--r-s); background: var(--panel); }
textarea.fr-text { width: 100%; box-sizing: border-box; resize: vertical; }
.fr-evidence summary { cursor: pointer; color: var(--dai); font-size: 12px; width: max-content; }
.fr-evidence blockquote { margin: 6px 0 0; padding: 4px 10px; border-left: 2px solid var(--line-2); font: 13px/1.7 var(--f-serif); color: var(--ink-2); }
.fr-evidence blockquote span { margin-right: 8px; color: var(--ink-3); font-size: 12px; }
.fr-conflict { margin: 0; color: var(--jin); font-size: 12px; }
.fr-actions { display: flex; justify-content: flex-end; gap: 8px; }
.fr-toggle { margin-right: auto; }
@media (max-width: 760px) { .fr-compare { grid-template-columns: minmax(0, 1fr); } }
</style>
