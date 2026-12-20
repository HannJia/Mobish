<template>
  <section v-if="reminder" class="creation-upstream-reminder m-panel" role="status" aria-live="polite">
    <div class="reminder-copy">
      <strong>{{ reminder.labels.join('、') }}有新的改动</strong>
      <p>下游已有内容已保留，你可以按需微调或重新生成。</p>
    </div>
    <div class="reminder-actions">
      <button type="button" class="m-btn sm ghost" @click="emit('navigate', reminder.firstChanged)">查看上游改动</button>
      <button type="button" class="m-btn sm" :disabled="busy" @click="acknowledge">{{ busy ? '正在保存…' : '已核对，不再提醒' }}</button>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useNovelStore } from '@/stores/novel'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import { useMessage } from '@/v3/feedback'
import { creationUpstreamReminder, type CreationUpstreamKey } from '@/services/creationUpstreamChecks'
import type { CreationUpstreamStage } from '@/types/reconstruction'

const props = defineProps<{ novelId: string; stage: CreationUpstreamStage }>()
const emit = defineEmits<{ navigate: [key: CreationUpstreamKey] }>()
const novels = useNovelStore()
const workspace = useReconstructionWorkspaceStore()
const message = useMessage()
const busy = ref(false)
const novel = computed(() => novels.getNovel(props.novelId))
const draft = computed(() => workspace.getCreationDraft(props.novelId))
const reminder = computed(() => creationUpstreamReminder(draft.value, novel.value, props.stage))

async function acknowledge() {
  if (busy.value || !reminder.value) return
  busy.value = true
  try {
    const baseline = workspace.captureCreationEditBaseline(props.novelId)
    await workspace.commitCreationEdit(props.novelId, { action: 'acknowledge-upstream', stage: props.stage }, baseline)
  } catch (error) {
    message.error(error instanceof Error && error.message ? error.message : '保存核对状态失败')
  } finally {
    busy.value = false
  }
}
</script>

<style scoped>
.creation-upstream-reminder { display: flex; align-items: center; justify-content: space-between; gap: 14px; padding: 12px 16px; border-left: 3px solid var(--jin); background: var(--jin-soft); }
.reminder-copy { min-width: 0; }
.reminder-copy strong { color: var(--jin); font: 600 14px/1.5 var(--f-serif); }
.reminder-copy p { margin: 3px 0 0; color: var(--ink-2); font-size: 13px; line-height: 1.6; }
.reminder-actions { display: flex; align-items: center; gap: 8px; flex: none; flex-wrap: wrap; }
@media (max-width: 680px) { .creation-upstream-reminder { align-items: flex-start; flex-direction: column; } }
</style>
