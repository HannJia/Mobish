<template>
  <BookPage>
  <div class="characters-page" id="characters-page">
    <div class="chars-header">
      <div>
        <h2 class="page-title">人物资料</h2>
        <p class="page-subtitle">编辑人物设定本身；想看某一章时人物知道什么、处于什么状态，去典籍的“人物状态”。</p>
      </div>
      <div class="header-actions">
        <button type="button" class="m-btn" :aria-expanded="showFieldsPanel" @click="showFieldsPanel = !showFieldsPanel"><V3Icon name="sliders" size="s" />资料栏</button>
        <button type="button" class="m-btn zhu" :disabled="savingEdit" @click="startNewCharacter"><V3Icon name="plus" size="s" />手动添加</button>
        <button type="button" class="m-btn" :aria-busy="scanning" :disabled="scanning || relationshipScanning || characterScanSaving || !!characterScanResult" @click="aiScanCharacters">AI 扫描角色</button>
        <button v-if="scanning || relationshipScanning" type="button" class="m-btn" @click="cancelAnalysis">停止</button>
        <button type="button" class="m-btn" :aria-busy="relationshipScanning" :disabled="characters.length < 2 || scanning" @click="showRelationshipScan = true">补全关系</button>
      </div>
    </div>
    <CharacterFieldsPanel v-if="showFieldsPanel && novel" :novel="novel" @close="showFieldsPanel = false" />

    <EditorRecoveryPicker :drafts="recoverableDrafts" :busy="recoveryBusy || savingEdit || scanning || relationshipScanning"
      :conflict="recoveryConflict" @restore="restoreEditorInput" @discard="discardEditorInput" />
    <p v-if="recoveryPending" role="status">正在保存或等待重试的输入：{{ recoveryPending }} 份</p>
    <div v-for="failure in recoveryFailures" :key="failure.session.identity.id" class="entity-source-alert" role="alert">
      {{ failure.session.identity.scope }}（{{ failure.session.identity.novelId }}）：{{ failure.message }}
      <button type="button" class="m-btn sm" @click="retryEditorInput">重试保存</button>
      <button type="button" class="m-btn sm" @click="forkEditorInput(failure.session)">另存当前输入</button>
      <button type="button" class="m-btn sm" @click="pendingInputDiscard = { session: failure.session, expected: failure.expected }">放弃未保存的修改</button>
    </div>
    <div v-if="pendingInputDiscard" class="paper-panel">
      放弃这次未保存的修改？已保存的内容不受影响。
      <button type="button" class="m-btn sm" :disabled="recoveryBusy" @click="discardPendingEditorInput">确认放弃</button>
      <button type="button" class="m-btn sm" :disabled="recoveryBusy" @click="pendingInputDiscard = null">保留</button>
    </div>
    <details v-if="recoveredPartial" class="paper-panel">
      <summary>已恢复未完成扫描（{{ recoveredPartial.kind === 'character-scan' ? '角色' : '关系' }}）</summary>
      <p>这些片段尚未形成可提交候选。可查看保留内容，再点击扫描按钮重新请求。</p>
      <pre style="white-space: pre-wrap; max-height: 240px; overflow: auto">{{ recoveredPartial.payload?.rawOutput || '请求未返回可展示片段。' }}</pre>
    </details>
    <div v-if="characterScanResult" class="paper-panel" aria-label="角色扫描待保存结果">
      <p>已得到 {{ characterScanResult.candidates.length }} 条角色候选，保存后可在章节审校中核对。</p>
      <p v-if="characterScanError" role="alert">{{ characterScanError }}</p>
      <button type="button" class="m-btn zhu" :aria-busy="characterScanSaving" :disabled="characterScanSaving" @click="saveScannedCharacters">重试保存角色候选</button>
      <button type="button" class="m-btn" :disabled="characterScanSaving" @click="discardCurrentScan('character')">放弃本次候选</button>
    </div>

    <p v-if="characterHistoryLoading" role="status">正在读取人物关系…</p>
    <p v-if="characterHistoryError" class="entity-source-alert" role="alert">{{ characterHistoryError }} <button type="button" class="m-btn sm" @click="loadCharacterHistory">重新读取</button></p>
    <div class="relationship-boundary">
      <span>关系图和人物详情显示最新一章结束时的关系与认知。</span>
      <router-link class="m-link" :to="{ path: '/codex/' + novelId, query: { tab: 'relations', returnTo: route.fullPath } }">按章节回看关系与知情 → 典籍</router-link>
    </div>
    <p v-for="item in relationshipProjection.invalid" :key="item.record.id" class="entity-source-alert" role="status">{{ item.record.summary }}：{{ item.issue }}，关系待核对。</p>
    <div v-if="novel" class="char-history-row">

    <details class="paper-panel char-history">
      <summary>人物变更影响</summary>
      <StoryImpactHistory :novel="novel" :reports="reconstructionWorkspace.getImpactReports(novelId)" root-kind="character"
        :workspace="{ creationDraft: reconstructionWorkspace.getCreationDraft(novelId), storyMemories: reconstructionWorkspace.getStoryMemories(novelId) }" />
    </details>
    </div>
    <!-- 筛选栏 -->
    <div class="filter-bar">
      <div class="character-view-tabs" role="group" aria-label="角色视图"><button type="button" :class="{ active: viewMode === 'grid' }" :aria-pressed="viewMode === 'grid'" @click="viewMode = 'grid'">列表</button><button type="button" :class="{ active: viewMode === 'graph' }" :aria-pressed="viewMode === 'graph'" @click="viewMode = 'graph'">关系图</button></div>
      <V3Input v-model:value="searchText" class="char-search" placeholder="搜索角色…" clearable aria-label="搜索角色" />
      <V3Select v-model:value="statusFilter" class="char-status-filter" :options="statusOptions" clearable placeholder="全部状态" aria-label="状态筛选" />
    </div>

    <div class="character-workbench" :class="{ 'with-detail': showDetail && selectedChar }">
    <div class="character-main">
    <!-- 空状态 -->
    <div v-if="!characters.length && !scanning" class="empty-state paper-panel">
      <img class="m-art empty-art" :src="charactersArt" alt="">
      <h3>还没有角色</h3>
      <p>手动添加角色，或让 AI 从已有章节中自动扫描提取角色信息</p>
    </div>

    <!-- AI 扫描中 -->
    <div v-if="scanning" class="scanning-hint paper-panel">
      <div class="ai-spinner"></div>
      <span>AI 正在扫描章节内容，提取角色信息...</span>
    </div>

    <!-- 角色卡片网格 -->
    <p v-if="characters.length && !filteredChars.length" class="graph-hint">没有匹配的角色</p>
    <div class="char-grid" v-if="viewMode === 'grid' && filteredChars.length > 0">
      <div
        v-for="char in filteredChars"
        :key="char.id"
        class="char-card paper-panel"
        tabindex="0"
        role="button"
        :aria-label="visible('identity') ? `${char.name}，${char.identity || '未知身份'}` : char.name"
        @click="selectChar(char)"
        @keydown.enter="selectChar(char)"
        @keydown.space.prevent="selectChar(char)"
        :class="{ 'char-card--selected': selectedId === char.id, 'char-card--plain': !showAvatars }"
      >
        <CharacterAvatar v-if="showAvatars && avatars.get(char.id)?.avatar" :character="char" :avatar="avatars.get(char.id)!.avatar" :size="96" />
        <div class="char-info">
          <h3 class="char-name">{{ char.name }}</h3>
          <span v-if="visible('identity')" class="char-identity">{{ char.identity || '未知身份' }}</span>
          <span class="char-status" :class="`status-${char.status}`">{{ char.status }}</span>
        </div>
        <div class="char-tags" v-if="visible('faction') && char.faction || visible('powerLevel') && char.powerLevel">
          <span class="char-tag" v-if="visible('faction') && char.faction">{{ char.faction }}</span>
          <span class="char-tag" v-if="visible('powerLevel') && char.powerLevel">{{ char.powerLevel }}</span>
        </div>
        <span v-if="entityIssueIds.has(char.id)" class="entity-source-alert">资料待核对</span>
        <p v-if="visible('description') && char.description" class="char-description">{{ char.description }}</p>
      </div>
    </div>

    <!-- 角色关系图谱 -->
    <div v-if="viewMode === 'graph' && filteredChars.length > 0 && !characterHistoryLoading && !characterHistoryError" class="relationship-graph">
      <div class="graph-controls"><div class="m-seg" role="group" aria-label="关系图缩放"><button type="button" :class="{ on: graphFit }" :aria-pressed="graphFit" @click="graphFit = true">适应画布</button><button type="button" :class="{ on: !graphFit }" :aria-pressed="!graphFit" @click="graphFit = false">100%</button></div></div>
      <div class="graph-scroll">
        <canvas ref="graphCanvas" :width="graphSize.width" :height="graphSize.height"
          :style="{ width: graphFit ? `min(100%, ${graphSize.width}px, ${65 * graphSize.width / graphSize.height}vh)` : `${graphSize.width}px`, height: 'auto' }" role="img" aria-label="人物关系图，下方按钮可查看各角色" @click="onGraphClick"></canvas>
      </div>
      <p v-if="filteredChars.length < 2" class="graph-hint">当前仅显示一个角色</p>
      <p v-else-if="relationshipEdges.length === 0" class="graph-hint">
        当前角色之间尚无已确认关系
      </p>
      <div v-else class="graph-legend" aria-live="polite">
        <span>已显示 {{ relationshipEdges.length }} 条关系</span>
      </div>
      <ul class="relationship-readable" aria-label="有效人物关系">
        <li v-for="(edge, index) in relationshipEdges" :key="index">{{ edge.source.name }} → {{ edge.target.name }}｜{{ edge.dimensionLabel }}：{{ edge.relation }}
          <small>{{ edge.origin === 'chapter' ? '正文已确认' : '作者基础设定' }}</small>
          <button v-if="edge.chapterId" type="button" class="m-link" @click="openSourceChapter(edge.chapterId)">查看证据</button>
        </li>
      </ul>
      <div class="graph-node-links">
        <button v-for="char in filteredChars" :key="char.id" type="button" class="m-chip" :class="{ on: selectedId === char.id }" @click="selectChar(char)">{{ char.name }}</button>
      </div>
    </div>

    </div>
    <!-- 角色详情面板 -->
    <aside v-if="showDetail && selectedChar" class="character-detail paper-panel" aria-label="角色详情">
      <header class="character-detail-heading"><h3>{{ selectedChar.name }}</h3><button type="button" aria-label="关闭角色详情" @click="showDetail = false">×</button></header>
        <template v-if="selectedChar">
          <div class="detail-panel">
            <p v-if="entityIssueIds.has(selectedChar.id)" class="entity-source-alert" role="alert">部分字段的来源已变化，核对前 AI 不使用这些字段。</p>
            <CharacterAvatar v-if="showAvatars && avatars.get(selectedChar.id)?.avatar" :character="selectedChar" :avatar="avatars.get(selectedChar.id)!.avatar" :size="88" style="margin: 0 auto 12px;" />

            <div v-for="row in detailRows" :key="row.key" class="detail-field">
              <label>{{ row.label }}</label>
              <p :class="{ multi: row.multi }">{{ row.value }}</p>
            </div>
            <div class="detail-field" v-if="selectedRelations.length > 0 && !characterHistoryLoading && !characterHistoryError">
              <label>人物关系</label>
              <div v-for="(r, index) in selectedRelations" :key="index" class="relation-item">
                <strong>{{ r.source.name }} → {{ r.target.name }}</strong>｜{{ r.dimensionLabel }}：{{ r.relation }}
              </div>
            </div>
            <div class="detail-field" v-if="selectedChar.events.length > 0">
              <label>关键事件</label>
              <ul>
                <li v-for="(e, i) in selectedChar.events" :key="i">{{ e }}</li>
              </ul>
            </div>

            <!-- 出场章节追踪 -->
            <div class="detail-field">
              <label>出场章节</label>
              <div v-if="getAppearances(selectedChar).length > 0" class="appearance-list">
                <span
                  v-for="ch in getAppearances(selectedChar)" :key="ch.id"
                  class="appear-tag"
                >第{{ ch.chapterIndex + 1 }}章</span>
              </div>
              <p v-else>暂无已确认变化，请在章节分析中核对并确认角色候选。</p>
            </div>

            <section class="detail-field detail-field--block" aria-label="人物认知事实卡">
              <label>人物认知 · 所选章节结束时</label>
              <p>角色知道、怀疑、明确不知情和误信均为角色态度，不自动代表客观事实。相似文字不自动归并。</p>
              <article v-for="state in selectedKnowledge" :key="state.id" class="memory-fact-card">
                <div class="memory-fact-line">
                  <span class="knowledge-pill" :class="state.state">{{ knowledgeStateLabels[state.state] }}</span>
                  <strong>{{ state.fact }}</strong>
                  <small class="m-num">第 {{ state.knownSinceChapter + 1 }} 章起</small>
                </div>
                <p v-for="note in knowledgeStateNotes(state)" :key="note" class="memory-fact-note">{{ note }}</p>
                <blockquote v-for="ref in state.evidence" :key="ref.id">{{ ref.quote }}</blockquote>
                <button v-for="ref in state.evidence" :key="'source-' + ref.id" type="button" class="m-link" @click="openSourceChapter(ref.sourceId)">查看来源章节</button>
              </article>
              <p v-if="!selectedKnowledge.length">未记录；不能推断该角色明确不知情。</p>
            </section>
            <EntitySourceHistory
              v-if="novel"
              :novel="novel"
              kind="character"
              :entity="selectedChar"
              @open-chapter="openSourceChapter"
            />

            <section class="character-equipment" aria-label="随身道具和装备">
              <div class="character-equipment-head"><label>随身道具 / 装备</label><div><button type="button" class="m-btn sm" @click="equipmentAssignOpen = true">分配已有道具</button><button type="button" class="m-btn sm zhu" @click="openItemStudio">生成道具/武器</button></div></div>
              <div v-if="carriedItems.length" class="equipment-badges">
                <button v-for="entry in carriedItems" :key="entry.id" type="button" class="equipment-badge" @click="openEquipmentDetail(entry)">
                  <span class="equipment-thumb-wrap"><img v-if="entry.image && equipmentUrls.get(entry.image.assetId)" :src="equipmentUrls.get(entry.image.assetId)" :alt="entry.name" class="equipment-thumb" /><V3Icon v-else name="grid" size="s" /><span class="equipment-hover-card"><img v-if="entry.image && equipmentUrls.get(entry.image.assetId)" :src="equipmentUrls.get(entry.image.assetId)" :alt="entry.name" /><strong>{{ entry.name }}</strong><small>{{ equipmentStateLabels[entry.equipmentState || 'stored'] }}</small><p>{{ equipmentDescription(entry) || '暂无简短描述' }}</p></span></span>
                  <span>{{ entry.name }}</span><small v-if="entry.equipmentState === 'equipped'" class="m-tag qing">已装备</small>
                </button>
              </div>
              <p v-else class="m-muted">当前角色还没有随身道具或装备。</p>
            </section>

            <div class="detail-actions">
              <button type="button" class="m-btn sm" @click="editChar(selectedChar)">编辑</button>
              <button type="button" class="m-btn sm zhu" @click="imageStudioOpen = true">AI 生成形象</button>
              <button v-if="characterPortraitAsset" type="button" class="m-btn sm" @click="openCharacterPortrait">查看原图</button>
              <button v-if="selectedChar.avatarImage" type="button" class="m-btn sm ghost" @click="confirmRemoveCharacterImage(selectedChar)">移除形象</button>
              <button type="button" class="m-btn sm ghost danger" :aria-busy="deletingCharacter" :disabled="deletingCharacter" @click="confirmRemoveChar(selectedChar.id)">删除</button>
            </div>
          </div>
        </template>
    </aside>
    </div>

    <!-- 添加/编辑弹窗 -->
    <V3Modal v-model:show="showAddModal" :title="editingId ? '编辑角色资料' : '添加角色'" :closable="!savingEdit" size="wide"
      description="输入会暂存为未提交草稿，关闭后可在人物资料页恢复。">
      <div v-if="formConflict" class="entity-source-alert" role="alert">
        {{ formConflict }}
        <details><summary>查看最新正式资料</summary><pre style="white-space: pre-wrap">{{ latestFormSource }}</pre></details>
        <details><summary>查看此草稿打开时资料</summary><pre style="white-space: pre-wrap">{{ formSession?.identity.openedBaseline }}</pre></details>
        <button type="button" class="m-btn sm" :disabled="savingEdit" @click="openLatestCharacter">保留此草稿，打开最新资料</button>
      </div>
      <div class="char-form" :inert="savingEdit">
        <div class="char-profile"><div class="char-fields">
        <div class="char-form-field">
        <V3Field label="姓名 *"><V3Input v-model:value="form.name" placeholder="角色姓名" /></V3Field>
        </div>
        <!-- 内置栏按本书「资料栏」的顺序排，隐藏的栏不显示（内容保留）；性别跟在身份后面，自定义栏排最后 -->
        <template v-for="key in fieldSettings.order" :key="key">
        <div v-if="key === 'aliases' && visible(key)" class="char-form-field">
        <V3Field label="别称（逗号分隔）"><V3Input v-model:value="form.aliasesText" placeholder="如：林少侠, 小林" /></V3Field>
        </div>
        <div v-else-if="key === 'identity' && visible(key)" class="char-form-field">
        <V3Field label="身份"><V3Input v-model:value="form.identity" placeholder="如：天衍宗外门弟子" /></V3Field>
        </div>
        <div v-else-if="key === 'personality' && visible(key)" class="char-form-field">
        <V3Field label="性格"><V3Input v-model:value="form.personality" placeholder="如：沉稳内敛，心思缜密" /></V3Field>
        </div>
        <div v-else-if="key === 'powerLevel' && visible(key)" class="char-form-field">
        <V3Field label="实力"><V3Input v-model:value="form.powerLevel" placeholder="如：炼气一层" /></V3Field>
        </div>
        <div v-else-if="key === 'faction' && visible(key)" class="char-form-field">
        <V3Field label="阵营"><V3Input v-model:value="form.faction" placeholder="如：天衍宗" /></V3Field>
        </div>
        <div v-else-if="key === 'status'" class="char-form-field">
        <V3Field label="状态"><V3Select v-model:value="form.status" :options="statusOptions" /></V3Field>
        </div>
        <div v-else-if="key === 'description' && visible(key)" class="char-form-field wide">
        <V3Field label="描述"><V3Input v-model:value="form.description" type="textarea" :rows="3" placeholder="角色详细描述" /></V3Field>
        </div>
        <div v-if="key === 'identity'" class="char-form-field">
        <div class="m-field"><span class="m-field-l">性别<small class="field-note">配头像用，也会告诉 AI</small></span>
          <div class="m-seg" role="group" aria-label="性别">
            <button v-for="option in genderOptions" :key="option.value" type="button" :class="{ on: form.gender === option.value }"
              :aria-pressed="form.gender === option.value" @click="form.gender = option.value">{{ option.label }}</button>
          </div></div>
        </div>
        </template>
        <div v-for="field in fieldSettings.custom" :key="field.id" class="char-form-field" :class="{ wide: field.multiline }">
        <V3Field :label="field.label"><V3Input :value="form.customFields[field.id] ?? ''" :type="field.multiline ? 'textarea' : 'text'" :rows="3"
          :maxlength="CUSTOM_FIELD_VALUE_MAX" @update:value="value => form.customFields[field.id] = value" /></V3Field>
        </div>
        </div>
          <div class="avatar-preview">
            <div class="avatar-preview-box">
              <CharacterAvatar v-if="formPreview" :character="formCharacter" :avatar="formPreview" :size="96" />
              <span v-else class="avatar-blank">{{ form.avatarMode === 'none' ? '不显示头像' : '还没选图' }}</span>
              <div class="avatar-preview-label">{{ formPreview?.label || (form.avatarMode === 'none' ? '只留名字' : '上传图片') }}</div>
            </div>
            <div class="m-seg" role="group" aria-label="头像">
              <button v-for="option in avatarModeOptions" :key="option.value" type="button" :class="{ on: form.avatarMode === option.value }"
                :aria-pressed="form.avatarMode === option.value" @click="setAvatarMode(option.value)">{{ option.label }}</button>
            </div>
            <p v-if="avatarsHidden" class="avatar-hint">本书已在「资料栏」里关掉人物头像，这里选的头像要重新打开后才显示。</p>
          </div>
        </div>
        <div class="avatar-picker">
          <section v-if="form.avatarMode === 'auto'" class="avatar-auto" aria-label="自动匹配的头像">
            <h3>自动匹配</h3>
            <p class="avatar-help">重要人物按性别、年纪、身份配专属头像，同一本书里尽量不和别人重复；其余配角用通用头像，只分男女。改了身份或性别，头像会跟着换；想固定某一张，选「内置水墨」。</p>
            <p class="avatar-why"><b>这次的判断</b><span>{{ formMatch.why }}</span><span>选了「{{ formMatch.avatar?.label }}」</span></p>
            <p v-if="formMatch.hint" class="avatar-hint">{{ formMatch.hint }}</p>
            <div class="avatar-rank"><span>算不算重要人物</span>
              <div class="m-seg" role="group" aria-label="算不算重要人物">
                <button v-for="option in importanceOptions" :key="option.value" type="button" :class="{ on: form.important === option.value }"
                  :aria-pressed="form.important === option.value" @click="form.important = option.value">{{ option.label }}</button>
              </div></div>
          </section>
          <section v-else-if="form.avatarMode === 'upload'" class="avatar-upload" aria-label="上传头像">
            <h3>上传图片</h3>
            <p class="avatar-help">从本机选一张图，自动裁成方形、压成小图后保存，随作品备份和云同步。</p>
            <label class="avatar-drop">
              <input type="file" accept="image/jpeg,image/png,image/webp" class="avatar-file" @change="onAvatarFile" />
              <V3Icon name="image" /><span>{{ form.avatarImage ? '换一张图' : '选择图片' }}</span><small>支持 JPG、PNG、WebP</small>
            </label>
          </section>
          <section v-else-if="form.avatarMode === 'none'" class="avatar-upload" aria-label="不使用头像">
            <h3>不使用头像</h3>
            <p class="avatar-help">这个人物不显示图，列表和详情里只留名字。想让全书人物都不显示头像，在人物资料页右上角「资料栏」里关掉「本书人物显示头像」。</p>
          </section>
          <template v-else>
          <h3>内置水墨头像</h3><p class="avatar-help">按时代、性别与身份挑选，保存后固定用这一张。</p>
          <div class="avatar-filters">
            <div v-for="group in avatarFilterGroups" :key="group.label" class="m-seg" role="group" :aria-label="group.label">
              <button v-for="option in group.options" :key="option.value" type="button" :class="{ on: group.model.value === option.value }"
                :aria-pressed="group.model.value === option.value" @click="group.model.value = option.value">{{ option.label }}</button>
            </div>
          </div>
          <div v-if="filteredAvatars.length === 0" class="avatar-empty">无匹配头像 (共 {{ characterAvatars.length }} 个)</div>
          <div v-else class="avatar-grid" role="group" aria-label="内置水墨头像">
            <button
              v-for="av in filteredAvatars"
              :key="av.id"
              type="button"
              class="avatar-tile"
              :class="{ 'avatar-tile--selected': form.avatarId === av.id }"
              :aria-label="av.label"
              :aria-pressed="form.avatarId === av.id"
              @click="form.avatarId = av.id"
            >
              <CharacterAvatar :character="{ name: av.label, avatarColor: 'var(--dai)' }" :avatar="av" :size="64" /><span class="avatar-tile-label">{{ av.label }}</span>
            </button>
          </div>
          <div class="avatar-count">显示 {{ filteredAvatars.length }} / {{ characterAvatars.length }} 个头像</div>
          </template>
        </div>
        <p v-if="editingId" class="entity-source-note">保存当前表单中填写的字段后，会作为作者全局设定写入并覆盖角色对应设定。</p>
        <p v-if="saveError" class="save-error" role="alert">{{ saveError }}</p>
        <section class="char-relationships"><label>基础人物关系</label><p>作为故事的基础设定。章节中确认的变化按发生位置覆盖这些关系；移除基础关系不会删除章节变化历史。</p>
        <p>保存设定后，全书 {{ novel?.chapters.filter(chapter => chapter.content.trim()).length || 0 }} 个已写章节的旧审校将失效，需要重新审校；只改头像或「算不算重要人物」不影响审校；性别和自定义栏会发给 AI，改了以后，涉及这个人物的章节要重新审校。</p>
        <div v-for="(relation, index) in form.relationships" :key="index" class="relationship-form-row">
          <V3Select v-model:value="relation.targetId" :options="relationTargetOptions" placeholder="关联角色" aria-label="关联角色" />
          <V3Select v-model:value="relation.dimension" :options="dimensionOptions" placeholder="关系维度" aria-label="关系维度" />
          <V3Input v-if="relation.dimension === 'custom'" v-model:value="relation.dimensionName" placeholder="自定义维度名称" aria-label="自定义维度名称" />
          <V3Input v-model:value="relation.relation" placeholder="关系描述" aria-label="关系描述" />
          <button type="button" class="m-btn sm" @click="form.relationships.splice(index, 1)">移除</button>
        </div>
        <button type="button" class="m-btn sm" @click="form.relationships.push({ targetId: '', targetName: '', relation: '', dimension: '', dimensionName: '' })"><V3Icon name="plus" size="s" />添加关系</button></section>
      </div>
      <template #footer>
        <button type="button" class="m-btn" :disabled="savingEdit" @click="showAddModal = false">关闭，保留草稿</button>
        <button type="button" class="m-btn zhu" :aria-busy="savingEdit" :disabled="savingEdit || !form.name.trim() || !!formConflict" @click="saveChar">确认保存角色</button>
      </template>
    </V3Modal>
    <V3Modal v-model:show="showRelationshipScan" title="从正文提取关系候选" :closable="!relationshipScanning"
      description="逐段分析所选章节的完整正文，结果保存到章节审校，确认后才成为有效关系。">
      <label class="m-field"><span class="m-field-l">分析章节</span>
        <select v-model="relationshipChapterId" class="m-input m-select" aria-label="关系分析章节" :disabled="relationshipScanning || !!relationshipResult">
          <option v-for="chapter in relationshipChapters" :key="chapter.id" :value="chapter.id">第{{ chapter.chapterIndex + 1 }}章 {{ chapter.title }}</option>
        </select>
      </label>
      <p v-if="!relationshipChapters.length">先创建并撰写章节；没有正文时可编辑作者基础关系。</p>
      <p role="status">{{ relationshipProgress }}</p>
      <p v-if="relationshipError" role="alert" class="entity-source-alert">{{ relationshipError }}</p>
      <p v-if="relationshipResult">已收到 {{ relationshipResult.candidates.length }} 条候选，等待成功保存。</p>
      <template #footer>
        <button v-if="relationshipScanning && analysisController" type="button" class="m-btn" @click="cancelAnalysis">停止分析</button>
        <button type="button" class="m-btn" :disabled="relationshipScanning" @click="showRelationshipScan = false">关闭</button>
        <button v-if="relationshipResult" type="button" class="m-btn zhu" :aria-busy="relationshipScanning" :disabled="relationshipScanning" @click="saveScannedRelationships">重试保存候选</button>
        <button v-if="relationshipResult" type="button" class="m-btn" :disabled="relationshipScanning" @click="discardCurrentScan('relationship')">放弃未保存候选</button>
        <button v-else type="button" class="m-btn zhu" :aria-busy="relationshipScanning" :disabled="relationshipScanning || !relationshipChapter?.content.trim() || characterHistoryLoading || !!characterHistoryError" @click="aiScanRelationships">分析所选章节</button>
      </template>
    </V3Modal>
    <ImageStudioModal v-if="novel && selectedChar" v-model:show="imageStudioOpen" :novel-id="novel.id" target-kind="character" :target-id="selectedChar.id"
      :draft-context="{ targetKind: 'character', novel, character: selectedChar }" @confirmed="refreshCharacterPortrait" />
    <ImageStudioModal v-if="novel && selectedChar" v-model:show="itemStudioOpen" :novel-id="novel.id" target-kind="item" :owner-character-id="selectedChar.id"
      :draft-context="{ targetKind: 'item', novel, itemName: '', itemDescription: '' }" @confirmed="refreshEquipmentImages" />
    <V3Modal v-model:show="equipmentDetailOpen" :title="equipmentEditing ? equipmentEditing.name : '道具详情'" size="small">
      <div v-if="equipmentEditing" class="m-form-grid">
        <img v-if="equipmentEditingUrl" :src="equipmentEditingUrl" :alt="equipmentEditing.name" class="equipment-detail-img" />
        <V3Field label="名称"><V3Input v-model:value="equipmentEditName" /></V3Field>
        <V3Field label="状态"><V3Select v-model:value="equipmentEditState" :options="Object.entries(equipmentStateLabels).map(([value, label]) => ({ value, label }))" /></V3Field>
        <V3Field label="转移给"><V3Select v-model:value="equipmentEditOwner" :options="characters.filter(character => character.id !== selectedChar?.id).map(character => ({ value: character.id, label: character.name }))" placeholder="保留在当前角色（可选转移对象）" clearable /></V3Field>
      </div>
      <template #footer><button type="button" class="m-btn" @click="equipmentDetailOpen = false">关闭</button><button v-if="equipmentEditing" type="button" class="m-btn ghost danger" @click="removeEquipmentOwner">解除归属</button><button type="button" class="m-btn zhu" @click="saveEquipmentDetail">保存</button></template>
    </V3Modal>
    <V3Modal v-model:show="equipmentAssignOpen" title="分配已有道具" size="small">
      <V3Field label="选择道具"><V3Select v-model:value="equipmentAssignId" :options="availableEquipment.map(item => ({ value: item.id, label: item.name }))" placeholder="选择本书已有道具或装备" /></V3Field>
      <template #footer><button type="button" class="m-btn" @click="equipmentAssignOpen = false">取消</button><button type="button" class="m-btn zhu" :disabled="!equipmentAssignId" @click="assignExistingEquipment">分配</button></template>
    </V3Modal>
    <V3Modal v-model:show="portraitPreviewOpen" :title="selectedChar ? `${selectedChar.name} · 人物原图` : '人物原图'" size="wide">
      <div class="portrait-preview-wrap">
        <p v-if="portraitLoading" class="m-muted">正在读取高清原图…</p>
        <img v-else-if="portraitPreviewUrl" :src="portraitPreviewUrl" :alt="selectedChar ? `${selectedChar.name}高清形象` : '人物原图'" class="portrait-preview-img" />
        <p v-else class="m-muted">未找到原图，可以重新生成。</p>
      </div>
      <template #footer>
        <button type="button" class="m-btn" @click="portraitPreviewOpen = false">关闭</button>
      </template>
    </V3Modal>
  </div>
  </BookPage>
