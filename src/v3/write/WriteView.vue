<template>
  <Teleport defer to="#v3-crumb">
    <router-link v-if="session.novel.value" class="crumb-link" to="/" :title="session.novel.value.title">《{{ session.novel.value.title }}》</router-link>
    <template v-if="currentGroup"><span class="crumb-sep crumb-volume-sep">/</span><span class="crumb-volume" :title="currentGroup.label">{{ currentGroup.label }}</span></template>
    <template v-if="session.chapter.value"><span class="crumb-sep">/</span><span class="crumb-b" :title="session.title.value">第{{ session.chapter.value.chapterIndex + 1 }}章 {{ chapterTitleForDisplay(session.title.value, session.chapter.value.chapterIndex) }}</span></template>
  </Teleport>
  <Teleport defer to="#v3-tools">
    <div v-if="session.chapter.value" ref="finishControl" class="finish-wrap" @keydown.esc.stop.prevent="closeFinish">
      <button type="button" class="m-btn zhu top-gate-btn finish-btn" data-guide="write.finalize" aria-haspopup="dialog" :aria-expanded="finishOpen"
        @click="toggleFinish"><V3Icon name="stamp" size="s" />完成本章<span class="finish-next">{{ finishStep.label }}</span></button>
      <section v-if="finishOpen" class="finish-pop" role="dialog" aria-label="完成本章">
        <header><h3>完成本章</h3><small>第 {{ (session.chapter.value?.chapterIndex ?? 0) + 1 }} 章 · {{ chapterTitleForDisplay(session.title.value, session.chapter.value?.chapterIndex ?? 0) }}</small></header>
        <div class="finish-track" aria-label="本章进度">
          <template v-for="(item, index) in WORKFLOW_STEPS" :key="item.status">
            <i v-if="index" aria-hidden="true" />
            <span :class="{ done: index < workflowIndex, cur: index === workflowIndex }" :aria-current="index === workflowIndex ? 'step' : undefined">
              <V3Icon v-if="index < workflowIndex" name="check" size="s" />{{ item.label }}</span>
          </template>
        </div>
        <ol class="finish-steps">
          <li :class="finishRowClass(0)"><span class="no"><V3Icon v-if="finishStep.index > 0" name="check" size="s" /><template v-else>1</template></span>
            <b>全章审校</b><p>检查人物、设定、时间和前后文有没有对不上的地方。<span class="finish-detail">{{ deskReview.detail }}</span></p>
            <button type="button" class="m-btn xs" :class="{ zhu: finishStep.index === 0 }" :disabled="busy || locked || !session.content.value.trim()"
              @click="closeFinish(); reviewChapter()">{{ ai.reviewBusy.value ? '审校中…' : session.latestReview.value ? '重新审校' : '开始审校' }}</button></li>
          <li :class="finishRowClass(1)"><span class="no"><V3Icon v-if="finishStep.index > 1" name="check" size="s" /><template v-else>2</template></span>
            <b>处理审校意见</b><p>{{ openFindings.length ? `还有 ${openFindings.length} 条意见，在右栏「审校」逐条采纳或不用。` : '审校之后，在右栏「审校」逐条采纳或不用。' }}</p>
            <button type="button" class="m-btn xs" :class="{ zhu: finishStep.index === 1 }" @click="closeFinish(); showDesk('review')">去处理</button></li>
          <li :class="finishRowClass(2)"><span class="no"><V3Icon v-if="finishStep.index > 2" name="check" size="s" /><template v-else>3</template></span>
            <b>{{ primaryLabel === '完成本章' ? '完成核对' : '定稿核对' }}</b><p>确认本章带来的人物、伏笔、时间变化，然后{{ primaryLabel === '完成本章' ? '完成本章' : '定稿' }}。<span v-if="currentPendingCanon?.total" class="finish-detail finish-canon">{{ currentPendingCanon.summary }}</span></p>
            <button type="button" class="m-btn xs" :class="{ zhu: finishStep.index === 2 }" :disabled="busy || !session.workflow.value?.primary || locked"
              @click="closeFinish(); openCompletionWithGuide()">打开核对</button></li>
        </ol>
        <p v-if="locked" class="finish-note"><V3Icon name="lock" size="s" />本章已锁定，正文只读。</p>
      </section>
    </div>
    <GuideBeacon :visible="writeBeacons.includes('write.finalize')" beacon-id="write.finalize" />
    <span class="top-sep" aria-hidden="true" />
    <div class="mode-wrap">
      <div class="m-seg" role="group" aria-label="写作模式">
        <button type="button" :class="{ on: session.novel.value?.writingMode !== 'ai' }" :disabled="busy" @click="setMode('manual')">主笔</button>
        <button type="button" :class="{ on: session.novel.value?.writingMode === 'ai' }" :disabled="busy" @click="setMode('ai')">协作</button>
        <button type="button" :disabled="busy" @click="openAuto">自动</button>
      </div>
      <button type="button" class="m-ibtn mode-info" data-guide="write.mode" aria-label="三种写作模式的区别" :aria-expanded="modeInfoOpen" @click="toggleModeInfo"><V3Icon name="info" size="s" /></button>
      <GuideBeacon :visible="writeBeacons.includes('write.mode')" beacon-id="write.mode" />
      <div class="mode-pop" :class="{ open: modeInfoOpen }" role="tooltip">
        <strong>写作模式 · 区别在于谁来写正文</strong>
        <div><b>主笔</b><p>你写正文，AI 提供批注、检索、选区候选与审校。</p></div>
        <div><b>协作</b><p>你确认章纲，AI 提供候选稿。</p></div>
        <div><b>自动</b><p>在运行中心设置章节范围、预算和检查点。</p></div>
        <small><V3Icon name="lock" size="s" />AI 正文先是候选；故事变化需逐条确认后入典。</small>
      </div>
    </div>
  </Teleport>
  <Teleport defer to="#v3-view-tools">
    <button v-if="session.novel.value" type="button" class="m-btn sm" :disabled="busy" @click="bookStyleOpen = true"
      :title="session.novel.value.writingStyle.styleBinding?.name || '设置本书文风'">当前文风<span v-if="session.novel.value.writingStyle.styleBinding"> · {{ session.novel.value.writingStyle.styleBinding.name }}</span></button>
    <button v-if="session.novel.value" type="button" class="m-btn sm" :disabled="busy" title="选择本书使用哪些写作技能" @click="bookSkillsOpen = true">写作技能</button>
    <button type="button" class="m-ibtn" :class="{ 'view-on': sideOpen && !focused }" title="目录" aria-label="切换目录" :aria-pressed="sideOpen && !focused" @click="toggleSide"><V3Icon name="sideL" /></button>
    <button type="button" class="m-ibtn" :class="{ 'view-on': deskOpen && !focused }" title="案头" aria-label="切换案头" :aria-pressed="deskOpen && !focused" @click="toggleDesk"><V3Icon name="sideR" /></button>
    <button type="button" class="m-ibtn" :class="{ 'view-on': focused }" title="专注（Esc 退出）" aria-label="切换专注模式" :aria-pressed="focused" @click="focused = !focused"><V3Icon name="expand" /></button>
  </Teleport>
  <Teleport defer to="#v3-status">
    <!-- 正文已保存时只留外壳右侧的「已保存」；有改动时这里出现，点一下保存 -->
    <button v-if="session.chapter.value && (!session.saved.value || session.saving.value)" type="button" class="status-it status-save" data-guide="write.save" :disabled="session.saving.value || locked"
      title="保存正文（Ctrl+S）" aria-label="保存正文" @click="save"><i class="warn" />{{ session.saving.value ? '正文保存中…' : '正文未保存 · 点此保存' }}</button>
    <span v-if="ai.statusText.value" class="status-it status-note" :title="ai.statusText.value">{{ ai.statusText.value }}</span>
    <GuideBeacon :visible="writeBeacons.includes('write.type')" beacon-id="write.type" />
    <GuideBeacon :visible="writeBeacons.includes('write.margin')" beacon-id="write.margin" />
    <GuideBeacon :visible="writeBeacons.includes('write.candidate')" beacon-id="write.candidate" />
  </Teleport>

  <QuickNotesDialog v-model:show="quickNotesOpen" :novel-id="novelId" />
  <div v-if="session.loading.value" class="write-loading">正在打开写作台…</div>
  <div v-else-if="session.novel.value && !session.novel.value.chapters.length" class="write-empty m-empty">
    <b>这部作品还没有章节</b>
    <p>先新建第一章，再进入写作台继续创作。</p>
    <div class="m-empty-actions">
      <button type="button" class="m-btn pri" :disabled="busy" @click="addChapter">新建第一章</button>
      <router-link class="m-btn" :to="`/chapters/${novelId}`">去章节结构</router-link>
    </div>
  </div>
  <div v-else-if="session.loadError.value" class="write-error" role="alert">{{ session.loadError.value }}</div>
  <div v-else-if="!session.novel.value || !session.chapter.value" class="write-error">作品或章节不存在。</div>
  <div v-else class="write-page" :class="{ 'no-side': !sideOpen || focused, 'no-desk': !deskOpen || focused, 'is-focused': focused }">
    <aside v-if="sideOpen && !focused" class="write-side tree-side" aria-label="章节目录">
      <div class="side-head">
        <div class="side-tabs" role="tablist" aria-label="左栏">
          <button type="button" role="tab" :aria-selected="!find.open" @click="find.open = false">目录</button>
          <button type="button" role="tab" :aria-selected="find.open" title="查找全书正文（Ctrl+Shift+F）" @click="openFind">查找</button>
        </div>
        <button v-if="!find.open" type="button" class="m-ibtn" title="新建章节" aria-label="新建章节" :disabled="busy" @click="addChapter"><V3Icon name="plus" size="s" /></button>
      </div>
      <WriteSearchPanel v-if="find.open" ref="findPanel" :chapters="chapters" :volume-chapter-ids="currentGroup?.chapters.map(item => item.id) ?? []"
        :current-chapter-id="chapterId" :current-content="session.content.value" :apply-replace="applyBookReplace" :undo-replace="undoBookReplace" @jump="onFind" />
      <WriteChapterTree ref="chapterTree" :visible="!find.open" :groups="chapterGroups" :closed-groups="closedGroups" :current-chapter-id="chapterId"
        :active-chapter-id="session.chapter.value.id" :live="treeLive" :pending-chapter-id="pendingChapterId" :delete-disabled="busyExceptSave || deletingChapter"
        :scenes="scenes" :selected-scene-id="selectedSceneId" @open="openChapter" @delete="askDeleteChapter" @scene="openScene" @toggle="toggleGroup"
        @plan="number => router.push({ path: `/plan/${novelId}`, query: { view: 'outlines', planChapter: String(number) } })" />
      <div v-show="!find.open" class="tree-foot">
        <div class="tree-progress"><span>{{ currentGroup?.label || '全书' }} · 定稿</span><span class="m-num">{{ groupFinalized }} / {{ currentGroup?.chapters.length || 0 }}</span></div>
        <div class="m-prog"><i :style="{ width: groupProgress + '%' }" /></div>
        <router-link v-if="foreshadowAlerts.length" class="tree-fs" :to="{ path: `/plan/${session.novel.value.id}`, query: { view: 'overview' } }"
          :title="foreshadowAlerts.map(alert => `${alert.title}：${alert.text}`).join('；')">伏笔提醒 <b class="m-num">{{ foreshadowAlerts.length }}</b><span>去处理 →</span></router-link>
        <router-link class="m-link" :to="{ path: `/plan/${session.novel.value.id}`, query: { view: 'outlines', planChapter: String(session.chapter.value.chapterIndex + 1) } }">章纲与规划 <V3Icon name="chevR" size="s" /></router-link>
      </div>
    </aside>

    <main class="write-main" @scroll.passive="selectionRect = null">
      <WriteRecoveryNotice :drafts="session.drafts.value" :current="session.content.value" :busy="busy" @restore="restoreDraft" @discard="discardDraft" />
      <div v-if="session.novel.value.writingMode === 'ai'" class="write-banner"><V3Icon name="info" size="s" /><span>协作模式：AI 内容先保存为候选，由你预览、采纳或拒绝。批量起草请进入自动写作运行中心。</span></div>
      <div v-if="previousPendingCanon?.total" class="write-banner canon-reminder-banner" role="status">
        <V3Icon name="info" size="s" />
        <span>{{ previousPendingCanon.summary }}</span>
        <router-link v-if="previousPendingCanon.route" class="m-btn xs" :to="previousPendingCanon.route">去确认上一章入典</router-link>
      </div>
      <div v-if="displayStatus === 'finalized'" class="write-banner finalized-banner"><V3Icon :name="locked ? 'lock' : 'check'" size="s" /><span>{{ locked ? '本章已锁定，正文只读。' : '本章已定稿。仍可修订，保存修改后需要重新审校。' }}</span></div>
      <ImportSummaryBar :novel-id="novelId" />
      <section ref="paper" class="paper" :class="{ 'with-margins': showMargins, 'mobile-preview': mobilePreview }">
        <div class="paper-tools"><div role="toolbar" aria-label="正文工具">
          <div ref="typographyControl" class="write-type-control" @click.stop @keydown.esc.stop.prevent="typographyOpen = false">
            <button type="button" class="paper-tool" data-guide="write.type" aria-label="正文排版" title="正文排版：字号、段距、字距，清理空行和复制发布格式"
              :aria-expanded="typographyOpen" @click="toggleTypography"><V3Icon name="type" size="s" /></button>
            <section v-if="typographyOpen" class="write-type-pop" role="dialog" aria-label="正文排版设置">
              <header><strong>正文排版</strong><button type="button" class="m-ibtn" title="恢复默认排版" aria-label="恢复默认排版" @click="resetTypography"><V3Icon name="refresh" size="s" /></button></header>
              <label class="write-type-field" for="write-font-size"><span>字号</span><output>{{ typography.fontSize }} px</output>
                <input id="write-font-size" type="range" min="14" max="30" step="1" :value="typography.fontSize" aria-label="字号"
                  @input="setTypography('fontSize', Number(($event.target as HTMLInputElement).value))">
              </label>
              <label class="write-type-field" for="write-paragraph-spacing"><span>段落间距</span><output>{{ typography.paragraphSpacing.toFixed(1) }} em</output>
                <input id="write-paragraph-spacing" type="range" min="0" max="2" step="0.1" :value="typography.paragraphSpacing" aria-label="段落间距"
                  @input="setTypography('paragraphSpacing', Number(($event.target as HTMLInputElement).value))">
              </label>
              <label class="write-type-field" for="write-letter-spacing"><span>字间距</span><output>{{ typography.letterSpacing.toFixed(2) }} em</output>
                <input id="write-letter-spacing" type="range" min="0" max="0.12" step="0.01" :value="typography.letterSpacing" aria-label="字间距"
                  @input="setTypography('letterSpacing', Number(($event.target as HTMLInputElement).value))">
              </label>
              <label class="write-type-toggle">
                <span>手机阅读宽度（390px）</span>
                <input type="checkbox" :checked="mobilePreview" aria-label="手机阅读宽度预览" @change="setMobilePreview(($event.target as HTMLInputElement).checked)">
              </label>
              <div class="write-type-tidy">
                <button type="button" class="m-btn sm" :disabled="locked || busy || !session.content.value.trim()" @click="tidyChapterBlankLines"><V3Icon name="type" size="s" />清理本章多余空行</button>
                <small>段落之间的单个空行去掉，连续空行合并成一个当作场景分隔。可以撤销；AI 生成的正文会自动这样整理。</small>
                <button type="button" class="m-btn sm" :disabled="!session.content.value.trim()" @click="copyMobileChapter"><V3Icon name="copy" size="s" />复制本章 · 手机发布格式</button>
                <small>段首空两格、段与段之间空一行，方便贴到网文平台；只改复制出去的文字，编辑器里的正文不变。导出 TXT 也按这个格式。</small>
              </div>
            </section>
          </div>
          <button type="button" class="paper-tool" data-guide="write.mobile" :aria-pressed="mobilePreview"
            aria-label="手机预览" :title="mobilePreview ? '退出手机预览' : '手机预览：按 390px 手机宽度看换行'" @click="setMobilePreview(!mobilePreview)"><V3Icon name="phone" size="s" /></button>
          <span class="paper-tool-sep" aria-hidden="true" />
          <div ref="termControl" class="write-type-control" @click.stop>
            <button type="button" class="paper-tool" :aria-expanded="termOpen" :disabled="locked || busy"
              aria-label="插入专名（Alt+N）" title="插入专名（Alt+N）：从人物、地点、物品里选名字插到光标处" @click="termOpen = !termOpen"><V3Icon name="user" size="s" /></button>
            <InsertTermPanel v-if="termOpen" :terms="codexTerms" @insert="insertTerm" @close="closeTerm" />
          </div>
          <button type="button" class="paper-tool" aria-label="灵感速记" title="灵感速记：随手记下想法" @click="quickNotesOpen = true"><V3Icon name="bulb" size="s" /></button>
        </div></div>
        <div v-if="mobilePreview" class="mobile-preview-bar" role="status">
          <span>手机阅读宽度预览（390px）· 便于检查段落长度与换行</span>
          <button type="button" class="m-link" @click="setMobilePreview(false)">恢复常规稿纸</button>
        </div>
        <header class="paper-head">
          <div class="paper-kicker" :aria-label="'第' + (session.chapter.value.chapterIndex + 1) + '章'">{{ chapterHeading(session.chapter.value.chapterIndex) }}</div>
          <input v-model="session.title.value" class="chapter-title" :readonly="editorReadonly" aria-label="章节标题" placeholder="章节标题" @blur="saveTitle">
          <div class="paper-meta">
            <button type="button" class="paper-stage" :class="stageTone" data-guide="write.review" title="本章进度，点开看完成本章的步骤" @click="openFinish"><i />{{ WORKFLOW_STEPS[workflowIndex]?.label || '起草' }}</button>
            <button v-if="latestSelection" type="button" class="revision-link" title="在案头「候选」里查看本章最新的选区修改"
              @click="showCandidate('r:' + latestSelection.id, true)"><V3Icon name="spark" size="s" />查看{{ latestSelection.label }}<V3Icon name="chevR" size="s" /></button>
            <button v-if="openFindings.length" type="button" class="paper-findings" title="打开右栏「审校」" @click="showDesk('review')">审校 {{ openFindings.length }} 条未处理</button>
            <span><V3Icon name="type" size="s" />{{ wordCount.toLocaleString() }} 字</span>
            <span class="m-num" :title="writingStatsTooltip">今日 {{ todayWordStats.total.toLocaleString() }} 字</span>
            <span v-if="scenes.length"><V3Icon name="layers" size="s" />{{ scenes.length }} 个计划场景</span>
            <span v-if="viewpointLabel"><V3Icon name="user" size="s" />{{ viewpointLabel }}</span>
            <span><V3Icon name="clock" size="s" />{{ storyTimeLabel }}</span>
            <button type="button" class="outline-link" :class="{ none: !chapterHasOutline }" @click="showDesk('outline')"><V3Icon name="target" size="s" />本章细纲{{ chapterHasOutline ? '' : ' · 未写' }}</button>
            <button v-if="session.chapter.value.versions?.length" type="button" class="m-link" :disabled="versionBusy" @click="openVersionPanel">版本历史 {{ session.chapter.value.versions.length }}</button>
          </div>
          <button v-if="showMargins && marginSummary" type="button" class="paper-mnote" :title="marginOffCount ? '跳到当前屏幕外的批注或候选' : '定位到第一条批注或候选'" @click="revealMargin()">{{ marginSummary }}<span v-if="marginOffCount" class="paper-mnote-go" aria-hidden="true">{{ marginOff.below.length ? ' ↓' : ' ↑' }}</span></button>
        </header>
        <div v-if="versionOpen" class="version-panel">
          <div class="version-panel-head"><strong>正文历史版本</strong><button type="button" class="m-btn xs" @click="versionOpen = false">收起</button></div>
          <p class="m-muted m-tiny">恢复前会自动保留当前正文，恢复后需要重新审校。</p>
          <div class="version-actions">
            <select v-model="selectedVersionId" class="version-select" :disabled="versionBusy">
              <option v-for="version in versionOptions" :key="version.id" :value="version.id">{{ version.label }} · {{ new Date(version.savedAt).toLocaleString('zh-CN') }}</option>
            </select>
            <button type="button" class="m-btn xs zhu" :disabled="versionBusy || locked || !selectedVersionId" @click="restoreSelectedVersion">{{ versionBusy ? '恢复中…' : '恢复此版本' }}</button>
          </div>
        </div>
        <div ref="editorHost" class="editor-host" :style="typographyStyle">
          <PlainTextEditor ref="editor" v-model="session.content.value" :readonly="editorReadonly" :marks="editorMarks" placeholder="从这里开始写下本章……" @selection="onSelection" @scroll="onEditorHostScroll" @mark-click="onMarkClick" @layout="scheduleMargins" @ready="revealRouteEvidence" @compositionstart="session.beginComposition" @compositionend="session.endComposition" />
        </div>
        <div v-if="showMargins" class="paper-margins" aria-label="页边批注与候选" :style="{ top: marginViewport.top + 'px', height: marginViewport.height + 'px' }">
          <button v-if="marginOff.above.length" type="button" class="margin-edge top" @click="revealMargin(marginOff.above[marginOff.above.length - 1])">↑ 上方还有 {{ marginOff.above.length }} 项</button>
          <button v-if="marginOff.below.length" type="button" class="margin-edge bottom" @click="revealMargin(marginOff.below[0])">↓ 下方还有 {{ marginOff.below.length }} 项</button>
          <div v-for="item in marginItems" :key="item.id" :ref="value => setMarginElement(item.id, value)" class="margin-item" :style="{ top: (marginPositions[item.id] || 0) + 'px', visibility: marginPositions[item.id] === undefined ? 'hidden' : undefined }">
            <button v-if="item.finding" type="button" class="margin-note" :data-guide="firstMarginFindingId === item.id ? 'write.margin' : undefined" :class="[item.finding.severity, { foreshadowing: item.finding.type === 'foreshadowing', done: !['open', 'deferred'].includes(item.finding.status), stale: item.stale, on: selectedFindingId === item.finding.id }]" @click="onMarkClick(item.id); onboarding.markSeen('write.margin')"><b>{{ item.number }}</b>{{ stripEmphasis(item.finding.suggestedFix || '') || plainFindingTitle(item.finding.title) }}<span>{{ findingTypeLabel[item.finding.type] }} · {{ item.stale ? '待重审' : severityLabel[item.finding.severity] }}</span></button>
            <article v-else-if="item.candidate" class="margin-slip">
              <div class="slip-head"><span>{{ candidateTypeLabel[item.candidate.type] }}候选</span><span>未入典</span></div>
              <p class="slip-story">{{ previewCandidate(item.candidate).title }}</p><p class="slip-detail">{{ previewCandidate(item.candidate).detail }}</p>
              <button type="button" class="m-btn xs" @click="showCandidate(item.id)">核对候选 <V3Icon name="chevR" size="s" /></button>
            </article>
            <article v-else-if="item.revisionId && revisionMap[item.revisionId]" class="margin-slip" :data-guide="firstMarginRevisionId === item.id ? 'write.candidate' : undefined">
              <div class="slip-head"><span>{{ revisionMap[item.revisionId].label }}</span><span>未入正文</span></div>
              <RevisionDiffView class="slip-body" :diff="revisionMap[item.revisionId].diff" :skipped="revisionSkips[item.revisionId]" />
              <div class="slip-acts">
                <button type="button" class="m-btn xs pri" :disabled="busy || locked || revisionMap[item.revisionId].picked === 0" @click="onboarding.markSeen('write.candidate'); acceptRevision(item.revisionId)">{{ revisionMap[item.revisionId].picked < revisionMap[item.revisionId].diff.blocks ? '采纳勾选的' : '采纳' }}</button>
                <button type="button" class="m-btn xs" :disabled="busy || locked" title="放弃这一版并按同样要求重新生成" @click="onboarding.markSeen('write.candidate'); regenerateRevision(item.revisionId)">换一版</button>
                <button type="button" class="m-btn xs" title="从页边收起，稍后在“候选”中处理" @click="onboarding.markSeen('write.candidate'); parkRevision(item.revisionId)">暂存</button>
                <button type="button" class="m-btn xs" :disabled="busy" @click="onboarding.markSeen('write.candidate'); rejectRevision(item.revisionId)">不用</button>
              </div>
            </article>
          </div>
        </div>
      </section>
    </main>

    <aside v-show="deskOpen && !focused" class="write-side desk-side" aria-label="案头">
      <div class="desk-tabs" role="tablist" aria-label="案头">
        <button v-for="tab in tabs" :id="'desk-tab-' + tab.id" :key="tab.id" type="button" role="tab" :data-guide="tab.id === 'review' ? 'write.margin.desk' : tab.id === 'candidate' ? 'write.candidate.desk' : undefined" :aria-selected="activeTab === tab.id" :aria-controls="'desk-panel-' + tab.id" :tabindex="activeTab === tab.id ? 0 : -1" :class="{ on: activeTab === tab.id }" @click="activeTab = tab.id" @keydown="onTabKey">{{ tab.label }}<b v-if="tab.count">{{ tab.count }}</b></button>
      </div>

      <section v-if="activeTab === 'outline'" id="desk-panel-outline" class="desk-panel" role="tabpanel" aria-labelledby="desk-tab-outline">
        <ChapterOutlinePanel :novel="session.novel.value" :chapter-number="session.chapter.value.chapterIndex + 1"
          @person="id => { characterFocusId = id; activeTab = 'character' }" @go-chapter="openChapterNumber"
          @board="router.push({ path: `/plan/${novelId}`, query: { view: 'overview', planChapter: String(session.chapter.value!.chapterIndex + 1) } })">
          <template #footer><router-link class="m-link outline-board-link" :to="{ path: `/plan/${novelId}`, query: { view: 'outlines', planChapter: String(session.chapter.value.chapterIndex + 1) } }">在结构页看本{{ chapterInStage ? '阶段' : '卷' }}全部章 →</router-link></template>
        </ChapterOutlinePanel>
      </section>

      <section v-else-if="activeTab === 'review' && reviewMode === 'content'" id="desk-panel-review" class="desk-panel" role="tabpanel" aria-labelledby="desk-tab-review">
        <div class="review-seg"><span class="m-seg" role="group" aria-label="审校方式">
          <button type="button" class="on" aria-pressed="true">内容审校</button><button type="button" aria-pressed="false" @click="reviewMode = 'style'">文风检查</button></span>
          <small>人物、设定、前后文是否一致</small></div>
        <div v-if="chapterBackgroundTasks.length" class="background-checks">
          <strong>后台检查</strong>
          <div v-for="task in chapterBackgroundTasks" :key="task.id" class="background-task">
            <span>{{ task.name }}</span><span class="m-muted">{{ backgroundTaskLabel[task.status] }}</span>
            <small v-if="task.error" role="alert">{{ task.error }}</small>
          </div>
        </div>
        <section v-if="session.chapter.value.bannedReview" class="banned-report">
          <strong>违禁词审查结果</strong><pre>{{ session.chapter.value.bannedReview }}</pre>
        </section>
        <div class="review-summary">
          <div class="review-summary-head"><strong>全章审校</strong><span class="m-tag" :class="deskReview.valid ? 'qing' : 'zi'">{{ deskReview.label }}</span></div>
          <div class="m-muted review-summary-meta">{{ deskReview.detail }}</div>
          <div class="coverage-bars" aria-label="审校覆盖情况"><i v-for="index in deskReview.total" :key="index" :class="{ off: index > deskReview.completed }" /></div>
          <div class="review-summary-foot"><span class="m-muted">基础检查 · 信息提取 · 连贯性 · 语义审校 · 作者确认</span><button class="m-btn ghost sm" type="button" :disabled="busy || !session.content.value.trim()" @click="reviewChapter">↻ 重审</button></div>
        </div>
        <details v-if="session.novel.value?.writingStyle.styleBinding" class="review-style-compare">
          <summary>对照绑定文风（本地统计，不花钱）</summary>
          <StyleBindingComparison :binding="session.novel.value.writingStyle.styleBinding" :content="session.stableContent.value" />
        </details>
        <div class="review-filters" role="toolbar" aria-label="审校筛选">
          <button v-for="filter in reviewFilters" :key="filter.id" type="button" class="m-chip" :class="{ on: reviewFilter === filter.id }" @click="reviewFilter = filter.id">{{ filter.label }} <span class="m-num">{{ filter.count }}</span></button>
        </div>
        <p v-if="!session.findings.value.length" class="m-muted desk-empty">当前正文还没有批注。</p>
        <p v-else-if="!visibleFindings.length" class="m-muted desk-empty">没有符合条件的批注。</p>
        <article v-for="finding in visibleFindings" :key="finding.id" class="finding" :data-finding="finding.id" tabindex="0" :aria-expanded="selectedFindingId === finding.id"
          :class="[finding.status, finding.severity, { on: selectedFindingId === finding.id, foreshadowing: finding.type === 'foreshadowing', previous: !isCurrentFinding(finding) }]"
          @click="onMarkClick('f:' + finding.id)" @keydown.enter.self.prevent="onMarkClick('f:' + finding.id)" @keydown.space.self.prevent="onMarkClick('f:' + finding.id)">
          <div class="finding-head"><span class="m-tag" :class="findingTagClass(finding.severity)">{{ severityLabel[finding.severity] }}</span><span class="finding-type">{{ findingTypeLabel[finding.type] }}</span><span class="finding-loc m-num">{{ anyFindingAnchor(finding) ? `字 ${anyFindingAnchor(finding)!.start}` : '本章' }}</span></div>
          <strong class="finding-title">{{ plainFindingTitle(finding.title) }}</strong>
          <small v-if="!isCurrentFinding(finding) && isOpenFinding(finding)" class="finding-stale">
            {{ findingEvidence(finding) && !anyFindingAnchor(finding) ? '需复核 · 原文位置已变化' : '需复核' }}
          </small>
          <small v-else-if="!isCurrentFinding(finding)" class="finding-stale">上一版正文的记录</small>
          <p v-if="findingEvidence(finding)" class="finding-quote">“{{ findingEvidence(finding) }}”</p>
          <div v-if="selectedFindingId === finding.id" class="finding-detail">
            <p>{{ stripEmphasis(finding.explanation) }}</p>
            <div v-if="finding.suggestedFix" class="finding-suggestion">{{ stripEmphasis(finding.suggestedFix) }}</div>
          </div>
          <div class="finding-actions" v-if="isCurrentFinding(finding) && isOpenFinding(finding)">
            <button v-if="localFindingRange(session.content.value, finding)" class="m-btn xs pri" type="button" :disabled="busy || locked" @click.stop="openReviewReplacement(finding)">采纳修改</button>
            <button v-else-if="findingAnchor(finding)" class="m-btn xs pri" type="button" :disabled="busy || locked" @click.stop="generateFindingRevision(finding)"><V3Icon name="spark" size="s" />修改候选</button>
            <button v-if="session.workflow.value?.reviewCurrent" class="m-btn xs" type="button" :disabled="busy" @click.stop="resolveFinding(finding, 'accepted')">已处理</button>
            <button v-if="session.workflow.value?.reviewCurrent" class="m-btn xs" type="button" :disabled="busy" @click.stop="resolveFinding(finding, 'intentional')">有意设计</button>
            <button v-if="session.workflow.value?.reviewCurrent" class="m-btn xs" type="button" :disabled="busy" @click.stop="resolveFinding(finding, 'deferred')">延后</button>
          </div>
          <div v-else-if="isOpenFinding(finding)" class="finding-actions stale-actions">
            <button class="m-btn xs pri" type="button" :disabled="busy || !session.content.value.trim()" @click.stop="reviewChapter"><V3Icon name="refresh" size="s" />重审本章</button>
            <small class="m-muted">正文改过了，这条是上一版的审校意见；重审后按当前正文更新。</small>
          </div>
        </article>
        <pre v-if="ai.reviewReport.value" class="review-report">{{ ai.reviewReport.value }}</pre>
      </section>

      <section v-else-if="activeTab === 'candidate'" id="desk-panel-candidate" class="desk-panel" role="tabpanel" aria-labelledby="desk-tab-candidate">
        <div class="panel-title"><strong>待确认候选</strong></div>
        <RevisionHistory v-if="session.novel.value && session.revisionHistory?.value.length" :novel="session.novel.value" :rows="session.revisionHistory.value" @open="openChapter" />
        <div v-if="revisionViews.length > 1" class="revision-bulk">正文修订候选 {{ revisionViews.length }} 条
          <button type="button" class="m-btn xs" :disabled="busy" @click="askRejectAllRevisions">全部不用（{{ revisionViews.length }}）</button></div>
        <article v-for="item in revisionViews" :key="item.id" class="candidate revision-card" :data-candidate="'r:' + item.id" tabindex="-1" :aria-label="item.label">
          <div class="finding-head"><span class="m-tag jin">未入正文</span><strong>{{ item.label }}</strong><span v-if="parkedRevisions.has(item.id)" class="m-tag dai">已暂存</span></div>
          <p v-if="!item.row.selection || item.row.reason !== '选区候选：' + item.row.selection.mode">{{ item.row.reason }}</p>
          <details>
            <summary>变更包 · {{ item.row.source === 'review' ? '审校' : item.row.source === 'ai' ? 'AI 改稿' : '手动修改' }}</summary>
            <p>第 {{ session.chapter.value.chapterIndex + 1 }} 章 · {{ item.start === item.end ? '在字符位置 ' + item.start + ' 后插入' : '字符 ' + (item.start + 1) + ' 至 ' + item.end }}</p>
            <p v-if="item.before" class="quote">{{ item.before.slice(0, 180) }}{{ item.before.length > 180 ? '…' : '' }}</p>
            <p class="m-muted m-tiny">仅写入本章。{{ laterReviewed.length ? `采纳后会核对后面已审校的${chapterNumbers(laterReviewed)}，审校依据变了的需要重审。` : '后面没有已审校的章节，采纳后只需重审本章。' }}</p>
          </details>
          <p v-if="!item.current" class="revision-stale" role="alert">正文已变化，这一版不能直接采纳，可以换一版。</p>
          <p v-if="item.diff.blocks > 1" class="m-muted m-tiny">共 {{ item.diff.blocks }} 处改动，取消勾选的保留原文。</p>
          <RevisionDiffView class="revision-diff" :diff="item.diff" :skipped="revisionSkips[item.id]" :selectable="item.diff.blocks > 1" @toggle="block => toggleRevisionBlock(item.id, block)" />
          <div class="finding-actions">
            <button class="m-btn xs zhu" type="button" :disabled="busy || locked || !item.current || item.picked === 0"
              :title="item.picked === 0 ? '至少勾选一处改动' : undefined" @click="acceptRevision(item.id)">{{ item.picked < item.diff.blocks ? `采纳勾选的 ${item.picked} 处` : '采纳入正文' }}</button>
            <button class="m-btn xs" type="button" :disabled="busy || locked || !item.current" title="先在下面改好这段候选文字，再采纳" @click="startEditAccept(item.id)">改后采纳</button>
            <button class="m-btn xs" type="button" :disabled="busy || locked" @click="regenerateRevision(item.id)">换一版</button>
            <button class="m-btn xs" type="button" :disabled="!item.current" @click="editor?.revealRange(item.start, item.end)">定位</button>
            <button v-if="parkedRevisions.has(item.id)" class="m-btn xs" type="button" @click="unparkRevision(item.id)">放回页边</button>
            <button class="m-btn xs" type="button" :disabled="busy" @click="rejectRevision(item.id)">不用</button>
          </div>
          <div v-if="editAccept?.id === item.id" class="edit-accept" role="group" aria-label="改后采纳">
            <textarea v-model="editAccept.text" class="m-in" rows="5" aria-label="修改候选文字后采纳"></textarea>
            <p class="m-muted m-tiny">只改这段候选文字；采纳后，「AI 原稿 → 你的改法」会记入文风学习。</p>
            <div class="edit-accept-actions">
              <button class="m-btn xs zhu" type="button" :disabled="busy || locked || !editAccept.text.trim()" @click="confirmEditAccept">采纳改后的文字</button>
              <button class="m-btn xs" type="button" @click="editAccept = undefined">取消</button>
            </div>
          </div>
        </article>
        <div class="candidate-section-title">故事变化 · 逐条确认后入典</div>
        <p v-if="editingCandidate && editingDecisionVersion !== session.reviewSourceVersion.value" class="m-muted" role="alert">正文或依据已变化，修改输入仍保留；请取消修改后重新核对。</p>
        <StoryCandidateEditor v-if="editingCandidate" :key="editingCandidate.id" :candidate="editingCandidate" :busy="decisionBusy"
          :disabled="busy || editingDecisionVersion !== session.reviewSourceVersion.value" @confirm="confirmEditedCandidate" @cancel="editingCandidate = undefined" />
        <div v-if="causalityCandidateId"><button class="m-btn xs" @click="causalityCandidateId = ''">收起因果核对</button><EventCausalityPanel :novel="session.novel.value" :focus-candidate-id="causalityCandidateId" /></div>
        <p v-if="!pendingCandidates.length" class="m-muted desk-empty">没有待确认的故事变化。</p>
        <article v-for="candidate in pendingCandidates" :key="candidate.id" class="candidate" :data-candidate="'c:' + candidate.id">
          <div class="finding-head"><span class="m-tag zhu">{{ candidateTypeLabel[candidate.type] }}</span><strong>{{ previewCandidate(candidate).title }}</strong></div>
          <pre class="candidate-preview">{{ previewCandidate(candidate).detail }}</pre>
          <p v-if="candidate.evidence[0]?.quote" class="quote">“{{ candidate.evidence[0].quote }}”</p>
          <div class="finding-actions">
            <button v-if="candidate.type === 'event_causality'" class="m-btn xs zhu" :disabled="busy" @click="openCausality(candidate)">核对因果决定</button>
            <template v-else><button class="m-btn xs zhu" type="button" :disabled="busy || !!editingCandidate || !candidate.evidence.length" @click="acceptCandidate(candidate)">采纳入典</button><button class="m-btn xs" type="button" :disabled="busy || !!editingCandidate" @click="editCandidate(candidate)">修改后确认</button>
            <button class="m-btn xs" type="button" :disabled="busy || !!editingCandidate" @click="deferCandidate(candidate)">收起</button><button class="m-btn xs" type="button" :disabled="busy || !!editingCandidate" @click="rejectCandidate(candidate)">驳回</button></template>
          </div>
        </article>
      </section>

      <section v-else-if="activeTab === 'character'" id="desk-panel-character" class="desk-panel character-panel" role="tabpanel" aria-labelledby="desk-tab-character">
        <CharacterDeskPanel
          :novel="session.novel.value"
          :chapter="session.chapter.value"
          :draft-content="session.content.value"
          :plan-text="planBeats.join('\n')"
          :canon-mutations="canonMutations"
          :focus-id="characterFocusId"
        />
      </section>

      <section v-else-if="activeTab === 'memory'" id="desk-panel-memory" class="desk-panel memory-panel" role="tabpanel" aria-labelledby="desk-tab-memory">
        <div class="panel-title"><strong>本章剧情记忆</strong><router-link class="m-link" :to="`/codex/${novelId}`">典籍 <V3Icon name="chevR" size="s" /></router-link></div>
        <p class="context-note">汇总本章之前的伏笔、章纲要点、场景计划与本章笔记；人物状态、关系与数据请看「角色」页。</p>
        <section class="context-section"><h4>相关伏笔 · 本章之前</h4><div v-for="event in openPromises" :key="event.id" class="memory-promise"><i class="m-dot" /><span>{{ event.title }}</span><small>第{{ event.chapterIndex + 1 }}章</small></div><p v-if="!openPromises.length" class="m-muted m-tiny">没有可用的未兑现伏笔记录。</p></section>
        <section class="context-section"><h4>章纲要点 · {{ planBeats.length }} 项计划</h4><div v-for="(beat, index) in planBeats" :key="index" class="memory-beat"><V3Icon name="target" size="s" /><span>{{ beat }}</span></div><p v-if="!planBeats.length" class="m-muted m-tiny">尚无本章可用章纲。</p><div class="memory-plan-links"><router-link class="m-link" :to="{ path: `/plan/${novelId}`, query: { view: 'outlines', planChapter: String(session.chapter.value!.chapterIndex + 1) } }">核对与修改章纲</router-link><button v-if="!session.content.value.trim()" type="button" class="m-btn xs zhu-soft-btn" :disabled="advisor.analyzing.value" @click="requestChatDirections()">✦ 按章纲想两个开场</button></div></section>
        <section v-if="scenes.length" class="context-section"><h4>本章场景计划</h4><article v-for="scene in scenes" :key="scene.id" class="memory-scene" :class="{ on: selectedSceneId === scene.id }"><strong>{{ scene.title }}</strong><p>{{ scene.purpose }}</p><small v-if="scene.outputState">预期结束：{{ scene.outputState }}</small></article></section>
        <section v-if="session.chapter.value.sceneNotes?.length" class="context-section"><h4>本章笔记 · {{ session.chapter.value.sceneNotes.length }} 条</h4><article v-for="note in session.chapter.value.sceneNotes" :key="note.id" class="memory-scene"><strong>{{ note.title }}</strong><p class="memory-note-body">{{ note.content }}</p></article></section>
        <ChapterTimePanel :novel="session.novel.value" :chapter="session.chapter.value" :busy="busy" :save-content="session.saveNow" @saved="session.markChanged" />
        <div class="context-isolation"><V3Icon name="lock" size="s" /><span>伏笔与剧情记忆只取本章之前已确认的记录。</span></div>
      </section>

      <section v-else-if="activeTab === 'review'" id="desk-panel-style" class="desk-panel" role="tabpanel" aria-labelledby="desk-tab-review">
        <div class="review-seg"><span class="m-seg" role="group" aria-label="审校方式">
          <button type="button" aria-pressed="false" @click="reviewMode = 'content'">内容审校</button><button type="button" class="on" aria-pressed="true">文风检查</button></span>
          <small>找出不像本书文风的句子，可定位、改写</small></div>
        <StyleCheckPanel :novel-id="novelId" :chapter-id="chapterId" :content="session.stableContent.value" :model="styleCheckModel"
          :style-rules="session.novel.value?.writingStyle.sampleRules || ''" :replacements="styleReplacements" :selection="selection"
          :rewrite-disabled="busy || locked" :binding="session.novel.value?.writingStyle.styleBinding" @locate="range => editor?.revealRange(range.start, range.end)"
          @rewrite="(range, instruction) => runStyleRewrite(range, instruction)" @marks="marks => { styleEditorMarks = marks }" />
      </section>

      <section v-if="chatMounted" v-show="activeTab === 'chat'" id="desk-panel-chat" class="desk-panel chat-panel" role="tabpanel" aria-labelledby="desk-tab-chat">
        <div class="chat-host">
          <BookChat
            v-if="session.novel.value"
            :novel-id="session.novel.value.id"
            :chapter-id="session.chapter.value?.id"
            :draft-content="session.content.value"
            :prefill="chatPrefill"
            :prefill-version="chatPrefillVersion"
            :advice-result="advisor.result.value"
            :advice-loading="advisor.analyzing.value"
            :advice-stale="advisor.stale.value"
            :advice-saving="advisorSaving"
            :advice-error="advisorError"
            @request-directions="requestChatDirections()"
            @stop-directions="advisor.stop()"
            @clear-directions="advisor.clear()"
            @save-direction="saveAdvisorSuggestion($event.action, $event.suggestion)"
            @copy-direction="copyAdvisorSuggestion"
          />
        </div>
      </section>
    </aside>
  </div>

  <div v-if="selectedText && selectionRect && !busy && !styleSample" ref="selectionTools" class="selection-tools" role="toolbar" aria-label="选区 AI 操作" :style="selectionToolStyle" @mousedown.prevent>
    <button type="button" class="selection-toggle" :aria-expanded="!toolsCollapsed" :aria-label="toolsCollapsed ? '展开选区工具' : '收起选区工具'"
      @click="toolsCollapsed = !toolsCollapsed">{{ toolsCollapsed ? '展开选区工具' : '收起' }}</button>
    <template v-if="!toolsCollapsed">
      <span>{{ selectedText.length }} 字</span>
      <template v-if="!locked">
        <button v-for="item in selectionActions" :key="item.mode" type="button" :data-guide="item.mode === 'rewrite' ? 'write.selection' : undefined" @click="onboarding.markSeen('write.selection'); runSelection(item.mode)">{{ item.label }}</button>
        <button v-if="onDemandSkills.length" type="button" :aria-expanded="skillPickOpen" @click="skillPickOpen = !skillPickOpen; if (skillPickOpen) toneKnobOpen = false">按技能改写</button>
        <button type="button" :aria-expanded="toneKnobOpen" @click="toneKnobOpen = !toneKnobOpen; if (toneKnobOpen) skillPickOpen = false">语气微调<span v-if="toneKnobCount"> · {{ toneKnobCount }}</span></button><i />
        <button type="button" @click="onboarding.markSeen('write.selection'); openSelectionDirections()">接下来怎么写</button>
        <button type="button" @click="onboarding.markSeen('write.selection'); openSelectionChat('check')">设定核对</button><button type="button" @click="onboarding.markSeen('write.selection'); openSelectionChat('chat')">问 AI</button><button type="button" @click="imageStudioOpen = true">生成配图</button>
        <GuideBeacon :visible="writeBeacons.includes('write.selection')" beacon-id="write.selection" />
      </template>
      <button type="button" @click="openSampleStyle">提炼写法</button>
      <div v-if="skillPickOpen && !locked && onDemandSkills.length" class="selection-skills" role="group" aria-label="按技能改写">
        <button v-for="skill in onDemandSkills" :key="skill.id" type="button" :title="skill.description" @click="runSkillRewrite(skill)">{{ skill.name }}</button>
      </div>
      <div v-if="toneKnobOpen && !locked" class="selection-tone" role="group" aria-label="语气微调">
        <div v-for="group in toneKnobGroups" :key="group.key" class="selection-tone-group">
          <strong>{{ group.label }}</strong>
          <button v-for="option in group.options" :key="option.value" type="button" :class="{ on: toneKnobs[group.key] === option.value }" @click="setToneKnob(group.key, option.value)">{{ option.label }}</button>
        </div>
        <div class="selection-tone-actions"><button type="button" @click="resetToneKnobs">重置</button><button type="button" class="on" :disabled="!toneKnobCount" @click="runToneKnobRewrite">按微调改写</button></div>
      </div>
    </template>
  </div>
  <V3Modal v-if="reviewReplacement" :show="true" title="采纳审校修改" :closable="!busy" @update:show="reviewReplacement = undefined">
    <blockquote>{{ reviewReplacement.quote }}</blockquote>
    <p v-if="reviewReplacement.suggestion">{{ reviewReplacement.suggestion }}</p>
    <V3Field label="替换正文"><V3Input v-model:value="reviewReplacement.text" type="textarea" :rows="4" :disabled="busy" /></V3Field>
    <template #footer>
      <button class="m-btn" type="button" :disabled="busy" @click="reviewReplacement = undefined">取消</button>
      <button class="m-btn zhu" type="button" :disabled="busy || reviewReplacement.text === reviewReplacement.quote" @click="confirmReviewReplacement">采纳入正文</button>
    </template>
  </V3Modal>
  <BookStyleDialog v-if="bookStyleOpen && session.novel.value" :book="session.novel.value" @close="bookStyleOpen = false" />
  <BookSkillsDialog v-if="bookSkillsOpen && session.novel.value" :book="session.novel.value" @close="bookSkillsOpen = false" />
  <SampleStyleDialog v-if="styleSample" :novel-id="styleSample.novelId" :sample="styleSample.text" :previous-rules="styleSample.previousRules"
    @close="styleSample = undefined" @saved="finishSampleStyle" />
  <button v-if="focused" type="button" class="focus-hint" @click="focused = false">专注模式 · 按 Esc 退出</button>
  <div v-if="completionOpen" class="m-overlay completion-overlay" @click.self="closeCompletion" @keydown="onCompletionKey">
    <section ref="completionDialog" class="m-modal" role="dialog" aria-modal="true" aria-labelledby="completion-title" aria-describedby="completion-description" tabindex="-1">
      <header class="m-modal-h"><div><h3 id="completion-title">{{ primaryLabel }}前核对</h3><p id="completion-description">第{{ (session.chapter.value?.chapterIndex ?? 0) + 1 }}章 · {{ chapterTitleForDisplay(session.title.value, session.chapter.value?.chapterIndex ?? 0) }}。故事变化逐条决定，定稿不会代替作者采纳或驳回。</p></div><button type="button" class="m-ibtn" :disabled="busy" aria-label="关闭定稿核对" @click="closeCompletion"><V3Icon name="x" /></button></header>
      <div class="m-modal-b">
        <div class="gate-stats">
          <div :class="{ bad: !!session.workflow.value?.blockers.length }"><b>{{ session.workflow.value?.blockers.length || 0 }}</b><span>阻塞问题</span></div>
          <div><b>{{ openFindings.filter(item => item.severity !== 'blocker').length }}</b><span>其余待处理</span></div>
          <div :class="{ bad: !deskReview.valid }"><b>{{ session.workflow.value?.coverage ? `${session.workflow.value.coverage.completed}/${session.workflow.value.coverage.total}` : '—' }}</b><span>审校分段覆盖</span></div>
          <div><b>{{ planBeats.length }}</b><span>计划要点</span></div>
        </div>
        <p class="gate-detail">{{ deskReview.detail }}</p>
        <p v-if="currentPendingCanon?.total" class="gate-canon-note" role="status">{{ currentPendingCanon.summary }}</p>
        <div class="gate-list"><div v-for="gate in session.workflow.value?.gate || []" :key="gate.key" class="gate-row"><i :class="gate.state" /><span>{{ gate.label }}</span><small>{{ gate.detail }}</small></div></div>
        <section class="completion-changes"><h4>待处理 · {{ pendingCandidates.length }} 条故事变化{{ revisionViews.length ? ` / ${revisionViews.length} 份正文修订` : '' }}</h4><p v-if="!pendingCandidates.length && !revisionViews.length" class="m-muted m-tiny">没有待处理候选。</p><p v-for="candidate in pendingCandidates" :key="candidate.id"><span class="m-tag jin">{{ candidateTypeLabel[candidate.type] }}</span>{{ previewCandidate(candidate).title }}</p><button v-if="pendingCandidates.length || revisionViews.length" type="button" class="m-btn sm" :disabled="busy" @click="handlePendingFromCompletion">去案头逐条核对</button></section>
        <section class="completion-changes"><h4>本章入典记录 · {{ chapterMutations.length }} 条</h4><p v-for="record in chapterMutations" :key="record.id"><span class="m-tag qing">{{ candidateTypeLabel[record.type] }}</span>{{ record.summary }}</p></section>
        <p v-if="session.workflow.value?.primary === 'complete'" class="completion-note">“完成本章”会生成总结、检查结尾、审校并提取故事变化；没有待处理的候选时会直接定稿，否则会停下来让你核对。</p>
        <p v-if="confirmationVersion !== session.reviewSourceVersion.value" class="revision-stale" role="alert">正文或审校依据已变化，请关闭后重新核对。</p>
      </div>
      <footer class="m-modal-f"><span class="l">{{ session.workflow.value?.primary === 'finalize' ? '全部门槛通过后才可定稿' : '先确认故事时间并处理正文修订' }}</span><button type="button" class="m-btn" :disabled="busy" @click="closeCompletion">返回写作</button><button type="button" class="m-btn zhu" :disabled="busy || !canSubmitCompletion || confirmationVersion !== session.reviewSourceVersion.value" @click="primaryAction">{{ busy ? '处理中…' : '确认' + primaryLabel }}</button></footer>
    </section>
  </div>
  <div v-if="sealVisible" class="seal-overlay" role="status" aria-live="polite"><div class="chapter-seal">定稿</div><span>本章已通过定稿检查</span></div>
  <div v-if="session.saveError.value || ai.error.value" class="write-toast" role="alert">{{ [session.saveError.value, ai.error.value].filter(Boolean).join('；') }}<button type="button" class="m-btn xs" @click="clearErrors">知道了</button></div>
  <ImageStudioModal v-if="session.novel.value && session.chapter.value" v-model:show="imageStudioOpen" :novel-id="novelId" target-kind="scene" :target-id="`${chapterId}-${selection.start}-${selection.end}`" :chapter-id="chapterId" :source-label="session.chapter.value.title" :excerpt="selectedText" :draft-context="{ targetKind: 'scene', novel: session.novel.value, chapter: session.chapter.value, selectedText }" />
