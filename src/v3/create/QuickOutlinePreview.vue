<template>
  <V3Modal :show="true" size="wide" title="按原纲快速创书" :closable="!saving"
    :description="`保留大纲原文 · 1 份故事骨架 · ${preview.volumes.length} 卷 · ${preview.chapters.length} 条章节计划`"
    @update:show="close">
    <div class="quick">
      <nav class="m-seg" aria-label="创书预览">
        <button v-for="(item, i) in tabs" :key="item" type="button" :aria-pressed="tab === i" :class="{ on: tab === i }" @click="tab = i">{{ item }}</button>
      </nav>
      <div v-if="tab === 0" class="assist m-panel">
        <div>
          <strong>只填写空白项</strong>
          <p v-if="model">点击 AI 按钮会把大纲和已填内容发送给大纲模型「{{ model.modelName }}」<span v-if="model.name && model.name !== model.modelName">（备注为「{{ model.name }}」）</span>。整理只提取原文信息，补全可提出新建议。</p>
          <p v-else>当前使用本地识别。配置大纲模型后，可用 AI 提取信息或补全空白项。</p>
        </div>
        <template v-if="model">
          <button type="button" class="m-btn" :disabled="busy || saving || !missing" @click="fill(false)">AI 按原纲整理</button>
          <button type="button" class="m-btn" :disabled="busy || saving || !missing" @click="fill(true)">AI 补全缺项</button>
        </template>
      </div>
      <p v-if="feedback" role="status" class="m-muted">{{ feedback }}</p>
      <p v-if="error" role="alert" class="error">{{ error }}</p>
      <template v-if="tab === 0">
        <div class="m-form-grid">
          <V3Field v-for="key in mainFields" :key="key" :label="outlineFields[key] + (fieldHints[key]?.suffix ?? ' *')"
            :span="key === 'premise' || key === 'coreTheme'">
            <V3Input v-model:value="preview.fields[key]" :aria-label="outlineFields[key]" :disabled="busy || saving"
              :type="key === 'title' || key === 'genre' ? 'text' : 'textarea'" :rows="2"
              :placeholder="fieldHints[key]?.placeholder ?? '请填写'"/>
          </V3Field>
        </div>
        <details :open="showMore" @toggle="showMore = ($event.target as HTMLDetailsElement).open">
          <summary>其他契约信息 · {{ optionalFields.filter(key => preview.fields[key]).length }} 项已填写</summary>
          <div class="m-form-grid">
            <V3Field v-for="key in optionalFields" :key="key" :label="outlineFields[key]">
              <V3Input v-model:value="preview.fields[key]" :aria-label="outlineFields[key]" :disabled="busy || saving" type="textarea" :rows="2" placeholder="可留空" />
            </V3Field>
          </div>
        </details>
      </template>
      <template v-else-if="tab === 1">
        <p class="m-muted">骨架沿用故事主线、主线冲突和结局。按{{ preview.defaultVolume && !preview.defaultChapter ? '章' : '卷' }}提取前 {{ skeleton.beats.length }} 个节点。章节按全书连续编号，开写时只建第一章正文，其余计划可在写作目录查看。</p>
        <details>
          <summary>查看骨架节点</summary>
          <p v-for="beat in skeleton.beats" :key="beat.id"><strong>{{ beat.title }}</strong>　{{ beat.description }}</p>
        </details>
        <p v-if="preview.defaultVolume || preview.defaultChapter" class="notice">
          {{ preview.defaultVolume ? '未识别分卷，先放入「正文」卷。' : '' }}
          {{ preview.defaultChapter ? '未识别第一章，先用故事主线作为开篇目标。' : '' }}
        </p>
        <div class="m-form-grid">
          <V3Field v-for="(volume, index) in preview.volumes" :key="volume.id" :label="`第 ${index + 1} 卷`">
            <V3Input v-model:value="volume.title" :disabled="saving" />
          </V3Field>
        </div>
        <div v-for="chapter in visibleChapters" :key="chapter.index" class="chapter">
          <V3Field :label="`第 ${chapter.index + 1} 章 · 第 ${chapter.volume + 1} 卷`">
            <V3Input v-model:value="chapter.title" :disabled="saving" />
          </V3Field>
          <V3Field label="章节目标">
            <V3Input v-model:value="chapter.objective" type="textarea" :rows="2" :placeholder="preview.fields.premise" :disabled="saving" />
          </V3Field>
        </div>
        <div v-if="preview.chapters.length > pageSize" class="pages">
          <button type="button" class="m-btn sm" :disabled="!page" @click="page--">上一页</button>
          {{ page + 1 }} / {{ Math.ceil(preview.chapters.length / pageSize) }}
          <button type="button" class="m-btn sm" :disabled="(page + 1) * pageSize >= preview.chapters.length" @click="page++">下一页</button>
        </div>
      </template>
      <pre v-else>{{ preview.source }}</pre>
    </div>
    <template #footer>
      <strong v-if="operation" class="footer-note running" role="status">正在{{ operation }}…</strong>
      <span v-else class="footer-note m-tiny" :class="{ error: issue }" role="status">{{ stopped + issue || '一并确认契约、骨架、原纲和章节计划，打开空白第一章。' }}</span>
      <button v-if="operation" type="button" class="m-btn danger" @click="stop">停止{{ operation }}</button>
      <button v-else type="button" class="m-btn" :disabled="saving" @click="close">返回</button>
      <button type="button" class="m-btn zhu" :disabled="saving || busy || !!issue" :title="issue" :aria-busy="saving"
        @click="emit('confirm')">{{ saving ? '正在保存…' : '确认并开始写作' }}</button>
    </template>
  </V3Modal>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { useConfigStore } from '@/stores/config'