</template>

<script setup lang="ts">
import { errorText } from '@/services/userFacingError'
import BookPage from '@/v3/components/BookPage.vue'
import { fitGraphText, placeGraphLabel, type GraphBox } from '@/services/relationshipGraphLayout'
import { ref, shallowRef, computed, watch, nextTick, onBeforeUnmount } from 'vue'
import { useEditorRecovery, type EditorDraftSession, type PendingEditorDraftVersion } from '@/composables/useEditorRecovery'
import EditorRecoveryPicker from '@/components/EditorRecoveryPicker.vue'
import type { CharacterEditorPayload, EditorDraft, EditorDraftPayload } from '@/types/editorRecovery'
import { useRoute, useRouter } from 'vue-router'
import { useDialog, useMessage } from '@/v3/feedback'
import V3Icon from '@/v3/components/V3Icon.vue'
import V3Modal from '@/v3/components/V3Modal.vue'
import V3Field from '@/v3/components/form/V3Field.vue'
import V3Input from '@/v3/components/form/V3Input.vue'
import V3Select from '@/v3/components/form/V3Select.vue'
import ImageStudioModal from '@/v3/components/ImageStudioModal.vue'
import { useNovelStore } from '@/stores/novel'
import { useConfigStore } from '@/stores/config'
import { useThemeStore } from '@/stores/theme'
import { callAI } from '@/services/ai'
import { parseAiJsonArray } from '@/utils/aiJson'
import type { Character } from '@/types/novel'
import CharacterAvatar from '@/components/CharacterAvatar.vue'
import CharacterFieldsPanel from './CharacterFieldsPanel.vue'
import { CHARACTER_FIELDS, CUSTOM_FIELD_VALUE_MAX, characterFieldSettings } from '@/services/characterFields'
import { squareAvatar } from '@/utils/squareAvatar'
import type { CharacterFieldKey, HideableCharacterFieldKey } from '@/types/novel'
import EntitySourceHistory from '@/components/EntitySourceHistory.vue'
import StoryImpactHistory from '@/components/StoryImpactHistory.vue'
import { projectCanonicalEntities } from '@/services/entityProvenance'
import { getRelationshipProjection } from '@/services/relationshipProjection'
import { getCharacterStateSnapshot, knowledgeStateLabels, knowledgeStateNotes } from '@/services/reconstructionCharacterState'
import { assertRelationshipDimension, relationshipDimension, relationshipDimensionOptions } from '@/services/characterMemoryIdentity'
import { requestRelationshipCandidates } from '@/services/relationshipExtraction'
import type { CandidateChange } from '@/types/reconstruction'
import { buildAnalysisSourceVersionId, buildChapterAnalysisCandidates } from '@/services/reconstructionCandidates'
import { captureCharacterScanBaseline, characterScanChapters } from '@/services/characterScanTransactions'
import { assertStructuredOutputComplete } from '@/services/aiDiagnostics'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import { characterAvatars, genericAvatars, matchBookAvatars, novelAvatarEra, type AvatarMatch } from '@/data/characterAvatars'
import type { CharacterAvatarEra, CharacterAvatarGender } from '@/data/characterAvatars'
import charactersArt from '@/assets/v3/empty/characters.webp'
import { removeCharacterImage } from '@/services/imageGenerationFlow'
import { getImageBlob, readImageManifest } from '@/services/imageAssetStore'
import type { ImageAssetRef, ImageProjectManifest } from '@/types/image'
import { characterCarriedItems, equipmentStateLabels, transferEquipmentOwner } from '@/v3/codex/characterEquipmentImages'
import type { DataPanelItem, EquipmentState } from '@/types/novel'

