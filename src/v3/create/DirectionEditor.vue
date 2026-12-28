<template>
  <div class="generate-page fade-in" :class="{ 'outline-ready': isDone && !showContractEditor && !viewingSkeleton, 'choosing-skeleton': choosingSkeleton && !isDone }" id="generate-outline-page">
    <!-- 页头：非契约编辑时显示 -->
    <header v-if="!showContractEditor" class="generate-header">
      <div class="generate-header-row">
        <div>
          <h2>{{ choosingSkeleton && (viewingSkeleton || !isDone) ? '故事骨架' : isDone ? '检查大纲候选' : generationBusy ? 'AI 正在构思…' : '准备故事规划' }}</h2>
          <p v-if="creationDraft" class="structured-plan-status" role="status">
            创作流程：{{ creationStageLabel }}<span v-if="creationDraft.skeletons.length"> · {{ creationDraft.skeletons.length }} 个故事骨架候选</span>
          </p>
        </div>
        <div v-if="contractConfirmed" class="head-links">
          <button type="button" class="m-btn sm drawer-toggle" aria-label="契约、起点与记录" :aria-expanded="drawerOpen" @click="openDrawerTab('contract')">
            <span>作品契约</span><span class="drawer-tag qing">已确认</span>
          </button>
          <button v-if="creationDraft?.initialInput && creationDraft.initialInput.method !== 'custom'" type="button" class="m-btn sm ghost" @click="openDrawerTab('origin')">创建起点</button>
          <button type="button" class="m-btn sm ghost" @click="openDrawerTab('records')">
            <span>版本与生成记录</span><span v-if="drawerBadgeCount" class="drawer-badge">{{ drawerBadgeCount }}</span>
          </button>
          <button v-if="creationDraft?.editorDrafts?.length" type="button" class="m-btn sm warn" @click="openDrawerTab('drafts')">
            暂存输入 {{ creationDraft.editorDrafts.length }}
          </button>
        </div>
      </div>
      <p v-if="generationBusy && !skeletonGeneration && !hasError" class="generate-hint">正在生成候选；已有方向、你的输入和生成记录会保留。</p>
      <p v-if="hasError" class="generate-error">{{ errorMessage }}</p>
    </header>
    <p v-if="showContractEditor && hasError" class="generate-error" role="alert">{{ errorMessage }}</p>

    <!-- 1. 作品契约页 -->
    <StoryContractEditor v-if="creationDraft && (!contractConfirmed || editingContract)" :run-key="novelId" :contract="contractInput || creationDraft.contract"
      :exploration="contractExploration" :knowledge-ids="novel?.knowledgeBaseIds" :story-clock="novel?.storyClock" :outline="creationDraft.initialInput?.outline?.text"
      :initial-title-suggestions="creationDraft.initialInput?.titleSuggestions"
      :flush="flushContractRecovery" :busy="initializing || contractBusy || generationBusy || acceptingOutline"
      :cancelable="editingContract && contractConfirmed" :conflicts="contractConflicts" @resolve="resolveContractConflict"
      @change="changeContractInput" @exploring="setContractExploring" @save="saveContract" @confirm="confirmContract" @cancel="closeContractEditor" @update-origin="saveStoryOrigin" />

    <!-- 2. 故事骨架阶段（含空白起步/手动大纲或方案对照/泳道/方案台） -->
    <template v-else-if="showSkeleton">
      <CreationUpstreamReminder :novel-id="novelId" stage="skeleton" @navigate="navigateUpstream" />
      <!-- 点「按已确认方向生成大纲」后、首段内容到达前：方案对照区中央的等待提示。首段到达后切到大纲页，由那里的停止按钮接管。 -->
      <div v-if="generationBusy && !skeletonGeneration" class="outline-wait" role="dialog" aria-modal="false" aria-labelledby="outline-wait-title">
        <div class="outline-wait-card">
          <p id="outline-wait-title" class="outline-wait-title" role="status"><i class="outline-wait-spin" aria-hidden="true" />正在生成大纲</p>
          <p class="outline-wait-hint">按已确认的方向生成，模型开始输出后会自动切到大纲页。</p>
          <button type="button" class="m-btn" @click="cancelGeneration"><V3Icon name="stop" size="s" />停止生成</button>
        </div>
      </div>
      <StorySkeletonPicker v-if="creationDraft" ref="skeletonPicker"
        :skeletons="skeletonOptions" :selected-id="selectedSkeletonId"
        :confirmed-id="skeletonConfirmed ? creationDraft.selectedSkeletonId : undefined" :dirty="!!skeletonDraft"
        :busy="generationBusy || contractBusy || acceptingOutline" :has-outline="hasOutlineForDirection" :generation="skeletonGeneration" hide-empty
        @select="selectSkeleton" @edit="editSkeleton" @confirm="confirmSkeleton"
        @generate-outline="startGenerate" @review-outline="continueToOutline"
        @save="saveSkeleton" @create="createSkeleton" @mix="mixSkeletons" @regenerate="requestSkeletonGeneration()" @stop="cancelGeneration" />

      <section v-if="contractConfirmed && !generationBusy && !isDone && !creationDraft?.skeletons.length" class="skeleton-start" aria-label="选择开始方式">
        <div class="skeleton-start-head">
          <h3>还没有故事骨架</h3>
          <p>选一种方式开始。三种方式得到的方案，都能在方案台里继续修改。</p>
        </div>
        <div class="skeleton-start-cards">
          <article class="start-card" :class="{ recommended: !creationDraft?.initialInput?.outline }">
            <h4><V3Icon name="spark" size="s" />AI 生成候选 <span v-if="!creationDraft?.initialInput?.outline" class="start-tag">推荐</span></h4>
            <p v-if="creationDraft?.initialInput?.outline">根据契约另拟多个方向，可能偏离原纲。</p>
            <p v-else>按已确认的作品契约，生成 2 到 3 个可以互相比较的故事方向，约需一两分钟。</p>
            <button type="button" class="m-btn" :class="{ zhu: !creationDraft?.initialInput?.outline }" :disabled="contractBusy" @click="requestSkeletonGeneration()">生成故事骨架候选</button>
          </article>
          <article class="start-card">
            <h4><V3Icon name="edit" size="s" />手写一个方案</h4>
            <p>从空白骨架开始，自己写主线、结局和关键节点。不需要模型。</p>
            <button type="button" class="m-btn" :disabled="contractBusy" @click="createSkeleton">手写新方案</button>
          </article>
          <section class="start-card manual-outline paper-panel" :class="{ recommended: creationDraft?.initialInput?.outline }" aria-label="手动准备大纲">
            <h4><V3Icon name="file" size="s" />{{ creationDraft?.initialInput?.outline ? '沿用已导入的大纲' : '粘贴已有大纲' }}</h4>
            <p>已有大纲？贴进来自动提取故事骨架，再逐项核对。不需要模型。</p>
            <V3Input v-model:value="manualOutline" type="textarea" :rows="5" aria-label="手写或粘贴大纲" placeholder="例如：## 小说简介、## 第一卷、## 结局方向" />
            <button type="button" class="m-btn" :class="{ zhu: creationDraft?.initialInput?.outline }" :disabled="!manualOutline.trim() || contractBusy" @click="saveManualOutline">保存大纲并核对骨架</button>
          </section>
        </div>
        <p class="skeleton-start-status" role="status"><i aria-hidden="true" />还没有故事骨架候选</p>
      </section>
    </template>

    <!-- 3. 大纲候选单独成页（顶部红框正式方向条 + 三栏：8项目录 / 大纲正文 / 书名候选 + 底部常驻栏） -->
    <div v-else class="outline-stage">
      <CreationUpstreamReminder :novel-id="novelId" stage="outline" @navigate="navigateUpstream" />
      <section v-if="skeletonConfirmed && selectedSkeleton" class="dir-bar" aria-label="已确认故事骨架">
        <span class="dir-seal" aria-hidden="true">正</span>
        <div class="dir-info">
          <div class="dir-title-row">
            <span class="confirmed-pill">✓ 正式方向</span>
            <h3>{{ selectedSkeleton.title }}</h3>
          </div>
          <p>{{ selectedSkeleton.logline }}</p>
        </div>
        <button type="button" class="m-btn sm zhu-outline" :disabled="generationBusy || acceptingOutline || contractBusy" @click="reopenSkeleton">返回重选方向</button>
      </section>

      <div class="ol-grid">
        <aside class="ol-toc" aria-label="大纲 8 项必备结构检查">
          <h3>大纲必备结构</h3>
          <button v-for="sec in outlineTocItems" :key="sec.label" type="button" @click="scrollOutlineHeading(sec.label)">
            <span class="tick" :class="sec.ok ? 'done' : generationBusy ? 'doing' : ''">{{ sec.ok ? '✓' : '' }}</span>
            <span>{{ sec.label }}</span>
          </button>
        </aside>

        <div class="ol-doc">
          <div class="outline-edit-toolbar" role="toolbar" aria-label="大纲编辑操作">
            <h3>大纲候选 <span v-if="isDone">已生成</span><span v-else-if="generationBusy">生成中…</span></h3>
            <span v-if="acceptingOutline" class="outline-edit-status" role="status">正在规划分卷，完成后可在工作区编辑大纲</span>
            <button v-if="generationBusy" type="button" class="m-btn sm" @click="cancelGeneration"><V3Icon name="stop" size="s" />停止生成并保留输出</button>
            <button v-else-if="isDone && !editingOutline" type="button" class="m-btn sm" :disabled="acceptingOutline || contractBusy" @click="startOutlineEdit">
              <V3Icon name="edit" size="s" />编辑大纲
            </button>
            <template v-else-if="editingOutline">
              <button type="button" class="m-btn sm ghost" :disabled="contractBusy" @click="editingOutline = false">取消修改</button>
              <button type="button" class="m-btn sm pri" :aria-busy="contractBusy" :disabled="contractBusy || generationBusy || !outlineDraft.trim()" @click="saveOutlineEdit">
                <V3Icon name="check" size="s" />保存修改
              </button>
            </template>
          </div>
          <div class="outline-output-scroll" tabindex="0" aria-label="大纲正文">
            <V3Input v-if="editingOutline" v-model:value="outlineDraft" :disabled="contractBusy || generationBusy" type="textarea" :rows="24" aria-label="编辑生成的大纲" />
            <div v-else class="output-content" v-html="renderedContent"></div>
            <div v-if="generationBusy && !hasError" class="typing-cursor">▌</div>
          </div>
        </div>

        <aside class="ol-side" aria-label="书名与作品名称">
          <h3 ref="outlineBookTitleHeading" tabindex="-1">当前作品书名</h3>
          <div class="side-current-title">
            <strong>{{ currentBookTitle || '未命名作品' }}</strong>
            <button v-if="bookTitleInput === undefined" type="button" class="m-btn sm ghost"
              :disabled="outlineActionsBusy || !contractConfirmed" @click="editOutlineTitle()">修改书名</button>
          </div>
          <form v-if="bookTitleInput !== undefined" class="outline-book-title" @submit.prevent="saveOutlineTitle">
            <V3Input v-model:value="bookTitleInput" aria-label="当前作品书名" :disabled="outlineActionsBusy" />
            <div class="outline-book-title-actions">
              <button type="button" class="m-btn sm ghost" :disabled="contractBusy" @click="bookTitleInput = undefined">取消</button>
              <button type="submit" class="m-btn sm pri" :disabled="outlineActionsBusy || !bookTitleInput.trim()">保存书名</button>
            </div>
            <p class="m-tiny m-muted">确认并规划分卷时会一起保存。</p>
            <p v-if="bookTitleError" class="side-err" role="alert">{{ bookTitleError }}</p>
          </form>
          <div v-if="creationDraft?.outlineCandidate?.source === 'model' || outlineTitles.length" class="outline-title-options" role="group" aria-label="大纲书名候选">
            <button v-for="option in outlineTitles" :key="option.title" type="button" class="title-opt"
              :aria-pressed="(bookTitleInput ?? creationDraft?.contract.title) === option.title" :disabled="outlineActionsBusy" @click="editOutlineTitle(option.title)">
              <strong>{{ option.title }}</strong><small v-if="option.reason">{{ option.reason }}</small>
            </button>
            <button type="button" class="m-btn sm" :disabled="outlineActionsBusy || titleBusy" @click="refreshOutlineTitles">
              {{ titleBusy ? '正在推荐书名…' : outlineTitles.length ? '换一批' : 'AI 推荐书名' }}
            </button>
            <p v-if="titleError" class="side-err" role="alert">{{ titleError }}</p>
          </div>
        </aside>
      </div>

      <footer v-if="isDone" class="ol-footer">
        <div class="ol-footer-status">
          <span class="lamp" :class="outlineTocItems.every(i => i.ok) ? 'ok' : 'warn'"></span>
          <span>必备结构 {{ outlineTocItems.filter(i => i.ok).length }} / {{ outlineTocItems.length }} 项</span>
          <div class="ol-checks"><span v-for="sec in outlineTocItems" :key="sec.label" :class="{ ok: sec.ok }" :title="sec.label"></span></div>
        </div>
        <div class="ol-footer-acts">
          <button type="button" class="m-btn" :disabled="acceptingOutline || editingOutline || editingContract || !skeletonConfirmed" @click="regenerate">重新生成</button>
          <button type="button" class="m-btn zhu" data-guide="create.direction" :aria-busy="acceptingOutline" :disabled="acceptingOutline || generationBusy || contractBusy || editingOutline || editingContract || !skeletonConfirmed || !visibleOutlineContent || creationDraft?.outlineCandidate?.complete === false" @click="acceptOutline">确认并规划分卷</button>
        </div>
      </footer>
    </div>

    <!-- 右侧滑出抽屉：作品契约 / 创建起点 / 版本与生成记录 / 暂存输入 -->
    <div v-if="contractConfirmed && !showContractEditor && drawerOpen" class="drawer-scrim" @click.self="drawerOpen = false">
      <aside class="direction-drawer" aria-label="契约、起点与历史记录">
        <header class="drawer-head">
          <h3>资料与记录</h3>
          <div class="drawer-head-actions">
            <button type="button" class="m-btn sm" :disabled="generationBusy || acceptingOutline || editingOutline" @click="openContractEditor">查看或修改作品契约</button>
            <button type="button" class="m-btn sm ghost" @click="drawerOpen = false">关闭</button>
          </div>
        </header>
        <div class="drawer-tabs" role="tablist">
          <button type="button" :aria-selected="drawerTab === 'contract'" @click="drawerTab = 'contract'">作品契约</button>
          <button v-if="creationDraft?.initialInput && creationDraft.initialInput.method !== 'custom'" type="button" :aria-selected="drawerTab === 'origin'" @click="drawerTab = 'origin'">创建起点</button>
          <button type="button" :aria-selected="drawerTab === 'records'" @click="drawerTab = 'records'">版本与记录</button>
          <button v-if="creationDraft?.editorDrafts?.length" type="button" :aria-selected="drawerTab === 'drafts'" @click="drawerTab = 'drafts'">暂存输入 ({{ creationDraft.editorDrafts.length }})</button>
        </div>
        <div class="drawer-body">
          <div v-if="drawerTab === 'contract' && creationDraft" class="drawer-contract-kv">
            <div class="kv"><b>作品名称</b><span>{{ creationDraft.contract.title || '未命名' }}</span></div>
            <div class="kv"><b>类型与读者</b><span>{{ [creationDraft.contract.genre, creationDraft.contract.subGenre, creationDraft.contract.audience].filter(Boolean).join(' · ') || '暂不确定' }}</span></div>
            <div class="kv"><b>视角与文风</b><span>{{ [creationDraft.contract.pointOfView, creationDraft.contract.styleDirection].filter(Boolean).join(' · ') || '暂不确定' }}</span></div>
            <div class="kv"><b>核心主题</b><span>{{ creationDraft.contract.coreTheme || '暂不确定' }}</span></div>
            <div class="kv"><b>主角设定</b><span>{{ [creationDraft.contract.protagonistPremise, creationDraft.contract.protagonistGoal].filter(Boolean).join(' · ') || '暂不确定' }}</span></div>
            <div class="kv"><b>主线冲突</b><span>{{ creationDraft.contract.centralConflict || '暂不确定' }}</span></div>
            <div class="kv"><b>感情线</b><span>{{ creationDraft.contract.romanceDirection || '暂不确定' }}</span></div>
            <div class="kv"><b>结局方向</b><span>{{ creationDraft.contract.endingDirection || '暂不确定' }}</span></div>
          </div>
          <CreationEntrySource v-else-if="drawerTab === 'origin' && creationDraft?.initialInput && creationDraft.initialInput.method !== 'custom'" :input="creationDraft.initialInput" />
          <StorySkeletonHistory v-else-if="drawerTab === 'records' && creationDraft && !editingContract" :history="creationDraft.skeletonHistory || []" :attempts="creationDraft.skeletonAttempts || []"
            :busy="generationBusy || contractBusy || acceptingOutline" @restore="restoreSkeleton" @recover="recoverSkeletonOutput"
            @retry="id => requestSkeletonGeneration('retry', id)" @continue="id => requestSkeletonGeneration('continue', id)" />
          <section v-else-if="drawerTab === 'drafts' && creationDraft?.editorDrafts?.length" class="recovery-panel" aria-label="暂存输入恢复">
            <p>这里有尚未保存的修改，可以恢复后继续编辑。</p>
            <button v-for="draft in creationDraft.editorDrafts" :key="draft.id" type="button" class="m-btn sm" :disabled="generationBusy || contractBusy" @click="restoreEditorDraft(draft)">
              恢复 {{ new Date(draft.updatedAt).toLocaleString('zh-CN') }} 的输入（{{ draft.savedAt ? '已保存版本' : '未提交' }}）
            </button>
            <button type="button" class="m-btn sm" :disabled="generationBusy || contractBusy" @click="rebindEditorDraft">已核对当前设定，另存输入草稿</button>
          </section>
        </div>
      </aside>
    </div>

    <div class="generate-actions" v-if="hasError">
      <button type="button" class="m-btn ghost" @click="$router.push('/')">返回书架</button>
      <button type="button" class="m-btn" @click="$router.push({ path: '/settings', query: { section: 'models' } })">打开模型设置</button>
      <button v-if="skeletonConfirmed && !showSkeleton" type="button" class="m-btn pri" :disabled="generationBusy" @click="startGenerate">重试大纲生成</button>
      <button type="button" class="m-btn" :disabled="generationBusy || contractBusy" @click="retryRecoverySaves">重试保存保留的输入与输出</button>
    </div>

    <div class="no-config-hint" v-if="!configStore.isConfigured && !streamContent && !hasError && !showContractEditor">
      <div class="no-config-card" role="alert">
        <strong><V3Icon name="info" size="s" />未配置 AI 模型</strong>
        <p>请先在设置页面配置 API 密钥才能使用 AI 功能。</p>
        <button type="button" class="m-btn sm" @click="$router.push('/settings')">前往设置</button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { scanOutline } from '@/services/outlineLabels'
