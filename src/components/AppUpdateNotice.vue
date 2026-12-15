<template>
  <div v-if="store.showWebNotice" class="update-notice" role="status">
    <span>发现新版本 · v{{ store.webVersion }}。等手头的内容保存好，刷新页面就能用上新版。</span>
    <div class="notice-actions">
      <button type="button" class="m-ibtn" title="稍后处理" aria-label="稍后处理" @click="store.dismissWebNotice">
        <V3Icon name="x" />
      </button>
    </div>
  </div>
  <div v-else-if="store.showNotice && store.state.phase === 'downloaded'" class="update-ready-card" role="status" aria-live="polite">
    <strong>更新已准备好</strong>
    <p>v{{ store.state.release?.version }} 已下载，点击“安装并重启”应用新版。</p>
    <ReleaseNotes v-if="store.state.release?.notes" class="ready-notes" :notes="store.state.release.notes" />
    <p v-if="store.state.error" class="ready-error" role="alert">{{ store.state.error }}</p>
    <div class="notice-actions">
      <button type="button" class="m-btn pri sm" @click="confirmInstall">安装并重启</button>
      <button type="button" class="m-btn ghost sm" @click="store.dismissNotice">稍后</button>
    </div>
  </div>
  <div v-else-if="store.showNotice" class="update-notice" role="status">
    <span>{{ store.state.phase === 'error' ? '更新检查或下载未完成' : '发现新版本' }}{{ store.state.release ? ` · ${store.state.release.version}` : '' }}</span>
    <div class="notice-actions">
      <button type="button" class="m-btn sm" @click="store.detailsOpen = true">{{ store.state.phase === 'error' ? '查看详情' : '查看更新' }}</button>
      <button type="button" class="m-ibtn" title="稍后处理" aria-label="稍后处理" @click="store.dismissNotice">
        <V3Icon name="x" />
      </button>
    </div>
  </div>
  <V3Modal v-model:show="store.detailsOpen" title="软件更新" :closable="store.state.phase !== 'installing'">
    <AppUpdatePanel />
  </V3Modal>
</template>

<script setup lang="ts">
import { onMounted } from 'vue'
import V3Modal from '@/v3/components/V3Modal.vue'
import V3Icon from '@/v3/components/V3Icon.vue'
import AppUpdatePanel from './AppUpdatePanel.vue'
import ReleaseNotes from './ReleaseNotes.vue'
import { useAppUpdateStore } from '@/stores/appUpdate'
import { useUpdateInstall } from '@/composables/useUpdateInstall'
const store = useAppUpdateStore()
const { confirmInstall } = useUpdateInstall()
onMounted(() => { void store.init() })
</script>

<style scoped>
.update-notice { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; padding: 8px 18px; font-size: 13px; color: var(--ink); background: var(--paper); border-bottom: 1px solid var(--line-2); }
.update-notice > span { overflow-wrap: anywhere; }
.notice-actions { display: flex; align-items: center; gap: 8px; }
.update-ready-card { position:fixed; left:84px; bottom:44px; z-index:1100; width:min(380px,calc(100vw - 104px)); box-sizing:border-box; padding:16px; display:grid; gap:12px; border:1px solid var(--line-2); border-radius:12px; background:var(--paper); color:var(--ink); box-shadow:var(--shadow-2); font-size:13px; }
.update-ready-card p { margin:0; line-height:1.6; overflow-wrap:anywhere; }
.ready-notes { margin:0; padding:10px; max-height:140px; overflow:auto; line-height:1.6; background:var(--desk); border-radius:6px; gap:4px; }
.ready-error { color:var(--zhu); }
@media (max-width: 600px) { .update-ready-card { left:76px; bottom:40px; width:calc(100vw - 88px); padding:12px; } }
</style>