const route = useRoute()
const router = useRouter()
const novelStore = useNovelStore()
const reconstructionWorkspace = useReconstructionWorkspaceStore()
const editorRecovery = useEditorRecovery()
const { failures: recoveryFailures, pendingCount: recoveryPending } = editorRecovery
const formSession = shallowRef<EditorDraftSession | null>(null)
let characterScanSession: EditorDraftSession | null = null
let relationshipScanSession: EditorDraftSession | null = null
const recoveryBusy = ref(false)
const pendingInputDiscard = shallowRef<{ session: EditorDraftSession; expected: PendingEditorDraftVersion } | null>(null)
const recoveredPartial = ref<EditorDraft | null>(null)
const characterHistoryLoading = ref(false), characterHistoryError = ref('')
async function loadCharacterHistory() {
  const bookId = novelId.value
  characterHistoryLoading.value = true
  characterHistoryError.value = ''
  try { await reconstructionWorkspace.hydrateFromPersistence(bookId) }
  catch (error) { if (novelId.value === bookId) characterHistoryError.value = '人物状态读取失败：' + (errorText(error, String(error))) }
  finally { if (novelId.value === bookId) characterHistoryLoading.value = false }
}
const configStore = useConfigStore()
const themeStore = useThemeStore()
const msg = useMessage()
const dialog = useDialog()

const novelId = computed(() => route.params.novelId as string)
const novel = computed(() => novelStore.getNovel(novelId.value))
watch(novelId, () => { void loadCharacterHistory() }, { immediate: true })
const characters = computed(() => novel.value?.characters || [])
const entityIssueIds = computed(() => new Set(novel.value ? projectCanonicalEntities(novel.value).issues.filter(issue => issue.entityType === 'character').map(issue => issue.entityId) : []))

// 本书「资料栏」：内置栏的顺序和隐藏、自定义栏、头像开关
const showFieldsPanel = ref(false)
const fieldSettings = computed(() => characterFieldSettings(novel.value?.settings))
const visible = (key: CharacterFieldKey) => !fieldSettings.value.hidden.includes(key as HideableCharacterFieldKey)
const showAvatars = computed(() => !fieldSettings.value.hideAvatars)

const searchText = ref('')
const statusFilter = ref<string | null>(null)
const selectedId = ref('')
const showDetail = ref(false)
const showAddModal = ref(false)
const imageStudioOpen = ref(false)
const itemStudioOpen = ref(false)
const equipmentManifest = ref<ImageProjectManifest>({ novelId: '', assets: [], placements: [], generations: [], updatedAt: '' })
const equipmentUrls = ref(new Map<string, string>())
let equipmentLoadSeq = 0
const equipmentDetailOpen = ref(false), equipmentAssignOpen = ref(false)
const equipmentEditing = ref<DataPanelItem | null>(null)
const equipmentEditName = ref(''), equipmentEditState = ref<EquipmentState>('stored'), equipmentEditOwner = ref(''), equipmentAssignId = ref('')
const characterPortraitAsset = ref<ImageAssetRef | null>(null)
const portraitPreviewOpen = ref(false)
const portraitLoading = ref(false)
const portraitPreviewUrl = ref('')
let portraitLoadSeq = 0

const carriedItems = computed(() => selectedChar.value && novel.value
  ? characterCarriedItems(novel.value, selectedChar.value, equipmentManifest.value)
  : [])
