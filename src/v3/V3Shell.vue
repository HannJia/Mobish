<template>
  <div class="v3 shell" :class="{ writing: area === 'write' && !route.meta.bookTool }">
    <nav class="rail" aria-label="主导航">
      <router-link to="/" class="rail-seal" title="墨笔生花 · 回到书架" aria-label="墨笔生花，回到书架"><img :src="mojianIcon" alt="墨笔生花" /></router-link>
      <template v-for="item in railItems.pinned" :key="item.id">
        <router-link :to="railTarget(item.id)" class="rail-btn" :class="{ on: railItemActive(item.id) }" :aria-disabled="railItemDisabled(item.id)" :title="railItemTitle(item.id)" @click="handleRailClick($event, item.id)">
          <span class="rail-icon-wrap"><V3Icon :name="item.icon" size="l" /><V3Icon v-if="item.id === 'cloud' && cloud.transferring" name="refresh" class="cloud-transfer" size="s" aria-hidden="true" /></span><span>{{ item.label }}</span>
          <span v-if="railItemLive(item.id)" class="rail-dot live" aria-label="运行中" />
          <span v-else-if="railBadgeCount(item.id)" class="rail-dot" :aria-label="railBadgeLabel(item.id)" :title="railBadgeLabel(item.id)">{{ railBadgeCount(item.id) > 99 ? '99+' : railBadgeCount(item.id) }}</span>
        </router-link>
      </template>
      <div v-if="railItems.overflow.length" class="rail-more-wrap">
        <button ref="moreButton" type="button" class="rail-btn rail-more" :class="{ on: moreActive, live: moreLive }" aria-haspopup="menu" :aria-expanded="moreOpen" @click="toggleMore">
          <span class="rail-icon-wrap"><V3Icon name="more" size="l" /><V3Icon v-if="!moreLive && moreTransferring" name="refresh" class="cloud-transfer" size="s" aria-hidden="true" /></span><span>更多</span>
          <span v-if="moreLive" class="rail-dot live" aria-label="折叠入口中有自动写作运行中" />
          <span v-else-if="moreBadgeCount" class="rail-dot" :aria-label="'折叠入口有 ' + moreBadgeCount + ' 项待处理'">{{ moreBadgeCount > 99 ? '99+' : moreBadgeCount }}</span>
        </button>
        <div v-if="moreOpen" ref="moreFlyout" class="rail-flyout" role="menu" :style="flyoutStyle">
          <router-link v-for="item in railItems.overflow" :key="item.id" :to="railTarget(item.id)" role="menuitem" class="rail-flyout-item" :class="{ on: railItemActive(item.id) }" :aria-disabled="railItemDisabled(item.id)" :title="railItemTitle(item.id)" @click="handleRailClick($event, item.id)">
            <span class="rail-flyout-icon"><V3Icon :name="item.icon" size="s" /><V3Icon v-if="item.id === 'cloud' && cloud.transferring" name="refresh" class="cloud-transfer" size="s" aria-hidden="true" /></span>
            <span class="rail-flyout-copy"><b>{{ item.label }}</b><small>{{ item.description }}</small></span>
            <span v-if="railItemLive(item.id)" class="rail-dot live" aria-label="运行中" />
            <span v-else-if="railBadgeCount(item.id)" class="rail-dot" :aria-label="railBadgeLabel(item.id)">{{ railBadgeCount(item.id) > 99 ? '99+' : railBadgeCount(item.id) }}</span>
          </router-link>
        </div>
      </div>
      <div class="rail-sp" />
      <button type="button" class="rail-btn" @click="guideOpen = true"><V3Icon name="info" size="l" /><span>说明</span></button>
      <button type="button" class="rail-btn" title="支持作者（打赏 · GitHub Star）" @click="donateOpen = true"><V3Icon name="heart" size="l" /><span>打赏</span></button>
      <button type="button" class="rail-btn" :title="`切换主题（当前：${THEME_LABEL[theme.currentTheme]}）· Alt+T`" @click="cycleTheme"><V3Icon :name="themeIcon" size="l" /><span>{{ THEME_LABEL[theme.currentTheme] }}</span></button>
      <button type="button" class="rail-btn" @click="openSettings"><V3Icon name="sliders" size="l" /><span>设置</span></button>
      <button type="button" class="rail-ver" :class="{ 'has-update': appUpdate.hasUpdate }" :title="updateTitle" :aria-label="`当前版本 v${appUpdate.state.currentVersion}，${updateTitle}`" @click="appUpdate.detailsOpen = !IS_WEB_BUILD">v{{ appUpdate.state.currentVersion }}<span v-if="appUpdate.hasUpdate" class="rail-update-dot" aria-hidden="true" /></button>
    </nav>

    <header class="top">
      <div id="v3-crumb" class="top-crumb" />
      <div id="v3-lifecycle" class="top-lifecycle" />
      <div class="top-sp" />
      <div id="v3-tools" class="top-tools" />
      <button type="button" class="cmdk" aria-label="命令面板" @click="paletteOpen = true">
        <V3Icon name="search" size="s" /><span>搜索章节、人物、操作</span><span class="m-kbd">Ctrl K</span>
      </button>
      <div id="v3-view-tools" class="top-view-tools" />
    </header>

    <main class="main">
      <div v-if="saveErrorText" class="save-banner" role="alert">
        <span>保存未完成：{{ saveErrorText }}。请勿退出；可重试，或在书架导出项目备份。</span>
        <button type="button" class="m-btn sm" :disabled="retrying" @click="retrySave">{{ retrying ? '正在重试…' : '重试保存' }}</button>
      </div>
      <AppUpdateNotice />
      <div class="route">
        <router-view v-slot="{ Component, route: r }">
          <component :is="Component" :key="r.path" />
        </router-view>
        <BreakdownReferences v-if="area === 'write' || area === 'plan' || area === 'codex' || area === 'knowledge'" />
      </div>
    </main>

    <footer class="status">
      <div id="v3-status" class="status-l" />
      <div class="top-sp" />
      <button v-if="running.length" type="button" class="status-it ai-task" :title="running.map(a => a.name).join('、')" @click="openAiActivity(running[0])">
        <i class="busy" /><template v-if="awayFromTask">{{ running[0].name }}{{ running.length > 1 ? ` 等 ${running.length} 项` : '' }} · <b>返回</b></template>
        <template v-else>AI 任务 {{ running.length }}</template>
      </button>
      <span class="status-it" :title="saveErrorText || ''"><i :class="saveErrorText ? 'warn' : saving ? 'busy' : 'ok'" />{{ saveErrorText ? '保存失败' : saving ? '正在保存' : '已保存' }}</span>
      <button v-if="CLOUD_SYNC_AVAILABLE || cloud.selfHosted" type="button" class="status-it" :title="cloud.statusText" @click="openCloudSettings">
        <span class="cloud-icon"><V3Icon name="cloud" size="s" /><V3Icon v-if="cloud.transferring" name="refresh" class="cloud-transfer" size="s" aria-hidden="true" /></span>{{ cloud.session || cloud.selfHosted ? cloud.statusText : '云同步未开启' }}
      </button>
    </footer>

    <div class="m-toasts" aria-live="polite">
      <div v-for="t in toasts" :key="t.id" class="m-toast" :class="[t.kind, { err: t.error }]" :role="t.kind === 'error' ? 'alert' : undefined">
        <V3Icon :name="t.kind === 'success' ? 'check' : t.kind === 'info' ? 'info' : 'alert'" size="s" /><span>{{ t.text }}</span>
        <button v-if="t.detail" type="button" class="m-toast-copy" @click="copyDiagnostics(t.detail)">复制诊断信息</button>
      </div>
    </div>
    <V3DialogHost />
    <V3Palette v-if="paletteOpen" :book="book" @close="paletteOpen = false" @guide="guideOpen = true" />
    <V3Guide v-if="guideOpen" @close="closeGuide" />
    <V3Donate v-model:show="donateOpen" />
    <GuideSpotlight :blocked="guideOpen || donateOpen || paletteOpen" />
  </div>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import V3Icon from './components/V3Icon.vue'