</template>

<script setup lang="ts">
import { foreshadowReminders, lastWrittenChapterIndex } from '../selectors/foreshadowReminders'
import { errorText } from '@/services/userFacingError'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from 'vue-router'
import V3Icon from '../components/V3Icon.vue'
import ImageStudioModal from '../components/ImageStudioModal.vue'
import GuideBeacon from '../components/GuideBeacon.vue'
import { useOnboardingStore } from '@/stores/onboarding'
import { dayKey, writingLog } from '@/v3/writingLog'
import type { GuideBeaconId } from '@/services/onboardingGuide'
import PlainTextEditor, { type EditorMark, type SelectionInfo } from '../editor/PlainTextEditor.vue'
import StyleCheckPanel from './StyleCheckPanel.vue'
import StyleBindingComparison from './StyleBindingComparison.vue'
import ImportSummaryBar from './ImportSummaryBar.vue'
import { useStyleLearningStore } from '@/stores/styleLearning'
import { revisionSegments } from '@/services/styleLearning'
import { useConfigStore } from '@/stores/config'
import BookChat from '@/v3/write/BookChat.vue'
import RevisionHistory from '@/v3/write/RevisionHistory.vue'
import { chaptersAfterRevision } from '@/services/revisionImpact'
import CharacterDeskPanel from '@/v3/write/CharacterDeskPanel.vue'
import WriteRecoveryNotice from './WriteRecoveryNotice.vue'
import ChapterOutlinePanel from '@/v3/outline/ChapterOutlinePanel.vue'
import { useChapterSession } from './useChapterSession'
import { chapterHeading, chapterNumbers, chapterTitleForDisplay } from './chapterNumber'
import ChapterTimePanel from './ChapterTimePanel.vue'
import WriteSearchPanel from './WriteSearchPanel.vue'
import { activeToneKnobCount, buildToneKnobInstruction, DEFAULT_TONE_KNOBS, TONE_KNOB_GROUPS, type ToneKnobs } from './selectionToneKnobs'
import WriteChapterTree from './WriteChapterTree.vue'
import { nthIndex, useFindState, type FindTarget } from './writeFind'
import type { BookReplaceRequest } from './bookReplace'
import { deriveDeskReview } from '../selectors/reviewDesk'
import { candidatePreview } from '../selectors/candidatePreview'
import StoryCandidateEditor from '@/v3/write/StoryCandidateEditor.vue'
import EventCausalityPanel from '@/components/EventCausalityPanel.vue'
import type { CharacterMemoryAuthorDecision } from '@/types/characterMemory'
import { useChapterAi } from './useChapterAi'
import { useWritingAdvisor } from '@/composables/useWritingAdvisor'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import { useNovelStore } from '@/stores/novel'
import { WORKFLOW_STEPS, chapterDot, deriveChapterPendingCanon, derivePreviousChapterPendingCanon } from '../selectors/chapterWorkflow'
import { anchorFindings, candidateAnchor, locateQuote, relocateFindings, revisionPreview, type Anchor } from './marks'
import { editedSegment, revisionDiff } from './revisionDiff'
import RevisionDiffView from './RevisionDiffView.vue'
import { getApprovedPlanning } from '@/services/reconstructionPlanning'
import { getChapterOutlineView, unwrittenPlansByVolume } from '@/services/chapterOutline'
import { newChapterDefaults } from '@/services/chapterCreationDefaults'
import { withCurrentStoryEntities } from '@/services/effectiveStory'
import type { EditorDraft } from '@/types/editorRecovery'
import type { ReviewFinding, CandidateChange } from '@/types/reconstruction'
import type { WritingAdviceSuggestion } from '@/services/writingAdvisor'
import type { SelectionRevisionMode } from '@/services/selectionRevision'
import { copyText } from '@/utils/clipboard'
import { placeSelectionToolbar } from './selectionToolbar'
import { writeCommand } from '../shell'
import { useDialog, useMessage } from '../feedback'
import { chapterDeletionContent } from '@/v3/chapters/chapterDeletionText'
import type { ChapterDeletionBaseline } from '@/services/chapterDeletionTransactions'
import { MAX_STYLE_SAMPLE_LENGTH } from '@/services/sampleStyle'
import SampleStyleDialog from './SampleStyleDialog.vue'
import BookStyleDialog from '@/v3/style/BookStyleDialog.vue'
import BookSkillsDialog from '@/v3/write/BookSkillsDialog.vue'
import type { WritingSkill } from '@/types/skill'
import V3Modal from '@/v3/components/V3Modal.vue'
import V3Field from '@/v3/components/form/V3Field.vue'
import V3Input from '@/v3/components/form/V3Input.vue'
import { canUseReviewFinding, localFindingRange } from '@/services/reviewFindingCarry'
import { plainFindingTitle, stripEmphasis } from '@/services/reconstructionFindings'
import { mobilePublishText, tidyBlankLines } from '@/services/proseBlankLines'
import InsertTermPanel from './InsertTermPanel.vue'
import QuickNotesDialog from '../components/QuickNotesDialog.vue'
import { collectCodexTerms } from './codexTerms'