import { errorText } from '@/services/userFacingError'
import { ref, watch, onMounted, computed, onUnmounted, markRaw } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useMessage } from '@/v3/feedback'
import V3Icon from '@/v3/components/V3Icon.vue'
import V3Input from '@/v3/components/form/V3Input.vue'
import { useNovelStore } from '@/stores/novel'
import { useKnowledgeStore } from '@/stores/knowledge'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import { useConfigStore } from '@/stores/config'
import { syncDiscussionKnowledgeBaseForBook } from '@/services/chatKnowledgeDocument'
import { callAI, applySkillInstructions } from '@/services/ai'
import { startAiActivity, finishAiActivity, activeAiCount, type AiActivity } from '@/services/aiActivity'
import { registerDraftSaver, type DraftFlushToken } from '@/services/appLifecycle'
import { skeletonCompletionIssues } from '@/services/creationDraft'
import { resolveCreationSurface } from '@/services/planningRecovery'
import type { CreationSurface } from '@/types/planningRecovery'
import { buildOutlinePrompt, formatSettings } from '@/services/prompts'
import { splitOutlineTitleSection, suggestTitles, type TitleSuggestion } from '@/services/titleSuggestions'
import { renderMd } from '@/utils/markdown'
import { buildConfirmedSkeletonConstraint, buildPlotSkeletonPrompt } from '@/services/reconstructionCreation'
import { creationBaselineContract, describeCreationChanges, type CreationEdit } from '@/services/creationTransactions'
import { sameContract } from '@/services/storyContract'
import { incompleteOutputReason, safeAiErrorMessage, structuredOutputDiagnostic } from '@/services/aiDiagnostics'
import { parsePlotSkeletonResponse, recoverPartialSkeletons } from '@/services/plotSkeletonResponse'
import StorySkeletonPicker from '@/components/StorySkeletonPicker.vue'
import { outlineGenerationRuns, skeletonGenerationRuns, type SkeletonGenerationRun } from './skeletonGenerationRuns'
import StorySkeletonHistory from '@/components/StorySkeletonHistory.vue'
import StoryContractEditor from '@/components/StoryContractEditor.vue'
import { contractExplorationPersisters, contractExplorationRuns } from '@/components/contractExplorationRuns'
import CreationEntrySource from '@/components/CreationEntrySource.vue'
import CreationUpstreamReminder from './CreationUpstreamReminder.vue'
import type { CreationUpstreamKey } from '@/services/creationUpstreamChecks'
import type { PlotSkeleton, StoryContract, ContractExploration, CreationEditorDraft, SkeletonGenerationAttempt, SkeletonSourceSelection } from '@/types/reconstruction'

const route = useRoute()
const emit = defineEmits<{ step: [value: number] }>()
const router = useRouter()
const novelStore = useNovelStore()
const reconstructionWorkspaceStore = useReconstructionWorkspaceStore()
const configStore = useConfigStore()
const message = useMessage()

