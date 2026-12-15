<template>
  <section v-if="sync.restoringLibraries.length" class="kb-restoring paper-panel" aria-labelledby="kb-restoring-title">
    <div class="restoring-head">
      <h3 id="kb-restoring-title">正在从云端恢复</h3>
      <span class="m-tag dai">只读</span>
    </div>
    <p class="restoring-note">{{ sync.offline
      ? '现在没联网，只能读已经下载的节，联网后会接着下载。'
      : '已下载的节现在就能读；其余的在后台下载，全部到齐后知识库会自动出现在下面，那时才能编辑和给 AI 使用。' }}</p>
    <details v-for="lib in sync.restoringLibraries" :key="lib.key" class="restoring-lib">
      <summary>
        <strong class="restoring-name">{{ lib.name }}</strong>
        <span class="restoring-count m-num">{{ lib.done }} / {{ lib.total }}</span>
        <span class="restoring-track" role="progressbar" :aria-label="`《${lib.name}》已下载`" :aria-valuenow="percent(lib)" aria-valuemin="0" aria-valuemax="100">
          <span :style="{ width: percent(lib) + '%' }"></span>
        </span>
      </summary>
      <ul class="restoring-entries">
        <li v-for="entry in lib.entries" :key="entry.entryId">
          <button type="button" class="restoring-entry" :disabled="sync.offline && entry.status !== 'ready'" @click="open(lib.id, entry)">
            <span class="restoring-title">{{ entry.title || '未命名条目' }}</span>
            <span v-if="entry.category" class="restoring-cat">{{ entry.category }}</span>
            <span class="m-tag" :class="statusTag(entry.status)">{{ statusLabel(entry.status) }}</span>
          </button>
        </li>
      </ul>
    </details>
  </section>
  <!-- 弹窗放在面板外面：.paper-panel 会让 fixed 定位相对面板。 -->
  <V3Modal :show="!!reading" :title="reading?.title || '条目'" size="wide" description="正在恢复的知识库只能读，到齐后才能编辑。"
    @update:show="value => { if (!value) close() }">
    <p v-if="loading" class="restoring-note" role="status">正在下载这一节…</p>
    <p v-else-if="readError" class="restoring-error" role="alert">{{ readError }}</p>
    <div v-else-if="content !== null" class="restoring-content" v-html="renderMd(content)"></div>
  </V3Modal>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import V3Modal from '@/v3/components/V3Modal.vue'
import { useCloudSyncStore } from '@/stores/cloudSync'
import { renderMd } from '@/utils/markdown'
import { errorText } from '@/services/userFacingError'
import type { KnowledgePartStatus } from '@/services/knowledgeTransferQueue'

type Library = (ReturnType<typeof useCloudSyncStore>['restoringLibraries'])[number]
type Entry = Library['entries'][number]

const sync = useCloudSyncStore()
const reading = ref<{ libraryId: string; entryId: string; title: string } | null>(null)
let openCount = 0
const loading = ref(false)
const readError = ref('')
const content = ref<string | null>(null)

const percent = (lib: Library) => lib.total ? Math.round(lib.done / lib.total * 100) : 0
const statusLabel = (status: KnowledgePartStatus) => ({ ready: '可读', transferring: '下载中', queued: '排队', missing: '排队', error: '没下载成功' })[status]
const statusTag = (status: KnowledgePartStatus) => ({ ready: 'qing', transferring: 'dai', queued: '', missing: '', error: 'zhu' })[status]

async function open(libraryId: string, entry: Entry) {
  const current = ++openCount
  reading.value = { libraryId, entryId: entry.entryId, title: entry.title || '未命名条目' }
  loading.value = true
  readError.value = ''
  content.value = null
  try {
    const read = await sync.openRestoringEntry(libraryId, entry.entryId)
    if (current === openCount) content.value = read.content
  } catch (cause) {
    if (current === openCount) readError.value = errorText(cause, '这一节没能打开，请稍后再试。')
  } finally {
    if (current === openCount) loading.value = false
  }
}
function close() {
  openCount++
  reading.value = null
  content.value = null
}
</script>

<style scoped>
.kb-restoring { grid-column: 1 / -1; padding: 18px 20px; display: grid; gap: 10px; }
.restoring-head { display: flex; align-items: center; gap: 8px; }
.restoring-head h3 { margin: 0; font-size: 17px; }
.restoring-note { margin: 0; font-size: 12px; line-height: 1.6; color: var(--ink-2); }
.restoring-error { margin: 0; font-size: 13px; color: var(--zhu); }
.restoring-lib { border-top: 1px solid var(--line); padding-top: 8px; }
.restoring-lib summary { display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(80px, 160px); align-items: center; gap: 12px; cursor: pointer; padding: 4px 0; }
.restoring-name { overflow-wrap: anywhere; }
.restoring-count { font-size: 12px; color: var(--ink-3); }
.restoring-track { height: 5px; background: var(--panel-2); border-radius: 8px; overflow: hidden; }
.restoring-track > span { display: block; height: 100%; background: var(--dai); }
.restoring-entries { list-style: none; margin: 6px 0 0; padding: 0; display: grid; gap: 2px; }
.restoring-entry { width: 100%; display: grid; grid-template-columns: minmax(0, 1fr) auto auto; align-items: center; gap: 10px; padding: 6px 8px;
  border: 0; border-radius: var(--r-s); background: transparent; color: var(--ink); font: inherit; font-size: 13px; text-align: left; cursor: pointer; }
.restoring-entry:hover { background: var(--hover); }
.restoring-entry:disabled { cursor: default; opacity: .55; }
.restoring-title { min-width: 0; overflow-wrap: anywhere; }
.restoring-cat { font-size: 12px; color: var(--ink-3); }
.restoring-content { font-size: 16px; line-height: 1.85; color: var(--ink); overflow-wrap: break-word; }
.restoring-content :deep(h1), .restoring-content :deep(h2), .restoring-content :deep(h3), .restoring-content :deep(h4) { font-family: var(--f-serif); margin: 1.2em 0 .5em; }
@media (max-width: 600px) { .restoring-lib summary { grid-template-columns: minmax(0, 1fr) auto; } .restoring-track { grid-column: 1 / -1; } }
</style>