const availableEquipment = computed(() => novel.value?.dataPanels.filter(item => (item.category === '道具' || item.category === '装备') && !carriedItems.value.some(row => row.id === item.id)) || [])
const equipmentEditingUrl = computed(() => {
  const id = equipmentEditing.value?.id
  const placed = id ? equipmentManifest.value.placements.find(item => item.targetKind === 'item' && item.targetId === id) : undefined
  return placed ? equipmentUrls.value.get(placed.assetId) || '' : ''
})
function equipmentDescription(item: DataPanelItem) {
  return item.fields.find(field => field.name === '说明')?.value || item.fields.map(field => `${field.name} ${field.value}`).join(' · ')
}
async function refreshEquipmentImages() {
  if (!novelId.value) return
  const seq = ++equipmentLoadSeq
  const manifest = await readImageManifest(novelId.value)
  const next = new Map<string, string>()
  for (const asset of manifest.assets) {
    const bytes = await getImageBlob(asset.sha256)
    if (bytes) next.set(asset.assetId, URL.createObjectURL(new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], { type: asset.mime })))
  }
  if (seq !== equipmentLoadSeq) { next.forEach(url => URL.revokeObjectURL(url)); return }
  equipmentManifest.value = manifest
  const previous = equipmentUrls.value
  equipmentUrls.value = next
  previous.forEach(url => URL.revokeObjectURL(url))
}
function openItemStudio() { itemStudioOpen.value = true }
function openEquipmentDetail(item: DataPanelItem) {
  equipmentEditing.value = item
  equipmentEditName.value = item.name
  equipmentEditState.value = item.equipmentState || 'stored'
  equipmentEditOwner.value = ''
  equipmentDetailOpen.value = true
}
async function saveEquipmentDetail() {
  const item = equipmentEditing.value
  if (!item || !novel.value || !equipmentEditName.value.trim()) return
  try {
    await novelStore.updateDataPanelItem(novelId.value, item.id, { name: equipmentEditName.value.trim(), equipmentState: equipmentEditState.value })
    if (equipmentEditOwner.value) transferEquipmentOwner(novel.value, item.id, equipmentEditOwner.value)
    await novelStore.saveNovelNow(novelId.value)
    equipmentDetailOpen.value = false
    await refreshEquipmentImages()
    msg.success('道具信息已保存')
  } catch (error) { msg.error(errorText(error, '道具信息保存失败')) }
}
async function removeEquipmentOwner() {
  const item = equipmentEditing.value
  if (!item || !novel.value) return
  try { transferEquipmentOwner(novel.value, item.id, null); await novelStore.saveNovelNow(novelId.value); equipmentDetailOpen.value = false; await refreshEquipmentImages(); msg.success('已解除道具归属') }
  catch (error) { msg.error(errorText(error, '解除归属失败')) }
}
async function assignExistingEquipment() {
  if (!novel.value || !equipmentAssignId.value || !selectedChar.value) return
  try { transferEquipmentOwner(novel.value, equipmentAssignId.value, selectedChar.value.id); await novelStore.saveNovelNow(novelId.value); equipmentAssignOpen.value = false; equipmentAssignId.value = ''; await refreshEquipmentImages(); msg.success('道具已分配给当前角色') }
  catch (error) { msg.error(errorText(error, '分配道具失败')) }
}

function revokePortraitPreview() {
  if (portraitPreviewUrl.value) {
    URL.revokeObjectURL(portraitPreviewUrl.value)
    portraitPreviewUrl.value = ''
  }
}

async function refreshCharacterPortrait() {
  const seq = ++portraitLoadSeq
  characterPortraitAsset.value = null
  const currentNovelId = novelId.value
  const currentCharId = selectedId.value
  if (!currentNovelId || !currentCharId) return
  try {
    const manifest = await readImageManifest(currentNovelId)
    if (seq !== portraitLoadSeq) return
    const placed = manifest.placements.find(item => item.targetKind === 'character' && item.targetId === currentCharId)
    const asset = placed ? manifest.assets.find(item => item.assetId === placed.assetId) || null : null
    characterPortraitAsset.value = asset
  } catch {
    if (seq === portraitLoadSeq) characterPortraitAsset.value = null
  }
}

async function openCharacterPortrait() {
  const asset = characterPortraitAsset.value
  if (!asset) return
  portraitPreviewOpen.value = true
  portraitLoading.value = true
  revokePortraitPreview()
  try {
    const bytes = await getImageBlob(asset.sha256)
    if (!bytes) throw new Error('原图文件已缺失')
    portraitPreviewUrl.value = URL.createObjectURL(new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], { type: asset.mime }))
  } catch (error) {
    msg.error((error as Error).message || '读取人物原图失败')
  } finally {
    portraitLoading.value = false
  }
}

watch([novelId, selectedId], () => {
  portraitPreviewOpen.value = false
  revokePortraitPreview()
  void refreshCharacterPortrait()
  void refreshEquipmentImages()
}, { immediate: true })

watch(portraitPreviewOpen, open => { if (!open) revokePortraitPreview() })
onBeforeUnmount(() => { revokePortraitPreview(); equipmentUrls.value.forEach(url => URL.revokeObjectURL(url)) })

function confirmRemoveCharacterImage(char: Character) {
  dialog.warning({
    title: '移除人物形象？',
    content: `移除后将清除「${char.name}」的自定义头像，恢复默认头像。`,
    positiveText: '移除',
    negativeText: '取消',
    onPositiveClick: async () => {
      try {
        await removeCharacterImage(novelId.value, char.id)
        characterPortraitAsset.value = null
        portraitPreviewOpen.value = false
        revokePortraitPreview()
        msg.success('已移除人物形象')
      } catch (error) {
        msg.error((error as Error).message || '移除人物形象失败，请重试。')
      }
    },
  })
}
const savingEdit = ref(false)
const saveError = ref('')
const scanning = ref(false)
const characterScanSaving = ref(false), characterScanError = ref('')
const characterScanResult = ref<{ novelId: string; baseline: string; candidates: CandidateChange[] } | null>(null)
let libraryMounted = true
const relationshipScanning = ref(false)
const editingId = ref('')
const editBaseline = ref('')
const viewMode = ref<'grid' | 'graph'>('grid')
const graphCanvas = ref<HTMLCanvasElement | null>(null)
const atlasImages = ref<Map<string, HTMLImageElement>>(new Map())
const avatarFilterEra = ref<CharacterAvatarEra | ''>('')
const avatarFilterGender = ref<CharacterAvatarGender | ''>('')
const avatarFilterCategory = ref<'' | 'main' | 'villain' | 'support' | 'profession'>('')
// 头像筛选：三组分段按钮，各自绑定一个筛选值。
const avatarFilterGroups = [
  { label: '头像时代', model: avatarFilterEra, options: [{ label: '全部', value: '' }, { label: '古代', value: 'ancient' }, { label: '现代', value: 'modern' }] },
  { label: '头像性别', model: avatarFilterGender, options: [{ label: '全部', value: '' }, { label: '女性', value: 'female' }, { label: '男性', value: 'male' }] },
  { label: '头像身份', model: avatarFilterCategory, options: [{ label: '全部', value: '' }, { label: '主角女主', value: 'main' }, { label: '反派', value: 'villain' },
    { label: '配角', value: 'support' }, { label: '职业人物', value: 'profession' }] },
] as Array<{ label: string; model: { value: string }; options: Array<{ label: string; value: string }> }>
const showRelationshipScan = ref(false)
const relationshipChapterId = ref('')
const relationshipProgress = ref('')
const relationshipError = ref('')
const relationshipResult = ref<{ chapterId: string; sourceVersion: string; characterBaseline: string; candidates: CandidateChange[] } | null>(null)
const relationshipChapters = computed(() => (novel.value?.chapters || []).slice().sort((a, b) => a.chapterIndex - b.chapterIndex))
const relationshipChapter = computed(() => relationshipChapters.value.find(chapter => chapter.id === relationshipChapterId.value))
// 人物资料页只看最新一章的关系与认知；按章回看在典籍。补全关系弹窗仍用 relationshipChapterId 自选章节。
const latestChapter = computed(() => relationshipChapters.value[relationshipChapters.value.length - 1])
watch(relationshipChapters, chapters => {
  if (!chapters.some(chapter => chapter.id === relationshipChapterId.value)) relationshipChapterId.value = chapters[chapters.length - 1]?.id || ''
}, { immediate: true })
const relationshipProjection = computed(() => novel.value ? getRelationshipProjection(novel.value,
  reconstructionWorkspace.getCanonMutations(novelId.value), latestChapter.value?.chapterIndex) : { edges: [], invalid: [] })
let analysisController: AbortController | null = null
let graphPositions: Array<{ x: number; y: number; char: Character }> = []
const graphFit = ref(true)
const graphRings = computed(() => {
  const rings: Array<{ radius: number; count: number }> = []
  let remaining = Math.max(0, filteredChars.value.length - 1)
  let radius = 230
  while (remaining > 0) {
    const count = Math.min(remaining, Math.floor(2 * Math.PI * radius / 220))
    rings.push({ radius, count })
    remaining -= count
    radius += 210
  }
  return rings
})
const graphSize = computed(() => {
  const diameter = 2 * ((graphRings.value[graphRings.value.length - 1]?.radius || 0) + 140)
  return { width: Math.max(760, diameter), height: Math.max(600, diameter) }
})

function analysisSnapshot() {
  return JSON.stringify({ id: novelId.value, outline: novel.value?.outline, characters: characters.value, chapters: novel.value?.chapters })
}
function cancelAnalysis() {
  if (!analysisController) return
  analysisController?.abort()
  analysisController = null
  scanning.value = relationshipScanning.value = false
}
onBeforeUnmount(() => { libraryMounted = false; cancelAnalysis() })
watch(novelId, () => {
  cancelAnalysis(); formSession.value = null; characterScanSession = relationshipScanSession = null; recoveredPartial.value = null
  characterScanResult.value = null; characterScanError.value = ''; showRelationshipScan.value = false
  relationshipResult.value = null; showDetail.value = false; showAddModal.value = false
}, { flush: 'sync' })

const statusOptions = [
  { label: '活跃', value: '活跃' },
  { label: '退场', value: '退场' },
  { label: '死亡', value: '死亡' },
  { label: '失踪', value: '失踪' },
  { label: '待核对', value: '待核对' },
]

const form = ref({
  name: '', aliasesText: '', identity: '', personality: '',
  powerLevel: '', faction: '', status: '活跃' as Character['status'],
  description: '',
  relationships: [] as Array<Character['relationships'][number] & { dimension: string; dimensionName?: string }>,
  avatarId: '' as string,
  gender: '' as '' | 'male' | 'female',
  important: '' as '' | 'yes' | 'no',
  avatarMode: 'auto' as AvatarMode,
  avatarImage: '',
  customFields: {} as Record<string, string>,
})
type AvatarMode = NonNullable<CharacterEditorPayload['avatarMode']>
const avatarModeOptions = [{ label: '自动匹配', value: 'auto' }, { label: '内置水墨', value: 'builtin' }, { label: '上传图片', value: 'upload' }, { label: '不使用', value: 'none' }] as const
const genderLabels = { male: '男', female: '女' }
const genderOptions = [{ label: '男', value: 'male' }, { label: '女', value: 'female' }, { label: '不填', value: '' }] as const
const importanceOptions = [{ label: '自动判断', value: '' }, { label: '重要人物', value: 'yes' }, { label: '普通配角', value: 'no' }] as const

function captureCharacterForm(): CharacterEditorPayload {
  return { ...form.value, relationships: form.value.relationships.map(row => ({
    targetId: row.targetId || '', targetName: row.targetName || '', relation: row.relation || '',
    dimension: row.dimension || '', dimensionName: row.dimensionName || '',
  })) }
}
watch(form, () => {
  if (!showAddModal.value || !formSession.value) return
  try { editorRecovery.queue(formSession.value, captureCharacterForm()) }
  catch (error) { saveError.value = errorText(error, String(error)) }
}, { deep: true, flush: 'sync' })
const recoverableDrafts = computed(() => reconstructionWorkspace.getEditorDrafts(novelId.value)
  .filter(draft => ['character-form', 'character-scan', 'relationship-scan'].includes(draft.kind))
  .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)))