const novelId = route.params.novelId as string
const novel = computed(() => novelStore.getNovel(novelId))
const creationDraft = computed(() => reconstructionWorkspaceStore.getCreationDraft(novelId))
const currentBookTitle = computed(() => creationDraft.value?.contract.title || novel.value?.title || '')
const outlineBookTitleHeading = ref<HTMLHeadingElement>()
const skeletonDraft = ref<PlotSkeleton>()
const selectedSkeletonId = computed(() => skeletonDraft.value?.id || creationDraft.value?.editingSkeletonId || creationDraft.value?.selectedSkeletonId)
const skeletonOptions = computed(() => {
  const pending = skeletonDraft.value
  return creationDraft.value?.skeletons.map(item => pending && item.id === pending.id ? pending : item) || []
})
const selectedSkeleton = computed(() => creationDraft.value?.skeletons.find(item => item.id === creationDraft.value?.selectedSkeletonId))
const editingContract = ref(false)
const drawerOpen = ref(false)
const drawerTab = ref<'contract' | 'origin' | 'records' | 'drafts'>('contract')
function openDrawerTab(tab: 'contract' | 'origin' | 'records' | 'drafts') {
  if (drawerOpen.value && drawerTab.value === tab) { drawerOpen.value = false; return }
  drawerTab.value = tab
  drawerOpen.value = true
}
const drawerBadgeCount = computed(() =>
  (creationDraft.value?.skeletonHistory?.length || 0)
  + (creationDraft.value?.editorDrafts?.length || 0))
const outlineTocItems = computed(() => {
  const text = outlineSections.value.body
  // 导入的大纲多半写成「核心冲突：……」这样的标签，和 AI 生成的小标题一样算数。
  const { fields, volumes, chapters } = scanOutline(text)
  return [
    { label: '书名', ok: !!currentBookTitle.value.trim() },
    { label: '小说简介', ok: !!fields.premise || /小说简介/.test(text) },
    { label: '主线剧情走向', ok: chapters.length > 0 || /主线剧情走向/.test(text) },
    { label: '主要角色表', ok: !!fields.protagonistPremise || /主要角色表/.test(text) },
    { label: '核心冲突', ok: !!fields.centralConflict || /核心冲突/.test(text) },
    { label: '分卷建议', ok: volumes.length > 0 || /分卷建议/.test(text) },
    { label: '预估总字数分配', ok: /预估总字数分配|总字数分配/.test(text) },
    { label: '全书伏笔', ok: /全书伏笔|伏笔线|伏笔设计/.test(text) },
  ]
})
function scrollOutlineHeading(label: string) {
  if (label === '书名') {
    outlineBookTitleHeading.value?.focus({ preventScroll: true })
    outlineBookTitleHeading.value?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    return
  }
  const container = document.querySelector('.outline-output-scroll')
  if (!container) return
  const heading = Array.from(container.querySelectorAll('h1,h2,h3,h4,strong')).find(el => el.textContent?.includes(label))
  heading?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}
async function saveStoryOrigin(origin: { day?: number; label: string }) {
  if (!novel.value || initializing.value || contractBusy.value || contractExploring.value || generationBusy.value || acceptingOutline.value) return
  contractBusy.value = true
  try {
    await editorWrite
    await commitCreation({ action: 'story-origin', ...origin }, contractBaseline || pageBaseline)
    contractBaseline = pageBaseline
    if (contractInput.value) changeContractInput(contractInput.value)
    message.success('故事起点已保存')
  } catch (error) {
    checkContractConflict()
    message.error(errorText(error, '故事起点保存失败'))
  } finally {
    contractBusy.value = false
  }
}
const initializing = ref(true)
const contractBusy = ref(false)
const contractInput = ref<StoryContract>()
const contractExploration = ref<ContractExploration>({ input: '', messages: [] })
const contractExploring = ref(false)
let contractBaseline = ''
let contractSessionId: string = crypto.randomUUID()
/** 改契约期间别处变了的内容；有值时契约页提示核对，由作者决定按当前设定保存。 */
const contractConflicts = ref<string[]>()
const contractConfirmed = computed(() => creationDraft.value?.approval.contract === 'approved' && creationDraft.value?.contract.approval === 'approved')
const showContractEditor = computed(() => !!creationDraft.value && (!contractConfirmed.value || editingContract.value))
const skeletonConfirmed = computed(() => contractConfirmed.value && creationDraft.value?.approval.skeleton === 'approved' && selectedSkeleton.value?.approval === 'approved')
const choosingSkeleton = computed(() => contractConfirmed.value && !editingContract.value)
const creationStageLabel = computed(() => ({
  contract: '作品契约', skeleton: '故事骨架', 'volume-outline': '卷级大纲', 'chapter-outline': '章节大纲', 'scene-outline': '场景设计', ready: '可以开始写作',
}[creationDraft.value?.stage || 'skeleton']))

let pageBaseline = ''
let skeletonEditBaseline = ''
async function commitCreation(edit: CreationEdit, baseline = pageBaseline) {
  const result = await reconstructionWorkspaceStore.commitCreationEdit(novelId, edit, baseline)
  pageBaseline = result.baseline
  return result
}
function contractUnedited(opened = creationBaselineContract(contractBaseline)): boolean {
  return !contractInput.value || !!opened && sameContract(contractInput.value, opened)
}
/** 没有未保存的修改时，从当前契约重新开始：中途新建骨架、改书名都不影响之后的保存。 */
function startFromSavedContract() {
  contractInput.value = JSON.parse(JSON.stringify(creationDraft.value!.contract))
  contractBaseline = pageBaseline; contractSessionId = crypto.randomUUID()
  contractConflicts.value = undefined
}
function openContractEditor() {
  pageBaseline = reconstructionWorkspaceStore.captureCreationEditBaseline(novelId)
  const opened = creationBaselineContract(contractBaseline)
  if (contractUnedited(opened)) startFromSavedContract()
  else if (opened && sameContract(opened, creationDraft.value!.contract)) {
    // 有未保存的修改，契约本身没在别处改过：接着改，改用当前设定比对。
    contractBaseline = pageBaseline; contractConflicts.value = undefined
    changeContractInput(contractInput.value!)
  } else checkContractConflict()
  editingContract.value = true
  checkpointSurface('contract')
}
function checkContractConflict(): boolean {
  const current = reconstructionWorkspaceStore.captureCreationEditBaseline(novelId)
  contractConflicts.value = contractBaseline && contractBaseline !== current ? describeCreationChanges(contractBaseline, current) : undefined
  return !!contractConflicts.value
}
/** 作者核对过变化后，按当前设定保存正在改的契约；原来的输入仍留在暂存记录里。 */
async function resolveContractConflict(contract: StoryContract) {
  if (initializing.value || contractBusy.value || contractExploring.value || generationBusy.value || acceptingOutline.value) return
  pageBaseline = reconstructionWorkspaceStore.captureCreationEditBaseline(novelId)
  contractBaseline = pageBaseline; contractSessionId = crypto.randomUUID()
  contractConflicts.value = undefined
  changeContractInput(contract)
  await storeContract(contract, false)
}
function closeContractEditor() {
  editingContract.value = false
  checkpointSurface(viewingSkeleton.value || !skeletonConfirmed.value ? 'skeleton' : 'outline')
}
function continueToOutline() {
  viewingSkeleton.value = false
  checkpointSurface('outline')
}
/** 现在不能切换步骤的原因；步骤条点了没反应会像卡住，所以要说清楚在等什么。 */
function stepBlockedReason(): string {
  if (skeletonGeneration.value) return 'AI 正在生成故事骨架，写完或停止生成后再切换步骤'
  if (outlineGeneration.value) return 'AI 正在生成大纲，写完或停止生成后再切换步骤'
  if (contractExploring.value) return 'AI 正在回复契约对话，回复完或停止后再切换步骤'
  return acceptingOutline.value || contractBusy.value ? '正在保存，请稍等一下再切换步骤' : ''
}
/** 外层步骤条点回“作品契约”时调用；生成或保存进行中时不打断。 */
function reopenContract(): boolean {
  if (!contractConfirmed.value || editingContract.value) return editingContract.value
  const blocked = stepBlockedReason() || (editingOutline.value ? '请先保存或取消正在编辑的大纲，再回到作品契约' : '')
  if (blocked) { message.info(blocked); return false }
  openContractEditor()
  return true
}
function reopenSkeleton() {
  const blocked = stepBlockedReason()
  if (blocked) { message.info(blocked); return }
  editingContract.value = false
  viewingSkeleton.value = true
  checkpointSurface('skeleton')
}
function navigateUpstream(key: CreationUpstreamKey) {
  if (key === 'contract') reopenContract()
  else if (key === 'skeleton') reopenSkeleton()
}
defineExpose({ reopenContract, reopenSkeleton })

const streamContent = ref('')
const outlineGeneration = computed(() => outlineGenerationRuns.get(novelId))
// 已有候选时重新生成，旧候选保持可见，直到新结果保存。
const streamingOutline = computed(() => outlineGeneration.value && !isDone.value ? sanitizeOutlineContent(outlineGeneration.value.text) : '')
const isDone = ref(false)
const skeletonPicker = ref<InstanceType<typeof StorySkeletonPicker>>()
const hasError = ref(false)
const errorMessage = ref('')
const acceptingOutline = ref(false)
const editingOutline = ref(false)
const viewingSkeleton = ref(false)
const showSkeleton = computed(() => !streamingOutline.value
  && (viewingSkeleton.value || (!isDone.value && !streamContent.value && !editingOutline.value)))
const hasOutlineForDirection = computed(() => {
  const outlineSkeletonId = creationDraft.value?.outlineCandidate?.skeletonId
  return isDone.value && (!outlineSkeletonId || outlineSkeletonId === selectedSkeleton.value?.id)
})
const outlineDraft = ref('')
// 骨架与大纲生成按作品记录，离开页面后在后台继续（见 skeletonGenerationRuns.ts）。
const skeletonGeneration = computed(() => skeletonGenerationRuns.get(novelId))
const generationBusy = computed(() => !!outlineGeneration.value || !!skeletonGeneration.value)
const manualOutline = ref('')
let disposed = false
let editorReady = false
let editorSessionId: string = crypto.randomUUID()
let editorBaseline = ''
let skeletonSessionId: string = crypto.randomUUID()
let manualSessionId: string = crypto.randomUUID()
let manualBaseline = ''
let editorWrite: Promise<unknown> = Promise.resolve()
const pendingEditors = new Map<string, CreationEditorDraft>()
const pendingAttempts = new Map<string, SkeletonGenerationAttempt>()
watch(() => showContractEditor.value ? 1 : 2, value => emit('step', value), { immediate: true })
let pendingSurface: CreationSurface | undefined
async function saveSurface(token?: DraftFlushToken) {
  const value = pendingSurface
  if (!value) return
  await reconstructionWorkspaceStore.saveCreationSurface(novelId, value, token)
  if (pendingSurface === value) pendingSurface = undefined
}
function checkpointSurface(value: CreationSurface) {
  pendingSurface = value
  void saveSurface().catch(() => message.warning('创作步骤暂存失败，关闭前将重试'))
}
function setContractExploring(value: boolean) {
  contractExploring.value = value
  releaseDraftSaverIfIdle()
}
function releaseDraftSaverIfIdle() {
  if (disposed && !generationBusy.value && !contractExploring.value && !pendingEditors.size && !pendingAttempts.size) unregisterDraftSaver()
}
/**
 * 同一份草稿或同一次生成记录，同一时间最多一次在写、一次在等；等待中的那次写入时取最新内容。
 * 桌面版每次保存都会写整个项目文件，逐段输出时不合并会让保存越积越多，打开作品要排在后面一直等。
 */