defineOptions({ name: 'V3WriteView' })
const route = useRoute(), router = useRouter()
const novelId = computed(() => typeof route.params.novelId === 'string' ? route.params.novelId : '')
const chapterId = computed(() => typeof route.params.chapterId === 'string' ? route.params.chapterId : '')
const session = useChapterSession({ novelId, chapterId })
const editor = ref<InstanceType<typeof PlainTextEditor>>()
const ai = useChapterAi({ session, editor })
const workspace = useReconstructionWorkspaceStore(), novels = useNovelStore()
const message = useMessage()
const styleSample = ref<{ novelId: string; text: string; previousRules: string }>()
watch([novelId, chapterId], () => { styleSample.value = undefined })
const paper = ref<HTMLElement>(), editorHost = ref<HTMLElement>()
const sideOpen = ref(window.innerWidth > 800), deskOpen = ref(window.innerWidth > 1120), focused = ref(false)
const imageStudioOpen = ref(false)
const closedGroups = ref(new Set<string>()), selectedSceneId = ref(''), modeInfoOpen = ref(false)
type TypographySetting = 'fontSize' | 'paragraphSpacing' | 'letterSpacing'
const typographyKey = 'mojian-v3-writing-typography'
const defaultTypography = { fontSize: 18, paragraphSpacing: 0.9, letterSpacing: 0.03, mobilePreview: false }
function readTypography() {
  try {
    const saved = JSON.parse(localStorage.getItem(typographyKey) || 'null') as Partial<typeof defaultTypography> | null
    if (!saved) return { ...defaultTypography }
    const clamp = (value: unknown, fallback: number, min: number, max: number) =>
      typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback
    return { fontSize: clamp(saved.fontSize, 18, 14, 30), paragraphSpacing: clamp(saved.paragraphSpacing, 0.9, 0, 2),
      letterSpacing: clamp(saved.letterSpacing, 0.03, 0, 0.12), mobilePreview: saved.mobilePreview === true }
  } catch { return { ...defaultTypography } }
}
const typography = ref(readTypography())
const mobilePreview = computed(() => typography.value.mobilePreview)
const typographyOpen = ref(false), typographyControl = ref<HTMLElement>()
const typographyStyle = computed(() => ({ '--write-font-size': `${typography.value.fontSize}px`,
  '--write-paragraph-spacing': `${typography.value.paragraphSpacing}em`, '--write-letter-spacing': `${typography.value.letterSpacing}em` }))