function currentDraftBaseline(draft: Pick<EditorDraft, 'novelId' | 'kind' | 'targetId'>): string {
  const book = novelStore.getNovel(draft.novelId)
  if (!book) return '作品已不存在'
  if (draft.kind === 'character-form') return draft.targetId
    ? JSON.stringify(book.characters.find(character => character.id === draft.targetId) || null) : JSON.stringify(book.characters)
  if (draft.kind === 'character-scan') return captureCharacterScanBaseline(book)
  const chapter = book.chapters.find(row => row.id === draft.targetId)
  return JSON.stringify({ chapterId: draft.targetId, sourceVersion: chapter ? buildAnalysisSourceVersionId(chapter.content) : '', characterBaseline: JSON.stringify(book.characters) })
}
function recoveryConflict(draft: Pick<EditorDraft, 'novelId' | 'kind' | 'targetId' | 'openedBaseline'>): string {
  return currentDraftBaseline(draft) === draft.openedBaseline ? '' : '人物资料已被修改。你的输入已保留，请对照最新资料后再保存。'
}
const formConflict = computed(() => formSession.value ? recoveryConflict(formSession.value.identity) : '')
const latestFormSource = computed(() => formSession.value ? currentDraftBaseline(formSession.value.identity) : '')
function startNewCharacter() {
  resetForm()
  formSession.value = editorRecovery.begin({ novelId: novelId.value, kind: 'character-form', scope: 'character:new', openedBaseline: JSON.stringify(characters.value) })
  showAddModal.value = true
}
function openLatestCharacter() {
  const current = characters.value.find(character => character.id === editingId.value)
  if (current) editChar(current)
  else startNewCharacter()
}
async function retryEditorInput() {
  try { await editorRecovery.retryAll() } catch (error) { msg.error(errorText(error, String(error))) }
}
async function discardPendingEditorInput() {
  const request = pendingInputDiscard.value
  if (!request) return
  recoveryBusy.value = true
  try {
    await editorRecovery.discardPending(request.session, request.expected)
    if (formSession.value === request.session) { formSession.value = null; showAddModal.value = false }
    if (characterScanSession === request.session) { characterScanSession = null; characterScanResult.value = null }
    if (relationshipScanSession === request.session) { relationshipScanSession = null; relationshipResult.value = null }
    pendingInputDiscard.value = null
  } catch (error) { msg.error(errorText(error, String(error))) }
  finally { recoveryBusy.value = false }
}
async function forkEditorInput(session: EditorDraftSession) {
  try {
    const next = await editorRecovery.fork(session)
    if (formSession.value === session) formSession.value = next
    if (characterScanSession === session) characterScanSession = next
    if (relationshipScanSession === session) relationshipScanSession = next
    msg.success('已另存为草稿，原有版本不受影响')
  } catch (error) { msg.error(errorText(error, String(error))) }
}
function restoreEditorInput(draft: EditorDraft) {
  try {
    if (draft.novelId !== novelId.value) throw new Error('请在草稿所属作品中恢复。')
    const session = editorRecovery.restore(draft)
    if (draft.kind === 'character-form') {
      resetForm()
      const payload = JSON.parse(JSON.stringify(draft.payload)) as CharacterEditorPayload
      // 旧草稿没有性别、重要人物、头像方式和自定义栏，按「不填」「自动判断」、选过内置头像算「内置水墨」显示
      form.value = { ...payload, status: payload.status as Character['status'], gender: payload.gender ?? '', important: payload.important ?? '',
        avatarMode: payload.avatarMode ?? (payload.avatarId ? 'builtin' : 'auto'), avatarImage: payload.avatarImage ?? '', customFields: payload.customFields ?? {} }
      editingId.value = draft.targetId || ''
      editBaseline.value = draft.openedBaseline
      formSession.value = session
      showAddModal.value = true
    } else if (draft.payload?.state === 'ready') {
      const candidates = JSON.parse(JSON.stringify(draft.payload.candidates)) as CandidateChange[]
      if (draft.kind === 'character-scan') {
        characterScanSession = session
        characterScanResult.value = { novelId: draft.novelId, baseline: draft.openedBaseline, candidates }
        characterScanError.value = recoveryConflict(draft)
      } else {
        relationshipScanSession = session
        const payload = draft.payload
        relationshipChapterId.value = payload.chapterId as string
        relationshipResult.value = { chapterId: payload.chapterId as string, sourceVersion: payload.sourceVersion as string,
          characterBaseline: payload.characterBaseline as string, candidates }
        relationshipError.value = recoveryConflict(draft)
        showRelationshipScan.value = true
      }
    } else recoveredPartial.value = draft
  } catch (error) { msg.error(errorText(error, String(error))) }
}
async function discardEditorInput(draft: EditorDraft) {
  recoveryBusy.value = true
  try {
    await editorRecovery.discard(draft)
    if (formSession.value?.identity.id === draft.id && !formSession.value.running
      && formSession.value.sequence === formSession.value.savedSequence) { formSession.value = null; showAddModal.value = false }
    if (characterScanSession?.identity.id === draft.id) { characterScanSession = null; characterScanResult.value = null }
    if (relationshipScanSession?.identity.id === draft.id) { relationshipScanSession = null; relationshipResult.value = null }
    if (recoveredPartial.value?.id === draft.id) recoveredPartial.value = null
  } catch (error) { msg.error(errorText(error, String(error))) }
  finally { recoveryBusy.value = false }
}
async function discardCurrentScan(kind: 'character' | 'relationship') {
  const session = kind === 'character' ? characterScanSession : relationshipScanSession
  if (!session) return
  try {
    const checkpoint = await editorRecovery.flushSession(session)
    if (checkpoint) await discardEditorInput(checkpoint)
  } catch (error) { msg.error(errorText(error, String(error))) }
}

// 编辑弹窗里正在填的人物：自动头像按它和整本书一起算，不用等保存
// 新建时用草稿编号预览：保存时人物就用这个编号，预览和保存后的头像一致
const formCharacter = computed(() => ({
  id: editingId.value || formSession.value?.identity.id || 'preview',
  name: form.value.name || '预览',
  identity: form.value.identity,
  description: form.value.description,
  aliases: form.value.aliasesText.split(/[,，、]/).map(name => name.trim()).filter(Boolean),
  firstAppearChapter: characters.value.find(character => character.id === editingId.value)?.firstAppearChapter,
  avatarId: form.value.avatarMode === 'builtin' ? form.value.avatarId || undefined : undefined,
  avatarImage: form.value.avatarMode === 'upload' ? form.value.avatarImage || undefined : undefined,
  avatarOff: form.value.avatarMode === 'none' || undefined,
  avatarColor: 'var(--dai)',
  gender: form.value.gender || undefined,
  important: form.value.important ? form.value.important === 'yes' : undefined,
}))

const inferredEra = computed<CharacterAvatarEra>(() => novel.value ? novelAvatarEra(novel.value) : 'ancient')
// 整本书一起配头像：重要人物尽量不撞脸，其余配角用通用头像
const avatars = computed(() => novel.value ? matchBookAvatars(novel.value, inferredEra.value) : new Map<string, AvatarMatch>())
const formMatch = computed(() => matchBookAvatars(novel.value!, inferredEra.value, formCharacter.value).get(formCharacter.value.id)!)
// 选了「上传图片」还没选图时不显示自动配的那张
const formPreview = computed(() => form.value.avatarMode === 'upload' && !form.value.avatarImage ? undefined : formMatch.value.avatar)
const avatarsHidden = computed(() => !showAvatars.value)
function setAvatarMode(mode: AvatarMode) {
  // 从自动匹配换到内置水墨时，先选中自动配的那张，直接保存也不会变脸
  const current = formMatch.value.avatar
  if (mode === 'builtin' && !form.value.avatarId && characterAvatars.some(avatar => avatar.id === current?.id)) form.value.avatarId = current!.id
  form.value.avatarMode = mode
}
async function onAvatarFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  try { form.value.avatarImage = await squareAvatar(file) }
  catch { msg.error('这张图打不开，换一张 JPG、PNG 或 WebP 试试') }
}

const filteredAvatars = computed(() => {
  let list = characterAvatars
  if (avatarFilterEra.value) list = list.filter(av => av.era === avatarFilterEra.value)
  if (avatarFilterGender.value) list = list.filter(av => av.gender === avatarFilterGender.value)
  if (avatarFilterCategory.value === 'main') list = list.filter(av => av.category === 'heroine' || av.category === 'protagonist')
  else if (avatarFilterCategory.value === 'profession') list = list.filter(av => !['heroine', 'protagonist', 'villain', 'support'].includes(av.category))
  else if (avatarFilterCategory.value) list = list.filter(av => av.category === avatarFilterCategory.value)
  return list
})

const filteredChars = computed(() => {
  let list = viewMode.value === 'graph' && novel.value
    ? projectCanonicalEntities(novel.value, latestChapter.value ? latestChapter.value.chapterIndex + 1 : undefined).characters
      .filter(character => !latestChapter.value || character.firstAppearChapter <= latestChapter.value.chapterIndex)
    : characters.value
  if (searchText.value) {
    const q = searchText.value.toLowerCase()
    list = list.filter(c => c.name.toLowerCase().includes(q) || c.identity.toLowerCase().includes(q) || c.aliases.some(a => a.toLowerCase().includes(q)))
  }
  if (statusFilter.value) {
    list = list.filter(c => c.status === statusFilter.value)
  }
  return list
})

const selectedChar = computed(() => characters.value.find(c => c.id === selectedId.value))
// 详情：内置栏按资料栏的顺序，隐藏的不显示；性别跟在身份后面；自定义栏有内容才显示
const detailRows = computed(() => {
  const char = selectedChar.value
  if (!char) return []
  const rows: Array<{ key: string; label: string; value: string; multi?: boolean }> = []
  for (const key of fieldSettings.value.order) {
    const label = CHARACTER_FIELDS.find(field => field.key === key)!.label
    if (visible(key)) {
      if (key === 'aliases') rows.push({ key, label, value: char.aliases.join('、') || '无' })
      else if (key === 'status') rows.push({ key, label, value: char.status })
      else if (key === 'description') { if (char.description) rows.push({ key, label: '详细描述', value: char.description }) }
      else rows.push({ key, label, value: char[key] || '未设定' })
    }
    if (key === 'identity') rows.push({ key: 'gender', label: '性别', value: char.gender ? genderLabels[char.gender] : '未填' })
  }
  for (const field of fieldSettings.value.custom) {
    const value = char.customFields?.[field.id]
    if (value) rows.push({ key: field.id, label: field.label, value, multi: field.multiline })
  }
  return rows
})
const relationTargetOptions = computed(() => characters.value.filter(char => char.id !== editingId.value).map(char => ({ label: char.name, value: char.id })))
const selectedRelations = computed(() => relationshipProjection.value.edges.filter(edge => edge.source.id === selectedId.value || edge.target.id === selectedId.value))
const dimensionOptions = [...relationshipDimensionOptions, { value: 'custom', label: '自定义维度' }]
const selectedKnowledge = computed(() => novel.value ? getCharacterStateSnapshot(novel.value, reconstructionWorkspace.getCanonMutations(novelId.value), latestChapter.value?.chapterIndex ?? -1, 'through').knowledge.filter(state => state.characterId === selectedId.value) : [])
const relationshipEdges = computed(() => {
  const ids = new Set(filteredChars.value.map(char => char.id))
  return relationshipProjection.value.edges.filter(edge => ids.has(edge.source.id) && ids.has(edge.target.id))
})

function selectChar(char: Character) {
  selectedId.value = char.id
  showDetail.value = true
}
watch([() => route.query?.character, characters], () => {
  const target = characters.value.find(character => character.id === route.query?.character)
  if (target) { searchText.value = ''; statusFilter.value = null; selectChar(target) }
}, { immediate: true })

function openSourceChapter(chapterId: string) {
  router.push(`/write/${novelId.value}/${chapterId}`)
}

// 表单打开期间后台先算好全书现在的审校依据，点保存时只剩改后的一遍
watch(showAddModal, open => { if (open) void reconstructionWorkspace.prepareStoryReview(novelId.value) })

function editChar(char: Character) {
  formSession.value = null
  avatarFilterEra.value = ''
  avatarFilterGender.value = ''
  avatarFilterCategory.value = ''
  editingId.value = char.id
  editBaseline.value = JSON.stringify(char)
  saveError.value = ''
  form.value = {
    name: char.name,
    aliasesText: char.aliases.join('、'),
    identity: char.identity,
    personality: char.personality,
    powerLevel: char.powerLevel,
    faction: char.faction,
    status: char.status,
    description: char.description,
    relationships: char.relationships.map(relation => {
      const dimension = relationshipDimension((relation as { dimension?: string }).dimension)
      return { ...relation, dimension: dimension.startsWith('custom:') ? 'custom' : dimension, dimensionName: dimension.startsWith('custom:') ? dimension.slice(7) : '' }
    }),
    avatarId: char.avatarId || '',
    gender: char.gender || '',
    important: char.important === undefined ? '' : char.important ? 'yes' : 'no',
    avatarMode: char.avatarOff ? 'none' : char.avatarImage ? 'upload' : char.avatarId ? 'builtin' : 'auto',
    avatarImage: char.avatarImage || '',
    customFields: { ...char.customFields },
  }
  formSession.value = editorRecovery.begin({ novelId: novelId.value, kind: 'character-form', scope: 'character:' + char.id,
    targetId: char.id, openedBaseline: editBaseline.value })
  showDetail.value = false
  showAddModal.value = true
}

async function saveChar() {
  if (savingEdit.value) return
  const session = formSession.value
  if (!session || session.identity.novelId !== novelId.value) return
  try {
    const keys = new Set<string>()
    for (const relation of form.value.relationships) {
      const dimension = assertRelationshipDimension(relation.dimension === 'custom' ? 'custom:' + (relation.dimensionName || '').trim() : relation.dimension)
      const key = JSON.stringify([relation.targetId, dimension])
      if (keys.has(key)) throw new Error('同方向同维度只能保留一条基础关系；不同维度可以并存。')
      keys.add(key)
    }
  } catch (cause) { saveError.value = (cause as Error).message; msg.error(saveError.value); return }
  if (form.value.relationships.some(relation => !relation.relation.trim() || !characters.value.some(character => character.id === relation.targetId)
    || relation.targetId === editingId.value)) {
    saveError.value = '请为每条基础关系选择有效的其他角色并填写关系；空行请先移除。'
    msg.error(saveError.value)
    return
  }
  savingEdit.value = true
  saveError.value = ''
  try {
    editorRecovery.queue(session, captureCharacterForm())
    const checkpoint = await editorRecovery.flushSession(session)
    if (!checkpoint) throw new Error('表单尚未保存，请重试暂存。')
    await reconstructionWorkspace.commitCharacterEditorDraft(checkpoint)
    if (libraryMounted && formSession.value === session && novelId.value === session.identity.novelId) {
      if (!session.running && session.sequence === session.savedSequence && session.version.operationId === checkpoint.lastOperationId) {
        resetForm()
        showAddModal.value = false
        msg.success('角色已保存，匹配版本的表单草稿已清理')
      } else msg.info('已确认的版本已保存；之后的新输入仍保留，请核对后另存草稿。')
    }
  } catch (error) {
    if (libraryMounted && formSession.value === session) {
      saveError.value = errorText(error, '角色保存失败，请重试')
      msg.error(saveError.value)
    }
  } finally {
    savingEdit.value = false
  }
}