function coalescedWriter<T extends { id: string }>(pending: Map<string, T>, save: (value: T, token?: DraftFlushToken) => Promise<void>) {
  const waiting = new Map<string, Promise<void>>(), running = new Map<string, Promise<void>>()
  return (value: T, token?: DraftFlushToken): Promise<void> => {
    pending.set(value.id, value)
    const queued = waiting.get(value.id)
    if (queued) return queued
    const write = (running.get(value.id) || Promise.resolve()).catch(() => undefined).then(async () => {
      waiting.delete(value.id)
      const latest = pending.get(value.id)!
      const current = save(latest, token)
      running.set(value.id, current)
      try { await current } finally { if (running.get(value.id) === current) running.delete(value.id) }
      if (pending.get(value.id) === latest) pending.delete(value.id)
      releaseDraftSaverIfIdle()
    })
    waiting.set(value.id, write)
    return write
  }
}
function changeContractInput(contract: StoryContract, exploration?: ContractExploration) {
  if (initializing.value) return
  contractInput.value = JSON.parse(JSON.stringify(contract))
  if (exploration) contractExploration.value = JSON.parse(JSON.stringify(exploration))
  contractBaseline ||= pageBaseline
  void queueEditorDraft({ id: contractSessionId, surface: 'contract', baseline: contractBaseline, contract: contractInput.value,
    exploration: contractExploration.value, manualOutline: '', outlineText: '', updatedAt: new Date().toISOString() }).catch(() => undefined)
}
async function flushContractRecovery() { await editorWrite }
// 探索对话的回复在页面关闭后写完时，交给这一页保存（最后打开的那一页）。
contractExplorationPersisters.set(novelId, exploration => {
  const contract = contractInput.value || creationDraft.value?.contract
  if (contract) changeContractInput(contract, exploration)
})
const writeAttempt = coalescedWriter(pendingAttempts, (value, token) => reconstructionWorkspaceStore.saveCreationRecovery(novelId, { kind: 'attempt', value }, token))
const writeEditorDraft = coalescedWriter(pendingEditors, (value, token) => reconstructionWorkspaceStore.saveCreationRecovery(novelId, { kind: 'editor', value }, token))
function queueAttempt(attempt: SkeletonGenerationAttempt, token?: DraftFlushToken) {
  return writeAttempt(JSON.parse(JSON.stringify(attempt)) as SkeletonGenerationAttempt, token)
}
function queueEditorDraft(draft: CreationEditorDraft, token?: DraftFlushToken) {
  editorWrite = writeEditorDraft(draft, token).catch(error => {
    if (!disposed) { hasError.value = true; errorMessage.value = '输入暂存失败：' + safeAiErrorMessage(error) }
    throw error
  })
  void editorWrite.catch(() => undefined)
  return editorWrite
}
const unregisterDraftSaver = registerDraftSaver(async token => {
  await saveSurface(token)
  do {
    await editorWrite.catch(() => undefined)
    let failure: unknown
    for (const [id, draft] of [...pendingEditors]) if (pendingEditors.get(id) === draft) {
      try { await queueEditorDraft(draft, token) } catch (error) { failure ||= error }
    }
    for (const [id, attempt] of [...pendingAttempts]) if (pendingAttempts.get(id) === attempt) {
      try { await queueAttempt(attempt, token) } catch (error) { failure ||= error }
    }
    if (failure) throw failure
  } while (pendingEditors.size || pendingAttempts.size)
  if (disposed && !generationBusy.value && !contractExploring.value) unregisterDraftSaver()
})
watch(skeletonDraft, () => {
  if (!editorReady || disposed) return
  if (skeletonDraft.value) void queueEditorDraft({ id: skeletonSessionId, surface: 'skeleton', baseline: skeletonEditBaseline,
    skeleton: skeletonDraft.value, manualOutline: '', outlineText: '', updatedAt: new Date().toISOString() }).catch(() => undefined)
}, { deep: true, flush: 'sync' })
watch(manualOutline, () => {
  if (!editorReady || disposed) return
  manualBaseline ||= pageBaseline
  void queueEditorDraft({ id: manualSessionId, surface: 'manual-outline', baseline: manualBaseline,
    manualOutline: manualOutline.value, outlineText: '', updatedAt: new Date().toISOString() }).catch(() => undefined)
}, { flush: 'sync' })
watch(outlineDraft, () => {
  if (!editorReady || disposed) return
  editorBaseline ||= pageBaseline
  void queueEditorDraft({ id: editorSessionId, surface: 'outline', baseline: editorBaseline,
    manualOutline: '', outlineText: outlineDraft.value, updatedAt: new Date().toISOString() }).catch(() => undefined)
}, { flush: 'sync' })
async function markEditorSaved(id: string) {
  const current = creationDraft.value?.editorDrafts?.find(item => item.id === id)
  if (current) {
    try { await queueEditorDraft({ ...current, savedAt: new Date().toISOString() }) }
    catch { message.warning('候选版本已保存，但保存记录没能更新，请重试') }
  }
}
function restoreEditorDraft(draft: CreationEditorDraft, fork = true) {
  if (generationBusy.value || contractBusy.value || contractExploring.value) return
  editorReady = false
  if (draft.contract) {
    contractSessionId = fork ? crypto.randomUUID() : draft.id; contractBaseline = draft.baseline
    contractInput.value = JSON.parse(JSON.stringify(draft.contract))
    contractExploration.value = JSON.parse(JSON.stringify(draft.exploration || { input: '', messages: [] }))
    for (const item of contractExploration.value.messages) if (item.status === 'running') item.status = 'interrupted'
    editingContract.value = true
    checkContractConflict()
  }
  if (draft.skeleton) {
    skeletonSessionId = fork ? crypto.randomUUID() : draft.id; skeletonEditBaseline = draft.baseline
    skeletonDraft.value = JSON.parse(JSON.stringify(draft.skeleton))
  }
  if (draft.surface === 'manual-outline' || draft.manualOutline) {
    manualSessionId = fork ? crypto.randomUUID() : draft.id; manualBaseline = draft.baseline; manualOutline.value = draft.manualOutline
  }
  if (draft.surface === 'outline' || draft.outlineText) {
    editorSessionId = fork ? crypto.randomUUID() : draft.id; editorBaseline = draft.baseline; outlineDraft.value = draft.outlineText
    editingOutline.value = !!draft.outlineText
  }
  editorReady = true
}
async function rebindEditorDraft() {
  if (generationBusy.value || contractBusy.value || contractExploring.value || acceptingOutline.value) return
  await editorWrite.catch(() => undefined)
  pageBaseline = reconstructionWorkspaceStore.captureCreationEditBaseline(novelId)
  editorSessionId = crypto.randomUUID(); skeletonSessionId = crypto.randomUUID(); manualSessionId = crypto.randomUUID()
  editorBaseline = pageBaseline; skeletonEditBaseline = pageBaseline; manualBaseline = pageBaseline
  contractBaseline = pageBaseline; contractSessionId = crypto.randomUUID()
  contractConflicts.value = undefined
  try {
    if (contractInput.value) changeContractInput(contractInput.value)
    await editorWrite
    if (skeletonDraft.value) await queueEditorDraft({ id: skeletonSessionId, surface: 'skeleton', baseline: pageBaseline, skeleton: skeletonDraft.value, manualOutline: '', outlineText: '', updatedAt: new Date().toISOString() })
    if (manualOutline.value) await queueEditorDraft({ id: manualSessionId, surface: 'manual-outline', baseline: pageBaseline, manualOutline: manualOutline.value, outlineText: '', updatedAt: new Date().toISOString() })
    if (outlineDraft.value) await queueEditorDraft({ id: editorSessionId, surface: 'outline', baseline: pageBaseline, manualOutline: '', outlineText: outlineDraft.value, updatedAt: new Date().toISOString() })
    hasError.value = false
    message.success('已按当前设定另存，可以继续编辑和保存')
  }
  catch (error) { message.error(safeAiErrorMessage(error)) }
}
async function retryRecoverySaves() {
  if (generationBusy.value || contractBusy.value) return
  try {
    for (const draft of [...pendingEditors.values()]) await queueEditorDraft(draft)
    for (const attempt of [...pendingAttempts.values()]) await queueAttempt(attempt)
    hasError.value = false; message.success('保留的输入与输出已保存')
  } catch (error) { message.error(safeAiErrorMessage(error)) }
}
function cancelGeneration() { (skeletonGeneration.value || outlineGeneration.value)?.controller.abort(new DOMException('作者停止生成', 'AbortError')) }

// Markdown 渲染
const visibleOutlineContent = computed(() => streamingOutline.value || sanitizeOutlineContent(streamContent.value))
const outlineSections = computed(() => splitOutlineTitleSection(visibleOutlineContent.value))
const renderedContent = computed(() => renderMd(outlineSections.value.body))
const refreshedTitles = ref<TitleSuggestion[]>()
const outlineTitles = computed(() => refreshedTitles.value || outlineSections.value.suggestions)
const titleBusy = ref(false)
const titleError = ref('')
const bookTitleInput = ref<string>()
const bookTitleError = ref('')
let titleRequest: AbortController | undefined
const outlineActionsBusy = computed(() => generationBusy.value || contractBusy.value || acceptingOutline.value || editingOutline.value)
watch(visibleOutlineContent, () => {
  titleRequest?.abort()
  refreshedTitles.value = undefined
  titleError.value = ''
})

async function refreshOutlineTitles() {
  const contract = creationDraft.value?.contract
  if (!contract || outlineActionsBusy.value || titleBusy.value) return
  const model = configStore.getModelForTask('outline') || configStore.getModelForTask('chat')
  if (!model) { titleError.value = '请先在设置中配置大纲或对话模型。'; return }
  titleRequest = new AbortController()
  const { signal } = titleRequest
  titleBusy.value = true
  titleError.value = ''
  try {
    const avoid = [...new Set([contract.title, ...outlineTitles.value.map(option => option.title)])]
    const titles = await suggestTitles(model, contract, avoid, signal, visibleOutlineContent.value)
    if (!signal.aborted) refreshedTitles.value = titles
  } catch (error) {
    if (!signal.aborted) titleError.value = safeAiErrorMessage(error, configStore.models.map(item => item.apiKey))
  } finally { titleBusy.value = false }
}

function editOutlineTitle(title = creationDraft.value?.contract.title) {
  if (title === undefined || !contractConfirmed.value || outlineActionsBusy.value) return
  bookTitleInput.value = title
  bookTitleError.value = ''
}

/** 返回书名是否已经存好。 */
async function saveOutlineTitle(): Promise<boolean> {
  const title = bookTitleInput.value?.trim()
  if (!title || !contractConfirmed.value || outlineActionsBusy.value) return false
  const previousTitle = novel.value?.title
  contractBusy.value = true
  bookTitleError.value = ''
  try {
    await editorWrite
    await commitCreation({ action: 'rename', title })
    if (creationDraft.value) contractInput.value = JSON.parse(JSON.stringify(creationDraft.value.contract))
    contractBaseline = pageBaseline; contractSessionId = crypto.randomUUID()
    if (novel.value?.knowledgeBaseIds?.length && novel.value.title !== previousTitle) {
      const knowledgeStore = useKnowledgeStore()
      const synced = syncDiscussionKnowledgeBaseForBook(knowledgeStore, novel.value, previousTitle)
      if (synced.renamedKbId) void knowledgeStore.flushPendingSaves()
    }
    bookTitleInput.value = undefined
    message.success('书名已保存')
    return true
  } catch (error) {
    bookTitleError.value = errorText(error, '书名保存失败')
    return false
  } finally { contractBusy.value = false }
}

