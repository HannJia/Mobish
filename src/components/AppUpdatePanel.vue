<template>
  <div class="app-update-panel">
    <div class="update-overview">
      <div class="update-col update-col-current">
        <span class="update-version-label">当前版本</span><strong class="update-version-number">{{ state.currentVersion }}</strong>
        <p v-if="state.checkedAt" class="update-date">上次检查：{{ formatDate(state.checkedAt) }}</p>
      </div>
      <div class="update-col update-col-status">
        <p class="update-status" role="status">{{ statusText }}</p>
        <div v-if="state.phase === 'downloading'" class="update-download">
          <div class="update-progress" role="progressbar" aria-label="下载进度" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="Math.round(state.percent)">
            <span :style="{ width: Math.round(state.percent) + '%' }" />
          </div>
          <span class="update-download-size">{{ Math.round(state.percent) }}% · {{ megabytes(state.transferred) }} / {{ megabytes(state.total) }} MB</span>
        </div>
        <p v-if="state.error" class="update-error" role="alert">{{ state.error }}</p>
        <p class="update-release-version" v-if="state.release">最新版本 {{ state.release.version }}</p>
      </div>
      <div class="update-col update-col-actions">
        <template v-if="!state.manualOnly">
          <div class="update-preference">
            <label :for="switchId">自动更新</label>
            <V3Switch :id="switchId" :value="state.autoCheck" :disabled="!state.supported || state.phase === 'installing'"
              aria-label="自动更新" @update:value="store.setAutoCheck" />
          </div>
          <p class="update-description">开启后自动下载新版。关闭后仍检查新版并显示红点提醒，可手动下载。安装前由你确认。</p>
        </template>
        <p v-else-if="state.portable" class="update-description">免安装版不自动更新。软件会定期检查新版本，发现后提醒你到官网下载新版 ZIP，解压后替换旧文件夹即可，作品和设置不受影响。</p>
        <p v-else class="update-description">Mac 版暂不支持自动安装。软件会定期检查新版本，发现后提醒你到官网下载安装包。</p>
        <div class="update-actions">
          <button type="button" class="m-btn" :disabled="!state.supported || busy || state.phase === 'downloaded' || state.phase === 'checking'" @click="store.check" :aria-busy="state.phase === 'checking'">
            <V3Icon name="refresh" size="s" />
            {{ state.phase === 'error' ? '重新检查' : '检查更新' }}
          </button>
          <button type="button" class="m-btn pri" v-if="state.phase === 'available' && state.release?.canDownload" @click="store.download">
            <V3Icon name="import" size="s" />下载更新
          </button>
          <button type="button" class="m-btn" v-if="state.phase === 'downloading'" @click="store.cancel">
            <V3Icon name="stop" size="s" />取消下载
          </button>
          <button type="button" class="m-btn pri" v-if="state.phase === 'downloaded'" @click="confirmInstall">
            <V3Icon name="power" size="s" />安装并重启
          </button>
          <button type="button" class="m-btn" v-if="state.manualOnly" :class="{ pri: state.phase === 'available' }" @click="store.openRelease">
            <V3Icon name="external" size="s" />去官网下载
          </button>
          <button type="button" class="m-btn ghost" v-else-if="state.supported" :disabled="state.phase === 'installing'" @click="store.openRelease">
            <V3Icon name="external" size="s" />发布页
          </button>
          <a v-else class="update-release-link" href="https://github.com/HannJia/mobish/releases"
            target="_blank" rel="noopener noreferrer">GitHub 发布页</a>
        </div>
      </div>
    </div>
    <details v-if="state.release" class="update-notes" open>
      <summary>更新内容<span v-if="state.release.publishedAt"> · {{ formatDate(state.release.publishedAt) }}</span></summary>
      <ReleaseNotes class="update-notes-body" :notes="state.release.notes" />
    </details>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, useId } from 'vue'
import V3Icon from '@/v3/components/V3Icon.vue'
import V3Switch from '@/v3/components/form/V3Switch.vue'
import ReleaseNotes from './ReleaseNotes.vue'
import { useAppUpdateStore } from '@/stores/appUpdate'
import { useUpdateInstall } from '@/composables/useUpdateInstall'