function persistTypography() {
  try { localStorage.setItem(typographyKey, JSON.stringify(typography.value)) } catch { /* Keep the current session setting when storage is unavailable. */ }
}
function setTypography(key: TypographySetting, value: number) {
  typography.value = { ...typography.value, [key]: value }
  persistTypography()
}
const onboarding = useOnboardingStore()
const firstMarginFindingId = computed(() => marginItems.value.find(item => item.finding)?.id ?? null)
const firstMarginRevisionId = computed(() => marginItems.value.find(item => item.revisionId && revisionMap.value[item.revisionId])?.id ?? null)
const writeBeacons = computed(() => {
  const candidates: GuideBeaconId[] = ['write.mode', 'write.type']
  if (selectedText.value && selectionRect.value && !locked.value && !busy.value) candidates.push('write.selection')
  if (openFindings.value.length > 0) candidates.push('write.margin')
  if (Object.keys(revisionMap.value).length > 0) candidates.push('write.candidate')
  if (!locked.value && session.workflow.value?.primary && session.content.value.trim().length > 0) candidates.push('write.finalize')
  return onboarding.visibleBeaconsFor(candidates, 2)
})
function openCompletionWithGuide() {
  onboarding.markSeen('write.finalize')
  openCompletion()
}
function toggleModeInfo() {
  modeInfoOpen.value = !modeInfoOpen.value
  onboarding.markSeen('write.mode')
}
function toggleTypography() {
  typographyOpen.value = !typographyOpen.value
  onboarding.markSeen('write.type')
}
function setMobilePreview(enabled: boolean) {
  typography.value = { ...typography.value, mobilePreview: enabled }
  onboarding.markSeen('write.type')
  persistTypography()
}
function resetTypography() {
  typography.value = { ...defaultTypography }
  try { localStorage.removeItem(typographyKey) } catch { /* Keep the current session setting when storage is unavailable. */ }
}
function closeTypographyOutside(event: PointerEvent) {
  if (!typographyControl.value?.contains(event.target as Node)) typographyOpen.value = false
}
watch(typographyOpen, open => {
  if (open) document.addEventListener('pointerdown', closeTypographyOutside, true)
  else document.removeEventListener('pointerdown', closeTypographyOutside, true)
})
/** 顶栏「完成本章」：按钮上写下一步，点开是全章审校 → 处理审校意见 → 定稿核对三步。 */
const finishOpen = ref(false), finishControl = ref<HTMLElement>()
const finishStep = computed(() => {
  if (ai.reviewBusy.value) return { index: 0, label: '审校中…' }
  if (displayStatus.value === 'finalized') return { index: 3, label: '已定稿' }
  if (displayStatus.value === 'ready_to_finalize') return { index: 2, label: '下一步：定稿核对' }
  const count = openFindings.value.length
  if (count || displayStatus.value === 'reviewing' || displayStatus.value === 'needs_revision') return { index: 1, label: count ? `下一步：处理 ${count} 条意见` : '下一步：处理意见' }
  return { index: 0, label: '下一步：审校' }
})
const finishRowClass = (index: number) => index < finishStep.value.index ? 'done' : index === finishStep.value.index ? 'cur' : ''
/** 稿纸信息条上的本章进度：定稿、可定稿青色，待修订朱色，其余黛色。 */
const stageTone = computed(() => displayStatus.value === 'finalized' || displayStatus.value === 'ready_to_finalize' ? 'done'
  : displayStatus.value === 'needs_revision' ? 'revision' : '')
function openFinish() { finishOpen.value = true; onboarding.markSeen('write.review') }
function toggleFinish() { if (finishOpen.value) closeFinish(); else openFinish() }
/** 关掉弹层时把焦点还给「完成本章」按钮，之后打开的核对窗关闭时也回到这里。 */
function closeFinish() {
  finishOpen.value = false
  finishControl.value?.querySelector<HTMLElement>('.finish-btn')?.focus()
}
function closeFinishOutside(event: PointerEvent) {
  if (!finishControl.value?.contains(event.target as Node) && !(event.target as Element).closest?.('.paper-stage')) finishOpen.value = false
}
watch(finishOpen, open => {
  if (open) document.addEventListener('pointerdown', closeFinishOutside, true)
  else document.removeEventListener('pointerdown', closeFinishOutside, true)
})
watch(chapterId, () => { finishOpen.value = false })
const quickNotesOpen = ref(false)
const termOpen = ref(false), termControl = ref<HTMLElement>()
// 列出全书的专名（不按当前章截断），写到某人首次出场时也能插入。
const codexTerms = computed(() => termOpen.value && session.novel.value ? collectCodexTerms(withCurrentStoryEntities(session.novel.value)) : [])
// 面板里的搜索框被移除时焦点会丢到页面上，等面板关掉后再把焦点还给正文。
async function copyMobileChapter() {
  try { await copyText(mobilePublishText(session.content.value)) }
  catch { message.error('复制失败，可以在章节页导出 TXT'); return }
  message.success('已按手机发布格式复制本章正文')
}
function tidyChapterBlankLines() {
  const result = tidyBlankLines(session.content.value)
  if (!result.removed) { message.info('本章没有多余空行'); return }
  editor.value?.replaceText(result.text)
  message.success(`已去掉 ${result.removed} 个多余空行，按 Ctrl+Z 可撤销`)
}
async function insertTerm(text: string) {
  editor.value?.insertText(text)
  await closeTerm()
}
async function closeTerm() {
  termOpen.value = false
  await nextTick()
  editor.value?.focus()
}
function closeTermOutside(event: PointerEvent) {
  if (!termControl.value?.contains(event.target as Node)) termOpen.value = false
}
watch(termOpen, open => {
  if (open) document.addEventListener('pointerdown', closeTermOutside, true)
  else document.removeEventListener('pointerdown', closeTermOutside, true)
})
const selectionRect = ref<SelectionInfo['rect']>(null)
const selectionTools = ref<HTMLElement>()
const toolsCollapsed = ref(false)
const selectionToolsSize = ref({ width: 0, height: 0 })
let selectionToolsObserver: ResizeObserver | undefined
watch(selectionTools, element => {
  selectionToolsObserver?.disconnect()
  if (!element) return
  const measure = () => {
    const rect = element.getBoundingClientRect()
    selectionToolsSize.value = { width: rect.width, height: rect.height }
  }
  measure()
  selectionToolsObserver = new ResizeObserver(measure)
  selectionToolsObserver.observe(element)
}, { flush: 'post' })
onBeforeUnmount(() => {
  selectionToolsObserver?.disconnect()
  document.removeEventListener('pointerdown', closeTypographyOutside, true)
  document.removeEventListener('pointerdown', closeTermOutside, true)
  document.removeEventListener('pointerdown', closeFinishOutside, true)
})
watch([sideOpen, deskOpen, focused], () => { selectionRect.value = null })
watch(selectionRect, () => { toolsCollapsed.value = false; skillPickOpen.value = false; toneKnobOpen.value = false })
const completionOpen = ref(false), confirmationVersion = ref(''), completionDialog = ref<HTMLElement>()
const sealVisible = ref(false)
let completionTrigger: HTMLElement | null = null
let sealTimer: ReturnType<typeof setTimeout> | undefined
type DeskTab = 'outline' | 'review' | 'candidate' | 'memory' | 'character' | 'chat'
const deskTabIds: DeskTab[] = ['outline', 'chat', 'character', 'memory', 'candidate', 'review']
/** 「文风」并进了「审校」：旧链接 ?tab=style 打开审校里的文风检查。 */
function routeTab(): DeskTab | undefined {
  const tab = route.query.tab
  if (tab === 'advisor') return 'chat'
  if (tab === 'style') return 'review'
  return typeof tab === 'string' && (deskTabIds as string[]).includes(tab) ? tab as DeskTab : undefined
}
const activeTab = ref<DeskTab>(routeTab() || 'chat')
const reviewMode = ref<'content' | 'style'>(route.query.tab === 'style' ? 'style' : 'content')
const characterFocusId = ref('')
/** 暂存的正文修订候选：从页边收起，仍在“候选”标签中保留。仅本次打开有效。 */
const parkedRevisions = ref(new Set<string>())
/** 记住每份修订候选的生成要求，换一版时沿用。 */
const revisionInstructions = new Map<string, string>()
const revisionSkills = new Map<string, readonly string[]>()
const decisionBusy = ref(false)
const editingCandidate = ref<CandidateChange>()
const editingDecisionVersion = ref('')
const causalityCandidateId = ref('')
const chatMounted = ref(activeTab.value === 'chat')
watch(activeTab, tab => { if (tab === 'chat') chatMounted.value = true })
const selection = ref({ start: 0, end: 0, text: '' })
/** 文风体检的标注只在「文风」标签打开时叠加到稿纸上，避免与审校批注混在一起。 */
const configStore = useConfigStore()
const styleEditorMarks = ref<EditorMark[]>([])
const editorMarks = computed(() => activeTab.value === 'review' && reviewMode.value === 'style' && styleEditorMarks.value.length
  ? [...ai.currentMarks.value, ...styleEditorMarks.value] : ai.currentMarks.value)
const styleCheckModel = computed(() => configStore.getModelForTask('review') || configStore.getModelForTask('writing'))
const styleLearning = useStyleLearningStore()
const styleReplacements = computed(() => styleLearning.confirmedReplacements())
async function runStyleRewrite(range: { start: number; end: number }, instruction: string) {
  try { await proposeRevision('rewrite', instruction, range) } catch (cause) { ai.error.value = errorText(cause, String(cause)) }
}
const chatPrefill = ref('')
const chatPrefillVersion = ref(0)
const advisorSelection = computed(() => ({ selectionStart: selection.value.start, selectionEnd: selection.value.end }))
const advisor = useWritingAdvisor({
  currentNovel: session.novel,
  currentChapter: session.chapter,
  currentContent: session.content,
  textarea: advisorSelection,
})
const advisorSaving = ref(false)
const advisorSaveError = ref('')
const advisorError = computed(() => advisorSaveError.value || advisor.error.value)
const selectedText = computed(() => {
  const current = session.content.value.slice(selection.value.start, selection.value.end)
  return current && current === selection.value.text ? current : ''
})
const revealedEvidenceKey = ref('')
const versionOpen = ref(false)
const selectedVersionId = ref('')
const versionBusy = ref(false)
const versionOptions = computed(() => (session.chapter.value?.versions || []).slice().reverse())
const selectionActions: Array<{ mode: SelectionRevisionMode; label: string }> = [
  { mode: 'continue', label: '续写' }, { mode: 'polish', label: '润色' }, { mode: 'rewrite', label: '改写' }, { mode: 'expand', label: '扩写' }, { mode: 'shorten', label: '缩写' },
]
const severityLabel = { blocker: '阻塞', warning: '提醒', suggestion: '建议' } as const
const findingTypeLabel: Record<ReviewFinding['type'], string> = {
  continuity: '连续性', character: '角色一致性', timeline: '时间线', plot: '情节', foreshadowing: '伏笔', knowledge: '知情冲突',
  world_rule: '设定冲突', style: '叙事质量', pacing: '节奏', format: '格式',
}
const reviewFilter = ref<'all' | 'open' | 'blocker' | 'warning' | 'suggestion' | 'foreshadowing'>('all')
const selectedFindingId = ref('')
const bookStyleOpen = ref(false)
const bookSkillsOpen = ref(false)
const skillPickOpen = ref(false)
const toneKnobOpen = ref(false)
const toneKnobs = ref<ToneKnobs>({ ...DEFAULT_TONE_KNOBS })
const toneKnobGroups = TONE_KNOB_GROUPS
const toneKnobCount = computed(() => activeToneKnobCount(toneKnobs.value))
function setToneKnob(key: keyof ToneKnobs, value: string) {
  toneKnobs.value = { ...toneKnobs.value, [key]: value } as ToneKnobs
}
function resetToneKnobs() { toneKnobs.value = { ...DEFAULT_TONE_KNOBS } }
watch(selectedText, text => { if (!text) { toneKnobOpen.value = false; skillPickOpen.value = false } })
watch(chapterId, () => { toneKnobOpen.value = false; resetToneKnobs() })
/** 选区工具条里可点选的按需技能：写作类、在本书启用的。 */
const onDemandSkills = computed(() => configStore.skills.filter(skill => skill.onDemand && (skill.task === 'writing' || skill.task === 'all')
  && configStore.skillEnabledFor(skill, session.novel.value?.id)))
const reviewReplacement = ref<{ id: string; version: string; content: string; quote: string; start: number; end: number; text: string; suggestion?: string }>()
const candidateTypeLabel: Record<CandidateChange['type'], string> = { fact: '事实', state: '状态', relationship: '关系', timeline: '时间', plotline: '情节线', foreshadowing: '伏笔', knowledge: '知情', event_causality: '因果' }
const chapters = computed(() => [...(session.novel.value?.chapters || [])].sort((a, b) => a.chapterIndex - b.chapterIndex))
const chapterGroups = computed(() => {
  const novel = session.novel.value
  if (!novel) return []
  const plans = unwrittenPlansByVolume(novel)
  const volumes = [...novel.volumes].sort((a, b) => a.volumeIndex - b.volumeIndex)
  const groups = volumes.map(volume => ({ key: volume.id, label: `卷${volume.volumeIndex + 1} · ${volume.title || '未命名'}`,
    chapters: chapters.value.filter(chapter => chapter.volumeIndex === volume.volumeIndex), plans: plans.get(volume.id) || [] }))
  const ungrouped = chapters.value.filter(chapter => !volumes.some(volume => volume.volumeIndex === chapter.volumeIndex))
  if (ungrouped.length || plans.has(undefined)) groups.push({ key: 'ungrouped', label: '未分卷', chapters: ungrouped, plans: plans.get(undefined) || [] })
  return groups
})
const currentGroup = computed(() => chapterGroups.value.find(group => group.chapters.some(chapter => chapter.id === chapterId.value)))
// 目录默认只展开当前章所在的卷，其余卷折叠；之后作者手动展开或折叠的状态保留，切到别的卷的章时只补展开那一卷，并把当前章滚到可见处。
const chapterTree = ref<InstanceType<typeof WriteChapterTree>>()
let treeCollapsedFor = ''
const treeTouched = new Set<string>()
let treeAutoKey = ''
watch([novelId, () => currentGroup.value?.key, () => chapterGroups.value.length], () => {
  const current = currentGroup.value
  if (!current) return
  if (treeCollapsedFor !== novelId.value) {
    treeCollapsedFor = novelId.value
    treeTouched.clear()
    closedGroups.value = new Set(chapterGroups.value.filter(group => group.key !== current.key).map(group => group.key))
  } else {
    const next = new Set(closedGroups.value)
    next.delete(current.key)
    // 上一卷是自动展开的、作者没碰过，就随着离开自动收起；作者手动展开过的保留。
    if (treeAutoKey && treeAutoKey !== current.key && !treeTouched.has(treeAutoKey)) next.add(treeAutoKey)
    closedGroups.value = next
  }
  treeAutoKey = current.key
}, { immediate: true, flush: 'post' })
const groupFinalized = computed(() => currentGroup.value?.chapters.filter(chapter => ['finalized', 'locked'].includes(chapter.status)).length || 0)
const groupProgress = computed(() => currentGroup.value?.chapters.length ? groupFinalized.value / currentGroup.value.chapters.length * 100 : 0)
const displayStatus = computed(() => ai.reviewBusy.value ? 'reviewing' : !session.saved.value && !locked.value ? 'drafting' : session.workflow.value?.status || 'idea')
const workflowIndex = computed(() => WORKFLOW_STEPS.findIndex(item => item.status === displayStatus.value))
const currentChapterDot = computed(() => displayStatus.value === 'needs_revision' ? 'revision'
  : locked.value ? 'lock' : !session.saved.value ? 'work' : displayStatus.value === 'finalized' ? 'done'
    : session.latestReview.value && !session.workflow.value?.reviewCurrent ? 'stale' : session.chapter.value ? chapterDot(session.chapter.value) : 'empty')
const wordCount = computed(() => session.content.value.replace(/\s/g, '').length)
const todayWordStats = computed(() => {
  const entry = writingLog.value[dayKey()]
  const total = entry?.total || 0
  const ai = Math.min(total, entry?.ai || 0)
  const human = Math.max(0, total - ai)
  const list = session.novel.value?.chapters || []
  const done = list.filter(item => item.status === 'completed' || item.status === 'finalized' || item.status === 'locked').length
  return { total, ai, human, done, chapterTotal: list.length }
})
const writingStatsTooltip = computed(() => {
  const s = todayWordStats.value
  const rate = s.chapterTotal ? ` · 本书已完成 ${s.done}/${s.chapterTotal} 章` : ''
  return `今日新增 ${s.total.toLocaleString()} 字（手写 ${s.human.toLocaleString()} · 采纳 AI ${s.ai.toLocaleString()}）${rate}`
})
/** 目录里当前章那一行的实时标题、字数和状态点：只交给那一行，打字时目录其余部分不重画。 */
const treeLive = reactive({ title: computed(() => session.title.value), wordCount, dot: currentChapterDot })
/** 本章划进了某个分卷阶段时，案头细纲底部的链接说「看本阶段」。 */
const chapterInStage = computed(() => {
  const index = session.chapter.value?.chapterIndex ?? -1
  return session.novel.value?.volumes.some(volume => volume.stages?.some(stage => stage.targetChapterStart <= index && index <= stage.targetChapterEnd)) ?? false
})
const storyTimeLabel = computed(() => {
  const time = session.storyTime.value
  return time?.known ? `故事日 ${time.startDay}–${time.endDay}${time.label ? ' · ' + time.label : ''}` : '故事时间待确认'
})
const approvedPlanning = computed(() => session.novel.value && session.chapter.value
  ? getApprovedPlanning(workspace.getCreationDraft(novelId.value), session.chapter.value.chapterIndex, session.novel.value) : undefined)
const scenes = computed(() => approvedPlanning.value?.chapters.flatMap(plan => plan.scenes) || [])
const viewpointLabel = computed(() => [...new Set(scenes.value.map(scene => session.novel.value?.characters.find(character => character.id === scene.viewpointCharacterId)?.name).filter(Boolean))].join('、'))
/** 与 AI 起草、续写、审校读的是同一组章纲：已批准的结构化计划 + 未被它覆盖的本章计划（有细纲的按细纲）。 */
const chapterHasOutline = computed(() => {
  const chapter = session.chapter.value
  return !!chapter && getChapterOutlineView(session.novel.value!, chapter.chapterIndex).plans
    .some(plan => plan.targetChapterStart === plan.targetChapterEnd)
})
function openChapterNumber(number: number) {
  const target = session.novel.value?.chapters.find(item => item.chapterIndex === number - 1)
  if (target) void openChapter(target.id)
}
const planBeats = computed(() => {
  const novel = session.novel.value, chapter = session.chapter.value
  if (!novel || !chapter) return []
  const approved = approvedPlanning.value?.chapters || []
  const plans = getChapterOutlineView(novel, chapter.chapterIndex).plans
    .filter(plan => plan.outline || !approved.some(item => item.id === 'chapter-plan:' + plan.id))
  return [...approved.flatMap(plan => [plan.objective, ...plan.requiredEvents]),
    ...plans.flatMap(plan => plan.outline ? plan.outline.keyEvents : [plan.objective, ...plan.beats])].filter(Boolean)
})
const canonMutations = computed(() => workspace.getCanonMutations(novelId.value))
const chapterMutations = computed(() => canonMutations.value.filter(record => record.chapterId === chapterId.value))
const effectiveNovel = computed(() => session.novel.value && session.chapter.value ? withCurrentStoryEntities(session.novel.value, session.chapter.value.chapterIndex) : undefined)
const openPromises = computed(() => (effectiveNovel.value?.eventLog || []).filter(event => event.type === '伏笔' && event.chapterIndex >= 0
  && event.chapterIndex < (session.chapter.value?.chapterIndex ?? 0) && !['resolved', 'abandoned', 'unverified'].includes(event.status || '')))