async function storeContract(contract: StoryContract, confirm: boolean) {
  if (initializing.value || !creationDraft.value || contractBusy.value || contractExploring.value || generationBusy.value || acceptingOutline.value) return
  contractBusy.value = true
  try {
    const previousTitle = novel.value?.title
    await editorWrite
    await commitCreation({ action: 'contract', contract, confirm }, contractBaseline || pageBaseline)
    if (novel.value?.knowledgeBaseIds?.length && novel.value.title !== previousTitle) {
      const knowledgeStore = useKnowledgeStore()
      const synced = syncDiscussionKnowledgeBaseForBook(knowledgeStore, novel.value, previousTitle)
      if (synced.renamedKbId) void knowledgeStore.flushPendingSaves()
    }
    await markEditorSaved(contractSessionId)
    contractInput.value = JSON.parse(JSON.stringify(creationDraft.value.contract))
    contractBaseline = pageBaseline; contractSessionId = crypto.randomUUID()
    contractConflicts.value = undefined
    if (confirm) {
      editingContract.value = false
      viewingSkeleton.value = true
      hasError.value = false
    }
    message.success(confirm ? '作品契约已确认' : '作品契约已保存')
  } catch (error) {
    // 设定变了就在契约页说明变了什么，并给出保存按钮，不只弹一句提示。
    if (!checkContractConflict()) message.error(errorText(error, '作品契约保存失败'))
  } finally {
    contractBusy.value = false
  }
}
function saveContract(contract: StoryContract) { return storeContract(contract, false) }
function confirmContract(contract: StoryContract) { return storeContract(contract, true) }

async function saveManualOutline() {
  if (!novel.value || !creationDraft.value || !contractConfirmed.value || contractBusy.value || generationBusy.value || !manualOutline.value.trim()) return
  contractBusy.value = true
  try {
    const text = sanitizeOutlineContent(manualOutline.value)
    if (!text) throw new Error('请填写有效的大纲内容')
    await editorWrite
    await commitCreation({ action: 'outline-candidate', content: text, source: 'author', importSkeleton: true }, manualBaseline || pageBaseline)
    await markEditorSaved(manualSessionId)
    streamContent.value = text
    isDone.value = true
    hasError.value = false
    message.success('大纲已保存，请核对故事骨架')
  } catch (error) { message.error(errorText(error, '大纲保存失败')) }
  finally { contractBusy.value = false }
}