import V3Palette from './components/V3Palette.vue'
import V3Guide from './components/V3Guide.vue'
import V3Donate from './components/V3Donate.vue'
import V3DialogHost from './components/V3DialogHost.vue'
import GuideSpotlight from './components/GuideSpotlight.vue'
import AppUpdateNotice from '@/components/AppUpdateNotice.vue'
import type { Novel } from '@/types/novel'
import type { IconName } from './icons'
import { areaPath, nextTheme, paletteOpen, recalledBook, THEME_LABEL, toast, toasts, type BookArea } from './shell'
import { useNovelStore } from '@/stores/novel'
import { useKnowledgeStore } from '@/stores/knowledge'
import { useInspirationSessionsStore } from '@/stores/inspirationSessions'
import { useThemeStore } from '@/stores/theme'
import { useCloudSyncStore } from '@/stores/cloudSync'
import { CLOUD_SYNC_AVAILABLE, IS_WEB_BUILD } from '@/services/features'
import { useAppUpdateStore } from '@/stores/appUpdate'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import { openAiActivity, useAiActivities } from '@/services/aiActivity'
import { buildAnalysisSourceVersionId } from '@/services/reconstructionCandidates'
import { openBlockers } from './selectors/shelf'
import { chapterNumbers } from './write/chapterNumber'
import { RAIL_ITEM_DEFINITIONS, visibleRailItems, type RailItemId } from './railPrefs'
import mojianIcon from '@/assets/v3/mojian-icon.svg'
import { diagnosticReport } from '@/services/userFacingError'
import { version as appVersion } from '../../package.json'