const pendingRevisionRows = computed(() => session.pendingRevisions?.value ?? (session.pendingRevision.value ? [session.pendingRevision.value] : []))
/** 修订候选里取消勾选、保留原文的改动处（按候选记，仅本次打开有效）。 */
const revisionSkips = ref<Record<string, ReadonlySet<number>>>({})
const revisionViews = computed(() => pendingRevisionRows.value.map(row => {
  const diff = revisionDiff(row)
  const action = selectionActions.find(item => item.mode === row.selection?.mode)
  return { id: row.id, row, diff, label: action ? action.label + '候选' : '正文修订候选', picked: diff.blocks - (revisionSkips.value[row.id]?.size ?? 0),
    ...revisionPreview(row, session.content.value, session.contextVersion.value) }
}))
// 会话已按创建时间倒序排列。暂存只收起页边卡片，仍可从章标题下打开。
const latestSelection = computed(() => revisionViews.value.find(item => item.row.selection))
function toggleRevisionBlock(id: string, block: number) {
  const next = new Set(revisionSkips.value[id])
  if (!next.delete(block)) next.add(block)
  revisionSkips.value = { ...revisionSkips.value, [id]: next }
}
/** 有取消勾选的改动处时，按「改后采纳」把勾选结果换算成要采纳的文字。 */
function pickedSegment(id: string) {
  const item = revisionMap.value[id], skipped = revisionSkips.value[id]
  return item && skipped?.size ? editedSegment(item.row, item.diff, skipped) : undefined
}
const revisionMap = computed(() => Object.fromEntries(revisionViews.value.map(item => [item.id, item])))
const selectionToolStyle = computed(() => {
  const rect = selectionRect.value
  if (!rect) return {}
  const doc = editorHost.value?.querySelector<HTMLElement>('.pte-doc')
  const column = doc?.getBoundingClientRect()
  const paddingRight = doc ? parseFloat(getComputedStyle(doc).paddingRight) || 0 : 0
  // 稿纸底部有随光标预留的空白，按首末段的实际位置判断，避免扫描整章。
  const viewport = editorHost.value?.getBoundingClientRect()
  const first = doc?.firstElementChild?.getBoundingClientRect()
  const last = doc?.lastElementChild?.getBoundingClientRect()
  const text = first && last && viewport ? { top: Math.max(first.top, viewport.top), bottom: Math.min(last.bottom, viewport.bottom) } : undefined
  return placeSelectionToolbar(rect, {
    left: Math.max(12, column?.width ? column.left : 12),
    right: Math.min(window.innerWidth - 12, column?.width ? column.right - paddingRight : window.innerWidth - 12),
    top: 60, bottom: window.innerHeight - 38,
  }, selectionToolsSize.value, text)
})
const pendingCandidates = computed(() => session.candidates.value.filter(row => ['proposed', 'deferred'].includes(row.status)
  && (!row.sourceVersionId || row.sourceVersionId === session.contentVersion.value)))
// 定稿是当前版本的工作流状态，不是永久锁定。作者仍可打开定稿章节
// 做修订；保存后由工作流重新要求审校并使旧记忆失效。只有明确锁定才禁用正文。
const locked = computed(() => session.chapter.value?.status === 'locked')
const busyExceptSave = computed(() => ai.reviewBusy.value || ai.selectionBusy.value || ai.completeBusy.value || decisionBusy.value || versionBusy.value)
const busy = computed(() => busyExceptSave.value || session.saving.value)
/**
 * 正文和标题只在会改写或离开当前正文的操作期间只读（完成本章、恢复版本或草稿、采纳修订、切章、定稿）。
 * 保存、选区 AI、全章审校期间照常可写：它们的结果按提交时的正文版本核对。
 */
const bodyBusy = ref(false)
const editorReadonly = computed(() => locked.value || bodyBusy.value || ai.completeBusy.value || versionBusy.value)
const primaryLabel = computed(() => session.workflow.value?.primary === 'finalize' ? '定稿' : session.workflow.value?.primary === 'complete' ? '完成本章' : '已定稿')
const reviewCoverage = computed(() => ai.reviewCoverage.value || session.chapter.value?.contentReviewCoverage)
const deskReview = computed(() => deriveDeskReview({ signature: session.reviewSignature.value, characters: session.content.value.length,
  coverage: reviewCoverage.value, reviewCurrent: session.workflow.value?.reviewCurrent === true,
  running: ai.reviewBusy.value, hasPreviousReview: !!session.latestReview.value || session.findings.value.length > 0 }))
function isCurrentFinding(finding: ReviewFinding) {
  return !session.stale.value && canUseReviewFinding(finding, session.contentVersion.value, session.reviewSourceVersion.value, session.workflow.value?.reviewCurrent === true)
}
function isOpenFinding(finding: ReviewFinding) { return finding.status === 'open' || finding.status === 'deferred' }
const currentFindings = computed(() => session.findings.value.filter(isCurrentFinding))
const openFindings = computed(() => session.findings.value.filter(isOpenFinding))
const anchoredFindings = computed(() => anchorFindings(session.content.value, currentFindings.value))
function findingAnchor(finding: ReviewFinding) { return anchoredFindings.value.find(item => item.finding.id === finding.id)?.anchor }
// 正文或依据改动后，上一轮仍待处理的批注按引文重新定位；记录本身不改，重审前不能标记处理。
const relocatedFindings = computed(() => relocateFindings(session.content.value,
  session.findings.value.filter(finding => finding.status !== 'stale' && !isCurrentFinding(finding))))
function relocatedAnchor(finding: ReviewFinding) { return relocatedFindings.value.find(item => item.finding.id === finding.id)?.anchor ?? null }
function anyFindingAnchor(finding: ReviewFinding) { return findingAnchor(finding) || relocatedAnchor(finding) }
interface MarginItem { id: string; start: number; finding?: ReviewFinding; stale?: boolean; candidate?: CandidateChange; revisionId?: string; number?: number }
// 页边批注与候选并排显示，不随案头标签切换。
const marginItems = computed<MarginItem[]>(() => {
  const items: MarginItem[] = []
  for (const { finding, anchor } of anchoredFindings.value) if (anchor) items.push({ id: 'f:' + finding.id, start: anchor.start, finding })
  for (const { finding, anchor } of relocatedFindings.value) if (anchor) items.push({ id: 'f:' + finding.id, start: anchor.start, finding, stale: true })
  for (const candidate of pendingCandidates.value) {
    const anchor = candidateAnchor(session.content.value, candidate)
    if (anchor) items.push({ id: 'c:' + candidate.id, start: anchor.start, candidate })
  }
  for (const item of revisionViews.value) {
    if (item.current && !parkedRevisions.value.has(item.id)) items.push({ id: 'r:' + item.id, start: item.start, revisionId: item.id })
  }
  items.sort((left, right) => left.start - right.start)
  let number = 0
  for (const item of items) if (item.finding) item.number = ++number
  return items
})
const showMargins = computed(() => !mobilePreview.value && marginItems.value.length > 0)
// 页边底部摘要：只统计页边上看得到的项，数量为 0 的不显示。
const marginSummary = computed(() => {
  const open = marginItems.value.filter(item => item.finding && !item.stale && ['open', 'deferred'].includes(item.finding.status)).length
  const stale = marginItems.value.filter(item => item.stale).length
  const slips = marginItems.value.filter(item => item.candidate || item.revisionId).length
  return [open && `${open} 条待处理`, stale && `${stale} 条待重审`, slips && `${slips} 份候选`].filter(Boolean).join(' · ')
})
const marginPositions = ref<Record<string, number>>({})
// 滚出当前屏幕的页边项：页边只有汇总文字时，用它提示方向并支持一键跳转。
const marginOff = ref<{ above: MarginItem[]; below: MarginItem[] }>({ above: [], below: [] })
const marginOffCount = computed(() => marginOff.value.above.length + marginOff.value.below.length)
function revealMargin(item?: MarginItem) {
  const target = item ?? marginOff.value.below[0] ?? marginOff.value.above[marginOff.value.above.length - 1] ?? marginItems.value[0]
  if (!target) return
  editor.value?.revealRange(target.start, target.start, { focus: false })
  scheduleMargins()
}
const marginViewport = ref({ top: 0, height: 0 })
const marginElements = new Map<string, HTMLElement>()
let marginFrame = 0, layoutObserver: ResizeObserver | undefined
function setMarginElement(id: string, value: unknown) {
  const previous = marginElements.get(id)
  if (previous === value) return
  if (previous) layoutObserver?.unobserve(previous)
  if (value instanceof HTMLElement) { marginElements.set(id, value); layoutObserver?.observe(value) }
  else marginElements.delete(id)
  scheduleMargins()
}
function scheduleMargins() {
  cancelAnimationFrame(marginFrame)
  marginFrame = requestAnimationFrame(() => {
    if (!showMargins.value) {
      marginPositions.value = {}
      marginOff.value = { above: [], below: [] }
      return
    }
    if (!paper.value || !editor.value || !editorHost.value) return
    const paperTop = paper.value.getBoundingClientRect().top
    const bounds = editorHost.value.getBoundingClientRect()
    marginViewport.value = { top: bounds.top - paperTop, height: bounds.height }
    let previousBottom = 0
    const positions: Record<string, number> = {}
    const above: MarginItem[] = [], below: MarginItem[] = []
    for (const item of marginItems.value) {
      const element = marginElements.get(item.id), coords = editor.value.coordsAtOffset(item.start)
      if (!element || !coords) continue
      if (coords.bottom < bounds.top) { above.push(item); continue }
      if (coords.top >= bounds.bottom) { below.push(item); continue }
      const top = Math.max(coords.top - bounds.top - 4, previousBottom + 10)
      positions[item.id] = top
      previousBottom = top + element.offsetHeight
    }
    marginPositions.value = positions
    marginOff.value = { above, below }
  })
}
function onEditorHostScroll() {
  selectionRect.value = null
  scheduleMargins()
}
const gateReady = computed(() => session.saved.value && session.workflow.value?.gate.every(gate => gate.state === 'ok') === true)
const canSubmitCompletion = computed(() => !!session.workflow.value?.primary && !locked.value && (session.workflow.value.primary === 'finalize' ? gateReady.value
  : session.storyTime.value?.known === true && !revisionViews.value.length))
const visibleFindings = computed(() => session.findings.value.filter(finding => {
  if (reviewFilter.value === 'all') return true
  if (reviewFilter.value === 'open') return isOpenFinding(finding)
  if (!isCurrentFinding(finding)) return false
  if (reviewFilter.value === 'foreshadowing') return finding.type === 'foreshadowing'
  return finding.severity === reviewFilter.value
}))
const reviewFilters = computed(() => [
  { id: 'all' as const, label: '全部', count: session.findings.value.length },
  { id: 'open' as const, label: '待处理', count: openFindings.value.length },
  { id: 'blocker' as const, label: '阻塞', count: currentFindings.value.filter(item => item.severity === 'blocker').length },
  { id: 'warning' as const, label: '警告', count: currentFindings.value.filter(item => item.severity === 'warning').length },
  { id: 'suggestion' as const, label: '建议', count: currentFindings.value.filter(item => item.severity === 'suggestion').length },
  { id: 'foreshadowing' as const, label: '伏笔', count: currentFindings.value.filter(item => item.type === 'foreshadowing').length },
])
const chapterBackgroundTasks = computed(() => ai.backgroundTasks.value.filter(task => task.chapterId === session.chapter.value?.id))
const backgroundTaskLabel: Record<'pending' | 'running' | 'completed' | 'failed', string> = {
  pending: '等待中', running: '进行中', completed: '已完成', failed: '失败',
}
const tabs = computed(() => [
  // 按使用时机排列：写的时候用的对话、角色与记忆在前，写完后的候选与审校在后。
  { id: 'outline' as const, label: '细纲', count: 0 },
  { id: 'chat' as const, label: '对话', count: 0 },
  { id: 'character' as const, label: '角色', count: 0 },
  { id: 'memory' as const, label: '记忆', count: 0 },
  { id: 'candidate' as const, label: '候选', count: pendingCandidates.value.length + revisionViews.value.length },
  { id: 'review' as const, label: '审校', count: openFindings.value.length },
])
function onTabKey(event: KeyboardEvent) {
  const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
  if (!step) return
  event.preventDefault()
  const ids = tabs.value.map(tab => tab.id)
  const next = ids[(ids.indexOf(activeTab.value) + step + ids.length) % ids.length]
  activeTab.value = next
  void nextTick(() => document.getElementById('desk-tab-' + next)?.focus())
}

watch([() => session.novel.value?.chapters, chapterId], () => {
  if (chapterId.value || !session.novel.value) return
  const first = [...session.novel.value.chapters].sort((a, b) => a.chapterIndex - b.chapterIndex)[0]
  if (first) router.replace(`/write/${novelId.value}/${first.id}`)
}, { immediate: true })
function revealRouteEvidence() {
  if (session.loading.value) { revealedEvidenceKey.value = ''; return }
  const version = typeof route.query.evidenceVersion === 'string' ? route.query.evidenceVersion : ''
  const start = Number(route.query.evidenceStart), end = Number(route.query.evidenceEnd)
  const key = `${version}:${start}:${end}:${chapterId.value}`
  if (!version) { revealedEvidenceKey.value = ''; return }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end > session.content.value.length
    || version !== session.contentVersion.value || revealedEvidenceKey.value === key) return
  if (editor.value?.revealRange(start, end)) revealedEvidenceKey.value = key
}
watch([() => route.query.evidenceVersion, () => route.query.evidenceStart, () => route.query.evidenceEnd,
  () => session.loading.value, () => session.contentVersion.value, editor], revealRouteEvidence, { flush: 'post' })

// 从审校中心、书架等处跳进来时，按 ?tab=&finding= 打开对应标签并定位到那条批注。
const focusedRouteKey = ref('')
function applyRouteFocus() {
  if (session.loading.value || !session.chapter.value || !editor.value) return
  const tab = routeTab()
  const findingId = typeof route.query.finding === 'string' ? route.query.finding : ''
  const key = `${chapterId.value}:${tab || ''}:${findingId}`
  if ((!tab && !findingId) || focusedRouteKey.value === key) return
  const finding = findingId ? session.findings.value.find(item => item.id === findingId) : undefined
  if (findingId && !finding) return
  focusedRouteKey.value = key
  showDesk(finding ? 'review' : tab!)
  if (!finding) return
  selectedFindingId.value = finding.id
  if (reviewFilter.value !== 'all' && !visibleFindings.value.some(item => item.id === finding.id)) reviewFilter.value = 'all'
  void nextTick(() => {
    const anchor = anyFindingAnchor(finding)
    if (anchor) editor.value?.revealRange(anchor.start, anchor.end, { focus: false })
    scrollFindingCard(finding.id)
  })
}
function scrollFindingCard(id: string) {
  void nextTick(() => {
    for (const element of document.querySelectorAll<HTMLElement>('[data-finding]')) {
      if (element.dataset.finding === id) { element.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }); break }
    }
  })
}
watch([() => route.query.tab, () => route.query.finding, chapterId, () => session.loading.value, () => session.findings.value, editor],
  applyRouteFocus, { flush: 'post', immediate: true })