const deletingCharacter = ref(false)
function confirmRemoveChar(id: string) {
  dialog.warning({ title: '删除角色', content: '确定删除此角色？关联此人物的基础关系、剧情线、场景和事件需先解除；已写章节需重新审校。',
    positiveText: '删除', negativeText: '取消', onPositiveClick: () => { void removeChar(id) } })
}
async function removeChar(id: string) {
  if (deletingCharacter.value) return false
  deletingCharacter.value = true
  try {
    await novelStore.deleteCharacter(novelId.value, id)
    showDetail.value = false
    if (selectedId.value === id) selectedId.value = ''
    msg.success('已删除，已写章节需重新审校')
    return true
  } catch (error) {
    msg.error(errorText(error, '删除失败，请重试'))
    return false
  } finally {
    deletingCharacter.value = false
  }
}

function resetForm() {
  formSession.value = null
  editingId.value = ''
  editBaseline.value = ''
  saveError.value = ''
  form.value = { name: '', aliasesText: '', identity: '', personality: '', powerLevel: '', faction: '', status: '活跃', description: '', relationships: [],
    avatarId: '', gender: '', important: '', avatarMode: 'auto', avatarImage: '', customFields: {} }
  avatarFilterEra.value = ''
  avatarFilterGender.value = ''
  avatarFilterCategory.value = ''
}

// AI 扫描角色
async function aiScanCharacters() {
  if (!novel.value || scanning.value || relationshipScanning.value || characterScanSaving.value || characterScanResult.value) return
  const model = configStore.getModelForTask('outline')
  if (!model) { msg.error('未配置 AI 模型'); return }
  if (!novel.value.chapters.some(c => c.content.length > 100)) {
    msg.warning('请先写一些章节内容，AI 才能扫描角色')
    return
  }

  scanning.value = true
  const request = new AbortController()
  analysisController = request
  const source = JSON.parse(JSON.stringify(novel.value)) as typeof novel.value
  const baseline = captureCharacterScanBaseline(source)
  const bookId = novelId.value
  const scanSession = editorRecovery.begin({ novelId: bookId, kind: 'character-scan', scope: 'character:scan', openedBaseline: baseline })
  characterScanSession = scanSession
  let result = '', scanPersisted = false
  characterScanError.value = ''
  try {
    editorRecovery.queue(scanSession, { state: 'partial', rawOutput: '', candidates: [] })
    await editorRecovery.flushSession(scanSession)
    request.signal.throwIfAborted()
    if (analysisController !== request || novelId.value !== bookId) return
    // 收集前 5 章内容做扫描
    const sourceChapters = characterScanChapters(source)
    const chapTexts = sourceChapters
      .map(c => `【${c.title}；chapterId=${c.id}】\n${c.content.substring(0, 1000)}`)
      .join('\n\n---\n\n')

    const messages = [{
      role: 'system' as const,
      content: '你是一个小说角色分析助手。请从章节内容中提取所有出场角色信息。',
    }, {
      role: 'user' as const,
      content: `请从以下章节中提取所有出场角色，以 JSON 数组格式返回。

${chapTexts}

【输出格式】
只输出 JSON 数组，不要其他内容。每个角色必须有上方的 chapterId 和该章节展示内容中连续出现的 evidence 原句；不确定的字段留空，不得从推测补充：
[
  {
    "name": "角色名",
    "chapterId": "来源章节ID",
    "evidence": "该章展示内容中的原文连续引文",
    "gender": "男|女|不明（正文没交代清楚就填不明）",
    "identity": "身份",
    "personality": "性格",
    "powerLevel": "实力",
    "faction": "阵营",
    "description": "简介",
    "relationships": [
      { "targetName": "另一个已出场角色", "relation": "关系描述" }
    ]
  }
]`,
    }]

    const response = await callAI({ model: { ...model }, messages, signal: request.signal, noAutomaticRetry: true, skillTask: 'planning', novelId: bookId, stream: true, onChunk: (c) => {
      if (request.signal.aborted) return
      result += c
      editorRecovery.queue(scanSession, { state: 'partial', rawOutput: result, candidates: [] })
    } })
    if (analysisController !== request || request.signal.aborted) return
    result = response.content || result
    editorRecovery.queue(scanSession, { state: 'partial', rawOutput: result, candidates: [] })
    if (novelId.value !== bookId || !novel.value || baseline !== captureCharacterScanBaseline(novel.value)) { msg.warning('资料已变化，请重新扫描'); return }
    assertStructuredOutputComplete(response, '角色扫描')

    const parsed = parseAiJsonArray<any>(response.content || result)
    if (parsed.length > 0) {
      const candidates = sourceChapters.flatMap(chapter => buildChapterAnalysisCandidates(source, chapter, buildAnalysisSourceVersionId(chapter.content), {
        characters: parsed.filter(item => item && item.chapterId === chapter.id && typeof item.name === 'string' && item.name.trim()
          && typeof item.evidence === 'string' && item.evidence.trim() && chapter.content.slice(0, 1000).includes(item.evidence)
          && chapter.content.indexOf(item.evidence) === chapter.content.lastIndexOf(item.evidence)),
      })).map(candidate => ({ ...candidate, id: candidate.id + ':library-scan:' + buildAnalysisSourceVersionId(candidate.proposedValue) }))
      if (!candidates.length) { msg.warning('没有可核对的角色原文证据，请到具体章节重新分析'); return }
      characterScanResult.value = { novelId: bookId, baseline, candidates }
      editorRecovery.queue(scanSession, JSON.parse(JSON.stringify({ state: 'ready', rawOutput: result, candidates })) as EditorDraftPayload)
      await editorRecovery.flushSession(scanSession)
      scanPersisted = true
    } else {
      msg.warning('AI 返回格式异常，请手动添加')
    }
  } catch (err: any) {
    if (!request.signal.aborted) msg.error(err.message || 'AI 扫描失败')
  } finally {
    if (scanSession.latest?.state === 'partial') {
      try { editorRecovery.queue(scanSession, { ...scanSession.latest, outcome: request.signal.aborted ? 'interrupted' : 'incomplete' }) }
      catch { /* At capacity, retain the already queued partial payload and still release the request. */ }
    }
    if (analysisController === request) cancelAnalysis()
  }
  if (scanPersisted && libraryMounted && novelId.value === bookId && characterScanResult.value && characterScanSession === scanSession) await saveScannedCharacters()
}

async function saveScannedCharacters() {
  const result = characterScanResult.value
  const session = characterScanSession
  if (!result || result.novelId !== novelId.value || characterScanSaving.value || scanning.value) return
  characterScanSaving.value = true
  characterScanError.value = ''
  try {
    if (!session) throw new Error('请先恢复对应扫描草稿。')
    const checkpoint = await editorRecovery.flushSession(session)
    if (!checkpoint) throw new Error('扫描结果还没保存成功，请重试。')
    const added = await reconstructionWorkspace.saveCharacterScanCandidates(result.novelId, result.baseline, result.candidates, checkpoint)
    if (!libraryMounted || novelId.value !== result.novelId || characterScanResult.value !== result) return
    characterScanResult.value = null
    characterScanSession = null
    msg.success(added ? '已保存 ' + added + ' 条角色候选，请在章节审校中确认后入库' : '这些角色候选已保存，你原有的决定保持不变')
    openSourceChapter(result.candidates[0].chapterId!)
  } catch (error) {
    if (libraryMounted && novelId.value === result.novelId && characterScanResult.value === result) {
      characterScanError.value = errorText(error, '角色候选保存失败，请重试')
      msg.error(characterScanError.value)
    }
  } finally { characterScanSaving.value = false }
}

async function saveScannedRelationships() {
  if (!relationshipResult.value || relationshipScanning.value) return
  const result = relationshipResult.value, bookId = novelId.value
  const session = relationshipScanSession
  relationshipScanning.value = true
  relationshipError.value = ''
  try {
    if (!session || session.identity.novelId !== bookId) throw new Error('请先恢复对应关系扫描草稿。')
    const checkpoint = await editorRecovery.flushSession(session)
    if (!checkpoint) throw new Error('关系扫描结果还没保存成功，请重试。')
    const count = await reconstructionWorkspace.saveRelationshipCandidates(bookId, result.chapterId, result.sourceVersion, result.characterBaseline, result.candidates, checkpoint)
    if (!libraryMounted || novelId.value !== bookId || relationshipResult.value !== result) return
    relationshipResult.value = null
    relationshipScanSession = null
    showRelationshipScan.value = false
    msg.success('已保存 ' + count + ' 条关系候选，请在章节审校中确认')
    openSourceChapter(result.chapterId)
  } catch (error) {
    if (novelId.value === bookId) relationshipError.value = errorText(error, '候选保存失败，请重试')
  } finally { relationshipScanning.value = false }
}
async function aiScanRelationships() {
  if (!novel.value || !relationshipChapter.value?.content.trim() || relationshipScanning.value || scanning.value || relationshipResult.value) return
  const model = configStore.getModelForTask('outline')
  if (!model) { msg.error('未配置 AI 模型'); return }
  const request = new AbortController(), bookId = novelId.value
  const source = JSON.parse(JSON.stringify(novel.value)) as typeof novel.value
  const chapter = source.chapters.find(row => row.id === relationshipChapterId.value)!
  const snapshot = analysisSnapshot()
  const scanPayload = { chapterId: chapter.id, sourceVersion: buildAnalysisSourceVersionId(chapter.content), characterBaseline: JSON.stringify(source.characters) }
  const scanSession = editorRecovery.begin({ novelId: bookId, kind: 'relationship-scan', scope: 'relationship:scan:' + chapter.id,
    targetId: chapter.id, openedBaseline: JSON.stringify(scanPayload) })
  relationshipScanSession = scanSession
  let scanPersisted = false
  const ensureCurrent = () => {
    request.signal.throwIfAborted()
    if (analysisController !== request || novelId.value !== bookId || snapshot !== analysisSnapshot()) throw new Error('正文或角色资料已变化，请重新扫描关系。')
  }
  analysisController = request
  relationshipScanning.value = true
  relationshipResult.value = null
  relationshipError.value = ''
  relationshipProgress.value = '准备分析完整章节…'
  try {
    editorRecovery.queue(scanSession, { ...scanPayload, state: 'partial', rawOutput: '', candidates: [] })
    await editorRecovery.flushSession(scanSession)
    ensureCurrent()
    const candidates = await requestRelationshipCandidates({ novel: source, chapter, model, signal: request.signal, ensureCurrent,
      onProgress: (completed, total) => { relationshipProgress.value = '已检查 ' + completed + '/' + total + ' 段原文' } })
    ensureCurrent()
    if (!candidates.length) { msg.info('本章未发现有明确证据的人物关系变化'); return }
    relationshipResult.value = { chapterId: chapter.id, sourceVersion: buildAnalysisSourceVersionId(chapter.content), characterBaseline: JSON.stringify(source.characters), candidates }
    editorRecovery.queue(scanSession, JSON.parse(JSON.stringify({ ...scanPayload, state: 'ready', rawOutput: '', candidates })) as EditorDraftPayload)
    await editorRecovery.flushSession(scanSession)
    scanPersisted = true
  } catch (error) {
    if (!request.signal.aborted && novelId.value === bookId) relationshipError.value = errorText(error, '关系分析失败')
  } finally {
    if (scanSession.latest?.state === 'partial') {
      try { editorRecovery.queue(scanSession, { ...scanSession.latest, outcome: request.signal.aborted ? 'interrupted' : 'incomplete' }) }
      catch { /* The prior partial draft remains available even if terminal metadata exceeds capacity. */ }
    }
    if (analysisController === request) { analysisController = null; relationshipScanning.value = false }
  }
  if (scanPersisted && libraryMounted && novelId.value === bookId && relationshipScanSession === scanSession && relationshipResult.value && !request.signal.aborted) await saveScannedRelationships()
}

// 角色出场追踪
function getAppearances(char: Character) {
  if (!novel.value) return []
  return novel.value.chapters.filter(ch => {
    const text = ch.content || ''
    return text.includes(char.name) || char.aliases.some(a => text.includes(a))
  })
}