const BreakdownReferences = defineAsyncComponent(() => import('./breakdown/BreakdownReferences.vue'))

async function copyDiagnostics(detail: string) {
  try { await navigator.clipboard.writeText(diagnosticReport(detail, appVersion)); toast('诊断信息已复制，可以粘贴到反馈里') }
  catch { toast('无法访问剪贴板，请截图反馈', { kind: 'warning' }) }
}

const GUIDE_KEY = 'mojian-v3-guide-seen'

const route = useRoute(), router = useRouter()
const novels = useNovelStore(), knowledge = useKnowledgeStore(), inspiration = useInspirationSessionsStore()
const theme = useThemeStore(), cloud = useCloudSyncStore(), appUpdate = useAppUpdateStore()
const workspace = useReconstructionWorkspaceStore()
const { runningActivities: running } = useAiActivities()
// 在哪一页改的都会提示：写作台、人物、规划、数据面板都可能让后面的章退回「写作中」。
watch(() => workspace.reopenedNotice, notice => {
  if (notice) toast(`${chapterNumbers(notice.chapterIndexes.map(chapterIndex => ({ chapterIndex })))}参考的内容变了，退回「写作中」，正文没动。到那章再点「完成本章」即可。`,
    { kind: 'info', ms: 9000, group: 'reopened' })
})
// 离开了发起任务的页面（例如生成骨架时去了设置）：状态栏写明任务名和「返回」，点一下回到生成处。
const awayFromTask = computed(() => !!running.value[0] && running.value[0].route.split('?')[0] !== route.path)