function sanitizeOutlineContent(text: string): string {
  return text
    .replace(/<thinking[\s\S]*?<\/thinking>/gi, '')
    .replace(/<think[\s\S]*?<\/think>/gi, '')
    .replace(/<analysis[\s\S]*?<\/analysis>/gi, '')
    .replace(/<reasoning[\s\S]*?<\/reasoning>/gi, '')
    .replace(/<thinking[\s\S]*$/i, '')
    .replace(/<think[\s\S]*$/i, '')
    .replace(/<analysis[\s\S]*$/i, '')
    .replace(/<reasoning[\s\S]*$/i, '')
    .replace(/^\s*(?:thinking|analysis|reasoning)\s*[:：][\s\S]*?(?=\n#{1,3}\s|\n(?:一句话概括|推荐书名|小说简介|主线剧情走向|主要角色表|核心冲突|分卷建议|预估总字数|全书伏笔)|$)/gim, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function isOutlineComplete(text: string): boolean {
  const clean = sanitizeOutlineContent(text)
  const requiredPatterns = [
    /推荐书名/,
    /小说简介/,
    /主线剧情走向/,
    /主要角色表/,
    /核心冲突/,
    /分卷建议/,
    /预估总字数分配|总字数分配/,
    /全书伏笔|伏笔线|伏笔设计/,
  ]
  return requiredPatterns.every(pattern => pattern.test(clean))
}

async function selectSkeleton(skeletonId: string) {
  if (generationBusy.value || contractBusy.value) return
  if (skeletonDraft.value) { message.warning('请先保存当前作者版本，输入也已留在暂存记录中'); return }
  await actOnSkeleton({ action: 'skeleton', selectedId: skeletonId })
}
function editSkeleton(skeleton: PlotSkeleton) {
  if (generationBusy.value || contractBusy.value) return
  if (!skeletonDraft.value) { skeletonEditBaseline = pageBaseline; skeletonSessionId = crypto.randomUUID() }
  skeletonDraft.value = JSON.parse(JSON.stringify(skeleton))
}
async function saveSkeleton() {
  if (generationBusy.value || contractBusy.value) return
  const pending = skeletonDraft.value || skeletonOptions.value.find(item => item.id === selectedSkeletonId.value)
  if (!pending) return
  contractBusy.value = true
  try {
    await editorWrite
    const complete = skeletonCompletionIssues({ ...pending, complete: true }).length === 0
    await commitCreation({ action: 'skeleton', selectedId: pending.id, skeleton: { ...pending, complete }, authorComplete: complete }, skeletonDraft.value ? skeletonEditBaseline : pageBaseline)
    await markEditorSaved(skeletonSessionId)
    skeletonEditBaseline = pageBaseline; skeletonDraft.value = undefined
    hasError.value = false; message.success(complete ? '作者版本已保存，可以确认故事方向' : '未完成的作者版本已保存，补齐后才能确认')
  } catch (error) { hasError.value = true; errorMessage.value = safeAiErrorMessage(error); message.error(errorMessage.value) }
  finally { contractBusy.value = false }
}
async function actOnSkeleton(edit: CreationEdit) {
  if (generationBusy.value || contractBusy.value || acceptingOutline.value) return
  if (skeletonDraft.value) { message.warning('请先保存当前作者版本，再切换或添加候选'); return }
  contractBusy.value = true
  try { await editorWrite; await commitCreation(edit); hasError.value = false }
  catch (error) { hasError.value = true; errorMessage.value = safeAiErrorMessage(error); message.error(errorMessage.value) }
  finally { contractBusy.value = false }
}
function createSkeleton() { return actOnSkeleton({ action: 'new-skeleton' }) }
function mixSkeletons(sources: SkeletonSourceSelection[]) { return actOnSkeleton({ action: 'mix-skeleton', sources }) }
function restoreSkeleton(revisionId: string) { return actOnSkeleton({ action: 'restore-skeleton', revisionId }) }
function recoverSkeletonOutput(attemptId: string) { return actOnSkeleton({ action: 'recover-skeleton-output', attemptId }) }
async function confirmSkeleton() {
  if (!creationDraft.value || generationBusy.value || contractBusy.value) return
  if (skeletonDraft.value) { message.warning('请先明确保存作者版本'); return }
  contractBusy.value = true
  try {
    await editorWrite
    await commitCreation({ action: 'confirm-skeleton' })
    if (hasOutlineForDirection.value) {
      continueToOutline()
    } else {
      viewingSkeleton.value = true
      checkpointSurface('skeleton')
      await skeletonPicker.value?.showConfirmedComparison()
    }
    message.success('正式故事方向已确认')
  } catch (error) { message.error(safeAiErrorMessage(error, configStore.models.map(model => model.apiKey))) }
  finally { contractBusy.value = false }
}


// 生成中逐个方案先在页面出现：每个方案的 JSON 对象闭合后即可解析，不等整批返回。
let streamPreviewTimer: ReturnType<typeof setTimeout> | undefined
function previewStreamedSkeletons(run: SkeletonGenerationRun, output: string) {
  if (!novel.value) return
  run.chars = output.length
  try { run.previews = recoverPartialSkeletons(novel.value, output, new Date().toISOString()) }
  catch { /* 预览失败不影响原始输出的保存。 */ }
}
// 后台跑完的生成写入了新候选：刷新本页的设定基线，之后的操作不会被误判为「设定已变化」；
// 大纲是在页面离开期间完成的，就在这里接上结果并切到大纲页。
watch(generationBusy, (running, wasRunning) => {
  if (!wasRunning || running || initializing.value) return
  pageBaseline = reconstructionWorkspaceStore.captureCreationEditBaseline(novelId)
  const saved = creationDraft.value?.outlineCandidate
  if (!saved?.content || saved.content === streamContent.value) return
  streamContent.value = saved.content
  isDone.value = true
  viewingSkeleton.value = false
  if (saved.complete === false) { hasError.value = true; errorMessage.value = '大纲候选未完整生成，请编辑补齐后保存，或手动重新生成' }
})
async function requestSkeletonGeneration(mode: SkeletonGenerationAttempt['mode'] = 'generate', parentId?: string) {
  if (disposed || generationBusy.value || contractBusy.value || acceptingOutline.value) return
  if (!novel.value || !creationDraft.value || !contractConfirmed.value || editingContract.value) { message.warning('请先确认作品契约'); return }
  const configured = configStore.getModelForTask('outline')
  const model = configured ? { ...configured } : undefined
  if (!model) { message.warning('请先配置大纲模型；手写与混合方案无需模型'); return }
  let activity: AiActivity | undefined, attempt: SkeletonGenerationAttempt | undefined
  let checkpoint: Promise<void> = Promise.resolve(), checkpointError: unknown
  let timer: ReturnType<typeof setTimeout> | undefined
  let committed = false
  // 不挂到 abortController：离开页面只中断大纲生成，骨架生成继续。
  const controller = new AbortController()
  skeletonGenerationRuns.set(novelId, { previews: [], chars: 0, saving: false, controller: markRaw(controller) })
  const run = skeletonGenerationRuns.get(novelId)!
  const persistAttempt = () => {
    if (!attempt) return Promise.resolve()
    attempt.updatedAt = new Date().toISOString()
    checkpoint = queueAttempt(attempt)
    void checkpoint.catch(error => { checkpointError = error; controller.abort(new DOMException('输出暂存失败，已停止生成', 'AbortError')) })
    return checkpoint
  }
  try {
    activity = startAiActivity('生成故事骨架')
    hasError.value = false
    await editorWrite
    if (pageBaseline !== reconstructionWorkspaceStore.captureCreationEditBaseline(novelId)) throw new Error('作品设定或候选已变化，请核对当前设定后再发起请求；暂存输入仍保留')
    const parent = parentId ? creationDraft.value.skeletonAttempts?.find(item => item.id === parentId) : undefined
    if (mode !== 'generate' && !parent) throw new Error('原请求不存在')
    const messages = applySkillInstructions([
      { role: 'system', content: '你是长篇小说结构编辑，只输出严格 JSON。所有结果都是待作者确认的候选。' },
      { role: 'user', content: buildPlotSkeletonPrompt(creationDraft.value.contract, formatSettings(novel.value!)) },
    ], configStore.getSkillPrompt('planning'))
    if (parent && mode === 'continue') messages.push({ role: 'user', content: '下面是上次保留的部分输出。请参考已有方向补齐，重新输出完整可解析的 skeletons JSON 对象（包含所有字段和关键节点）。原输出仅作参考，仍须遵守本次作品契约。\n' + parent.output })
    const now = new Date().toISOString()
    attempt = { id: crypto.randomUUID(), parentAttemptId: parent?.id, mode, status: 'queued', baseline: pageBaseline, modelId: model.id,
      modelSettings: { modelName: model.modelName, maxTokens: model.maxTokens, temperature: model.temperature, topP: model.topP },
      messages, output: '', candidateIds: [], createdAt: now, updatedAt: now }
    await persistAttempt()
    controller.signal.throwIfAborted()
    if (attempt.baseline !== reconstructionWorkspaceStore.captureCreationEditBaseline(novelId)) throw new Error('请求准备期间设定变化，未发送请求')
    attempt.status = 'running'; await persistAttempt()
    controller.signal.throwIfAborted()
    if (attempt.baseline !== reconstructionWorkspaceStore.captureCreationEditBaseline(novelId)) throw new Error('请求发出前设定变化，未发送请求')
    const response = await callAI({ model: { ...model }, messages: attempt.messages, taskName: '生成故事骨架候选', activityParentId: activity.id,
      noAutomaticRetry: true, stream: true, signal: controller.signal, onChunk: chunk => {
        attempt!.output += chunk
        if (!streamPreviewTimer) streamPreviewTimer = setTimeout(() => {
          streamPreviewTimer = undefined
          previewStreamedSkeletons(run, attempt!.output)
        }, 250)
        if (!timer) timer = setTimeout(() => { timer = undefined; void persistAttempt().catch(() => undefined) }, 350)
      } })
    clearTimeout(streamPreviewTimer); streamPreviewTimer = undefined
    previewStreamedSkeletons(run, attempt.output || response.content)
    run.saving = true
    clearTimeout(timer); timer = undefined; await checkpoint
    if (checkpointError) throw checkpointError
    if (!attempt.output) attempt.output = response.content
    attempt.finishReason = response.finishReason
    let candidates: PlotSkeleton[]
    try { candidates = parsePlotSkeletonResponse(novel.value!, { ...response, content: attempt.output }, new Date().toISOString()) }
    catch (error) { attempt.error = safeAiErrorMessage(error); candidates = recoverPartialSkeletons(novel.value!, attempt.output, new Date().toISOString()) }
    const finished = !response.finishReason || response.finishReason === 'stop'
    const complete = candidates.length > 0 && candidates.every(item => item.complete !== false) && finished
    attempt.status = complete ? 'completed' : 'partial'
    await persistAttempt()
    controller.signal.throwIfAborted()
    // 逐个判断：某个候选缺字段时，其余完整的候选仍可直接确认，不必先保存作者版本。
    candidates = candidates.map((item, index) => ({ ...item, id: 'skeleton:' + attempt!.id + ':' + index,
      beats: item.beats.map((beat, beatIndex) => ({ ...beat, id: 'beat:' + attempt!.id + ':' + index + ':' + beatIndex })), complete: finished && item.complete !== false }))
    if (candidates.length) {
      try { await commitCreation({ action: 'skeleton-candidates', candidates, attemptId: attempt.id }, attempt.baseline); committed = true }
      catch (error) { attempt.status = 'conflict'; throw error }
    }
    if (!complete && !disposed) { hasError.value = true; errorMessage.value = incompleteOutputReason(response) + '已收到的内容都留着：可以在「版本与生成记录」里继续或重试，也可以手动补齐后保存。' }
  } catch (error) {
    if (attempt) {
      if (attempt.status !== 'conflict') attempt.status = controller.signal.aborted ? 'cancelled' : 'failed'
      attempt.error = safeAiErrorMessage(checkpointError || error, configStore.models.map(item => item.apiKey))
    }
    if (!disposed) { hasError.value = true; errorMessage.value = attempt?.error || safeAiErrorMessage(error) }
  } finally {
    clearTimeout(timer)
    try {
      await checkpoint.catch(() => undefined)
      if (attempt && !committed) await persistAttempt()
    } catch (error) { if (!disposed) { hasError.value = true; errorMessage.value = '输出保存未完成，请重试保存：' + safeAiErrorMessage(error) } }
    if (activity) finishAiActivity(activity, checkpointError)
    clearTimeout(streamPreviewTimer); streamPreviewTimer = undefined
    if (skeletonGenerationRuns.get(novelId) === run) skeletonGenerationRuns.delete(novelId)
    releaseDraftSaverIfIdle()
  }
}

async function startGenerate() {
  if (disposed || acceptingOutline.value || generationBusy.value || contractBusy.value) return
  if (!contractConfirmed.value || editingContract.value) { message.warning('请先确认作品契约'); return }
  if (!skeletonConfirmed.value) { message.warning('请先保存并确认一个故事骨架；生成新骨架请使用候选区按钮'); return }
  if (!novel.value) {
    message.error('找不到小说数据')
    return
  }
  if (pageBaseline !== reconstructionWorkspaceStore.captureCreationEditBaseline(novelId)) {
    message.warning('作品契约、规划或相关设定已经变化，请重新打开核对后再生成')
    return
  }

  const model = configStore.getModelForTask('outline')
  if (!model) {
    hasError.value = true
    errorMessage.value = '未配置 AI 模型，请先在设置页面添加模型配置。'
    return
  }

  editingOutline.value = false
  hasError.value = false
  errorMessage.value = ''
  const controller = new AbortController()
  outlineGenerationRuns.set(novelId, { text: '', controller: markRaw(controller) })
  const run = outlineGenerationRuns.get(novelId)!
  let generated = ''
  const outlineRequestDraftId = crypto.randomUUID()
  const requestBaseline = pageBaseline
  let outlineCheckpointTimer: ReturnType<typeof setTimeout> | undefined
  let outlineAccepted = false
  const saveOutlinePartial = () => queueEditorDraft({ id: outlineRequestDraftId, surface: 'outline', baseline: requestBaseline,
    manualOutline: '', outlineText: generated, savedAt: outlineAccepted ? new Date().toISOString() : undefined, updatedAt: new Date().toISOString() })
  let activity: AiActivity | undefined

  try {
    activity = startAiActivity('生成大纲')
    await editorWrite
    controller.signal.throwIfAborted()
    if (!skeletonConfirmed.value) return
    if (requestBaseline !== reconstructionWorkspaceStore.captureCreationEditBaseline(novelId)) throw new Error('生成前设定发生变化，请重新核对；原有输入已保留')
    const messages = buildOutlinePrompt(novel.value, creationDraft.value)
    messages.push({ role: 'user', content: buildConfirmedSkeletonConstraint(creationDraft.value!) })
    const response = await callAI({
      model, skillTask: 'planning', novelId, messages, stream: true, noAutomaticRetry: true,
      signal: controller.signal,
      activityParentId: activity.id,
      onChunk: chunk => {
        generated += chunk
        run.text = generated
        if (!outlineCheckpointTimer) outlineCheckpointTimer = setTimeout(() => {
          outlineCheckpointTimer = undefined
          void saveOutlinePartial().catch(() => controller.abort())
        }, 350)
      },
    })
    controller.signal.throwIfAborted()
    const text = sanitizeOutlineContent(generated || response.content)
    if (!text) throw new Error('大纲未返回可用正文（' + structuredOutputDiagnostic(response) + '）')
    const complete = (!response.finishReason || response.finishReason === 'stop') && isOutlineComplete(text)
    await commitCreation({ action: 'outline-candidate', content: text, source: 'model', complete }, requestBaseline)
    outlineAccepted = complete
    streamContent.value = text
    isDone.value = true
    // 离开页面后完成的也记下停在大纲页，回来直接看到结果。
    continueToOutline()
    if (!complete && !disposed) {
      hasError.value = true
      errorMessage.value = (incompleteOutputReason(response) || '大纲还没有写全。') + '写好的部分已经留下，可以编辑补齐后保存，或重新生成。'
    }


  } catch (err: any) {
    if (err.name === 'AbortError' || disposed) return
    hasError.value = true
    errorMessage.value = safeAiErrorMessage(err, configStore.models.map(model => model.apiKey)) || '生成失败，请检查 API 配置'
  } finally {
    clearTimeout(outlineCheckpointTimer)
    if (generated) {
      try { await saveOutlinePartial() }
      catch (error) { if (!disposed) { hasError.value = true; errorMessage.value = '这部分大纲还没保存成功：' + safeAiErrorMessage(error) } }
    }
    if (activity) finishAiActivity(activity)
    if (outlineGenerationRuns.get(novelId) === run) outlineGenerationRuns.delete(novelId)
    releaseDraftSaverIfIdle()
  }
}

function regenerate() {
  startGenerate()
}

function startOutlineEdit() {
  if (acceptingOutline.value || generationBusy.value || contractBusy.value) return
  pageBaseline = reconstructionWorkspaceStore.captureCreationEditBaseline(novelId)
  editorSessionId = crypto.randomUUID(); editorBaseline = pageBaseline
  outlineDraft.value = creationDraft.value?.outlineCandidate?.content || novel.value?.outline || visibleOutlineContent.value
  editingOutline.value = true
}

async function saveOutlineEdit() {
  if (contractBusy.value || acceptingOutline.value || generationBusy.value) return
  const text = sanitizeOutlineContent(outlineDraft.value)
  if (!text) return
  contractBusy.value = true
  try {
    await editorWrite
    await commitCreation({ action: 'outline-candidate', content: text, source: 'author' }, editorBaseline || pageBaseline)
    await markEditorSaved(editorSessionId)
    hasError.value = false
    streamContent.value = text
    editingOutline.value = false
    message.success('大纲已保存，分卷将使用修改后的内容')
  } catch (error) { message.error(errorText(error, '大纲保存失败')) }
  finally { contractBusy.value = false }
}

async function acceptOutline() {
  if (acceptingOutline.value || generationBusy.value || contractBusy.value || editingOutline.value || editingContract.value || !visibleOutlineContent.value) return
  // 选好或改好的书名还没点「保存书名」时一起存下；没存成就留在这一页。
  const title = bookTitleInput.value?.trim()
  if (title && title !== creationDraft.value?.contract.title && !await saveOutlineTitle()) return
  acceptingOutline.value = true
  try {
    await commitCreation({ action: 'accept-outline', content: visibleOutlineContent.value })
    await router.push({ path: '/generate/' + novelId, query: { step: 'volumes' } })
  } catch (error) { message.error(safeAiErrorMessage(error, configStore.models.map(model => model.apiKey))) }
  finally { acceptingOutline.value = false }
}

onMounted(async () => {
  try {
    await reconstructionWorkspaceStore.hydrateFromPersistence(novelId)
    pageBaseline = reconstructionWorkspaceStore.captureCreationEditBaseline(novelId)
    await commitCreation({ action: 'initialize' })
    const surface = resolveCreationSurface(creationDraft.value)
    viewingSkeleton.value = surface === 'skeleton'
    editingContract.value = surface === 'contract' && contractConfirmed.value
    if (!activeAiCount.value) for (const prior of creationDraft.value?.skeletonAttempts || []) {
      if (prior.status === 'queued' || prior.status === 'running') await queueAttempt({ ...prior, status: 'interrupted',
        error: '上次请求未完成，保留已存输出；可以选择继续或重试。', updatedAt: new Date().toISOString() })
    }
    const saved = creationDraft.value?.outlineCandidate
    const text = saved?.content || (route.query.regenerate !== '1' ? novel.value?.outline : '')
    if (text) { streamContent.value = text; isDone.value = true }
    if (saved?.complete === false) {
      hasError.value = true
      errorMessage.value = '已恢复未完整的大纲候选，请编辑补齐后保存，或手动重新生成'
    }
    // Reopening never starts a new paid request; use an explicit generation action.
    const editors = creationDraft.value?.editorDrafts?.filter(item => !item.savedAt) || []
    const contractEditor = creationDraft.value?.editorDrafts?.filter(item => item.surface === 'contract').slice(-1)[0]
    if (contractEditor?.savedAt && contractEditor.exploration) contractExploration.value = JSON.parse(JSON.stringify(contractEditor.exploration))
    if (contractEditor && !contractEditor.savedAt && surface === 'contract') {
      restoreEditorDraft(contractEditor, false)
      if (contractUnedited()) startFromSavedContract()
    }
    // 探索对话还在后台回复：显示正在写的那份，不把它标成「中断」。
    const liveExploration = contractExplorationRuns.get(novelId)
    if (liveExploration) contractExploration.value = JSON.parse(JSON.stringify(liveExploration.state))
    for (const surface of ['skeleton', 'manual-outline', 'outline'] as const) {
      // 后台还在生成大纲时，它的阶段输出也暂存在这里，不当作作者的未保存修改恢复。
      if (surface === 'outline' && outlineGeneration.value) continue
      const editor = editors.filter(item => item.surface === surface || !item.surface).slice(-1)[0]
      if (editor && (editor.skeleton || editor.manualOutline || editor.outlineText && editor.outlineText !== text)) restoreEditorDraft(editor, false)
    }
    // An imported outline only pre-fills the author's manual path; saving it is still an explicit candidate action.
    const imported = creationDraft.value?.initialInput?.outline?.text
    if (imported && !text && !manualOutline.value) manualOutline.value = imported
    const upstream = route.query.upstream
    if (upstream === 'contract') editingContract.value = contractConfirmed.value
    else if (upstream === 'skeleton') { editingContract.value = false; viewingSkeleton.value = true; checkpointSurface('skeleton') }
    else if (upstream === 'outline' && contractConfirmed.value && skeletonConfirmed.value) {
      editingContract.value = false; viewingSkeleton.value = false; isDone.value = true; checkpointSurface('outline')
    }
    editorReady = true
  } catch (error) { message.warning('创作草稿读取失败：' + safeAiErrorMessage(error, configStore.models.map(model => model.apiKey))) }
  finally { initializing.value = false }
})
onUnmounted(() => {
  disposed = true
  titleRequest?.abort()
  if (!pendingSurface && !pendingEditors.size && !pendingAttempts.size && !generationBusy.value && !contractExploring.value) unregisterDraftSaver()
})

</script>

<style scoped>
.outline-title-options { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 8px; width: 100%; }
.outline-title-options button {
  width: 100%; height: auto; padding: 8px 10px; text-align: left;
  white-space: normal; overflow-wrap: anywhere;
}
.outline-title-options button:has(small) { display: flex; align-items: flex-start; flex-direction: column; gap: 3px; }
.outline-title-options small { color: var(--ink-3); font-size: 12px; line-height: 1.45; white-space: normal; }
.generate-header-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; width: 100%; flex-wrap: wrap; }
.drawer-toggle { display: inline-flex; align-items: center; gap: 6px; }
.drawer-badge { padding: 1px 6px; border-radius: 999px; background: var(--zhu-soft); color: var(--zhu); font-size: 12px; font-weight: 600; }
.direction-drawer { width: 100%; max-width: 1160px; display: grid; gap: 12px; padding: 16px 18px; box-sizing: border-box; border-color: var(--line-2); }
.drawer-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.drawer-head-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.confirmed-pill { display: inline-block; margin-bottom: 4px; padding: 1px 7px; border-radius: 4px; background: var(--zhu-solid); color: var(--on-solid); font-size: 12px; font-weight: 600; }
.zhu-outline { border-color: var(--zhu); color: var(--zhu); background: var(--paper); flex-shrink: 0; }
.zhu-outline:hover:not(:disabled) { background: var(--zhu-soft); }

.recovery-panel { width:100%; max-width:1100px; padding:20px; box-sizing:border-box; }
.recovery-panel button { margin:6px; }
.manual-outline { width: 100%; max-width: 1000px; box-sizing: border-box; padding: 24px; }
.manual-outline p { color: var(--ink-2); line-height: 1.8; }
.manual-outline > .m-btn { margin-top: 16px; }

.generate-hint {
  font-size: 14px;
  color: var(--ink-3);
}

.generate-error {
  font-size: 14px;
  color: var(--zhu);
}

/* 脉冲动画 */

.pulse-ring {
  position: absolute;
  width: 100%;
  height: 100%;
  border-radius: 50%;
  border: 2px solid var(--zhu);
  opacity: 0;
  animation: pulse 2s ease-out infinite;
}

.delay-1 { animation-delay: 1s; }

@keyframes pulse {
  0% { transform: scale(0.5); opacity: 0.6; }
  100% { transform: scale(1.5); opacity: 0; }
}

.animation-done .pulse-ring {
  animation: none;
  opacity: 0;
}

.ai-icon {
  font-size: 40px;
  z-index: 1;
  animation: bob 2s ease-in-out infinite;
}

.animation-done .ai-icon {
  animation: none;
}

@keyframes bob {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(-6px); }
}