// 关系图谱绘制
function drawRelationshipGraph() {
  const canvas = graphCanvas.value
  if (!canvas) return
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  const w = canvas.width
  const h = canvas.height
  ctx.clearRect(0, 0, w, h)

  const chars = filteredChars.value
  const n = chars.length
  const cx = w / 2
  const cy = h / 2
  const focusIndex = Math.max(0, chars.findIndex(char => char.id === selectedId.value))
  const positions: { x: number; y: number }[] = Array.from({ length: n }, () => ({ x: cx, y: cy }))
  const others = chars.map((_, index) => index).filter(index => index !== focusIndex)
  let offset = 0
  for (const ring of graphRings.value) {
    for (let index = 0; index < ring.count; index++) {
      const angle = 2 * Math.PI * index / ring.count - Math.PI / 2
      positions[others[offset++]] = { x: cx + ring.radius * Math.cos(angle), y: cy + ring.radius * Math.sin(angle) }
    }
  }
  graphPositions = positions.map((position, index) => ({ ...position, char: chars[index] }))
  const styles = getComputedStyle(canvas)
  const textColor = styles.getPropertyValue('--text-color-primary').trim() || '#333'
  const surface = styles.getPropertyValue('--bg-color-card').trim() || '#fff'

  ctx.strokeStyle = '#9aa4b2'
  ctx.lineWidth = 1.5
  ctx.font = '11px sans-serif'
  ctx.textAlign = 'center'

  const occupiedLabels: GraphBox[] = positions.map((point, index) => {
    const radius = index === focusIndex ? 52 : 40
    return { x: point.x - 86, y: point.y - radius - 6, width: 172, height: radius * 2 + 62 }
  })
  for (const edge of relationshipEdges.value) {
    const i = chars.findIndex(char => char.id === edge.source.id)
    const j = chars.findIndex(char => char.id === edge.target.id)
    if (i >= 0 && j >= 0) {
        const p1 = positions[i]
        const p2 = positions[j]
        ctx.beginPath()
        ctx.moveTo(p1.x, p1.y)
        ctx.lineTo(p2.x, p2.y)
        ctx.strokeStyle = '#9aa4b2'
        ctx.lineWidth = 2
        ctx.stroke()
        const angle = Math.atan2(p2.y - p1.y, p2.x - p1.x)
        const radius = j === focusIndex ? 56 : 44
        const tip = { x: p2.x - Math.cos(angle) * radius, y: p2.y - Math.sin(angle) * radius }
        ctx.beginPath()
        ctx.moveTo(tip.x - Math.cos(angle - 0.45) * 12, tip.y - Math.sin(angle - 0.45) * 12)
        ctx.lineTo(tip.x, tip.y)
        ctx.lineTo(tip.x - Math.cos(angle + 0.45) * 12, tip.y - Math.sin(angle + 0.45) * 12)
        ctx.stroke()
        const label = fitGraphText(edge.dimensionLabel + '：' + edge.relation, 150, text => ctx.measureText(text).width)
        const box = placeGraphLabel(p1, p2, ctx.measureText(label).width + 14, occupiedLabels, { x: w, y: h })
        if (box && label) {
          ctx.fillStyle = surface
          ctx.fillRect(box.x, box.y, box.width, box.height)
          ctx.fillStyle = textColor
          ctx.fillText(label, box.x + box.width / 2, box.y + 14)
          occupiedLabels.push(box)
        }
    }
  }

  for (let i = 0; i < n; i++) {
    const char = chars[i]
    const p = positions[i]
    const nodeRadius = i === focusIndex ? 52 : 40
    const avatar = showAvatars.value ? avatars.value.get(char.id)?.avatar : undefined
    if (avatar) {
      const img = atlasImages.value.get(avatar.src)
      if (img && img.complete && img.naturalWidth > 0) {
        const tileW = img.naturalWidth / (avatar.grid || 4)
        const tileH = img.naturalHeight / (avatar.grid || 4)
        const sx = avatar.col * tileW
        const sy = avatar.row * tileH
        ctx.save()
        ctx.beginPath()
        ctx.arc(p.x, p.y, nodeRadius, 0, 2 * Math.PI)
        ctx.clip()
        ctx.drawImage(img, sx, sy, tileW, tileH, p.x - nodeRadius, p.y - nodeRadius, nodeRadius * 2, nodeRadius * 2)
        ctx.restore()
        ctx.beginPath()
        ctx.arc(p.x, p.y, nodeRadius, 0, 2 * Math.PI)
        ctx.strokeStyle = styles.getPropertyValue(i === focusIndex ? '--color-primary' : '--color-accent').trim()
        ctx.lineWidth = 2
        ctx.stroke()
      } else {
        ctx.beginPath()
        ctx.arc(p.x, p.y, nodeRadius, 0, 2 * Math.PI)
        ctx.fillStyle = char.avatarColor || '#e0e0e0'
        ctx.fill()
        ctx.strokeStyle = '#fff'
        ctx.lineWidth = 2
        ctx.stroke()
        ctx.fillStyle = '#fff'
        ctx.font = 'bold 14px sans-serif'
        ctx.textAlign = 'center'
        ctx.fillText(char.name[0] || '?', p.x, p.y + 5)
      }
    } else {
      ctx.beginPath()
      ctx.arc(p.x, p.y, nodeRadius, 0, 2 * Math.PI)
      ctx.fillStyle = char.avatarColor || '#e0e0e0'
      ctx.fill()
      ctx.strokeStyle = '#fff'
      ctx.lineWidth = 2
      ctx.stroke()
      ctx.fillStyle = '#fff'
      ctx.font = 'bold 14px sans-serif'
      ctx.textAlign = 'center'
      ctx.fillText(char.name[0] || '?', p.x, p.y + 5)
    }
    ctx.fillStyle = textColor
    ctx.font = '600 17px serif'
    const name = fitGraphText(char.name, 156, text => ctx.measureText(text).width)
    const nameWidth = ctx.measureText(name).width
    ctx.fillStyle = surface
    ctx.fillRect(p.x - nameWidth / 2 - 3, p.y + nodeRadius + 8, nameWidth + 6, 22)
    ctx.fillStyle = textColor
    ctx.fillText(name, p.x, p.y + nodeRadius + 26)
    ctx.font = '12px sans-serif'
    const identity = fitGraphText(visible('identity') ? char.identity || '' : '', 156, text => ctx.measureText(text).width)
    ctx.fillStyle = surface
    ctx.fillRect(p.x - 84, p.y + nodeRadius + 30, 168, 21)
    ctx.fillStyle = textColor
    ctx.fillText(identity, p.x, p.y + nodeRadius + 46)
  }
}

function loadAtlasImage(src: string) {
  if (atlasImages.value.has(src)) return
  const img = new Image()
  img.onload = () => {
    if (viewMode.value === 'graph') nextTick(drawRelationshipGraph)
  }
  img.onerror = () => {
    atlasImages.value.delete(src)
  }
  img.src = src
  atlasImages.value.set(src, img)
}

function preloadAllAtlases() {
  // 内置图集、通用头像，加上作者上传的图
  const srcs = new Set([...characterAvatars, ...genericAvatars, ...[...avatars.value.values()].flatMap(match => match.avatar ? [match.avatar] : [])].map(av => av.src))
  srcs.forEach(src => loadAtlasImage(src))
}

function onGraphClick(event: MouseEvent) {
  const canvas = graphCanvas.value
  if (!canvas) return
  const bounds = canvas.getBoundingClientRect()
  const x = (event.clientX - bounds.left) * canvas.width / bounds.width
  const y = (event.clientY - bounds.top) * canvas.height / bounds.height
  const node = graphPositions.find(position => Math.hypot(position.x - x, position.y - y) <= (position.char.id === selectedId.value || (!selectedId.value && position.char.id === filteredChars.value[0]?.id) ? 52 : 40))
  if (node) selectChar(node.char)
}

// 监听视图切换绘制图谱
watch(viewMode, (val) => {
  if (val === 'graph') {
    preloadAllAtlases()
    nextTick(() => drawRelationshipGraph())
  }
})

onBeforeUnmount(() => {
  atlasImages.value.forEach(img => {
    img.onload = null
    img.onerror = null
  })
  atlasImages.value.clear()
})

watch(filteredChars, () => {
  graphPositions = []
  if (viewMode.value === 'graph') {
    nextTick(() => drawRelationshipGraph())
  }
}, { deep: true })
watch(relationshipEdges, () => { if (viewMode.value === 'graph') nextTick(drawRelationshipGraph) }, { deep: true })
watch(() => themeStore.currentTheme, () => { if (viewMode.value === 'graph') nextTick(drawRelationshipGraph) })
watch([inferredEra, showAvatars, avatars], () => { if (viewMode.value === 'graph') { preloadAllAtlases(); nextTick(drawRelationshipGraph) } })
watch(selectedId, () => { if (viewMode.value === 'graph') nextTick(drawRelationshipGraph) })
</script>

<style scoped>
.entity-source-alert { color: var(--jin); background: var(--paper); padding: 6px 8px; border-radius: 6px; font-size: 12px; line-height: 1.6; }
.relationship-boundary { display: flex; gap: 12px; flex-wrap: wrap; align-items: center; margin: 12px 0; font-size: 13px; line-height: 1.7; }
.relationship-boundary label { display: inline-flex; align-items: center; gap: 8px; }
.relationship-boundary .m-select { width: auto; min-width: 180px; max-width: 100%; }
.char-history-row { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 14px; }
.char-history { flex: 1 1 240px; min-width: 0; padding: 0; }
.char-history[open] { flex-basis: 100%; }
.char-history > summary { padding: 10px 14px; cursor: pointer; color: var(--ink-2); font-size: 13px; }
.char-history[open] > summary { border-bottom: 1px solid var(--line); }
.char-history > :not(summary) { margin: 12px 14px; }
.relationship-readable { display: grid; gap: 8px; padding: 12px 24px; line-height: 1.7; overflow-wrap: anywhere; }
.relationship-readable small { margin: 0 8px; color: var(--ink-2); }
.chars-header {
  display: flex; align-items: center; justify-content: space-between;
  flex-wrap: wrap; gap: 12px;
  margin-bottom: var(--space-lg);
}
.header-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.chars-header .page-subtitle { margin: 6px 0 0; color: var(--ink-3); font-size: 13px; line-height: 1.6; }

.filter-bar {
  display: flex; gap: 12px; margin-bottom: var(--space-md); align-items: center;
}

.empty-state {
  display: flex; flex-direction: column; align-items: center;
  justify-content: center; min-height: 40vh; gap: 12px; text-align: center;
}
.empty-state h3 { font-family: var(--f-serif); font-size: 18px; color: var(--ink); }
.empty-state p { font-size: 14px; color: var(--ink-3); }

.scanning-hint {
  display: flex; align-items: center; justify-content: center; gap: 12px;
  padding: 40px; font-size: 14px; color: var(--dai);
  border: 1px solid var(--line-2); border-left: 3px solid var(--dai);
}

/* 角色网格 */
.char-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: var(--space-md);
}

@media (min-width: 1280px) {
  .char-grid { grid-template-columns: repeat(auto-fill, minmax(360px, 1fr)); }
}
@media (min-width: 1440px) {
  .char-grid { grid-template-columns: repeat(3, 1fr); }
}

.char-card {
  cursor: pointer;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  column-gap: 14px;
  align-items: start;
  padding: 16px;
  border: 1px solid var(--line-2);
  border-radius: var(--r-l);
  transition: border-color var(--motion-fast), box-shadow var(--motion-fast), background-color var(--motion-fast);
}
.char-card:hover,
.char-card:focus-visible { border-color: var(--ink-3); box-shadow: var(--shadow-2); outline: none; }
.char-card--selected {
  border-color: var(--zhu);
  background: var(--zhu-soft);
  box-shadow: inset 3px 0 0 var(--zhu);
}

.char-info { grid-row: span 2; }

.char-info { margin-bottom: 8px; min-width: 0; display: flex; flex-direction: column; align-items: flex-start; gap: 4px; }
.char-name { font-family: var(--f-serif); font-size: 16px; font-weight: 700; color: var(--ink); margin-bottom: 2px; }
.char-identity { font-size: 12px; color: var(--ink-3); display: block; margin-bottom: 6px; }
.char-status {
  font-size: 12px; padding: 1px 8px; border-radius: 100px;
  display: inline-block;
  border: 1px solid currentColor;
}
.status-活跃 { color: var(--qing); background: color-mix(in srgb, var(--qing) 9%, transparent); }
.status-退场 { color: var(--jin); background: color-mix(in srgb, var(--jin) 9%, transparent); }
.status-死亡 { color: var(--zhu); background: color-mix(in srgb, var(--zhu) 9%, transparent); }
.status-失踪 { color: var(--dai); background: var(--dai-soft); }
.status-待核对 { color: var(--jin); background: color-mix(in srgb, var(--jin) 9%, transparent); }

.char-tags { grid-column: 2; display: flex; gap: 4px; flex-wrap: wrap; }
.char-tag {
  font-size: 12px; padding: 1px 8px; border-radius: var(--r-s);
  border: 1px solid var(--line-2);
  background: var(--panel-2); color: var(--ink-2);
}

/* 详情面板 */
.detail-panel { display: flex; flex-direction: column; gap: 14px; }

.detail-field {
  padding-bottom: 10px;
  border-bottom: 1px solid var(--line);
}
.detail-field:last-of-type { border-bottom: 0; }
.detail-field label { font-family: var(--f-serif); font-size: 13px; font-weight: 700; color: var(--ink); display: block; margin-bottom: 4px; }
.detail-field p { font-size: 13px; color: var(--ink-2); line-height: 1.6; margin: 0; }
.relation-item { grid-column: 1 / -1; font-size: 13px; padding: 8px 0; border-bottom: 1px solid var(--line); line-height: 1.75; overflow-wrap: anywhere; }
.detail-field ul { margin: 0; padding-left: 16px; font-size: 13px; color: var(--ink-2); }
.detail-actions { display: flex; gap: 8px; margin-top: 8px; }

