<template>
  <section class="secret-panel m-panel" aria-labelledby="secret-settings-title">
    <header class="secret-head">
      <div>
        <h3 id="secret-settings-title">保密设定</h3>
        <p>只给你看的设定，比如反派的真实身份、世界的真相。默认不告诉 AI；设了「从第几章起」，写作、审校和对话到那一章才会用上。</p>
      </div>
      <button type="button" class="m-btn sm" :disabled="saving" @click="openEditor()">
        <V3Icon name="plus" size="s" />添加
      </button>
    </header>

    <ul v-if="items.length" class="secret-list">
      <li v-for="item in items" :key="item.id" class="secret-item">
        <p class="secret-content">{{ item.content }}</p>
        <div class="secret-meta">
          <span class="m-tag jin">{{ storySecretVisibilityLabel(item.visibility) }}</span>
          <button type="button" class="m-ibtn" title="编辑保密设定" aria-label="编辑保密设定" :disabled="saving" @click="openEditor(item)"><V3Icon name="edit" size="s" /></button>
          <button type="button" class="m-ibtn" title="删除保密设定" aria-label="删除保密设定" :disabled="saving" @click="confirmRemove(item)"><V3Icon name="trash" size="s" /></button>
        </div>
      </li>
    </ul>
    <div v-else class="m-empty secret-empty">
      <b>还没有保密设定</b>
      <p>点「添加」写下只想自己知道的答案。</p>
    </div>

    <V3Modal v-model:show="showEditor" :title="editingId ? '编辑保密设定' : '添加保密设定'" :closable="!saving" size="small">
      <p v-if="saveError" role="alert" class="secret-error">{{ saveError }}</p>
      <fieldset class="m-fieldset" :disabled="saving">
        <V3Field label="内容（只给你看）">
          <V3Input v-model:value="form.content" type="textarea" :rows="5" placeholder="例如：师父就是当年灭门案的主谋。" />
        </V3Field>
        <div class="m-form-grid">
          <V3Field label="什么时候告诉 AI"><V3Select v-model:value="form.mode" :options="modeOptions" /></V3Field>
          <V3Field v-if="form.mode === 'from-chapter'" label="从第几章起"><V3Number v-model:value="form.chapter" :min="1" /></V3Field>
        </div>
        <p class="secret-note">{{ form.mode === 'from-chapter'
          ? `保存后，第 ${form.chapter || 1} 章及以后审校过的章节要重新审校，前面的章节不受影响。`
          : '选「不告诉 AI」时，写作、审校和对话都用不到这一条，只有你自己看得到。' }}</p>
      </fieldset>
      <template #footer>
        <button type="button" class="m-btn" :disabled="saving" @click="showEditor = false">取消</button>
        <button type="button" class="m-btn pri" :aria-busy="saving" :disabled="saving || !form.content.trim()" @click="submit">{{ saving ? '保存中…' : '保存' }}</button>
      </template>
    </V3Modal>
  </section>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import type { Novel, StorySecretSetting } from '@/types/novel'
import type { KnowledgeVisibility } from '@/types/knowledge'
import { useNovelStore } from '@/stores/novel'
import { storySecretVisibilityLabel } from '@/services/storySecrets'
import { errorText } from '@/services/userFacingError'
import { useDialog, useMessage } from '@/v3/feedback'
import V3Icon from '@/v3/components/V3Icon.vue'
import V3Modal from '@/v3/components/V3Modal.vue'
import V3Field from '@/v3/components/form/V3Field.vue'
import V3Input from '@/v3/components/form/V3Input.vue'
import V3Number from '@/v3/components/form/V3Number.vue'
import V3Select from '@/v3/components/form/V3Select.vue'

const props = defineProps<{ novel: Novel }>()
const novelStore = useNovelStore()
const dialog = useDialog()
const message = useMessage()

const items = computed(() => props.novel.secretSettings || [])
const modeOptions = [{ label: '不告诉 AI', value: 'never' }, { label: '从第几章起告诉 AI', value: 'from-chapter' }]
const showEditor = ref(false)
const editingId = ref('')
const saving = ref(false)
const saveError = ref('')
// 打开编辑时的整组内容：保存时若已被别处改过，就不覆盖。
const baseline = ref('')
const form = reactive({ content: '', mode: 'never' as KnowledgeVisibility['mode'], chapter: 1 })

function nextChapterNumber() {
  return Math.max(1, ...props.novel.chapters.map(chapter => chapter.chapterIndex + 2))
}

function openEditor(item?: StorySecretSetting) {
  if (saving.value) return
  editingId.value = item?.id || ''
  form.content = item?.content || ''
  form.mode = item?.visibility.mode || 'never'
  form.chapter = item?.visibility.mode === 'from-chapter' ? item.visibility.chapter : nextChapterNumber()
  baseline.value = JSON.stringify(items.value)
  saveError.value = ''
  showEditor.value = true
}

function visibility(): KnowledgeVisibility {
  return form.mode === 'from-chapter' ? { mode: 'from-chapter', chapter: form.chapter } : { mode: 'never' }
}

async function save(next: Array<Pick<StorySecretSetting, 'id' | 'content' | 'visibility'>>, expected: string) {
  saving.value = true
  saveError.value = ''
  try {
    return await novelStore.saveSecretSettings(props.novel.id, expected, next)
  } finally {
    saving.value = false
  }
}

async function submit() {
  const entry = { id: editingId.value || 'secret-' + crypto.randomUUID(), content: form.content, visibility: visibility() }
  const next = editingId.value
    ? items.value.map(item => item.id === entry.id ? entry : item)
    : [...items.value, entry]
  try {
    await save(next, baseline.value)
    showEditor.value = false
    message.success(editingId.value ? '已保存保密设定' : '已添加保密设定')
  } catch (error) {
    saveError.value = errorText(error, '保密设定没保存上，请再试一次。')
  }
}

function confirmRemove(item: StorySecretSetting) {
  const expected = JSON.stringify(items.value)
  dialog.warning({
    title: '删除保密设定', content: '删除后不能撤销。确定删除这条保密设定吗？', positiveText: '删除', negativeText: '取消',
    onPositiveClick: async () => {
      try {
        await save(items.value.filter(row => row.id !== item.id), expected)
        message.success('已删除保密设定')
      } catch (error) {
        message.error(errorText(error, '保密设定没删掉，请再试一次。'))
      }
    },
  })
}
</script>

<style scoped>
.secret-panel { padding: 18px 20px; display: grid; gap: 14px; }
.secret-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
.secret-head h3 { margin: 0; font: 600 16px var(--f-serif); color: var(--ink); }
.secret-head p { margin: 4px 0 0; font-size: 12px; line-height: 1.7; color: var(--ink-3); }
.secret-head .m-btn { flex: none; }
.secret-list { display: grid; gap: 10px; list-style: none; margin: 0; padding: 0; }
.secret-item { display: grid; gap: 8px; padding: 12px 14px; border: 1px solid var(--line); border-radius: var(--r-m); background: var(--desk); }
.secret-content { white-space: pre-wrap; font-family: var(--f-serif); font-size: 15px; line-height: 1.8; color: var(--ink); }
.secret-meta { display: flex; align-items: center; gap: 6px; }
.secret-meta .m-tag { margin-right: auto; }
.secret-empty { padding: 16px; }
.secret-error { color: var(--zhu); margin-bottom: 8px; }
.secret-note { margin: 4px 0 0; font-size: 12px; line-height: 1.7; color: var(--ink-3); }
</style>