/* 输出区域 */
.output-container {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 880px;
  flex: 1 1 auto;
  min-height: 180px;
  max-height: none;
  overflow: hidden;
  padding: 0;
  margin-bottom: 0;
  position: relative;
}

.outline-output-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 28px 32px;
}

.output-content {
  font-size: 15px;
  line-height: 1.85;
  color: var(--ink);
  max-width: 720px;
  margin: 0 auto;
}

.output-content :deep(h2) {
  font-family: var(--f-serif);
  font-size: 21px;
  font-weight: 600;
  margin: 24px 0 12px;
  color: var(--zhu);
}

.output-content :deep(h3) {
  font-size: 17px;
  margin: 16px 0 8px;
  color: var(--ink);
}

.output-content :deep(h4) {
  font-size: 15px;
  margin: 12px 0 6px;
}

.output-content :deep(strong) {
  color: var(--zhu);
}

.output-content :deep(li) {
  margin-left: 20px;
  margin-bottom: 4px;
}

.typing-cursor {
  display: inline;
  color: var(--zhu);
  animation: blink 0.8s infinite;
  font-size: 18px;
}

@keyframes blink {
  0%, 100% { opacity: 1; }
  50% { opacity: 0; }
}

/* 操作按钮 */
.generate-actions {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  align-items: center;
  gap: 8px;
  width: 100%;
  max-width: none;
  padding: 10px 14px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--paper);
}
.outline-edit-toolbar {
  flex: 0 0 auto;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  padding: 16px 32px;
  border-bottom: 1px solid var(--line-2);
  background: var(--paper);
}
.outline-edit-status { flex: 1; min-width: 160px; font-size: 12px; color: var(--ink-2); }

.title-picker {
  width: 100%;
  max-width: none;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  text-align: left;
}

.title-picker-header {
  display: flex;
  align-items: baseline;
  gap: 10px;
}

.title-picker-header span {
  font-size: 12px;
  color: var(--ink-3);
}

.title-options {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  max-height: 92px;
  overflow-y: auto;
  padding-right: 2px;
}

.title-option {
  padding: 6px 12px;
  border: 1px solid var(--line);
  border-radius: var(--r-s);
  background: var(--desk);
  color: var(--ink-2);
  cursor: pointer;
}

.title-option:hover,
.title-option.active {
  border-color: var(--zhu);
  color: var(--zhu);
  background: var(--zhu-soft);
}

.skeleton-candidates { width: 100%; max-width: none; padding: 18px 20px; text-align: left; }
.skeleton-candidates-header { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
.skeleton-candidates-header h3 { margin: 0; font: 600 20px var(--f-serif); }
.skeleton-candidates-header p { margin: 6px 0 0; color: var(--ink-3); font-size: 13px; }
.skeleton-candidates-header > span { color: var(--ink-3); font-size: 12px; }
.skeleton-candidate-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; margin-top: 14px; }
.skeleton-card { display: grid; gap: 8px; padding: 14px; border: 1px solid var(--line); border-radius: var(--r-m); background: var(--desk); color: var(--ink); text-align: left; cursor: pointer; }
.skeleton-card:hover, .skeleton-card.active { border-color: var(--zhu); background: var(--zhu-soft); }
.skeleton-card strong { font: 600 16px var(--f-serif); }
.skeleton-card span, .skeleton-card small { color: var(--ink-2); line-height: 1.6; }

.no-config-hint {
  width: 100%;
  max-width: 500px;
  margin-top: var(--space-xl);
}
.no-config-card { display: grid; justify-items: start; gap: 8px; padding: 14px 16px; border: 1px solid var(--jin); border-radius: 8px; background: var(--jin-soft); color: var(--ink); }
.no-config-card strong { display: inline-flex; align-items: center; gap: 6px; color: var(--jin); }
.no-config-card p { margin: 0; color: var(--ink-2); line-height: 1.7; }

@media (max-height: 720px) {
  .generate-page {
    padding: var(--space-md);
    gap: var(--space-md);
  }

  .generate-animation {
    width: 56px;
    height: 56px;
    margin-bottom: 10px;
  }

  .ai-icon {
    font-size: 30px;
  }

  .generate-header h2 {
    font-size: 18px;
    margin-bottom: 4px;
  }

  .generate-hint,
  .generate-error {
    font-size: 13px;
  }

  .output-container {
    min-height: 140px;
  }

  .generate-actions {
    gap: 8px;
    padding: 8px;
  }

  .title-picker {
    padding: 10px;
    gap: 8px;
  }

  .title-options {
    max-height: 72px;
  }

  .title-option {
    padding: 4px 10px;
  }
}