const area = computed(() => route.meta.area)
const book = computed(() => {
  const id = typeof route.params.novelId === 'string' ? route.params.novelId : ''
  const pick = (value: string) => value ? novels.getNovel(value) : undefined
  const open = (n?: Novel) => n && n.status !== 'trash' ? n : undefined
  return open(pick(id)) || open(pick(recalledBook())) || [...novels.activeNovels].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
})
const autoRunning = computed(() => !!book.value && workspace.getAiRuns(book.value.id).some(run => run.status === 'running'))
const railItems = computed(() => visibleRailItems(CLOUD_SYNC_AVAILABLE))
const moreOpen = ref(false)
const moreButton = ref<HTMLButtonElement | null>(null)
const moreFlyout = ref<HTMLElement | null>(null)
const flyoutStyle = ref<Record<string, string>>({})
const BOOK_ITEM_IDS: readonly RailItemId[] = ['write', 'plan', 'codex', 'review', 'auto']
const railDefinition = (id: RailItemId) => RAIL_ITEM_DEFINITIONS.find(item => item.id === id)!
function railTarget(id: RailItemId) {
  if (id === 'shelf') return '/'
  if (id === 'breakdown') return '/breakdown'
  if (id === 'style') return '/style'
  if (id === 'cloud') return { path: '/settings', query: { section: 'cloud' } }
  return book.value ? areaPath(id, book.value.id) : '/'
}
function railItemActive(id: RailItemId) {
  if (id === 'shelf') return area.value === 'shelf'
  if (id === 'cloud') return route.path === '/settings' && route.query.section === 'cloud'
  return area.value === id
}
function railItemDisabled(id: RailItemId) {
  return BOOK_ITEM_IDS.includes(id) && !book.value
}
function railItemTitle(id: RailItemId) {
  const item = railDefinition(id)
  if (railItemDisabled(id)) return '先在书架打开一部作品'
  return id === 'cloud' ? '云同步设置' : item.label
}
function handleRailClick(event: MouseEvent, id: RailItemId) {
  if (railItemDisabled(id)) event.preventDefault()
  closeMore()
}
function railItemLive(id: RailItemId) {
  return id === 'auto' && autoRunning.value
}
function railBadgeCount(id: RailItemId) {
  return railBadges.value[id as BookArea] || 0
}
function railBadgeLabel(id: RailItemId) {
  const count = railBadgeCount(id)
  return id === 'write' ? count + ' 个问题阻塞定稿' : count + ' 项待处理'
}
const moreActive = computed(() => railItems.value.overflow.some(item => railItemActive(item.id)))
const moreLive = computed(() => railItems.value.overflow.some(item => railItemLive(item.id)))
const moreTransferring = computed(() => railItems.value.overflow.some(item => item.id === 'cloud') && cloud.transferring)
const moreBadgeCount = computed(() => railItems.value.overflow.reduce((sum, item) => sum + railBadgeCount(item.id), 0))
function updateFlyoutPosition() {
  const button = moreButton.value
  if (!button) return
  const rect = button.getBoundingClientRect()
  const height = moreFlyout.value?.getBoundingClientRect().height || 220
  const top = Math.max(8, Math.min(rect.top, window.innerHeight - height - 8))
  flyoutStyle.value = { top: String(top) + 'px', left: String(Math.max(72, rect.right + 6)) + 'px' }
}
function toggleMore() {
  moreOpen.value = !moreOpen.value
  if (moreOpen.value) void nextTick(updateFlyoutPosition)
}
function closeMore() { moreOpen.value = false }

// 左栏数字提醒：写作 = 阻塞定稿的问题数；审校 = 当前正文版本下待处理的批注与故事变化候选数。
const railBadges = computed<Partial<Record<BookArea, number>>>(() => {
  const b = book.value
  if (!b) return {}
  const versions = new Map(b.chapters.map(chapter => [chapter.id, buildAnalysisSourceVersionId(chapter.content)]))
  const isCurrent = (row: { chapterId?: string; sourceVersionId?: string }) => !!row.chapterId && versions.has(row.chapterId)
    && (!row.sourceVersionId || row.sourceVersionId === versions.get(row.chapterId))
  const findings = workspace.getReviewFindings(b.id).filter(row => ['open', 'deferred'].includes(row.status) && isCurrent(row))
  const candidates = workspace.getCandidates(b.id).filter(row => ['proposed', 'deferred'].includes(row.status) && isCurrent(row))
  return { write: openBlockers(b, workspace.getReviewFindings(b.id)).length, review: findings.length + candidates.length }
})
const themeIcon = computed<IconName>(() => ({ fanqie: 'sun', eyecare: 'leaf', dark: 'moon' } as const)[theme.currentTheme])
const updateTitle = computed(() => IS_WEB_BUILD ? '网页版' : appUpdate.state.supported && appUpdate.state.release && !['unsupported', 'current'].includes(appUpdate.state.phase)
  ? `${appUpdate.state.phase === 'downloaded' ? '更新已准备好' : '发现新版本'} ${appUpdate.state.release!.version}` : '软件更新')