watch(() => session.chapter.value?.id, (_id, previous) => {
  activeTab.value = routeTab() || (previous ? activeTab.value : chapterHasOutline.value ? 'outline' : 'chat')
  characterFocusId.value = ''
  parkedRevisions.value = new Set()
  revisionSkips.value = {}
  editingCandidate.value = undefined
  causalityCandidateId.value = ''
  versionOpen.value = false
  selectedVersionId.value = versionOptions.value[0]?.id || ''
  selection.value = { start: 0, end: 0, text: '' }
  selectionRect.value = null
  selectedSceneId.value = ''
  completionOpen.value = false
  sealVisible.value = false
  marginPositions.value = {}
  clearChatPrefill()
}, { immediate: true })
watch(() => session.findings.value, findings => {
  if (selectedFindingId.value && findings.some(item => item.id === selectedFindingId.value)) return
  selectedFindingId.value = findings.find(item => item.status === 'open')?.id || findings[0]?.id || ''
}, { immediate: true })
watch(activeTab, tab => { if (tab !== 'chat') clearChatPrefill() })
function clearChatPrefill() {
  if (!chatPrefill.value) return
  chatPrefill.value = ''
  chatPrefillVersion.value++
}
function toggleGroup(key: string) {
  treeTouched.add(key)
  const next = new Set(closedGroups.value)
  if (next.has(key)) next.delete(key); else next.add(key)
  closedGroups.value = next
}
function toggleSide() {
  sideOpen.value = focused.value || !sideOpen.value
  focused.value = false
  if (sideOpen.value && window.innerWidth <= 1120) deskOpen.value = false
}
function toggleDesk() {
  deskOpen.value = focused.value || !deskOpen.value
  focused.value = false
  if (deskOpen.value && window.innerWidth <= 1120) sideOpen.value = false
}
function showDesk(tab: typeof activeTab.value) {
  focused.value = false; deskOpen.value = true; activeTab.value = tab
  if (window.innerWidth <= 1120) sideOpen.value = false
}
function openScene(id: string) { selectedSceneId.value = id; showDesk('memory') }
async function setMode(mode: 'manual' | 'ai') {
  await runDecision(async () => { novels.setWritingMode(novelId.value, mode); await novels.saveNovelNow(novelId.value) })
}
function openAuto() { void router.push(`/auto/${novelId.value}`) }
async function addChapter() {
  await runDecision(async () => {
    if (session.chapter.value && !session.saved.value && !await session.saveNow()) return
    const novel = session.novel.value!
    const chapter = novels.addChapter(novelId.value, { volumeIndex: session.chapter.value?.volumeIndex ?? -1,
      ...newChapterDefaults(novel, workspace.getCreationDraft(novel.id)) })
    if (!chapter) throw new Error('章节创建失败。')
    await novels.saveNovelNow(novelId.value)
    await router.push(`/write/${novelId.value}/${chapter.id}`)
  }, true)
}
/** 点了目录、正在等当前章保存完的那一章：目录里显示「正在保存…」，免得以为没点上。 */
const pendingChapterId = ref('')
async function openChapter(id: string) {
  // 在标题框里改完直接点目录：失焦先触发保存，紧接着的点击不能因「保存中」被丢掉；saveNow 会等这次保存落定再换章。
  if (id === chapterId.value || busyExceptSave.value) return
  pendingChapterId.value = id
  try {
    await runDecision(async () => {
      if (!session.saved.value && !await session.saveNow()) return
      await router.push(`/write/${novelId.value}/${id}`)
    }, true)
  } finally { if (pendingChapterId.value === id) pendingChapterId.value = '' }
}
/** 目录右键菜单和悬停的删除按钮：先把当前章存好，再按删除预览给出确认。 */
const dialog = useDialog()
function confirmDiscardUnsavedChapter(): Promise<boolean> {
  return new Promise(resolve => {
    let settled = false
    const finish = (result: boolean) => {
      if (settled) return
      settled = true
      resolve(result)
    }
    dialog.warning({
      title: '放弃未保存的修改？',
      content: '正文保存失败。离开写作台将放弃当前未保存的修改，确定离开吗？',
      positiveText: '放弃修改',
      negativeText: '继续编辑',
      onPositiveClick: () => finish(true),
      onNegativeClick: () => finish(false),
      onClose: () => finish(false),
      onMaskClick: () => finish(false),
    })
  })
}
async function saveBeforeLeaving(): Promise<boolean> {
  if (session.loading.value || !session.chapter.value || locked.value || session.saved.value) return true
  try {
    if (await session.saveNow()) return true
  } catch {
    // The error is shown below and the author decides whether to leave.
  }
  message.error('正文保存失败，请重试或确认放弃未保存的修改')
  return confirmDiscardUnsavedChapter()
}
onBeforeRouteLeave(() => saveBeforeLeaving())
onBeforeRouteUpdate(to => {
  const nextNovelId = typeof to.params.novelId === 'string' ? to.params.novelId : ''
  const nextChapterId = typeof to.params.chapterId === 'string' ? to.params.chapterId : ''
  if (nextNovelId === novelId.value && nextChapterId === chapterId.value) return true
  if (nextNovelId === novelId.value && nextChapterId === pendingChapterId.value) return true
  return saveBeforeLeaving()
})
const deletingChapter = ref(false)
async function askDeleteChapter(id: string) {
  if (busyExceptSave.value || deletingChapter.value) return
  if (!session.saved.value && !await session.saveNow()) return
  const chapter = novels.getNovel(novelId.value)!.chapters.find(item => item.id === id)!
  const preview = novels.previewChapterDeletion(novelId.value, id)
  if (preview.blockingReason) {
    dialog.warning({ title: '暂时不能删除这一章', content: preview.blockingReason, positiveText: '知道了' })
    return
  }
  const baseline = novels.captureChapterDeletionBaseline(novelId.value, id)
  dialog.warning({ title: '删除章节', positiveText: '删除', negativeText: '取消',
    content: chapterDeletionContent(preview, `第 ${chapter.chapterIndex + 1} 章 ${chapterTitleForDisplay(chapter.title, chapter.chapterIndex, '未命名')}`),
    onPositiveClick: () => confirmDeleteChapter(id, baseline) })
}
/** 删掉的是正在写的这一章时，换到下一章（没有就上一章）；一章不剩就回章节管理。失败时返回 false，确认框留着可重试。 */
async function confirmDeleteChapter(id: string, baseline: ChapterDeletionBaseline): Promise<boolean> {
  const targetNovelId = novelId.value
  const chapters = [...novels.getNovel(targetNovelId)!.chapters].sort((a, b) => a.chapterIndex - b.chapterIndex)
  const at = chapters.findIndex(item => item.id === id)
  const neighbour = chapters[at + 1] ?? chapters[at - 1]
  deletingChapter.value = true
  try {
    if (!await novels.deleteChapter(targetNovelId, id, baseline)) { message.info('这一章已经不在了'); return true }
  } catch (cause) {
    message.error(errorText(cause, '章节删除保存失败'))
    return false
  } finally { deletingChapter.value = false }
  message.success('章节已删除，正文移到了「已删除章节」')
  if (id === chapterId.value) await router.replace(neighbour ? `/write/${targetNovelId}/${neighbour.id}` : `/chapters/${targetNovelId}`)
  return true
}
function openVersionPanel() {
  selectedVersionId.value = versionOptions.value[0]?.id || ''
  versionOpen.value = true
}
async function restoreSelectedVersion() {
  if (!selectedVersionId.value || versionBusy.value || locked.value) return
  versionBusy.value = true
  try {
    if (!session.saved.value) await session.saveNow()
    const restored = await session.restoreVersion(selectedVersionId.value)
    if (restored) selection.value = { start: 0, end: 0, text: '' }
    versionOpen.value = false
  } catch (cause) {
    session.saveError.value = errorText(cause, String(cause))
  } finally { versionBusy.value = false }
}
async function save() {
  try { await session.saveNow() } catch (cause) { session.saveError.value = errorText(cause, String(cause)) }
}
async function saveTitle() { if (!session.saved.value && !locked.value) await save() }
// 命令面板中的“本章操作”。
watch(writeCommand, command => {
  if (!command || session.loading.value || !session.chapter.value) return
  if (command.name === 'focus') focused.value = true
  else if (command.name === 'save') { if (!busy.value && !locked.value) void save() }
  else if (command.name === 'review') { if (!busy.value && !locked.value && session.content.value.trim()) void reviewChapter() }
  else if (command.name === 'completion') { if (!busy.value && session.workflow.value?.primary && !locked.value) openCompletion() }
})
function openCompletion(event?: MouseEvent) {
  confirmationVersion.value = session.reviewSourceVersion.value
  completionTrigger = event?.currentTarget instanceof HTMLElement ? event.currentTarget : document.activeElement instanceof HTMLElement ? document.activeElement : null
  selectionRect.value = null
  completionOpen.value = true
  void nextTick(() => completionDialog.value?.focus())
}
function closeCompletion() {
  if (busy.value) return
  completionOpen.value = false
  void nextTick(() => completionTrigger?.focus())
}
function onCompletionKey(event: KeyboardEvent) {
  if (event.key === 'Escape') { event.stopPropagation(); closeCompletion(); return }
  if (event.key !== 'Tab') return
  const buttons = [...(completionDialog.value?.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), [tabindex="0"]') || [])]
  const first = buttons[0], last = buttons[buttons.length - 1]
  if (event.shiftKey && (document.activeElement === first || document.activeElement === completionDialog.value)) { event.preventDefault(); last?.focus() }
  else if (!event.shiftKey && (document.activeElement === last || document.activeElement === completionDialog.value)) { event.preventDefault(); first?.focus() }
}
function handlePendingFromCompletion() { closeCompletion(); showDesk('candidate') }
async function primaryAction() {
  if (!canSubmitCompletion.value || confirmationVersion.value !== session.reviewSourceVersion.value) return
  let finished = false, finalized = false
  await runDecision(async () => {
    if (session.workflow.value?.primary === 'finalize') await ai.finalizeChapter()
    else if (session.workflow.value?.primary === 'complete') await ai.completeChapter()
    finished = true
    finalized = session.chapter.value?.status === 'finalized'
  }, true)
  if (!finished) return
  closeCompletion()
  if (finalized) {
    sealVisible.value = true
    if (sealTimer) clearTimeout(sealTimer)
    sealTimer = setTimeout(() => { sealVisible.value = false }, 1800)
  } else if (pendingCandidates.value.length || revisionViews.value.length) showDesk('candidate')
}
async function reviewChapter() {
  showDesk('review')
  await runDecision(() => ai.reviewChapter())
}
watch(ai.reviewBusy, reviewing => { if (reviewing) showDesk('review') }, { immediate: true })
function onSelection(value: SelectionInfo) {
  selection.value = { start: value.start, end: value.end, text: value.text }
  selectionRect.value = value.rect
}
function openSampleStyle() {
  const source = session.novel.value
  const text = selectedText.value.trim()
  if (!source || !text) return
  if (text.length > MAX_STYLE_SAMPLE_LENGTH) {
    message.warning(`请圈选不超过 ${MAX_STYLE_SAMPLE_LENGTH} 字的样文。`)
    return
  }
  styleSample.value = { novelId: source.id, text, previousRules: source.writingStyle.sampleRules || '' }
  selectionRect.value = null
}

function finishSampleStyle() {
  styleSample.value = undefined
  message.success('已应用本书写法')
}

function marginsVisible(): boolean {
  const el = paper.value?.querySelector<HTMLElement>('.paper-margins')
  return Boolean(el && getComputedStyle(el).display !== 'none')
}

// 生成的修订候选直接出现在页边，与对应批注并排；窄屏页边隐藏时切到“候选”标签，
// 页边可见但锚点滚出视口时自动滚回可见位置并重排浮签。
async function proposeRevision(mode: SelectionRevisionMode, instruction: string, range: { start: number; end: number }, skillIds?: readonly string[]) {
  const before = new Set(pendingRevisionRows.value.map(row => row.id))
  await ai.generateSelection(mode, instruction, range, skillIds)
  const created = pendingRevisionRows.value.find(row => !before.has(row.id))
  if (created) revisionInstructions.set(created.id, instruction)
  if (created && skillIds?.length) revisionSkills.set(created.id, skillIds)
  await nextTick()
  if (!showMargins.value || !marginsVisible()) {
    if (created) showCandidate('r:' + created.id)
    else showDesk('candidate')
    return
  }
  const view = created ? revisionMap.value[created.id] : undefined
  if (view?.current && editor.value && editorHost.value) {
    const bounds = editorHost.value.getBoundingClientRect()
    const coords = editor.value.coordsAtOffset(view.start)
    if (!coords || (bounds.height > 0 && (coords.bottom < bounds.top || coords.top >= bounds.bottom))) {
      editor.value.revealRange(view.start, view.end, { focus: false })
    }
    scheduleMargins()
  }
}
async function runSelection(mode: SelectionRevisionMode) {
  if (!selectedText.value || locked.value) return
  const range = { start: selection.value.start, end: selection.value.end }
  selectionRect.value = null
  await runDecision(() => proposeRevision(mode, buildToneKnobInstruction(toneKnobs.value), range))
}
async function runSkillRewrite(skill: WritingSkill) {
  if (!selectedText.value || locked.value) return
  const range = { start: selection.value.start, end: selection.value.end }
  selectionRect.value = null
  skillPickOpen.value = false
  const instruction = ['按写作技能「' + skill.name + '」改写这段。', buildToneKnobInstruction(toneKnobs.value)].filter(Boolean).join('\n')
  await runDecision(() => proposeRevision('rewrite', instruction, range, [skill.id]))
}
async function runToneKnobRewrite() {
  if (!selectedText.value || locked.value || !toneKnobCount.value) return
  const range = { start: selection.value.start, end: selection.value.end }
  selectionRect.value = null
  toneKnobOpen.value = false
  await runDecision(() => proposeRevision('rewrite', buildToneKnobInstruction(toneKnobs.value), range))
}
async function generateFindingRevision(finding: ReviewFinding) {
  const anchor = anyFindingAnchor(finding)
  if (!anchor || !isOpenFinding(finding) || locked.value) return
  await runDecision(() => proposeRevision('rewrite', [finding.title, finding.explanation, finding.suggestedFix].filter(Boolean).join('\n'), anchor))
}
/** 换一版：按原要求在同一位置重新生成，新版生成成功后才放弃旧版。 */
async function regenerateRevision(id: string) {
  const item = revisionMap.value[id]
  if (!item || locked.value) return
  const mode = item.row.selection?.mode || 'rewrite'
  const range = item.current
    ? (item.row.selection ? { start: item.row.selection.startOffset, end: item.row.selection.endOffset } : { start: item.start, end: item.end })
    : item.before ? locateQuote(session.content.value, item.before) : null
  if (!range || (mode !== 'continue' && range.end <= range.start)) {
    ai.error.value = '原文这段已经改动，找不到这份候选对应的位置。请重新选中正文再生成。'
    return
  }
  const instruction = [revisionInstructions.get(id), '请给出与上一版明显不同的写法。'].filter(Boolean).join('\n')
  await runDecision(async () => {
    await proposeRevision(mode, instruction, range, revisionSkills.get(id))
    await session.rejectRevision(id, 'rerolled')
    revisionInstructions.delete(id)
    revisionSkills.delete(id)
  })
}
function parkRevision(id: string) { parkedRevisions.value = new Set([...parkedRevisions.value, id]) }
function unparkRevision(id: string) {
  const next = new Set(parkedRevisions.value); next.delete(id); parkedRevisions.value = next
}
function openSelectionChat(kind: 'check' | 'chat') {
  if (!selectedText.value) return
  chatPrefill.value = kind === 'check'
    ? `请核对下面这段正文与当前已确认的设定、人物状态和前文是否一致。指出具体冲突并引用依据，不要改写正文。\n\n【选区】\n${selectedText.value}`
    : `请围绕下面这段正文回答我的问题，结合本章计划和前文资料给出建议，不要直接改写正文。\n\n【选区】\n${selectedText.value}\n\n我的问题：`
  chatPrefillVersion.value++
  selectionRect.value = null
  showDesk('chat')
}
function requestChatDirections(focusOverride?: string) {
  advisorSaveError.value = ''
  showDesk('chat')
  void advisor.analyze('scene', { suggestionCount: 2, focusOverride })
}
function openSelectionDirections() {
  if (!selectedText.value) return
  const focus = selectedText.value
  selectionRect.value = null
  requestChatDirections(focus)
}
async function restoreDraft(draft: EditorDraft) {
  await runDecision(async () => { await session.restoreDraft(draft); selection.value = { start: 0, end: 0, text: '' }; selectionRect.value = null }, true)
}
async function discardDraft(draft: EditorDraft) { await runDecision(() => session.discardDraft(draft)) }
function showCandidate(id: string, focus = false) {
  showDesk('candidate')
  void nextTick(() => {
    for (const element of document.querySelectorAll<HTMLElement>('#desk-panel-candidate [data-candidate]')) {
      if (element.dataset.candidate !== id) continue
      if (focus) element.focus({ preventScroll: true })
      element.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
      break
    }
  })
}
function onMarkClick(id: string) {
  if (id.startsWith('style:')) { reviewMode.value = 'style'; showDesk('review'); return }
  const recordId = id.slice(2)
  let anchor: Anchor | null | undefined
  if (id.startsWith('f:')) {
    const finding = session.findings.value.find(item => item.id === recordId)
    if (!finding) return
    selectedFindingId.value = finding.id
    showDesk('review')
    anchor = anyFindingAnchor(finding)
    scrollFindingCard(finding.id)
  } else if (id.startsWith('c:')) {
    const candidate = session.candidates.value.find(item => item.id === recordId)
    if (candidate) anchor = candidateAnchor(session.content.value, candidate)
    showCandidate(id)
  } else if (id.startsWith('r:')) {
    const item = revisionMap.value[recordId]
    if (item?.current) anchor = item
    showCandidate(id)
  }
  if (anchor) editor.value?.revealRange(anchor.start, anchor.end, { focus: false })
  selectionRect.value = null
}
function findingTagClass(severity: ReviewFinding['severity']) {
  return severity === 'blocker' ? 'zhu' : severity === 'warning' ? 'jin' : 'dai'
}
function findingEvidence(finding: ReviewFinding) {
  return finding.quotedText || finding.evidence.find(item => item.quote)?.quote || ''
}
function previewCandidate(candidate: CandidateChange) {
  const novel = session.novel.value
  return candidatePreview(candidate, novel?.characters || [], novel?.eventLog || [])
}
/** lockBody：会改写或离开当前正文的操作，在第一次等待之前就锁住编辑器。 */
async function runDecision(action: () => Promise<unknown>, lockBody = false) {
  if (decisionBusy.value) return
  decisionBusy.value = true
  if (lockBody) bodyBusy.value = true
  try { await action() } catch (cause) { ai.error.value = errorText(cause, String(cause)) }
  finally { decisionBusy.value = false; bodyBusy.value = false }
}
async function resolveFinding(finding: ReviewFinding, status: 'accepted' | 'intentional' | 'deferred') { await runDecision(() => ai.resolveFinding(finding, status)) }
function openReviewReplacement(finding: ReviewFinding) {
  const content = session.content.value
  const range = localFindingRange(content, finding)
  if (!range || !isCurrentFinding(finding)) return
  reviewReplacement.value = { ...range, id: finding.id, version: session.reviewSourceVersion.value, content,
    text: finding.replacementText || range.quote, suggestion: finding.suggestedFix }
}
async function confirmReviewReplacement() {
  const edit = reviewReplacement.value
  if (!edit) return
  await runDecision(async () => {
    if (await session.acceptReviewReplacement(edit.id, edit.version, edit.content, edit.text, edit.start, edit.end)) {
      reviewReplacement.value = undefined
      ai.statusText.value = '已采纳修改。处理完其余建议后，可发起全章审校。'
    }
  }, true)
}
async function acceptCandidate(candidate: CandidateChange) { await runDecision(async () => { await ai.acceptCandidate(candidate); activeTab.value = pendingCandidates.value.length ? 'candidate' : 'memory' }) }
function editCandidate(candidate: CandidateChange) {
  editingCandidate.value = JSON.parse(JSON.stringify(candidate)); editingDecisionVersion.value = session.reviewSourceVersion.value
}
async function confirmEditedCandidate(candidate: CandidateChange, value: string, note: string, memory?: CharacterMemoryAuthorDecision) {
  await runDecision(async () => {
    await ai.acceptCandidate(candidate, value, note, memory, editingDecisionVersion.value)
    editingCandidate.value = undefined
    activeTab.value = pendingCandidates.value.length ? 'candidate' : 'memory'
  })
}
async function openCausality(candidate: CandidateChange) { if (await session.saveNow()) causalityCandidateId.value = candidate.id }
async function rejectCandidate(candidate: CandidateChange) { await runDecision(() => ai.rejectCandidate(candidate)) }
async function deferCandidate(candidate: CandidateChange) { await runDecision(() => ai.deferCandidate(candidate)) }
/** 待采纳的变更包：后面哪些章已经审校过，采纳后可能要重审。 */
const laterReviewed = computed(() => {
  const own = session.chapter.value
  return own ? (session.novel.value?.chapters || []).filter(chapter => chapter.chapterIndex > own.chapterIndex && chapter.contentReviewSignature) : []
})
/** 刚采纳的修订实际影响了哪些后续章节。 */
function affectedNote() {
  const novel = session.novel.value
  const latest = [...session.revisionHistory?.value || []].filter(row => row.status === 'accepted').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
  const later = novel && latest && chaptersAfterRevision(novel, workspace.getImpactReports(novel.id), latest)
  return later?.length ? `${chapterNumbers(later)}的审校依据跟着变了，也需要重审。` : ''
}
async function acceptRevision(id: string) {
  if (!revisionMap.value[id]?.current || locked.value) return
  await runDecision(async () => {
    if (!session.saved.value && !await session.saveNow()) return
    const partial = pickedSegment(id)
    if (await session.acceptRevision(id, partial)) {
      selection.value = { start: 0, end: 0, text: '' }; selectionRect.value = null
      revisionInstructions.delete(id)
      ai.statusText.value = (partial === undefined ? '修订已采纳。改动处的批注待重审，其余批注仍在原处。'
        : '已采纳勾选的改动，没勾选的保留原文。改动处的批注待重审。') + affectedNote()
    }
  }, true)
}
/** 改后采纳：先改候选里 AI 生成的那段文字，再采纳。 */
const editAccept = ref<{ id: string; text: string }>()
function startEditAccept(id: string) {
  const row = revisionMap.value[id]?.row
  if (row) editAccept.value = { id, text: pickedSegment(id) ?? revisionSegments(row).aiText }
}
async function confirmEditAccept() {
  const target = editAccept.value
  if (!target) return
  await runDecision(async () => {
    if (!session.saved.value && !await session.saveNow()) return
    if (await session.acceptRevision(target.id, target.text)) {
      editAccept.value = undefined
      selection.value = { start: 0, end: 0, text: '' }; selectionRect.value = null
      revisionInstructions.delete(target.id)
      ai.statusText.value = '已采纳改后的文字，改动处的批注待重审。' + affectedNote()
    }
  }, true)
}
/** 只处理确认框打开时列出的候选；确认期间新生成的候选不受影响。 */
function askRejectAllRevisions() {
  const ids = revisionViews.value.map(item => item.id)
  dialog.warning({ title: '全部不用？', content: `本章 ${ids.length} 条正文修订候选都标为「不用」，正文不变。确认期间新生成的候选不受影响。`,
    positiveText: '全部不用', negativeText: '取消',
    onPositiveClick: () => runDecision(async () => {
      for (const id of ids) { await session.rejectRevision(id); revisionInstructions.delete(id) }
      message.success(`已标为不用：${ids.length} 条候选`)
    }) })
}
async function rejectRevision(id: string) {
  await runDecision(async () => { await session.rejectRevision(id); revisionInstructions.delete(id) })
}
function clearErrors() { session.saveError.value = ''; ai.error.value = '' }

async function saveAdvisorSuggestion(action: 'plan' | 'note', suggestion: WritingAdviceSuggestion) {
  if (advisorSaving.value) return
  advisorSaveError.value = ''
  try {
    if (!session.saved.value) await session.saveNow()
    const sourceVersion = advisor.getSuggestionSourceVersion(suggestion)
    if (!sourceVersion) throw new Error('这份写作建议已过期，请重新分析后保存。')
    const n = session.novel.value, c = session.chapter.value
    if (!n || !c) throw new Error('作品或章节不存在。')
    advisorSaving.value = true
    await workspace.commitWritingSuggestion(n.id, {
      action,
      chapterId: c.id,
      sourceVersion,
      suggestion: JSON.parse(JSON.stringify(suggestion)),
    })
    session.markChanged()
    message.success(action === 'note' ? '已记入本章笔记，可在「记忆」页查看' : '已存为下一章计划')
  } catch (cause) {
    advisorSaveError.value = errorText(cause, String(cause))
  } finally {
    advisorSaving.value = false
  }
}

async function copyAdvisorSuggestion(suggestion: WritingAdviceSuggestion) {
  const text = `${suggestion.title}\n${suggestion.approach}${suggestion.nextBeat ? `\n下一拍：${suggestion.nextBeat}` : ''}`
  try {
    await copyText(text)
    message.success('已复制方向思路')
  }
  catch { advisorSaveError.value = '复制失败，请手动选择文本。' }
}
watch([marginItems, showMargins, sideOpen, deskOpen, focused, versionOpen], () => { void nextTick(scheduleMargins) }, { flush: 'post' })
watch([paper, editorHost], (elements, previous) => {
  previous?.forEach(element => { if (element) layoutObserver?.unobserve(element) })
  elements.forEach(element => { if (element) layoutObserver?.observe(element) })
  scheduleMargins()
}, { flush: 'post' })
function onWindowResize() {
  if (window.innerWidth <= 1120 && deskOpen.value) sideOpen.value = false
  selectionRect.value = null; scheduleMargins()
}
/** 左栏「目录 | 查找」。写作台每换一章会重新挂载，查找状态放在 writeFind 模块里，换章后还在。 */
const find = useFindState(novelId.value)
const findPanel = ref<InstanceType<typeof WriteSearchPanel>>()
// 分卷就绪时写作台可能仍在加载，目录还没挂载。同卷切章也不会改变卷号。
// 等目录可见、正文和路由一致，再等自动展开的卷渲染完。只开关查找时保留手动滚动位置。
let revealedChapterId = ''
watch([chapterTree, () => currentGroup.value?.key, chapterId, () => session.chapter.value?.id, () => find.open],
  ([tree, group, id, active, searching], [previousTree, previousGroup]) => {
    if (tree !== previousTree || group !== previousGroup) revealedChapterId = ''
    if (!tree || !group || searching || id !== active || id === revealedChapterId) return
    revealedChapterId = id
    void nextTick(() => tree.reveal())
  }, { flush: 'post' })
function openFind() {
  sideOpen.value = true
  focused.value = false
  find.open = true
  void nextTick(() => findPanel.value?.focus())
}
/** 点了一条查找结果：同章直接选中；别的章先换章，新的写作台载入正文后再选中第 n 处。 */
let mounted = true
onBeforeUnmount(() => { mounted = false })
function onFind(target: FindTarget) {
  find.pending = target
  if (target.chapterId === chapterId.value) revealFind()
  // 换章没成功（例如保存失败）就不再记着
  else void openChapter(target.chapterId).then(() => { if (mounted) find.pending = undefined })
}
function revealFind(tries = 0) {
  const target = find.pending
  if (!target || target.chapterId !== chapterId.value || session.loading.value) return
  const at = nthIndex(session.content.value, target.query, target.nth)
  if (at < 0) { find.pending = undefined; return }
  // 编辑器换完正文要几帧
  if (editor.value?.revealRange(at, at + target.query.length)) find.pending = undefined
  else if (tries < 30) requestAnimationFrame(() => revealFind(tries + 1))
}
watch([() => session.loading.value, editor], () => void nextTick(() => revealFind()), { flush: 'post', immediate: true })
/** 写作台里各章已保存的正文。替换和撤销前先保存本章，再拿这份核对。 */
async function storedChapters() {
  const n = session.novel.value
  if (!n) throw new Error('作品不存在，请重新打开。')
  if (!session.saved.value) await session.saveNow()
  return { novelId: n.id, chapters: new Map((novels.getNovel(n.id)?.chapters ?? []).map(chapter => [chapter.id, chapter])) }
}
/** 全书替换：核对每章正文还是预览时的样子，再一次保存所有改动；本章被改到时让编辑器跟上。 */
async function applyBookReplace(request: BookReplaceRequest) {
  const { novelId: id, chapters: stored } = await storedChapters()
  if (request.plans.some(plan => stored.get(plan.chapterId)?.content !== plan.before)) throw new Error('正文在预览后有变化，请关掉预览重新打开。')
  const changed = new Set(await novels.replaceChapterContents(id,
    request.plans.map(plan => ({ chapterId: plan.chapterId, expected: plan.before, next: plan.after })), '全书替换前版本'))
  if (changed.has(chapterId.value)) session.syncFromStore()
  const done = request.plans.filter(plan => changed.has(plan.chapterId))
  find.lastReplace = { query: request.query, replacement: request.replacement, count: done.reduce((sum, plan) => sum + plan.count, 0),
    chapters: done.map(plan => ({ chapterId: plan.chapterId, before: plan.before, after: plan.after })) }
}
/** 撤销上一次全书替换：只恢复替换后没再改过、也没锁定的章，其余留给各章「版本历史」。 */
async function undoBookReplace() {
  const record = find.lastReplace
  if (!record) return { restored: 0, skipped: 0 }
  const { novelId: id, chapters: stored } = await storedChapters()
  const restorable = record.chapters.filter(item => {
    const chapter = stored.get(item.chapterId)
    return chapter?.status !== 'locked' && chapter?.content === item.after
  })
  const changed = new Set(await novels.replaceChapterContents(id,
    restorable.map(item => ({ chapterId: item.chapterId, expected: item.after, next: item.before })), '撤销全书替换前版本'))
  if (changed.has(chapterId.value)) session.syncFromStore()
  find.lastReplace = undefined
  return { restored: changed.size, skipped: record.chapters.length - restorable.length }
}
function onKey(event: KeyboardEvent) {
  if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'f') {
    event.preventDefault()
    openFind()
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
    event.preventDefault()
    if (!busy.value && !locked.value) void save()
  }
  if (event.altKey && !event.ctrlKey && !event.metaKey && event.code === 'KeyN' && !locked.value && !busy.value) {
    event.preventDefault()
    termOpen.value = true
  }
  if (event.key === 'Escape' && !completionOpen.value) { selectionRect.value = null; modeInfoOpen.value = false; focused.value = false }
}
onMounted(() => {
  layoutObserver = new ResizeObserver(scheduleMargins)
  ;[paper.value, editorHost.value, ...marginElements.values()].forEach(element => { if (element) layoutObserver?.observe(element) })
  window.addEventListener('resize', onWindowResize)
  window.addEventListener('keydown', onKey)
  document.fonts?.addEventListener('loadingdone', scheduleMargins)
  void document.fonts?.ready.then(scheduleMargins)
  scheduleMargins()
})
onBeforeUnmount(() => {
  layoutObserver?.disconnect()
  cancelAnimationFrame(marginFrame)
  if (sealTimer) clearTimeout(sealTimer)
  window.removeEventListener('resize', onWindowResize)
  window.removeEventListener('keydown', onKey)
  document.fonts?.removeEventListener('loadingdone', scheduleMargins)
})