@media (max-width: 768px) {
  .generate-page { padding: 20px; }
  .outline-output-scroll { padding: 20px 24px; }
  .outline-edit-toolbar { padding: 12px 24px; }
  .generate-actions { padding: 12px; gap: 10px; }
  .title-picker-header { flex-direction: column; gap: 4px; }
}
@media (max-width: 390px) {
  .generate-page { padding: 16px; }
  .outline-output-scroll { padding: 16px 20px; }
  .outline-edit-toolbar { padding: 10px 20px; }
  .generate-actions { align-items: stretch; }
  .generate-actions .m-btn { flex: 1 1 100%; }
}
.outline-ready .generate-animation { display: none; }
.generate-ready-hint { color: var(--ink-2); margin-top: 12px; font-size: 15px; }
.outline-ready .outline-output-scroll { max-height: none; padding: 24px 32px; }
.outline-ready .output-content { padding: 0; font-size: 15px; line-height: 1.9; }
.outline-edit-toolbar h3 { margin-right: auto; font: 600 24px var(--f-serif); }
.outline-edit-toolbar h3 span { display: inline-block; margin-left: 8px; padding: 3px 8px; color: var(--qing); background: var(--hover); font: 12px var(--f-ui); }
.outline-ready .title-picker { width: 100%; padding: 0; box-shadow: none; border: 0; }
.outline-ready .title-picker-header { flex-direction: column; align-items: flex-start; gap: 8px; margin-bottom: 24px; }
.outline-ready .title-picker-header strong { font: 600 28px var(--f-serif); }
.outline-ready .title-options { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; max-height: 360px; margin-bottom: 24px; }
.outline-ready .title-option { padding: 16px; text-align: left; font: 600 20px var(--f-serif); }
.outline-ready .generate-actions > .m-btn:last-child { order: 1; }
.outline-ready .generate-actions > .m-btn:nth-last-child(2) { order: 2; }
@media (max-width: 900px) { .generate-page.outline-ready { grid-template-columns: minmax(0, 1fr); padding: 24px; } .outline-ready .generate-header { grid-template-columns: minmax(0, 1fr); gap: 12px; } }
@media (max-width: 550px) { .generate-page.outline-ready { padding: 20px 16px; } .outline-ready .generate-header h2 { font-size: 30px; } .outline-ready .outline-output-scroll { padding: 20px; } .outline-ready .generate-actions { padding: 20px; } .outline-edit-toolbar h3 { font-size: 20px; } }
.generate-page {
  flex: 1;
  min-height: 0;
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 10px;
  overflow: hidden;
  padding: 0;
  color: var(--ink);
}
.generate-header { flex: none; text-align: left; }
.generate-header-row { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.generate-header h2 { margin: 0; color: var(--ink); font: 600 22px/1.3 var(--f-serif); }
.structured-plan-status { font-size: 12.5px; margin: 3px 0 0; color: var(--ink-3); }
.head-links { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.drawer-tag.qing { margin-left: 4px; padding: 0 6px; border-radius: 4px; background: var(--qing-soft); color: var(--qing); font-size: 12px; font-weight: 600; }
.drawer-badge { margin-left: 4px; min-width: 17px; height: 17px; padding: 0 5px; border-radius: 9px; background: var(--panel-2); color: var(--ink-3); font: 600 12px/17px var(--f-num); display: inline-grid; place-items: center; }
.m-btn.warn { border-color: color-mix(in srgb, var(--jin), transparent 55%); color: var(--jin); background: var(--jin-soft); }
.m-btn.zhu-outline { border-color: var(--zhu); color: var(--zhu); background: var(--paper); font-weight: 600; }
.m-btn.zhu-outline:hover:not(:disabled) { background: var(--zhu-soft); }

.generate-page { position: relative; }
.outline-wait {
  position: absolute;
  inset: 0;
  z-index: 20;
  display: grid;
  place-items: center;
  padding: 24px;
  background: color-mix(in srgb, var(--paper) 62%, transparent);
}
.outline-wait-card {
  display: grid;
  justify-items: center;
  gap: 10px;
  width: min(360px, 100%);
  padding: 22px 24px 18px;
  border: 1px solid var(--line-2);
  border-radius: 10px;
  background: var(--paper);
  box-shadow: 0 12px 32px color-mix(in srgb, var(--ink) 14%, transparent);
  text-align: center;
}
.outline-wait-title { display: inline-flex; align-items: center; gap: 10px; margin: 0; font: 600 17px var(--f-serif); color: var(--ink); }
.outline-wait-spin { width: 18px; height: 18px; flex: none; border-radius: 50%; border: 2px solid var(--line-2); border-top-color: var(--zhu); animation: spin .9s linear infinite; }
.outline-wait-hint { margin: 0; color: var(--ink-3); font-size: 13px; line-height: 1.6; }
@media (prefers-reduced-motion: reduce) { .outline-wait-spin { animation-duration: 2.4s; } }

.skeleton-start { flex: 1; min-height: 0; overflow: auto; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 22px; padding: 12px 4px 20px; }
.skeleton-start-head { text-align: center; }
.skeleton-start-head h3 { margin: 0 0 8px; font: 600 22px var(--f-serif); letter-spacing: .06em; }
.skeleton-start-head p { margin: 0; color: var(--ink-3); font-size: 13px; }
.skeleton-start-cards { width: 100%; max-width: 1040px; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; align-items: stretch; }
.start-card { display: flex; flex-direction: column; align-items: flex-start; gap: 10px; padding: 18px; border: 1px solid var(--line); border-radius: 10px; background: var(--paper); box-sizing: border-box; min-width: 0; }
.start-card.recommended { border-color: var(--zhu-mid, var(--zhu)); box-shadow: 0 0 0 1px var(--zhu-soft); }
.start-card h4 { display: flex; align-items: center; gap: 6px; margin: 0; font: 600 15px var(--f-serif); }
.start-card p { margin: 0; color: var(--ink-3); font-size: 13px; line-height: 1.7; }
.start-card > .m-btn { margin-top: auto; }
.start-card.manual-outline.recommended { order: -1; }
.start-card.manual-outline { max-width: none; padding: 18px; }
.start-card.manual-outline p { color: var(--ink-3); line-height: 1.7; }
.start-card.manual-outline > .m-btn { margin-top: 0; }
.start-tag { padding: 1px 7px; border-radius: 4px; background: var(--zhu-soft); color: var(--zhu); font: 600 12px var(--f-ui); }
.skeleton-start-status { display: flex; align-items: center; gap: 8px; margin: 0; color: var(--ink-3); font-size: 13px; }
.skeleton-start-status i { width: 7px; height: 7px; border-radius: 50%; background: var(--ink-4); }
@media (max-width: 900px) { .skeleton-start { justify-content: flex-start; } .skeleton-start-cards { grid-template-columns: minmax(0, 1fr); } }

/* 大纲候选单独成页 */
.outline-stage { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr) auto; gap: 10px; }
.dir-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 9px 14px;
  border: 1px solid var(--zhu);
  border-radius: 12px;
  background: var(--paper);
  box-shadow: 0 0 0 1px var(--zhu), 0 0 0 4px var(--zhu-soft);
}
.dir-seal { width: 30px; height: 30px; flex: none; border-radius: 7px; display: grid; place-items: center; background: var(--zhu-solid); color: var(--on-solid); font: 600 15px/1 var(--f-kai); }
.dir-info { flex: 1; min-width: 0; }
.dir-title-row { display: flex; align-items: center; gap: 8px; }
.dir-title-row h3 { margin: 0; font: 600 15px/1.3 var(--f-serif); }
.confirmed-pill { padding: 1px 7px; border-radius: 4px; background: var(--zhu-solid); color: var(--on-solid); font-size: 12px; font-weight: 600; }
.dir-info p { margin: 2px 0 0; color: var(--ink-2); font: 13px/1.5 var(--f-serif); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

.ol-grid { min-height: 0; display: grid; grid-template-columns: 176px minmax(0, 1fr) 250px; gap: 12px; }
.ol-toc, .ol-doc, .ol-side { min-height: 0; border: 1px solid var(--line); border-radius: 12px; background: var(--paper); box-shadow: var(--shadow-1); overflow: hidden; display: flex; flex-direction: column; }
.ol-toc { padding: 10px 8px; overflow: auto; }
.ol-toc h3, .ol-side h3 { margin: 2px 6px 8px; color: var(--ink-3); font-size: 12px; font-weight: 600; }
.ol-toc button { display: flex; align-items: center; gap: 8px; width: 100%; padding: 6px; border-radius: 6px; font-size: 12.5px; color: var(--ink-2); text-align: left; }
.ol-toc button:hover { background: var(--panel); }
.tick { width: 16px; height: 16px; flex: none; border-radius: 50%; border: 1.5px solid var(--line-2); display: grid; place-items: center; font-size: 11px; color: transparent; }
.tick.done { border-color: var(--qing); background: var(--qing); color: var(--on-tone); }
.tick.doing { border-color: var(--jin); border-top-color: transparent; animation: spin .9s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.ol-doc .outline-edit-toolbar { padding: 10px 16px; border-bottom: 1px solid var(--line); display: flex; align-items: center; gap: 8px; flex: none; }
.ol-doc .outline-edit-toolbar h3 { margin: 0 auto 0 0; font: 600 16px var(--f-serif); }
.ol-doc .outline-output-scroll { flex: 1; min-height: 0; overflow: auto; padding: 18px clamp(16px, 3vw, 36px) 28px; max-height: none; }
.ol-side { padding: 12px; overflow: auto; gap: 8px; }
.side-current-title { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.side-current-title strong { color: var(--ink); overflow-wrap: anywhere; }
.outline-book-title { display: grid; gap: 8px; }
.outline-book-title-actions { display: flex; justify-content: flex-end; gap: 6px; }
.ol-side .outline-title-options { display: grid; gap: 8px; }
.title-opt { display: grid; gap: 2px; padding: 9px 10px; border: 1px solid var(--line); border-radius: 9px; background: var(--paper); text-align: left; cursor: pointer; }
.title-opt:hover, .title-opt[aria-pressed="true"] { border-color: var(--zhu); background: var(--zhu-soft); }
.title-opt strong { font: 600 14px/1.4 var(--f-serif); color: var(--ink); }
.title-opt small { color: var(--ink-3); font-size: 12px; line-height: 1.45; }
.side-err { margin: 0; font-size: 12px; color: var(--zhu); }

.ol-footer { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 52px; padding: 8px 12px 8px 16px; border: 1px solid var(--line); border-radius: 12px; background: var(--panel); }
.ol-footer-status { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; font-size: 13px; color: var(--ink-2); }
.ol-footer-status .lamp { width: 8px; height: 8px; border-radius: 50%; background: var(--ink-4); }
.ol-footer-status .lamp.ok { background: var(--qing); }
.ol-footer-status .lamp.warn { background: var(--jin); }
.ol-checks { display: flex; gap: 4px; }
.ol-checks span { width: 8px; height: 8px; border-radius: 2px; background: var(--line-2); }
.ol-checks span.ok { background: var(--qing); }
.ol-footer-acts { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }

/* 右侧滑出抽屉 */
.drawer-scrim { position: fixed; inset: 0; z-index: 600; background: var(--scrim); display: flex; justify-content: flex-end; }
.direction-drawer { width: min(460px, 92vw); height: 100%; display: grid; grid-template-rows: auto auto minmax(0, 1fr); background: var(--paper); border-left: 1px solid var(--line); box-shadow: var(--shadow-3); }
.drawer-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 14px 16px 10px; border-bottom: 1px solid var(--line); }
.drawer-head h3 { margin: 0; font: 600 17px var(--f-serif); }
.drawer-head-actions { display: flex; gap: 6px; }
.drawer-tabs { display: flex; gap: 4px; padding: 8px 16px; border-bottom: 1px solid var(--line); background: var(--panel); overflow-x: auto; }
.drawer-tabs button { padding: 4px 10px; border-radius: 6px; font-size: 12px; color: var(--ink-3); white-space: nowrap; }
.drawer-tabs button[aria-selected="true"] { background: var(--paper); color: var(--zhu); font-weight: 600; box-shadow: var(--shadow-1); }
.drawer-body { overflow: auto; padding: 12px 16px 24px; display: grid; align-content: start; gap: 10px; }
.drawer-contract-kv .kv { display: grid; grid-template-columns: 84px minmax(0, 1fr); gap: 8px; padding: 8px 0; border-bottom: 1px solid var(--line); font-size: 13px; }
.drawer-contract-kv .kv b { color: var(--ink-3); font-size: 12px; }
.recovery-panel { display: grid; gap: 8px; }
:deep(.paper-panel) { border-color: var(--line); border-radius: 10px; background: var(--paper); color: var(--ink); }

@media (max-width: 960px) {
  .ol-grid { grid-template-columns: minmax(0, 1fr) minmax(165px, 32%); }
  .ol-toc { display: none; }
}
@media (max-width: 760px) {
  .generate-page { overflow: visible; }
  .ol-grid { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(240px, auto) auto; }
  .ol-doc { max-height: min(480px, 60vh); }
  .ol-side { max-height: min(240px, 40vh); }
  .ol-footer { flex-wrap: wrap; }
}

</style>
