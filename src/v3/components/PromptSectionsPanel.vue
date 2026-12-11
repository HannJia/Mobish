<template>
  <section class="settings-section paper-panel prompt-panel" aria-labelledby="prompt-panel-title">
    <div>
      <h2 id="prompt-panel-title" class="section-title">主要提示词</h2>
      <p class="section-desc">按你的习惯改写正文、审校和大纲的要求，随时可以恢复默认。上面的写作技能会追加在这些要求之后。</p>
    </div>
    <div class="prompt-tabs" role="tablist" aria-label="选择提示词">
      <button v-for="section in PROMPT_SECTIONS" :key="section.id" type="button" role="tab" class="m-btn sm"
        :class="{ ghost: selected !== section.id }" :aria-selected="selected === section.id" @click="select(section.id)">
        {{ section.label }}<span v-if="configStore.promptOverrides[section.id]" class="m-tag jin">已修改</span>
      </button>
    </div>
    <div class="prompt-body">
      <p class="prompt-meta">用于：{{ current.usedBy }}</p>
      <V3Input v-model:value="draft" type="textarea" :rows="14" :maxlength="PROMPT_SECTION_MAX_LENGTH" show-count :aria-label="current.label" />
      <p class="prompt-fixed"><V3Icon name="shield" size="s" />不能改的部分：{{ current.fixed }}</p>
      <div class="prompt-actions">
        <button type="button" class="m-btn" :disabled="saving || isDefault" @click="confirmRestore">恢复默认</button>
        <button type="button" class="m-btn pri" :disabled="saving || !dirty || !draft.trim()" @click="save">保存</button>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useConfigStore } from '@/stores/config'
import { PROMPT_SECTIONS, PROMPT_SECTION_MAX_LENGTH, defaultPromptSectionText, type PromptSectionId } from '@/services/promptSections'
import { errorText } from '@/services/userFacingError'
import { useDialog, useMessage } from '@/v3/feedback'
import V3Icon from '@/v3/components/V3Icon.vue'
import V3Input from '@/v3/components/form/V3Input.vue'

const configStore = useConfigStore()
const message = useMessage()
const dialog = useDialog()
const selected = ref<PromptSectionId>('writing')
const saving = ref(false)
const current = computed(() => PROMPT_SECTIONS.find(section => section.id === selected.value)!)
const saved = computed(() => configStore.promptOverrides[selected.value] || defaultPromptSectionText(selected.value))
const draft = ref(saved.value)
const dirty = computed(() => draft.value.trim() !== saved.value)
const isDefault = computed(() => !configStore.promptOverrides[selected.value] && draft.value.trim() === defaultPromptSectionText(selected.value))
watch(saved, value => { draft.value = value })

function select(id: PromptSectionId) {
  if (id === selected.value) return
  if (dirty.value) {
    dialog.warning({
      title: '放弃没保存的修改？', content: `「${current.value.label}」改了还没保存，切过去会丢掉这些修改。`,
      positiveText: '放弃修改', negativeText: '继续编辑',
      onPositiveClick: () => { selected.value = id; draft.value = saved.value },
    })
    return
  }
  selected.value = id
  draft.value = saved.value
}

async function save() {
  if (saving.value) return
  saving.value = true
  try {
    await configStore.setPromptOverride(selected.value, draft.value)
    draft.value = saved.value
    message.success(configStore.promptOverrides[selected.value] ? `已保存「${current.value.label}」，下次生成起使用。` : '内容和默认一样，已按默认处理。')
  } catch (error) {
    message.error(errorText(error, '没有保存上，请重试。'))
  } finally {
    saving.value = false
  }
}

function confirmRestore() {
  dialog.warning({
    title: '恢复默认', content: `「${current.value.label}」会换回软件自带的内容，你改过的文字不会保留。`,
    positiveText: '恢复默认', negativeText: '取消',
    onPositiveClick: async () => {
      saving.value = true
      try {
        await configStore.setPromptOverride(selected.value, '')
        draft.value = saved.value
        message.success(`「${current.value.label}」已恢复默认。`)
      } catch (error) {
        message.error(errorText(error, '没有恢复上，请重试。'))
      } finally {
        saving.value = false
      }
    },
  })
}
</script>

<style scoped>
.prompt-panel { display: grid; gap: 16px; margin-top: 24px; }
.prompt-tabs { display: flex; flex-wrap: wrap; gap: 6px; }
.prompt-tabs .m-tag { margin-left: 6px; }
.prompt-body { display: grid; gap: 10px; }
.prompt-meta { margin: 0; font-size: 13px; color: var(--ink-2); }
.prompt-fixed { display: flex; align-items: flex-start; gap: 6px; margin: 0; font-size: 12px; line-height: 1.7; color: var(--ink-3); }
.prompt-fixed :deep(svg) { flex: none; margin-top: 3px; }
.prompt-actions { display: flex; justify-content: flex-end; gap: 8px; }
</style>