// 伏笔提醒：超期或久未推进的伏笔数量显示在状态栏，点开规划页查看
const foreshadowAlerts = computed(() => {
  const current = session.novel.value
  return current ? foreshadowReminders(current.eventLog || [], lastWrittenChapterIndex(current.chapters)) : []
})
const currentPendingCanon = computed(() => {
  const current = session.novel.value
  const ch = session.chapter.value
  return current && ch ? deriveChapterPendingCanon(current.id, ch, workspace.getCandidates(current.id), '本章') : null
})
const previousPendingCanon = computed(() => {
  const current = session.novel.value
  const ch = session.chapter.value
  return current && ch ? derivePreviousChapterPendingCanon(current, ch.id, workspace.getCandidates(current.id)) : null
})
</script>

<style scoped>
.canon-reminder-banner { border-color: color-mix(in srgb, var(--jin) 45%, var(--line)); background: var(--jin-soft); }
.canon-reminder-banner .m-btn { margin-left: auto; flex-shrink: 0; }
.gate-canon-note { margin: 6px 0 10px; padding: 7px 10px; border-radius: 6px; background: var(--jin-soft); color: var(--ink-2); font-size: 13px; line-height: 1.5; }
.mode-wrap { display: flex; align-items: center; position: relative; gap: 4px; }.mode-wrap .m-seg button { padding: 0 8px; }.mode-info { width: 22px; height: 26px; color: var(--ink-4); }
.mode-pop { display: none; position: absolute; z-index: 100; right: 0; top: calc(100% + 8px); width: 350px; padding: 16px; border: 1px solid var(--line); border-radius: 10px; background: var(--paper); box-shadow: var(--shadow-3); white-space: normal; font-size: 12px; }
.mode-pop.open, .mode-wrap:has(.mode-info:hover) .mode-pop, .mode-wrap:has(.mode-info:focus-visible) .mode-pop { display: block; }.mode-pop > strong { color: var(--ink-2); font-size: 12px; }.mode-pop > div { display: grid; grid-template-columns: 35px 1fr; gap: 10px; margin-top: 12px; }.mode-pop b { font-size: 13px; }.mode-pop p { margin: 0; color: var(--ink-3); line-height: 1.65; }.mode-pop small { display: flex; gap: 6px; padding-top: 12px; margin-top: 12px; border-top: 1px solid var(--line); font-size: 12px; color: var(--ink-3); }
.status-save { display: inline-flex; align-items: center; gap: 6px; color: var(--ink-3); font-size: 12px; cursor: pointer; }.status-save:hover:not(:disabled) { color: var(--ink); }.status-save i { width: 6px; height: 6px; border-radius: 50%; background: var(--qing); }.status-save i.warn { background: var(--jin); }.view-on { color: var(--ink-2); }.status-note { max-width: 240px; overflow: hidden; text-overflow: ellipsis; }
.top-sep { width: 1px; height: 14px; background: var(--line-2); flex: none; }
.top-gate-btn { height: 28px; padding: 0 10px; font-size: 12px; border-radius: 6px; gap: 5px; white-space: nowrap; }
/* 顶栏「完成本章」与三步弹层 */
.finish-wrap { position: relative; display: flex; }
.finish-next { margin-left: 2px; padding-left: 8px; border-left: 1px solid color-mix(in srgb, var(--on-solid) 40%, transparent); font-weight: 400; }
.finish-pop { position: absolute; z-index: 120; top: calc(100% + 8px); right: 0; width: 380px; max-width: calc(100vw - 24px); padding: 14px 16px 12px; border: 1px solid var(--line-2); border-radius: var(--r-m); background: var(--paper); color: var(--ink); box-shadow: var(--shadow-3); font-size: 13px; white-space: normal; }
.finish-pop header { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.finish-pop h3 { margin: 0; font: 600 15px/1.4 var(--f-serif); flex: none; }
.finish-pop header small { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--ink-3); font-size: 12px; }
.finish-track { display: flex; align-items: center; gap: 4px; margin: 10px 0 12px; color: var(--ink-4); font-size: 12px; white-space: nowrap; }
.finish-track span { display: inline-flex; align-items: center; gap: 2px; }
.finish-track span.done { color: var(--qing); }
.finish-track span.cur { color: var(--zhu); font-weight: 600; }
.finish-track i { flex: 1; min-width: 4px; height: 1px; background: var(--line-2); }
.finish-steps { display: grid; gap: 8px; margin: 0; padding: 0; list-style: none; }
.finish-steps li { display: grid; grid-template-columns: 22px minmax(0, 1fr) auto; align-items: center; gap: 2px 10px; padding: 9px 10px; border: 1px solid var(--line); border-radius: 8px; }
.finish-steps .no { grid-row: 1 / 3; width: 22px; height: 22px; display: grid; place-items: center; border: 1px solid var(--line-2); border-radius: 50%; color: var(--ink-3); font: 600 12px var(--f-num); }
.finish-steps b { font-size: 13px; font-weight: 600; }
.finish-steps p { grid-column: 2; margin: 0; color: var(--ink-3); font-size: 12px; line-height: 1.55; }
.finish-steps .m-btn { grid-column: 3; grid-row: 1 / 3; }
.finish-steps li.cur { border-color: var(--zhu); background: var(--zhu-soft); }
.finish-steps li.cur .no { border-color: var(--zhu); background: var(--zhu-solid); color: var(--on-solid); }
.finish-steps li.done .no { border-color: var(--qing); color: var(--qing); }
.finish-steps li.done b, .finish-steps li.done p { color: var(--ink-4); }
.finish-detail { display: block; color: var(--ink-4); }
.finish-detail.finish-canon { color: var(--jin); }
.finish-note { display: flex; align-items: center; gap: 6px; margin: 10px 0 0; color: var(--ink-3); font-size: 12px; }
/* 稿纸右上角的正文工具，滚动时保持可见 */
.paper-tools { position: sticky; top: 12px; z-index: 6; height: 0; }
.paper-tools > div { position: absolute; top: -34px; right: -26px; display: flex; gap: 2px; padding: 3px; border: 1px solid var(--line); border-radius: 8px; background: var(--paper); box-shadow: var(--shadow-1); }
.paper-tool { width: 30px; height: 28px; display: grid; place-items: center; border-radius: var(--r-s); color: var(--ink-3); }
.paper-tool:hover:not(:disabled) { background: var(--panel-2); color: var(--ink); }
.paper-tool[aria-pressed="true"], .paper-tool[aria-expanded="true"] { background: var(--zhu-soft); color: var(--zhu); }
.paper-tool:disabled { opacity: .4; cursor: not-allowed; }
.paper-tool-sep { width: 1px; margin: 5px 3px; background: var(--line); }
.paper-tools :deep(.term-pop) { top: calc(100% + 8px); bottom: auto; left: auto; right: 0; }
.write-type-control { position: relative; flex: none; }
.write-type-pop { position: absolute; z-index: 120; right: 0; top: calc(100% + 8px); width: min(320px, calc(100vw - 86px)); max-height: calc(100vh - 64px); overflow: auto; box-sizing: border-box; padding: 12px 14px; border: 1px solid var(--line-2); border-radius: 7px; background: var(--paper); color: var(--ink); box-shadow: var(--shadow-3); white-space: normal; }
.paper-stage, .paper-findings { display: inline-flex; align-items: center; gap: 5px; height: 22px; padding: 0 9px; border-radius: 11px; font-size: 12px; white-space: nowrap; }
.paper-stage { background: var(--dai-soft); color: var(--dai); }
.paper-stage i { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.paper-stage.revision { background: var(--zhu-soft); color: var(--zhu); }
.paper-stage.done { background: var(--qing-soft); color: var(--qing); }
.paper-findings { background: var(--jin-soft); color: var(--jin); }
.paper-stage:hover, .paper-findings:hover { box-shadow: inset 0 0 0 1px currentColor; }
.write-type-pop > header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; }
.write-type-pop > header strong { font-size: 13px; }
.write-type-tidy { display: grid; gap: 6px; margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--line); }
.write-type-tidy .m-btn { justify-self: start; }
.write-type-tidy small { color: var(--ink-3); font-size: 12px; line-height: 1.6; }
.write-type-field { display: grid; grid-template-columns: 1fr auto; gap: 7px 12px; padding: 8px 0; color: var(--ink-2); font-size: 12px; }
.write-type-field output { color: var(--ink-3); font: 12px var(--f-num); }
.write-type-field input { grid-column: 1 / -1; width: 100%; margin: 0; accent-color: var(--zhu); }
.selection-tools { position: fixed; z-index: 60; display: flex; flex-wrap: wrap; width: max-content; max-height: calc(100vh - 98px); overflow-y: auto; box-sizing: border-box; align-items: center; justify-content: center; gap: 3px; padding: 5px 8px; border-radius: 8px; background: var(--rail); color: var(--rail-hi); box-shadow: var(--shadow-3); font: 12px/1.5 var(--f-ui); }
.selection-toggle { color: var(--rail-ink); }
.selection-tools > span { color: var(--rail-ink); font: 11px var(--f-num); padding: 0 6px; }.selection-tools button { padding: 5px 7px; border-radius: 4px; white-space: nowrap; }.selection-tools button:hover { background: var(--rail-active); }.selection-tools button:disabled { opacity: .4; cursor: not-allowed; }.selection-tools i { height: 16px; border-left: 1px solid var(--rail-line); margin: 0 3px; }
.selection-skills { display: flex; flex-basis: 100%; flex-wrap: wrap; justify-content: center; gap: 3px; padding-top: 4px; margin-top: 2px; border-top: 1px solid var(--rail-line); }
.selection-tone { display: grid; flex-basis: 100%; gap: 6px; padding-top: 6px; margin-top: 2px; border-top: 1px solid var(--rail-line); }
.selection-tone-group { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 3px; }
.selection-tone-group strong { color: var(--rail-ink); font-size: 11px; font-weight: 600; margin-right: 3px; }
.selection-tone-group button.on, .selection-tone-actions button.on { background: var(--rail-active); color: var(--rail-hi); }
.selection-tone-actions { display: flex; justify-content: center; gap: 5px; }
.focus-hint { position: fixed; left: 50%; bottom: 44px; transform: translateX(-50%); font-size: 13px; color: var(--ink-3); background: var(--paper); padding: 6px 12px; border-radius: 20px; box-shadow: var(--shadow-1); z-index: 30; }.is-focused .paper-margins { opacity: .4; transition: opacity .2s; }.is-focused .paper-margins:hover { opacity: 1; }
.edit-accept { display: grid; gap: 6px; margin-top: 8px; }.edit-accept textarea { width: 100%; box-sizing: border-box; font: 14px/1.8 var(--f-serif); resize: vertical; }.edit-accept p { margin: 0; }.edit-accept-actions { display: flex; gap: 6px; }
.candidate-section-title { font-size: 12px; color: var(--ink-3); margin: 18px 0 10px; }.revision-diff { max-height: 440px; overflow: auto; margin: 10px 0; }.revision-stale { color: var(--zhu) !important; font-size: 12px; line-height: 1.6; }
.context-note { margin: 0 0 18px; font-size: 13px; color: var(--ink-3); line-height: 1.7; }.context-section { margin-bottom: 20px; }.context-section h4 { font: 600 12px var(--f-ui); color: var(--ink-3); margin: 0 0 10px; letter-spacing: .06em; }.memory-person { display: flex; gap: 10px; align-items: flex-start; padding: 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--paper); margin-bottom: 6px; }.memory-person > div { min-width: 0; }.memory-person strong { font-size: 13px; }.memory-person small { display: block; font-size: 13px; color: var(--ink-3); }.knowledge-chips { display: flex; gap: 4px; flex-wrap: wrap; margin-top: 5px; }.knowledge-chips span { padding: 2px 6px; font-size: 11px; background: var(--panel-2); color: var(--ink-3); border-radius: 4px; overflow-wrap: anywhere; }.knowledge-chips .knows { background: var(--qing-soft); color: var(--qing); }.knowledge-chips .suspects { background: var(--jin-soft); color: var(--jin); }.knowledge-chips .false_belief { background: var(--zi-soft); color: var(--zi); }.context-warning { font-size: 13px; color: var(--zi); }.memory-promise { display: flex; align-items: center; gap: 8px; padding: 7px 0; border-bottom: 1px dashed var(--line); font-size: 13px; }.memory-promise i { background: var(--qing); }.memory-promise small { margin-left: auto; white-space: nowrap; color: var(--ink-4); font-size: 11px; }.memory-beat { display: flex; gap: 8px; align-items: flex-start; font-size: 13px; margin: 8px 0; color: var(--ink-2); }.memory-beat .icon { color: var(--ink-4); margin-top: 3px; }.memory-scene { padding: 10px; margin-bottom: 6px; border: 1px solid var(--line); border-radius: 6px; font-size: 13px; background: var(--paper); }.memory-scene.on { border-color: var(--zhu); }.memory-scene p { margin: 5px 0; color: var(--ink-2); }.memory-scene small { color: var(--ink-3); }.context-isolation { display: flex; gap: 8px; padding: 10px; border: 1px dashed var(--line-2); border-radius: 8px; font-size: 13px; color: var(--ink-3); line-height: 1.65; }.memory-panel :deep(.time-box) { margin: 0 0 18px; }.m-link { color: var(--dai); text-decoration: none; font-size: 13px; }.panel-title .m-link { display: inline-flex; align-items: center; }
.completion-overlay .gate-list { padding: 0; }.completion-overlay .gate-row { grid-template-columns: 9px 110px 1fr; }.completion-changes { border-top: 1px solid var(--line); padding-top: 12px; margin-top: 18px; }.completion-changes h4 { margin: 0 0 8px; font: 600 14px var(--f-serif); }.completion-changes p { display: flex; align-items: flex-start; gap: 7px; font-size: 12px; line-height: 1.65; }.completion-changes .m-tag { flex: none; margin-top: 1px; }.completion-note { padding: 10px; background: var(--panel); color: var(--ink-3); font-size: 12px; line-height: 1.7; }
.seal-overlay { position: fixed; inset: 0; z-index: 910; pointer-events: none; display: grid; place-content: center; justify-items: center; gap: 30px; background: color-mix(in srgb, var(--paper) 60%, transparent); }.chapter-seal { width: 172px; height: 172px; display: grid; place-items: center; border: 6px solid var(--zhu); color: var(--zhu); font: 700 54px/1 var(--f-kai); letter-spacing: .08em; writing-mode: vertical-rl; border-radius: 8px; transform: rotate(-8deg); box-shadow: inset 0 0 0 3px var(--paper), inset 0 0 0 5px var(--zhu); animation: chapter-stamp .7s var(--ease); }.seal-overlay > span { font-size: 12px; color: var(--ink-2); }@keyframes chapter-stamp { 0% { opacity: 0; transform: rotate(-18deg) scale(2.4); }65% { opacity: 1; transform: rotate(-8deg) scale(.94); }100% { transform: rotate(-8deg) scale(1); } }
.write-page { --side-w: 220px; --desk-w: 368px; position: absolute; inset: 0; display: grid; grid-template-columns: var(--side-w) minmax(0, 1fr) var(--desk-w); min-height: 0; background: var(--desk); }
.write-page.no-side { --side-w: 0px; }.write-page.no-desk { --desk-w: 0px; }
.write-main { grid-column: 2; min-width: 0; min-height: 0; overflow: hidden; display: flex; flex-direction: column; padding: 28px; position: relative; }
.write-main > .write-banner { flex: none; }
.write-side { min-width: 0; background: var(--panel); display: flex; flex-direction: column; min-height: 0; overflow: hidden; }
.tree-side { grid-column: 1; grid-row: 1; border-right: 1px solid var(--line); }.desk-side { grid-column: 3; grid-row: 1; border-left: 1px solid var(--line); }
.side-head, .panel-title { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 14px 14px 8px 16px; }
.side-head strong { font: 600 13px var(--f-ui); color: var(--ink-2); }
.side-tabs { display: inline-flex; gap: 2px; }
.side-tabs button { padding: 2px 10px; border: 0; border-radius: var(--r-s); background: transparent; color: var(--ink-3); font: 13px var(--f-ui); cursor: pointer; }
.side-tabs button[aria-selected="true"] { background: var(--paper); color: var(--ink); font-weight: 600; box-shadow: var(--shadow-1); }.panel-title strong { font: 600 14px var(--f-serif); }
.outline-link, .revision-link { display: inline-flex; align-items: center; gap: 4px; height: 22px; padding: 0 8px; border: 1px solid var(--zhu-mid); border-radius: 11px; color: var(--zhu); background: var(--zhu-soft); font-size: 12px; }
.outline-link:hover, .revision-link:hover { border-color: var(--zhu); }
.revision-link { min-height: 24px; white-space: nowrap; }
.revision-card:focus { border-color: var(--zhu); }
.outline-link.none { color: var(--ink-3); border-color: var(--line-2); background: transparent; }
.outline-board-link { display: inline-block; margin-top: 16px; font-size: 13px; }
.review-seg { display: flex; flex-direction: column; gap: 6px; margin: 0 0 12px; padding-bottom: 12px; border-bottom: 1px solid var(--line); }
.review-seg .m-seg { align-self: flex-start; }
.review-seg small { color: var(--ink-3); font-size: 12px; }
.revision-bulk { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 0 0 10px; padding: 8px 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--panel); font-size: 12.5px; color: var(--ink-2); }
.tree-foot { padding: 12px 16px; border-top: 1px solid var(--line); display: grid; gap: 7px; color: var(--ink-3); font-size: 12px; }.tree-progress { display: flex; justify-content: space-between; gap: 8px; }.tree-progress .m-num { white-space: nowrap; }.tree-foot a { display: flex; align-items: center; font-size: 12px; }
.write-banner { max-width: 840px; margin: 0 auto 14px; display: flex; gap: 10px; align-items: flex-start; padding: 9px 14px; border-radius: 8px; background: var(--dai-soft); color: var(--dai); font-size: 12px; }.write-banner .icon { margin-top: 3px; }.finalized-banner { background: var(--qing-soft); color: var(--qing); }
.paper { --paper-inset: 48px; --margin-w: 198px; flex: 1 1 0; min-height: 0; width: 100%; max-width: 840px; margin: 0 auto; display: flex; flex-direction: column; background: var(--paper); border-radius: 4px; box-shadow: var(--shadow-2); padding: 56px var(--margin-w) 64px var(--paper-inset); position: relative; transition: max-width .18s ease, padding .18s ease, border-radius .18s ease; }
.paper.mobile-preview { --paper-inset: 20px; --margin-w: 0px; max-width: 430px; padding: 28px 20px 48px; border-radius: 22px; }
.paper.mobile-preview::after { inset: 7px; border-radius: 16px; }
.paper.mobile-preview .chapter-title { font-size: 22px; }
.mobile-preview-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 16px; padding: 6px 10px; border: 1px dashed var(--line-2); border-radius: 8px; background: var(--panel); color: var(--ink-3); font-size: 12px; }
.write-type-toggle { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--line); font-size: 12px; color: var(--ink-2); cursor: pointer; }
.tree-fs { display: flex; align-items: center; gap: 6px; padding: 7px 9px; border-radius: 7px; background: var(--zhu-soft); color: var(--zhu); font-size: 12px; text-decoration: none; }.tree-fs b { font-weight: 600; }.tree-fs span { margin-left: auto; }.tree-fs:hover span { text-decoration: underline; }
.paper:not(.with-margins) { padding-right: var(--paper-inset); }
.paper:not(.with-margins) :deep(.pte-doc) { padding-right: 0; }
.paper.with-margins::before { content: ''; position: absolute; top: 150px; bottom: 40px; right: var(--margin-w); border-left: 1px dashed var(--line-2); }
.paper::after { content: ''; position: absolute; inset: 10px; border: 1px solid var(--line); border-radius: 2px; pointer-events: none; opacity: .55; }
.paper-head { position: relative; flex: none; margin-bottom: 32px; }.paper-kicker { color: var(--zhu); font: 500 13px/1 var(--f-serif); letter-spacing: .35em; margin-bottom: 12px; }
.chapter-title { width: 100%; border: 0; outline: 0; background: transparent; color: var(--ink); font: 600 30px/1.3 var(--f-serif); letter-spacing: .06em; padding: 0; }
.paper-meta { display: flex; flex-wrap: wrap; gap: 6px 14px; color: var(--ink-3); font-size: 13px; margin-top: 14px; }.paper-meta span { display: flex; align-items: center; gap: 5px; }.paper-meta .m-link { font-size: 13px; }
.paper-mnote { position: absolute; left: calc(100% + 16px); bottom: 4px; width: calc(var(--margin-w) - 32px); font: 14px/1.4 var(--f-kai); color: var(--ink-3); text-align: left; background: none; border: 0; padding: 0; cursor: pointer; }.paper-mnote:hover { color: var(--zhu); }.paper-mnote-go { color: var(--zhu); }
.margin-edge { position: absolute; left: 16px; right: 12px; z-index: 2; pointer-events: auto; font: 13px/1.4 var(--f-ui); color: var(--zhu); background: var(--paper); border: 1px dashed var(--line-2); border-radius: 12px; padding: 3px 10px; text-align: center; cursor: pointer; }.margin-edge:hover { background: var(--hover); }.margin-edge.top { top: 4px; }.margin-edge.bottom { bottom: 4px; }
.paper-margins { position: absolute; right: 0; width: var(--margin-w); overflow: hidden; pointer-events: none; }.margin-item { position: absolute; width: 100%; padding: 4px 16px 0; pointer-events: auto; }
.margin-note { display: block; font: 15px/1.55 var(--f-kai); color: var(--zhu); text-align: left; position: relative; overflow-wrap: anywhere; }
.margin-note::before { content: ''; position: absolute; left: -16px; top: 10px; width: 12px; height: 1px; background: currentColor; opacity: .5; }.margin-note b { display: inline-grid; place-items: center; width: 16px; height: 16px; font: 600 10px/1 var(--f-num); border: 1px solid currentColor; border-radius: 50%; margin-right: 5px; vertical-align: 2px; }.margin-note span { display: block; font: 12px/1.4 var(--f-ui); color: var(--ink-3); margin-top: 3px; }
.margin-note.warning { color: var(--jin); }.margin-note.suggestion { color: var(--dai); }.margin-note.foreshadowing { color: var(--qing); }.margin-note.done { color: var(--ink-4); }.margin-note.done > b { opacity: .6; }.margin-note:hover { transform: translateX(2px); }
.margin-slip { background: var(--slip); border: 1px solid var(--slip-line); border-radius: 3px; padding: 11px 10px 9px; box-shadow: var(--shadow-slip); transform: rotate(-.6deg); position: relative; }
.margin-slip::before { content: ''; position: absolute; top: -5px; left: 50%; width: 10px; height: 10px; border-radius: 50%; background: var(--zhu-solid); box-shadow: var(--shadow-1); }
.slip-head { display: flex; justify-content: space-between; gap: 6px; font-size: 11px; color: var(--ink-3); margin-bottom: 6px; }.slip-head span:last-child { color: var(--jin); white-space: nowrap; }
.slip-body { max-height: 220px; overflow: auto; }
.slip-story { font: 14px/1.6 var(--f-serif); margin: 0 0 5px; }.slip-detail { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 140px; overflow: auto; font-size: 12px; color: var(--ink-2); margin: 0 0 8px; }.slip-acts { display: flex; gap: 4px; margin-top: 9px; flex-wrap: wrap; }.slip-acts .m-btn { height: 24px; padding: 0 6px; font-size: 12px; }
.version-panel { flex: none; margin: -8px 24px 20px 0; padding: 12px; border: 1px solid var(--line); border-radius: 7px; background: var(--panel-2); }.version-panel-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }.version-panel p { margin: 5px 0 10px; }.version-actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }.version-select { min-width: 0; width: 100%; padding: 6px 8px; border: 1px solid var(--line-2); border-radius: 5px; background: var(--paper); color: var(--ink); }
.editor-host { flex: 1 1 0; min-height: 0; overflow: hidden; }
.gate-stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; margin: 0 0 12px; }.gate-stats > div { padding: 10px 8px; border-radius: 8px; background: var(--panel); border: 1px solid var(--line); }.gate-stats b { display: block; font: 600 20px/1.2 var(--f-num); }.gate-stats span { font-size: 12px; color: var(--ink-3); }.gate-stats .bad b { color: var(--zhu); }.gate-detail { margin: 0 0 10px; font-size: 12px; line-height: 1.6; color: var(--ink-3); }
.desk-tabs { display: flex; border-bottom: 1px solid var(--line); overflow-x: auto; }.desk-tabs button { flex: 1; min-width: 54px; padding: 14px 6px 11px; font-size: 12px; color: var(--ink-3); border-bottom: 2px solid transparent; white-space: nowrap; }.desk-tabs button.on { color: var(--zhu); border-bottom-color: var(--zhu); }.desk-tabs b { margin-left: 3px; font-size: 11px; }
.desk-panel { flex: 1; overflow: auto; }.desk-empty { padding: 20px 16px; line-height: 1.7; }.finding, .candidate { padding: 14px 16px; border-bottom: 1px solid var(--line); cursor: pointer; }.finding:hover, .candidate:hover { background: var(--panel-2); }.finding-head { display: flex; align-items: flex-start; gap: 7px; font-size: 12.5px; line-height: 1.5; }.finding p, .candidate p { margin: 8px 0 0; font-size: 12px; line-height: 1.65; color: var(--ink-3); }.finding.accepted, .finding.intentional { opacity: .6; }.finding-actions { display: flex; gap: 5px; margin-top: 9px; flex-wrap: wrap; }.quote { padding-left: 9px; border-left: 2px solid var(--zhu-mid); color: var(--ink-2) !important; }.review-report { margin: 12px 16px; padding: 10px; background: var(--panel-2); white-space: pre-wrap; font-size: 12px; line-height: 1.6; max-height: 260px; overflow: auto; }
.desk-panel.chat-panel { display: flex; flex-direction: column; padding: 0; overflow: hidden; }
.chat-host { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.memory-plan-links { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-top: 6px; }
.memory-note-body { white-space: pre-wrap; word-break: break-word; }
.zhu-soft-btn { border-color: color-mix(in srgb, var(--zhu) 45%, var(--line)); background: var(--zhu-soft); color: var(--zhu); font-weight: 600; }
.coverage { position: relative; margin: 12px 16px; height: 7px; border-radius: 5px; background: var(--panel-2); overflow: hidden; }.coverage span { display: block; height: 100%; background: var(--zhu-solid); }.coverage small { display: block; margin-top: 7px; color: var(--ink-4); font-size: 11px; }
.background-checks, .banned-report { margin: 12px 16px; padding: 10px; border: 1px solid var(--line); border-radius: 7px; background: var(--panel-2); font-size: 12px; }
.background-checks > strong, .banned-report > strong { display: block; margin-bottom: 7px; }
.background-task { display: grid; grid-template-columns: 1fr auto; gap: 4px 8px; padding: 5px 0; border-top: 1px solid var(--line); }
.background-task small { grid-column: 1 / -1; color: var(--zhu); line-height: 1.5; }
.banned-report pre { margin: 6px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; font-size: 12px; line-height: 1.6; }
.gate-list { padding: 8px 16px; }.gate-row { display: grid; grid-template-columns: 9px 1fr auto; gap: 7px; align-items: baseline; padding: 9px 0; border-bottom: 1px dashed var(--line); font-size: 12px; }.gate-row i { width: 8px; height: 8px; border-radius: 50%; background: var(--line-2); }.gate-row i.ok { background: var(--qing); }.gate-row i.block { background: var(--zhu-solid); }.gate-row i.todo { background: var(--jin); }.gate-row small { color: var(--ink-4); text-align: right; }.time-box { margin: 10px 16px; padding: 12px; border: 1px solid var(--line); border-radius: 8px; font-size: 12px; }.time-box p { margin: 7px 0; color: var(--ink-3); line-height: 1.6; }.time-form { display: flex; gap: 7px; }.time-form input { width: 90px; border: 1px solid var(--line-2); border-radius: 5px; padding: 5px 7px; background: var(--paper); color: var(--ink); }.revision-note { margin: 10px 16px; padding: 10px; background: var(--zhu-soft); color: var(--ink-2); font-size: 12px; line-height: 1.6; }
.desk-tabs { gap: 2px; padding: 10px 12px 0; background: var(--panel); }
.desk-tabs button { height: 34px; padding: 0 10px; font-size: 13px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; border-bottom-width: 2px; margin-bottom: -1px; }
.desk-tabs button.on { font-weight: 600; }
.desk-tabs b { min-width: 16px; height: 16px; padding: 0 4px; border-radius: 8px; background: var(--zhu-solid); color: var(--on-solid); font: 600 10px/16px var(--f-num); }
.desk-panel { padding: 14px; }
.desk-panel > .panel-title { margin: -14px -14px 14px; padding: 12px 14px; }
.review-summary { padding: 14px; margin-bottom: 12px; border-radius: var(--r-m); background: var(--paper); border: 1px solid var(--line); }
.review-style-compare { padding: 10px 14px; margin-bottom: 12px; border-radius: var(--r-m); background: var(--paper); border: 1px solid var(--line); }
.review-style-compare summary { cursor: pointer; font-size: 13px; color: var(--ink-2); }
.review-style-compare[open] summary { margin-bottom: 8px; }
.review-summary-head, .review-summary-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.review-summary-head strong { font: 600 14px var(--f-serif); letter-spacing: .03em; }
.review-summary-meta { margin-top: 6px; font-size: 13px; }
.coverage-bars { display: flex; gap: 3px; margin: 9px 0 7px; }
.coverage-bars i { flex: 1; height: 6px; border-radius: 2px; background: var(--qing); }
.coverage-bars i.off { background: var(--line-2); }
.review-summary-foot { font-size: 13px; line-height: 1.45; }
.review-filters { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 12px; }
.review-filters .m-chip { height: 26px; }
.finding, .candidate { padding: 12px 13px; margin-bottom: 10px; border: 1px solid var(--line); border-left: 3px solid var(--line-2); border-radius: 8px; background: var(--paper); box-shadow: none; }
.finding.blocker { border-left-color: var(--zhu); }.finding.warning { border-left-color: var(--jin); }.finding.suggestion { border-left-color: var(--dai); }
.finding.foreshadowing { border-left-color: var(--qing); }.finding.foreshadowing .finding-type { color: var(--qing); font-weight: 600; }
.finding:hover, .candidate:hover { background: var(--paper); box-shadow: var(--shadow-1); }
.finding.on { box-shadow: 0 0 0 2px var(--zhu-mid), var(--shadow-1); }
.finding:focus-visible { outline: 2px solid var(--zhu); outline-offset: 2px; }
.finding.previous { border-left-style: dashed; }.finding.previous .finding-title, .finding.previous .finding-quote { opacity: .72; }
.finding-stale { display: block; margin: -2px 0 4px; color: var(--zi); font-size: 12px; }
.finding-hint { align-self: center; color: var(--ink-4); font-size: 13px; }
.margin-note.stale { opacity: .55; }.margin-note.stale:hover, .margin-note.stale.on { opacity: 1; }.margin-note.on > b { background: currentColor; color: var(--paper); }
.finding-head { align-items: center; font-size: 12px; color: var(--ink-3); }
.finding-type { white-space: nowrap; }.finding-loc { margin-left: auto; color: var(--ink-4); font-size: 11px; }
.finding-title { display: block; margin: 7px 0 6px; font-size: 13.5px; line-height: 1.5; }
.finding-quote { margin: 6px 0 8px !important; padding: 6px 10px; border-left: 2px solid var(--zhu-mid); background: var(--panel); border-radius: 0 4px 4px 0; color: var(--ink-2) !important; font: 13px/1.7 var(--f-serif) !important; }
.finding-detail p { margin: 6px 0 8px; font-size: 13px; line-height: 1.6; }
.finding-suggestion { margin: 8px 0; padding: 8px 10px; border-radius: 6px; background: var(--dai-soft); color: var(--ink-2); font-size: 12px; line-height: 1.55; }
.finding-actions { gap: 6px; margin-top: 9px; }
.stale-actions { align-items: center; }
.stale-actions small { flex-basis: 100%; font-size: 12px; line-height: 1.6; }
.review-report { margin: 12px 0 0; }
.desk-empty { padding: 28px 8px; }
.candidate { border-left-color: var(--jin); }
.candidate-preview { white-space: pre-wrap; overflow-wrap: anywhere; color: var(--ink-2); font: 12px/1.65 var(--f-ui); }
.candidate .finding-title { font-size: 13px; }
.candidate .quote { margin: 6px 0 8px !important; padding: 6px 10px; background: var(--panel); border-left-color: var(--zhu-mid); border-radius: 0 4px 4px 0; font: 13px/1.7 var(--f-serif); }
.write-loading, .write-error { padding: 60px; color: var(--ink-2); }.write-error { color: var(--zhu); }.write-toast { position: fixed; right: 24px; bottom: 52px; z-index: 30; display: flex; align-items: center; gap: 10px; max-width: 520px; padding: 10px 14px; background: var(--rail); color: var(--rail-hi); border-radius: 8px; box-shadow: var(--shadow-3); font-size: 12.5px; }
@media (min-width: 1600px) { .write-page { --side-w: 248px; --desk-w: 410px; }.write-page.no-side { --side-w: 0px; }.write-page.no-desk { --desk-w: 0px; }.paper { --paper-inset: 64px; --margin-w: 214px; padding-left: 64px; } }
@media (max-width: 1280px) { .finish-next { display: none; } }
@media (max-width: 1120px) { .write-page { --desk-w: 340px; }.write-page.no-desk { --desk-w: 0px; }.crumb-volume, .crumb-volume-sep { display: none; } }
@media (min-width: 801px) and (max-width: 1000px) { .write-page:not(.no-desk) .paper { --margin-w: 0px; }.write-page:not(.no-desk) .paper::before, .write-page:not(.no-desk) .paper-mnote, .write-page:not(.no-desk) .paper-margins { display: none; }.write-page:not(.no-desk) .paper :deep(.pte-doc) { padding-right: 0; } }
@media (max-width: 800px) { .write-page { --side-w: 0px; --desk-w: 0px; }.desk-side { grid-area: auto; position: absolute; z-index: 25; right: 0; top: 0; bottom: 0; width: min(390px, 88%); box-shadow: var(--shadow-3); }.tree-side { grid-area: auto; position: absolute; z-index: 26; left: 0; top: 0; bottom: 0; width: 235px; box-shadow: var(--shadow-3); }.write-main { padding: 18px 16px 24px; }.paper { --paper-inset: 32px; --margin-w: 170px; padding-left: 32px; padding-top: 40px; }.paper-meta { gap: 5px 8px; }.chapter-title { font-size: 26px; }.gate-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 600px) { .paper { --paper-inset: 24px; --margin-w: 0px; padding: 30px 24px 40px; min-height: 0 !important; }.paper::before, .paper-mnote, .paper-margins { display: none; }.write-main { padding: 12px 10px 20px; }.paper :deep(.pte-doc) { padding-right: 0; }.top-sep { display: none; }.paper-tools > div { right: -14px; }.mode-info { display: none; }.selection-tools { flex-wrap: wrap; height: auto; padding: 6px; }.selection-tools span { display: none; }.completion-overlay .m-modal-f { flex-wrap: wrap; }.completion-overlay .m-modal-f .l { width: 100%; } }
@media (prefers-reduced-motion: reduce) { .chapter-seal { animation: none; }.margin-note:hover { transform: none; } }
</style>
