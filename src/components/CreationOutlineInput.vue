<template>
  <section class="outline-import" aria-label="已有大纲文件或粘贴">
    <h3>已有大纲</h3>
    <p>选择本地 TXT、Markdown（.md / .markdown）或 DOCX，文件最多 10 MB，文字最多 50 万字符。DOCX 只读取其中的文字。文件在本机读取，不会上传。</p>
    <div class="file-choice">
      <input ref="fileInput" type="file" hidden accept=".txt,.md,.markdown,.docx" :disabled="disabled" @change="chooseFile" />
      <button type="button" class="m-btn" :disabled="disabled" @click="fileInput?.click()">{{ modelValue?.source === 'file' ? '重新选择文件' : '选择大纲文件' }}</button>
      <p role="status">
        <template v-if="reading">正在读取文件…</template>
        <template v-else-if="modelValue?.source === 'file'">已导入 {{ modelValue.fileName }} · {{ modelValue.format?.toUpperCase() }} · {{ modelValue.fileBytes }} 字节</template>
        <template v-else>{{ modelValue?.text ? '来源：作者粘贴或手写' : '也可以直接粘贴大纲' }}</template>
      </p>
    </div>
    <label>大纲文字预览与编辑<textarea :value="modelValue?.text || ''" rows="14" :disabled="disabled" aria-label="导入大纲文字"
      placeholder="在这里粘贴大纲，也可先选择文件，再修改读出的文字。" @input="editText(($event.target as HTMLTextAreaElement).value)"></textarea></label>
    <p>{{ modelValue?.text.length || 0 }} / 500000 字符。快速创书可先在本机预览契约、骨架和章节。</p>
    <details v-if="modelValue?.source === 'file'"><summary>文件原始提取文字（保留来源）</summary><pre>{{ modelValue.originalText.slice(0, 12000) }}</pre><p v-if="modelValue.originalText.length > 12000">此处只预览前 12000 字符，完整原文随候选保存。</p></details>
    <div class="actions">
      <button type="button" class="m-btn zhu" :disabled="disabled || reading || !modelValue?.text.trim()" @click="save(true)">按原纲快速创书</button>
      <button type="button" class="m-btn" :disabled="disabled || reading || !modelValue?.text.trim()" @click="save(false)">保存这份大纲候选</button>
      <button type="button" class="m-btn" v-if="modelValue?.source === 'file'" :disabled="disabled" @click="usePastedSource">将当前文字另存为粘贴来源</button></div>
    <p v-if="saved" role="status">大纲候选已准备好，可快速创书或在下方逐步创建。</p>
    <p v-else role="status">想分别完善契约、骨架和分卷，可先保存候选，再逐步创建。</p>
    <p v-if="error" role="alert">{{ error }}</p><p v-if="notice" role="status">{{ notice }}</p>
  </section>
</template>
<script setup lang="ts">
import { errorText } from '@/services/userFacingError'
import { onBeforeUnmount, ref, watch } from 'vue'
import type { CreationOutlineInput } from '@/types/creationEntry'
import { assertCreationOutlineInput } from '@/services/creationEntryInput'
import { readCreationOutlineFile } from '@/services/creationOutlineFile'
const props = defineProps<{ modelValue?: CreationOutlineInput; disabled?: boolean; saved: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [value: CreationOutlineInput]; save: [value: CreationOutlineInput, quick: boolean]; reading: [value: boolean] }>()
const fileInput = ref<HTMLInputElement>()
const reading = ref(false), error = ref(''), notice = ref('')
let request = 0, inputRevision = 0, disposed = false
watch(() => props.modelValue, () => { inputRevision++ }, { deep: true, flush: 'sync' })
watch(() => props.disabled, value => { if (value && reading.value) cancelRead() }, { flush: 'sync' })
function cancelRead() {
  request++
  reading.value = false
  emit('reading', false)
}
function editText(text: string) {
  inputRevision++; error.value = ''; notice.value = ''
  const prior = props.modelValue
  emit('update:modelValue', prior ? { ...prior, text, savedAt: undefined } : { source: 'paste', originalText: '', text, capturedAt: new Date().toISOString() })
}
async function chooseFile(event: Event) {
  const control = event.target as HTMLInputElement, file = control.files?.[0]
  control.value = ''
  if (!file || props.disabled) return
  const ticket = ++request, revision = inputRevision
  reading.value = true; emit('reading', true); error.value = ''; notice.value = ''
  try {
    const value = await readCreationOutlineFile(file)
    if (disposed || ticket !== request || props.disabled) return
    if (revision !== inputRevision) { notice.value = '文件已读取，但你已修改输入，本次结果未替换。需要时请重新选择该文件。'; return }
    emit('update:modelValue', value)
  } catch (cause) { if (!disposed && ticket === request) error.value = '读取失败，当前输入已保留：' + (errorText(cause, '无法读取文件')) }
  finally { if (!disposed && ticket === request) { reading.value = false; emit('reading', false) } }
}
function usePastedSource() {
  cancelRead()
  inputRevision++; error.value = notice.value = ''
  emit('update:modelValue', { source: 'paste', text: props.modelValue?.text || '', originalText: '', capturedAt: new Date().toISOString() })
}
function save(quick: boolean) {
  if (!props.modelValue || props.disabled || reading.value) return
  try {
    const value: CreationOutlineInput = { ...props.modelValue,
      originalText: props.modelValue.source === 'paste' && !props.modelValue.originalText ? props.modelValue.text : props.modelValue.originalText, savedAt: new Date().toISOString() }
    assertCreationOutlineInput(value, 'outline', true)
    emit('update:modelValue', value); emit('save', value, quick); error.value = ''
  } catch (cause) { error.value = errorText(cause, '大纲候选无法保存') }
}
onBeforeUnmount(() => { disposed = true; cancelRead() })
</script>
<style scoped>
.file-choice { display: flex; align-items: center; flex-wrap: wrap; gap: var(--space-sm); }
.file-choice p { color: var(--ink-2); overflow-wrap: anywhere; }
.outline-import { display:grid; gap:12px; } h3,p { margin:0; } p { line-height:1.7; } label { display:grid; gap:8px; }
textarea { width:100%; box-sizing:border-box; resize:vertical; font:inherit; padding:12px; color:var(--ink); background:var(--desk); border:1px solid var(--line-2); border-radius:6px; }
pre { white-space:pre-wrap; overflow-wrap:anywhere; max-height:260px; overflow:auto; } .actions { display:flex; flex-wrap:wrap; gap:10px; }
</style>