import { safeAiErrorMessage } from '@/services/aiDiagnostics'
import { fieldKeys, fillOutlineGaps, outlineFields, type OutlineKey, type QuickOutline } from '@/services/quickOutline'
import { quickOutlineIssue, quickSkeleton } from '@/services/quickStoryCreation'
import V3Modal from '@/v3/components/V3Modal.vue'
import V3Field from '@/v3/components/form/V3Field.vue'
import V3Input from '@/v3/components/form/V3Input.vue'

const props = defineProps<{ preview: QuickOutline; saving: boolean }>()
const emit = defineEmits<{ close: []; confirm: [] }>()
const tabs = ['作品契约', '骨架与章节', '原文']
const mainFields: OutlineKey[] = ['title', 'genre', 'coreTheme', 'premise', 'centralConflict', 'endingDirection']
const fieldHints: Partial<Record<OutlineKey, { suffix: string; placeholder: string }>> = {
  coreTheme: { suffix: '（选填）', placeholder: '可留空' },
  endingDirection: { suffix: '（可暂不确定）', placeholder: '暂不确定' },
}
const optionalFields = fieldKeys.filter(key => !mainFields.includes(key))
const config = useConfigStore()
const model = computed(() => config.getModelForTask('outline'))
const operation = ref<'整理' | '补全'>()
const busy = computed(() => !!operation.value)
const error = ref(''), feedback = ref(''), stopped = ref(''), showMore = ref(false)
const tab = ref(0), page = ref(0), pageSize = 8
const visibleChapters = computed(() => props.preview.chapters.slice(page.value * pageSize, (page.value + 1) * pageSize))
const skeleton = computed(() => quickSkeleton(props.preview, '', 'preview'))
const missing = computed(() => fieldKeys.some(key => !props.preview.fields[key].trim()))
const issue = computed(() => quickOutlineIssue(props.preview))
let request: AbortController | undefined
function stop() {
  if (operation.value) stopped.value = '已停止' + operation.value + '，已保留当前内容。'
  request?.abort()
  request = undefined
  operation.value = undefined
}
function close() {
  if (props.saving) return
  stop()
  emit('close')
}
onBeforeUnmount(stop)
async function fill(suggest: boolean) {
  const selected = model.value
  if (!selected || busy.value || props.saving) return
  const current = request = new AbortController()
  operation.value = suggest ? '补全' : '整理'
  error.value = feedback.value = stopped.value = ''
  try {
    const result = await fillOutlineGaps(props.preview, selected, current.signal, suggest)
    if (current !== request) return
    const added = fieldKeys.filter(key => result[key] && !props.preview.fields[key].trim())
    for (const key of added) props.preview.fields[key] = result[key]!
    feedback.value = added.length ? (suggest ? 'AI 建议' : '已提取') + ' · ' + added.map(key => outlineFields[key]).join('、') : '没有可补充的信息，已保留当前内容。'
    if (added.some(key => optionalFields.includes(key))) showMore.value = true
  } catch (cause) {
    if (current === request) error.value = safeAiErrorMessage(cause, [selected.apiKey])
  } finally {
    if (request === current) { request = undefined; operation.value = undefined }
  }
}
</script>

<style scoped>
.quick { display: grid; gap: var(--space-md); min-width: 0; overflow-wrap: anywhere; }
.quick nav { justify-self: start; }
.quick p { margin: 0; line-height: 1.65; }
.assist, .pages { display: flex; gap: var(--space-sm); align-items: center; flex-wrap: wrap; }
.assist { padding: var(--space-md); }
.assist div { flex: 1 1 240px; }
.assist p, .footer-note { color: var(--ink-3); }
.footer-note { flex: 1 1 200px; }
.running { color: var(--dai); }
.quick summary { color: var(--dai); cursor: pointer; padding-block: var(--space-sm); }
.quick pre { white-space: pre-wrap; font: 14px/1.8 var(--f-serif); margin: 0; }
.chapter { display: grid; grid-template-columns: 1fr 2fr; gap: var(--space-md); }
.error { color: var(--zhu); }
.notice { color: var(--jin); }
.pages { justify-content: center; }
@media (max-width: 760px) { .chapter { grid-template-columns: 1fr; } }
</style>
