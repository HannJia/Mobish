<template>
  <V3Modal :show="show" title="灵感速记" description="随手记下的想法。可以带着它开始灵感对话，也可以归入一本书的资料。" size="wide" @update:show="value => emit('update:show', value)">
    <form class="qn-compose" @submit.prevent="save">
      <textarea ref="composer" v-model="draft" rows="3" aria-label="新速记" placeholder="一个人物、一句台词、一个场景……（Ctrl+Enter 保存）"
        @keydown.enter.ctrl.prevent="save" @keydown.enter.meta.prevent="save"></textarea>
      <button type="submit" class="m-btn sm pri" :disabled="!draft.trim()"><V3Icon name="plus" size="s" />记下</button>
    </form>

    <p v-if="!notes.length" class="qn-empty">还没有速记。记下的内容存在知识库「灵感速记」里，会随项目一起备份。</p>
    <ol v-else class="qn-list" aria-label="速记列表">
      <li v-for="note in notes" :key="note.id" class="qn-item">
        <template v-if="editingId === note.id">
          <textarea v-model="editDraft" rows="4" aria-label="编辑速记" @keydown.enter.ctrl.prevent="saveEdit(note.id)" @keydown.enter.meta.prevent="saveEdit(note.id)"></textarea>
          <div class="qn-actions">
            <button type="button" class="m-btn sm pri" :disabled="!editDraft.trim()" @click="saveEdit(note.id)">保存</button>
            <button type="button" class="m-btn sm ghost" @click="editingId = ''">取消</button>
          </div>
        </template>
        <template v-else>
          <p class="qn-text">{{ note.content }}</p>
          <div class="qn-meta">
            <time :datetime="note.updatedAt">{{ formatTime(note.updatedAt) }}</time>
            <div class="qn-actions">
              <button type="button" class="m-btn sm" @click="startInspiration(note.id)"><V3Icon name="chat" size="s" />开始灵感对话</button>
              <button type="button" class="m-btn sm" :aria-expanded="movingId === note.id" :disabled="!bookOptions.length" :title="bookOptions.length ? '' : '书架上还没有作品'" @click="openMove(note.id)"><V3Icon name="book" size="s" />归入作品</button>
              <button type="button" class="m-ibtn" aria-label="编辑速记" title="编辑" @click="startEdit(note.id, note.content)"><V3Icon name="edit" size="s" /></button>
              <button type="button" class="m-ibtn" aria-label="删除速记" title="删除" @click="remove(note.id)"><V3Icon name="trash" size="s" /></button>
            </div>
          </div>
          <div v-if="movingId === note.id" class="qn-move">
            <span>归入</span>
            <V3Select :value="moveTarget" :options="bookOptions" aria-label="归入哪本书" class="qn-book" @update:value="value => moveTarget = String(value)" />
            <button type="button" class="m-btn sm pri" :disabled="!moveTarget" @click="moveToBook(note.id)">确定</button>
            <button type="button" class="m-btn sm ghost" @click="movingId = ''">取消</button>
            <small>移到这本书的讨论资料库并挂到书上，写作时 AI 可以参考。</small>
          </div>
        </template>
      </li>
    </ol>
  </V3Modal>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import V3Modal from './V3Modal.vue'
import V3Icon from './V3Icon.vue'
import V3Select from './form/V3Select.vue'
import { useKnowledgeStore } from '@/stores/knowledge'
import { useNovelStore } from '@/stores/novel'
import { useDialog, useMessage } from '@/v3/feedback'
import { addQuickNote, deleteQuickNote, listQuickNotes, moveQuickNoteToBook, updateQuickNote } from '@/services/quickNotes'

const props = defineProps<{ show: boolean; novelId?: string }>()
const emit = defineEmits<{ 'update:show': [value: boolean] }>()
const knowledge = useKnowledgeStore()
const novels = useNovelStore()
const router = useRouter()
const dialog = useDialog()
const message = useMessage()

const composer = ref<HTMLTextAreaElement | null>(null)
const draft = ref('')
const editingId = ref('')
const editDraft = ref('')
const movingId = ref('')
const moveTarget = ref('')
const notes = computed(() => listQuickNotes(knowledge.knowledgeBases))
const bookOptions = computed(() => novels.activeNovels.map(novel => ({ value: novel.id, label: novel.title || '未命名作品' })))

watch(() => props.show, open => {
  if (!open) { editingId.value = ''; movingId.value = ''; return }
  void nextTick(() => composer.value?.focus())
})

function save() {
  if (!draft.value.trim()) return
  addQuickNote(knowledge, draft.value)
  draft.value = ''
}

function startEdit(id: string, content: string) {
  editingId.value = id
  editDraft.value = content
}

function saveEdit(id: string) {
  if (!editDraft.value.trim()) return
  updateQuickNote(knowledge, id, editDraft.value)
  editingId.value = ''
}

function openMove(id: string) {
  movingId.value = id
  moveTarget.value = bookOptions.value.some(option => option.value === props.novelId) ? props.novelId! : bookOptions.value[0]?.value || ''
}

function moveToBook(id: string) {
  const novel = novels.getNovel(moveTarget.value)!
  const kbId = moveQuickNoteToBook(knowledge, novel, id)
  novels.bindKnowledgeBase(novel.id, kbId)
  movingId.value = ''
  message.success(`已归入《${novel.title || '未命名作品'}》的资料，可在知识库里查看。`)
}

function remove(id: string) {
  dialog.warning({
    title: '删除这条速记？', content: '删除后不能恢复。', positiveText: '删除', negativeText: '取消',
    onPositiveClick: () => { deleteQuickNote(knowledge, id) },
  })
}

function startInspiration(id: string) {
  emit('update:show', false)
  void router.push({ path: '/create', query: { quickNote: id } })
}

function formatTime(value: string) {
  return new Date(value).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}
</script>

<style scoped>
.qn-compose { display: grid; grid-template-columns: 1fr auto; gap: 10px; align-items: end; }
textarea { width: 100%; min-height: 72px; resize: vertical; padding: 10px 12px; border: 1px solid var(--line); border-radius: 8px;
  background: var(--panel); color: var(--ink); font: 14px/1.7 var(--f-sans, inherit); }
textarea:focus { outline: 2px solid var(--zhu); outline-offset: 1px; border-color: transparent; }
.qn-empty { margin: 18px 0 4px; color: var(--ink-3); font-size: 13px; line-height: 1.6; }
.qn-list { list-style: none; margin: 16px 0 0; padding: 0; display: grid; gap: 10px; max-height: min(56vh, 520px); overflow: auto; }
.qn-item { display: grid; gap: 8px; padding: 12px 14px; border: 1px solid var(--line); border-radius: 8px; background: var(--panel-2); }
.qn-text { margin: 0; color: var(--ink); font-size: 14px; line-height: 1.7; white-space: pre-wrap; overflow-wrap: anywhere; }
.qn-meta { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
.qn-meta time { color: var(--ink-3); font: 12px var(--f-num, inherit); }
.qn-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.qn-move { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding-top: 8px; border-top: 1px dashed var(--line); font-size: 13px; color: var(--ink-2); }
.qn-book { flex: 1 1 180px; max-width: 320px; }
.qn-move small { flex-basis: 100%; color: var(--ink-3); font-size: 12px; }
@media (max-width: 560px) { .qn-compose { grid-template-columns: 1fr; } }
</style>