/* 表单 */
.char-form { display: flex; flex-direction: column; gap: 8px; }
.entity-source-note { margin: 4px 0; color: var(--ink-3); font-size: 13px; line-height: 1.6; }
.save-error { margin: 4px 0; color: var(--zhu); font-size: 13px; line-height: 1.6; }
.char-form label { font-size: 12px; font-weight: 600; color: var(--ink-2); }

/* AI 旋转器 */
.ai-spinner {
  width: 20px; height: 20px; border: 2px solid var(--line);
  border-top-color: var(--zhu); border-radius: 50%;
  animation: spin 0.8s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }

/* 关系图谱 */
.relationship-graph {
  position: relative;
  padding: 16px;
  margin-top: var(--space-md);
}

.graph-scroll { overflow: auto; max-height: 65vh; background: var(--paper); border: 1px solid var(--line); border-radius: var(--r-l); }
.graph-scroll canvas { display: block; margin-inline: auto; max-width: none; }
.relationship-graph canvas {
  display: block;
  margin: 0 auto;
  height: auto;
  border: 0;
  background: var(--paper);
}
.graph-legend, .graph-node-links { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; font-size: 12px; }
.relationship-form-row { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 6px; align-items: center; }
.memory-fact-card { display: grid; gap: 8px; padding: 12px; margin-bottom: 10px; border: 1px solid var(--line-2); border-radius: 8px; overflow-wrap: anywhere; line-height: 1.7; }
.relationship-review-row { display: grid; gap: 6px; margin-bottom: 12px; }

.char-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 16px; }
.char-form-field { display: grid; align-content: start; gap: 6px; min-width: 0; }
.char-form-field .m-field { margin-bottom: 0; }
.char-search { width: min(220px, 100%); }
.char-status-filter { width: 128px; }
@media (max-width: 600px) { .char-fields { grid-template-columns: 1fr; } }
.avatar-picker { display: flex; flex-direction: column; gap: 12px; }
.avatar-preview { display: flex; align-items: center; gap: 12px; }
.avatar-preview-box { display: flex; flex-direction: column; align-items: center; gap: 4px; }
.avatar-preview-label { font-size: 12px; color: var(--ink-3); text-align: center; }
.avatar-filters { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.avatar-empty { padding: 24px; text-align: center; color: var(--ink-3); font-size: 13px; border: 1px dashed var(--line-2); border-radius: var(--r-m); }
.avatar-count { font-size: 12px; color: var(--ink-3); text-align: center; }
.avatar-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 8px;
  max-height: 280px;
  overflow-y: auto;
  padding: 4px;
}
@media (min-width: 480px) {
  .avatar-grid { grid-template-columns: repeat(8, 1fr); }
}
.avatar-tile {
  border: 2px solid var(--line-2);
  border-radius: var(--r-m);
  padding: 4px;
  background: var(--paper);
  cursor: pointer;
  transition: border-color var(--motion-fast), box-shadow var(--motion-fast);
}
.avatar-tile:hover,
.avatar-tile:focus-visible {
  border-color: var(--ink-3);
  box-shadow: var(--shadow-1);
  outline: none;
}
.avatar-tile--selected {
  border-color: var(--zhu);
  box-shadow: 0 0 0 2px var(--zhu-soft);
}

.graph-hint {
  text-align: center;
  color: var(--ink-3);
  font-size: 13px;
  margin-top: 8px;
}

/* 出场追踪 */
.appearance-list {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.appear-tag {
  font-size: 12px;
  padding: 2px 8px;
  border-radius: 100px;
  background: var(--zhu-soft);
  color: var(--zhu);
}
.char-card:focus-visible, .avatar-tile:focus-visible { outline: 2px solid var(--dai); outline-offset: 3px; }
@media (max-width: 768px) { .char-grid { grid-template-columns: minmax(0, 1fr); } }
.character-workbench { display: grid; grid-template-columns: minmax(0, 1fr); align-items: start; gap: 24px; }
.character-workbench.with-detail { grid-template-columns: minmax(0, 1fr) 320px; }
.character-main { min-width: 0; }
.character-view-tabs { display: flex; gap: 24px; margin-right: auto; }
.character-view-tabs button { border: 0; border-bottom: 2px solid transparent; background: none; padding: 10px 16px; color: var(--ink-2); font: inherit; cursor: pointer; }
.character-view-tabs button.active { color: var(--zhu); border-color: var(--zhu); font-weight: 600; }
.filter-bar { flex-wrap: wrap; border-bottom: 1px solid var(--line); padding-bottom: 12px; }
.char-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.char-card { display: flex; position: relative; flex-direction: column; align-items: flex-start; min-width: 0; min-height: 260px; padding: 20px; gap: 10px; }
.char-card--plain { min-height: 0; }
.char-card :deep(.character-avatar), .character-detail :deep(.character-avatar) { border-radius: 50%; border: 2px solid var(--ink-3); }
.char-info { margin: 0; gap: 6px; }
.char-name { font-size: 22px; }
.char-identity { font-size: 14px; margin: 0; overflow-wrap: anywhere; }
.char-status { position: absolute; right: 14px; top: 22px; }
.char-tags { gap: 6px; }
.char-description { border-top: 1px solid var(--line); padding-top: 12px; font-size: 14px; line-height: 1.8; color: var(--ink-2); display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; }
.character-detail { min-width: 0; padding: 24px; position: sticky; top: 0; max-height: calc(100dvh - 120px); overflow-y: auto; }
.character-detail-heading { display: flex; align-items: center; justify-content: space-between; margin-bottom: 16px; }
.character-detail-heading h3 { font-size: 24px; }
.character-detail-heading button { border: 0; background: none; color: var(--ink-2); font-size: 26px; cursor: pointer; }
.character-detail .detail-field { display: grid; grid-template-columns: 64px minmax(0, 1fr); gap: 12px; }
.character-detail .detail-field p { overflow-wrap: anywhere; }
/* 人物认知是一组卡片，标题放上面、卡片占满整宽，不挤进左边 64px 的标签列 */
.character-detail .detail-field--block { display: block; }
.character-detail .detail-field--block > p { margin-bottom: 10px; }
.memory-fact-line { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; }
.memory-fact-line strong { color: var(--ink); font-weight: 600; }
.memory-fact-line small { color: var(--ink-4); font-size: 12px; }
.memory-fact-card .memory-fact-note { font-size: 12.5px; color: var(--ink-3); }
.memory-fact-card blockquote { margin: 0; padding-left: 10px; border-left: 2px solid var(--line-2); color: var(--ink-2); font-size: 13px; white-space: pre-wrap; }
.memory-fact-card .m-link { justify-self: start; }
.knowledge-pill { flex: none; padding: 1px 6px; border-radius: 4px; font-size: 12px; background: var(--panel-2); color: var(--ink-3); }
.knowledge-pill.knows { background: var(--qing-soft); color: var(--qing); }
.knowledge-pill.suspects { background: var(--jin-soft); color: var(--jin); }
.knowledge-pill.false_belief { background: var(--zi-soft); color: var(--zi); }
.character-detail .detail-actions { margin-top: auto; padding-top: 16px; }
.character-equipment { display: grid; gap: 10px; margin-top: 18px; padding-top: 16px; border-top: 1px solid var(--line); }
.character-equipment-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.character-equipment-head > div { display: flex; flex-wrap: wrap; gap: 6px; }
.equipment-badges { display: flex; flex-wrap: wrap; gap: 8px; }
.equipment-badge { position: relative; display: inline-flex; align-items: center; gap: 6px; min-height: 36px; padding: 2px 8px 2px 3px; border: 1px solid var(--line); border-radius: var(--r-s); background: var(--panel-2); color: var(--ink-2); font: inherit; cursor: pointer; }
.equipment-thumb-wrap { position: relative; display: inline-grid; place-items: center; width: 32px; height: 32px; color: var(--ink-3); }
.equipment-thumb { width: 32px; height: 32px; border-radius: var(--r-s); object-fit: cover; }
.equipment-hover-card { position: absolute; z-index: 4; left: 0; bottom: calc(100% + 8px); display: grid; gap: 5px; width: 220px; padding: 10px; border: 1px solid var(--line); border-radius: var(--r-m); background: var(--paper); box-shadow: var(--shadow-2); opacity: 0; pointer-events: none; transform: translateY(4px); transition: opacity var(--motion-fast), transform var(--motion-fast); }
.equipment-badge:hover .equipment-hover-card, .equipment-badge:focus-visible .equipment-hover-card, .equipment-badge:focus-within .equipment-hover-card { opacity: 1; pointer-events: auto; transform: translateY(0); }
.equipment-hover-card img { width: 200px; max-height: 150px; border-radius: var(--r-s); object-fit: cover; }
.equipment-hover-card small { color: var(--ink-3); }
.equipment-hover-card p { margin: 0; color: var(--ink-2); font-size: 12px; line-height: 1.55; }
@media (max-width: 1350px) { .character-workbench.with-detail .char-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 1100px) { .character-workbench.with-detail { grid-template-columns: minmax(0, 1fr); } .character-detail { position: static; max-height: none; } .char-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 650px) { .char-grid, .character-workbench.with-detail .char-grid { grid-template-columns: minmax(0, 1fr); } .character-detail { padding: 18px; } }
.graph-controls { display: flex; justify-content: flex-end; gap: 8px; padding-bottom: 12px; }
.char-form { display: grid; grid-template-columns: minmax(260px, .8fr) minmax(0, 1.2fr); gap: 28px; }
.char-profile { min-width: 0; display: flex; flex-direction: column-reverse; justify-content: flex-end; gap: 20px; }
.char-fields { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
.char-form-field.wide { grid-column: 1 / -1; }
.avatar-preview { justify-content: center; padding: 16px; border-bottom: 1px solid var(--line); }
.avatar-preview-box { gap: 8px; }
.avatar-picker { min-width: 0; }
.avatar-picker h3 { font: 600 15px var(--f-serif); margin: 0; }
.avatar-help { color: var(--ink-3); font-size: 13px; margin: 0; }
/* 自动匹配：这次怎么判断的、怎样配得更准、算不算重要人物 */
.avatar-auto { display: flex; flex-direction: column; gap: 10px; padding-bottom: 16px; border-bottom: 1px solid var(--line); }
.avatar-why { display: grid; gap: 4px; margin: 0; padding: 10px 12px; border-radius: var(--r-m); background: var(--panel-2); font-size: 13px; color: var(--ink-2); line-height: 1.6; }
.avatar-why b { font-size: 12px; color: var(--ink-3); font-weight: 600; }
.avatar-hint { margin: 0; font-size: 12px; color: var(--jin); line-height: 1.6; }
.avatar-rank { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; font-size: 12px; color: var(--ink-3); }
.field-note { margin-left: 6px; font-weight: 400; color: var(--ink-4); }
.detail-field p.multi { white-space: pre-line; }
/* 头像四选一：不使用 / 还没选图时的虚线空位，上传区 */
.avatar-preview { flex-direction: column; }
.avatar-preview .m-seg { flex-wrap: wrap; justify-content: center; }
.avatar-preview .avatar-hint { text-align: center; }
.avatar-blank { display: grid; place-items: center; width: 96px; height: 96px; border: 1.5px dashed var(--line-2); border-radius: 14px; color: var(--ink-4); font-size: 12px; text-align: center; }
.avatar-upload { display: flex; flex-direction: column; gap: 10px; }
.avatar-drop { position: relative; display: grid; place-items: center; align-content: center; gap: 4px; min-height: 150px; border: 1px dashed var(--line-2); border-radius: var(--r-m); background: var(--panel); color: var(--ink-2); font-size: 13px; cursor: pointer; }
.avatar-drop:hover, .avatar-drop:focus-within { border-color: var(--ink-3); color: var(--ink); }
.avatar-drop small { color: var(--ink-4); font-size: 12px; }
.avatar-file { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
.avatar-filters { flex-direction: column; align-items: flex-start; }
.avatar-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); max-height: 390px; gap: 8px; }
.avatar-tile { min-width: 0; display: flex; flex-direction: column; align-items: center; gap: 7px; padding: 8px 3px; }
.avatar-tile-label { font-size: 12px; color: var(--ink-2); max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.char-relationships { grid-column: 1 / -1; display: grid; gap: 10px; border-top: 1px solid var(--line); padding-top: 16px; }
.portrait-preview-wrap { display: grid; place-items: center; min-height: 220px; }
.portrait-preview-img { max-width: 100%; max-height: 72vh; border-radius: var(--r-s); object-fit: contain; box-shadow: var(--shadow-1); }
.equipment-detail-img { width: 100%; max-height: 240px; border: 1px solid var(--line); border-radius: var(--r-s); object-fit: contain; background: var(--panel-2); }
@media (max-width: 760px) { .char-form { grid-template-columns: 1fr; gap: 20px; } .avatar-grid { max-height: 320px; grid-template-columns: repeat(3, minmax(0, 1fr)); } }
</style>
