<template>
  <V3Modal :show="show" :title="stage ? '编辑阶段' : '新建阶段'" :description="`${volume.title || '未命名'} · 第 ${first}–${last} 章`" size="small"
    :closable="!saving" @update:show="value => emit('update:show', value)">
    <fieldset class="m-fieldset" :disabled="saving">
      <V3Field label="阶段名称"><V3Input v-model:value="title" placeholder="写成一句话，例如：雨夜初遇，暗恋落地" /></V3Field>
      <div class="m-form-grid stage-range">
        <V3Field label="从第几章"><V3Number v-model:value="from" :min="first" :max="last" /></V3Field>
        <V3Field label="到第几章"><V3Number v-model:value="to" :min="first" :max="last" /></V3Field>
      </div>
      <V3Field label="阶段结束时的变化"><V3Input v-model:value="endChange" type="textarea" :rows="2" placeholder="这一段写完，人物和局面有什么不同。可以留空，以后再补" /></V3Field>
    </fieldset>
    <p class="stage-note">阶段之间不能重叠，可以留出没划阶段的章。改范围、删阶段都不会删掉任何章的细纲。</p>
    <p class="stage-error" role="alert">{{ error }}</p>
    <template #footer>
      <button v-if="stage" type="button" class="m-btn ghost danger stage-delete" :disabled="saving" @click="confirmDelete">删除阶段</button>
      <button type="button" class="m-btn" :disabled="saving" @click="emit('update:show', false)">取消</button>
      <button type="button" class="m-btn pri" :disabled="saving || !title.trim()" :title="title.trim() ? undefined : '先写阶段名称'" :aria-busy="saving" @click="submit">
        {{ saving ? '保存中…' : '保存' }}</button>
    </template>
  </V3Modal>
</template>

<script setup lang="ts">
// 新建或编辑分卷里的一个阶段；保存时把这一卷的全部阶段整组交给 store，范围冲突由 store 报错，错误写在弹窗里。
import { ref, watch } from 'vue'
import type { Volume, VolumeStage } from '@/types/novel'
import V3Modal from '@/v3/components/V3Modal.vue'
import V3Field from '@/v3/components/form/V3Field.vue'
import V3Input from '@/v3/components/form/V3Input.vue'
import V3Number from '@/v3/components/form/V3Number.vue'
import { useDialog, useMessage } from '@/v3/feedback'
import { useNovelStore } from '@/stores/novel'
import { errorText } from '@/services/userFacingError'

/** first / last 是这一卷的首末章（从 1 起）；preset 是新建时预填的范围。 */
const props = defineProps<{ show: boolean; novelId: string; volume: Volume; first: number; last: number; stage?: VolumeStage; preset?: { from: number; to: number } }>()
const emit = defineEmits<{ 'update:show': [value: boolean]; saved: [stageId: string] }>()
const novels = useNovelStore()
const message = useMessage()
const dialog = useDialog()
const title = ref(''), from = ref<number | null>(null), to = ref<number | null>(null), endChange = ref('')
const saving = ref(false), error = ref('')

watch(() => props.show, open => {
  if (!open) return
  const stage = props.stage
  title.value = stage?.title || ''
  from.value = stage ? stage.targetChapterStart + 1 : props.preset?.from ?? props.first
  to.value = stage ? stage.targetChapterEnd + 1 : props.preset?.to ?? props.last
  endChange.value = stage?.endChange || ''
  error.value = ''
}, { immediate: true })
watch([title, from, to, endChange], () => { error.value = '' })

const others = (id: string) => (props.volume.stages || []).filter(item => item.id !== id)
async function save(stages: VolumeStage[]) {
  saving.value = true
  try {
    await novels.saveVolumeStages(props.novelId, props.volume.id, stages)
    emit('update:show', false)
    return true
  } catch (cause) {
    error.value = errorText(cause, '阶段没有保存，请重试。')
    return false
  } finally { saving.value = false }
}
async function submit() {
  const next: VolumeStage = { id: props.stage?.id || crypto.randomUUID(), title: title.value.trim(),
    targetChapterStart: from.value! - 1, targetChapterEnd: to.value! - 1, endChange: endChange.value.trim() }
  // 范围问题在这里先说清楚是和哪个阶段冲突；保存时 store 还会再校验一次
  const clash = others(next.id).find(item => item.targetChapterStart <= next.targetChapterEnd && next.targetChapterStart <= item.targetChapterEnd)
  if (next.targetChapterStart > next.targetChapterEnd) { error.value = '起始章不能晚于结束章。'; return }
  if (clash) { error.value = `和阶段「${clash.title}」（第 ${clash.targetChapterStart + 1}–${clash.targetChapterEnd + 1} 章）重叠，请调整起止章。`; return }
  if (!await save([...others(next.id), next])) return
  emit('saved', next.id)
  message.success(props.stage ? '阶段已保存' : `已划出阶段「${next.title}」`)
}
function confirmDelete() {
  const stage = props.stage!
  dialog.warning({ title: `删除阶段「${stage.title}」？`, content: '只去掉这个分组，各章的细纲和正文都不受影响。', positiveText: '删除阶段', negativeText: '取消',
    onPositiveClick: async () => { if (await save(others(stage.id))) message.success(`已删除阶段「${stage.title}」`) } })
}
</script>

<style scoped>
.stage-range { margin-bottom: 12px; }
.stage-note { margin: 0; color: var(--ink-3); font-size: 12px; line-height: 1.6; }
.stage-error { margin: 8px 0 0; color: var(--zhu); font-size: 13px; }
.stage-error:empty { display: none; }
.stage-delete { margin-right: auto; }
</style>
