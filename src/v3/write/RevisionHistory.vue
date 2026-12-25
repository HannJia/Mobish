<template>
  <details class="candidate">
    <summary>最近的变更包 · {{ rows.length }} 份</summary>
    <article v-for="row in packs" :key="row.id">
      <span class="m-tag line">{{ row.status === 'accepted' ? '已采纳' : row.status === 'rejected' ? '未采用' : '已过期' }}</span>
      <span>{{ row.reason }}</span>
      <template v-if="row.later">
        <p v-if="!row.later.length" class="m-muted m-tiny">后续章节的审校依据没有变化。</p>
        <p v-else class="later">审校依据跟着变化的后续章节：
          <button v-for="chapter in row.later.slice(0, 12)" :key="chapter.id" type="button" class="m-btn xs" @click="emit('open', chapter.id)">第 {{ chapter.chapterIndex + 1 }} 章{{ chapter.contentReviewSignature ? ' · 已重审' : '' }}</button>
          <span v-if="row.later.length > 12">等 {{ row.later.length }} 章，可到审校中心批量重审</span></p>
      </template>
      <p class="m-muted m-tiny">修订 {{ row.id }} · {{ row.updatedAt.slice(0, 10) }}</p>
    </article>
  </details>
</template>
<script setup lang="ts">
// 本章处理过的正文修订。受影响章节来自采纳时保存的影响记录，不在这里重新推算。
import { computed } from 'vue'
import type { ChapterRevision, Novel } from '@/types/novel'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import { chaptersAfterRevision } from '@/services/revisionImpact'
const props = defineProps<{ novel: Novel; rows: ChapterRevision[] }>()
const emit = defineEmits<{ open: [chapterId: string] }>()
const workspace = useReconstructionWorkspaceStore()
const packs = computed(() => props.rows.map(row => ({ ...row, later: chaptersAfterRevision(props.novel, workspace.getImpactReports(props.novel.id), row) })))
</script>
<style scoped>
article { margin-top: 10px; font-size: 12px; line-height: 1.65; }
p { margin: 4px 0 0; }
.m-tag { margin-right: 6px; }
.later { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; color: var(--ink-2); }
</style>