const saveErrorText = computed(() => [novels.saveError, knowledge.saveError, inspiration.saveError].filter(Boolean).join('；'))
const saving = computed(() => novels.saving || novels.hasPendingSaves)
function openSettings() { void router.push('/settings') }
function openCloudSettings() { void router.push({ path: '/settings', query: { section: 'cloud' } }) }
const retrying = ref(false)
async function retrySave() {
  retrying.value = true
  try { await Promise.all([novels.flushPendingSaves(), knowledge.flushPendingSaves(), inspiration.flushPendingSaves()]) }
  catch { /* 错误保留在 Store 中，横幅继续显示 */ }
  finally { retrying.value = false }
}

function cycleTheme() {
  const next = nextTheme(theme.currentTheme)
  try { theme.switchTheme(next); toast('主题：' + THEME_LABEL[next], { group: 'theme' }) } catch { toast('主题偏好无法保存', { error: true }) }
}

const guideOpen = ref(false)
const donateOpen = ref(false)
function closeGuide() {
  guideOpen.value = false
  try { localStorage.setItem(GUIDE_KEY, '1') } catch { /* 下次仍会提示 */ }
}

function onKey(event: KeyboardEvent) {
  if (event.key === 'Escape' && moreOpen.value) {
    event.preventDefault()
    closeMore()
    return
  }
  if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    paletteOpen.value = !paletteOpen.value
  } else if (event.altKey && !event.ctrlKey && !event.metaKey && event.code === 'KeyT') {
    event.preventDefault()
    cycleTheme()
  }
}
function onPointerDown(event: PointerEvent) {
  if (!moreOpen.value) return
  const target = event.target as Node
  if (!moreButton.value?.contains(target) && !moreFlyout.value?.contains(target)) closeMore()
}
onMounted(() => {
  window.addEventListener('keydown', onKey)
  document.addEventListener('pointerdown', onPointerDown)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey)
  document.removeEventListener('pointerdown', onPointerDown)
})
</script>

<style scoped>
.rail-more-wrap { position: relative; flex: none; }
.rail-icon-wrap, .rail-flyout-icon { position: relative; display: inline-flex; flex: none; }
.rail-flyout {
  position: fixed;
  z-index: 30;
  display: flex;
  flex-direction: column;
  width: min(280px, calc(100vw - 84px));
  max-height: calc(100vh - 16px);
  overflow: auto;
  padding: 6px;
  border: 1px solid var(--line);
  border-radius: var(--r-m);
  background: var(--paper);
  box-shadow: var(--shadow-2);
}
.rail-flyout-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
  padding: 9px 10px;
  border-radius: var(--r-s);
  color: var(--ink-2);
  text-decoration: none;
}
.rail-flyout-item:hover, .rail-flyout-item.on { background: var(--hover); color: var(--ink); }
.rail-flyout-item[aria-disabled="true"] { opacity: .45; pointer-events: none; }
.rail-flyout-copy { display: grid; min-width: 0; gap: 2px; }
.rail-flyout-copy b { font-size: 13px; font-weight: 600; }
.rail-flyout-copy small { overflow: hidden; color: var(--ink-3); font-size: 12px; line-height: 1.45; text-overflow: ellipsis; white-space: nowrap; }
.rail-flyout-item .rail-dot { top: 9px; right: 8px; }
.rail-flyout-icon .cloud-transfer, .rail-icon-wrap .cloud-transfer {
  position: absolute;
  right: -5px;
  bottom: -3px;
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: var(--paper);
  color: var(--dai);
  animation: cloud-transfer-spin .85s linear infinite;
}
.cloud-icon { position: relative; display: inline-flex; flex: none; }
.cloud-icon .cloud-transfer {
  position: absolute; right: -5px; bottom: -3px; width: 11px; height: 11px;
  border-radius: 50%; background: var(--paper); color: var(--dai);
  animation: cloud-transfer-spin .85s linear infinite;
}
@keyframes cloud-transfer-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .cloud-icon .cloud-transfer, .rail-flyout-icon .cloud-transfer, .rail-icon-wrap .cloud-transfer { animation: none; } }
</style>