const store = useAppUpdateStore()
const switchId = useId()
const state = computed(() => store.state)
const { confirmInstall } = useUpdateInstall()
const busy = computed(() => ['checking', 'downloading', 'installing'].includes(state.value.phase))
const statusText = computed(() => {
  switch (state.value.phase) {
    case 'unsupported': return '浏览器 / 开发环境不安装更新，请使用安装版。'
    case 'checking': return '正在检查 GitHub 正式版本…'
    case 'current': return '当前已是最新版本。'
    case 'available': return state.value.portable ? '发现新版本，请到官网下载新版免安装包，解压后替换旧文件夹，数据不变。'
      : state.value.manualOnly ? '发现新版本，请到官网下载 Mac 安装包，覆盖安装后数据不变。'
      : state.value.release?.canDownload
      ? (state.value.autoCheck ? '发现新版本，准备后台下载。' : '发现新版本，可手动下载。')
      : '已发现新版本，下载信息尚未就绪，可重试检查或打开发布页。'
    case 'downloading': return '正在后台下载更新，可以继续使用软件。'
    case 'downloaded': return '更新已准备好，点击“安装并重启”应用新版。'
    case 'installing': return '正在保存并准备安装，请稍候…'
    case 'error': return '更新检查或下载未完成。'
    default: return state.value.manualOnly ? '会定期检查新版本。' : state.value.autoCheck ? '自动更新已开启。' : '自动更新已关闭。'
  }
})
const formatDate = (value: string) => new Date(value).toLocaleString('zh-CN')
const megabytes = (bytes: number) => (bytes / 1024 / 1024).toFixed(1)
onMounted(() => { void store.init() })
</script>

<style scoped>
.update-progress { height: 6px; border-radius: 6px; background: var(--panel-2); overflow: hidden; }
.update-progress > span { display: block; height: 100%; background: var(--zhu); transition: width var(--motion-fast); }
.app-update-panel { display: grid; gap: 14px; min-width: 0; font-size: 14px; container-type: inline-size; }
.update-overview { display: grid; gap: 16px; grid-template-columns: 1fr; min-width: 0; }
.update-col { display: grid; gap: 8px; align-content: start; min-width: 0; }
.update-col-current strong { font-size: 18px; line-height: 1.35; overflow-wrap: anywhere; }
.update-description { margin:0; font-size:12px; color:var(--ink-2); line-height:1.6; }
.update-preference { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.update-download { display: grid; gap: 6px; }
.update-release-version, .update-date, .update-download-size { color: var(--ink-2); font-size: 12px; margin: 0; }
.update-status, .update-error { margin: 0; overflow-wrap: anywhere; line-height: 1.6; }
.update-error { color: var(--zhu); }
.update-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.update-notes { border-top: 1px solid var(--line); padding-top: 12px; min-width: 0; }
.update-notes summary { cursor: pointer; line-height: 1.6; overflow-wrap: anywhere; }
.update-notes summary span { color: var(--ink-2); font-size: 12px; }
.update-notes-body { max-height: 300px; overflow: auto; margin-top: 12px; padding-right: 6px; }
.update-release-link { color: var(--dai); }
/* 按面板自身宽度分栏：设置页较宽时三栏，弹窗较窄时上下排列。 */
@container (min-width: 760px) {
  .update-overview { grid-template-columns: minmax(150px, 1fr) minmax(0, 1.4fr) minmax(0, 1.6fr); align-items: start; }
}
.update-overview { padding: 24px; border: 1px solid var(--line); border-radius: var(--r-l); gap: 24px; }
.update-version-label { font-size: 16px; font-weight: 600; }
.update-col-current .update-version-number { font: 600 40px/1.2 var(--f-serif); white-space: nowrap; overflow-wrap: normal; }
.update-col-status .update-status { font: 600 18px/1.6 var(--f-serif); }
.update-release-version { color: var(--zhu); font-size: 16px; }
.update-col-actions .update-preference label { font-weight: 600; font-size: 16px; }
.update-notes { padding: 24px; border: 1px solid var(--line); border-radius: var(--r-l); }
.update-notes summary { font: 600 20px var(--f-serif); }
.update-col + .update-col { border-top: 1px solid var(--line); padding-top: 16px; }
@container (min-width: 760px) { .update-col + .update-col { border-top: 0; padding-top: 0; border-left: 1px solid var(--line); padding-left: 24px; } }
@container (max-width: 520px) { .update-overview, .update-notes { padding: 16px; } .update-col-current .update-version-number { font-size: 32px; } }
</style>
