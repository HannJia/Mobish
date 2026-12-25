<template>
  <div class="wizard-layout" :class="{ 'choosing-options': choosingCreationOptions, 'discussing-inspiration': showInspiration }" id="create-wizard-page">
    <Teleport defer to="#v3-crumb" :disabled="!shellHeader">
      <button v-if="shellHeader || !choosingCreationOptions || previousCreationState" type="button" class="back-btn" @click="handleBack" id="wizard-back-btn">
        <V3Icon name="arrowR" class="back-icon" size="s" />
        <span>{{ choosingCreationOptions && previousCreationState ? '取消更换，返回编辑' : '返回书架' }}</span>
      </button>
    </Teleport>
    <Teleport defer to="#v3-tools" :disabled="!shellHeader">
      <div v-if="!choosingCreationOptions" class="wizard-combination-tools">
        <span v-if="setupMethod" class="creation-combination" role="status">{{ form.writingMode === 'ai' ? 'AI 模式' : '作者主笔' }} · {{ setupMethod === 'inspiration' ? '灵感对话' : creationSetupLabels[setupMethod] }}</span>
        <button type="button" class="m-btn ghost" :disabled="creating" @click="openCreationOptions">更换搭配</button>
      </div>
    </Teleport>

      <!-- 步骤指示器 -->
      <div v-if="showSettings" class="steps-indicator" id="wizard-steps">
        <div
          v-for="(step, index) in steps"
          :key="index"
          class="step-item"
          :class="{
            'step-active': currentStep === index,
            'step-completed': currentStep > index,
          }"
        >
          <div class="step-dot">
            <V3Icon v-if="currentStep > index" name="check" size="s" />
            <span v-else>{{ index + 1 }}</span>
          </div>
          <span class="step-label">{{ step }}</span>
        </div>
        <div class="step-line" :style="{ width: `${currentStep * 50}%` }"></div>
      </div>

    <!-- 可滚动内容区 -->
    <creation-mode-picker v-if="choosingCreationOptions"
      v-model:writing-mode="form.writingMode" v-model:setup-method="setupMethod"
      :disabled="creating" @start="startCreation" @import="router.push({ path: '/import', query: { mode: form.writingMode } })" />
    <div v-if="showEntry" class="creation-entry-body">
      <section class="paper-panel creation-entry-panel">
        <header class="entry-panel-head">
          <span class="entry-seal" aria-hidden="true">墨</span>
          <div>
            <h2>{{ setupMethod ? creationSetupLabels[setupMethod] : '' }}</h2>
            <p v-if="setupMethod === 'outline'">按你的大纲整理成一份故事骨架，预览确认后直接进入写作台。</p>
            <p v-else>保存创建输入后，依次编辑作品契约、比较骨架候选并确认规划。</p>
          </div>
        </header>

        <div class="entry-section">
          <div class="entry-section-head">
            <label for="entry-title-field" class="entry-field-label">作品名称（可稍后填写）</label>
            <button v-if="setupMethod === 'outline' && outlineSaved" type="button" class="m-btn sm"
              :disabled="titleBusy || creating || !!createdNovelId" @click="loadTitleOptions()">
              {{ titleBusy ? '正在推荐书名…' : titleOptions.length ? '换一批' : 'AI 推荐书名' }}
            </button>
          </div>
          <V3Input id="entry-title-field" :value="form.workingTitle" :disabled="creating || !!createdNovelId"
            placeholder="可在作品契约中继续修改" aria-label="新作品名称" @update:value="setWorkingTitle" />
          <div v-if="setupMethod === 'outline' && outlineSaved" class="entry-title-suggestions">
            <div v-if="titleOptions.length" class="entry-title-options" role="group" aria-label="书名候选">
              <button v-for="option in titleOptions" :key="option.title" type="button" class="m-btn entry-title-card"
                :aria-pressed="form.workingTitle === option.title" :disabled="creating || !!createdNovelId"
                @click="setWorkingTitle(option.title)"><strong>{{ option.title }}</strong><small>{{ option.reason }}</small></button>
            </div>
            <p v-if="titleError" role="alert" class="entry-error">{{ titleError }}</p>
          </div>
        </div>

        <div v-if="availableKnowledgeBases.length" class="entry-knowledge">
          <span class="entry-knowledge-label">参考知识库（选填）</span>
          <V3Select v-model:value="entryKnowledgeIds" multiple :options="entryKnowledgeOptions" :disabled="creating || !!createdNovelId" aria-label="参考知识库" />
          <small>灵感对话和这部作品共用这里的选择；作品创建后会自动挂载，之后也可以在设定里修改。</small>
        </div>
        <CreationOutlineInput v-if="setupMethod === 'outline'" v-model="outlineInput" :saved="outlineSaved"
          :disabled="creating || !!createdNovelId" @save="saveOutlineInput" @reading="outlineReading = $event" />
        <p v-if="setupMethod === 'blank'" class="entry-blank-note">创建空白作品契约：类型、主题、冲突和大纲保持未填写。无需配置模型，可先手工保存草稿。</p>

        <section class="entry-origin">
          <h3>故事时间起点（可暂不确定）</h3>
          <div class="entry-origin-grid">
            <label><span>起始故事日</span><V3Number :value="storyOriginDay" :min="0" :max="100000000" :step="0.01" clearable
              :disabled="creating || !!createdNovelId" aria-label="创建起始故事日" placeholder="不确定可以留空"
              @update:value="value => { storyOriginDay = value; originEdited = true }" /></label>
            <label><span>起点名称（可独立填写）</span><V3Input :value="storyOriginLabel" :disabled="creating || !!createdNovelId"
              placeholder="例如：1992 年春 / 抵达河港当天"
              @update:value="value => { storyOriginLabel = value; originEdited = true }" /></label>
          </div>
          <p class="entry-origin-status" role="status">{{ storyOriginDay === null ? '未填写起始日：创建后保持未知，不自动确认故事日 0。' : `创建时确认你填写的故事日 ${storyOriginDay}` }}</p>
        </section>

        <QuickOutlinePreview v-if="quickOpen && quickPreview && outlineSaved && !createdNovelId"
          :preview="quickPreview" :saving="creating" @close="quickOpen = false" @confirm="handleCreate(undefined, quickPreview)" />
        <footer class="entry-panel-footer">
          <p v-if="createdNovelId" role="status" class="entry-saved-note">作品和输入已保存；再次点击只会打开这部作品。</p>
          <button id="entry-create-btn" data-guide="create.save" type="button" class="m-btn lg" :class="{ zhu: setupMethod !== 'outline' || createdNovelId }" :aria-busy="creating"
            :disabled="creating || (!createdNovelId && (!canProceed || outlineReading))" @click="handleCreate()">
            {{ createdNovelId ? '打开已创建的作品' : creating ? '正在创建…' : setupMethod === 'outline' ? '逐步创建，进入作品契约' : '保存输入并创建，进入作品契约' }}
          </button>
        </footer>
      </section>
    </div>
    <inspiration-chat v-show="showInspiration"
      :active="showInspiration" :form="form" :initial-idea="quickNoteIdea" :fresh-session="Boolean(quickNoteIdea)"
      :shared-knowledge-ids="entryKnowledgeIds" :finishing="creating"
      :finish-label="createdNovelId ? '打开已创建的作品' : '完成，进入作品契约'"
      @knowledge-change="ids => entryKnowledgeIds = ids" @apply="applyInspiration" @draft-change="updateInspirationDraft" @history-change="handleInspirationHistoryChange" @session-change="id => activeInspirationSessionId = id" @session-reset="resetInspirationMeta" />
    <div v-show="showSettings" class="wizard-body">



      <V3Modal v-model:show="showImportModal" title="导入参考小说设定" size="wide"
        :description="previewData ? '确认识别结果后再填充到表单，已填写的内容会被覆盖。' : '粘贴其他 AI 按“复制分析提示词”返回的 JSON。'">
        <template v-if="!previewData">
          <V3Input
            v-model:value="importJsonText"
            type="textarea"
            :rows="14"
            aria-label="参考小说设定 JSON"
            placeholder="请粘贴其他 AI 返回的 JSON，可以包含 ```json 代码块。"
          />
        </template>
        <div v-else class="settings-preview">
          <div class="preview-section">
            <h4>基础信息</h4>
            <div class="preview-grid">
              <span class="preview-label">类型</span><span class="preview-value">{{ previewData.genreLabel || previewData.genre || '未识别' }} / {{ previewData.subGenreLabel || previewData.subGenre || '未识别' }}</span>
              <span class="preview-label">标签</span><span class="preview-value">{{ formatPreviewList(previewData.tags) }}</span>
              <span class="preview-label">目标字数</span><span class="preview-value">{{ previewData.targetWordCountMin || '-' }}~{{ previewData.targetWordCountMax || '-' }} 万字</span>
            </div>
          </div>
          <div class="preview-section">
            <h4>主角与世界观</h4>
            <div class="preview-grid">
              <span class="preview-label">主角背景</span><span class="preview-value">{{ previewData.settings?.protagonist?.background || '未填写' }}</span>
              <span class="preview-label">性格</span><span class="preview-value">{{ formatPreviewList(previewData.settings?.protagonist?.personality) }}</span>
              <span class="preview-label">金手指</span><span class="preview-value">{{ previewData.settings?.protagonist?.cheatDescription || '未填写' }}</span>
              <span class="preview-label">世界类型</span><span class="preview-value">{{ previewData.settings?.worldBuilding?.worldType || '未填写' }}</span>
              <span class="preview-label">特殊规则</span><span class="preview-value">{{ previewData.settings?.worldBuilding?.specialRules || '未填写' }}</span>
            </div>
          </div>
          <div class="preview-section">
            <h4>力量、冲突与爽点</h4>
            <div class="preview-grid">
              <span class="preview-label">力量体系</span><span class="preview-value">{{ previewData.settings?.powerSystem?.systemName || '未填写' }}</span>
              <span class="preview-label">等级划分</span><span class="preview-value">{{ previewData.settings?.powerSystem?.levelHierarchy || '未填写' }}</span>
              <span class="preview-label">主线矛盾</span><span class="preview-value">{{ previewData.settings?.coreConflict?.mainConflict || '未填写' }}</span>
              <span class="preview-label">核心悬念</span><span class="preview-value">{{ previewData.settings?.coreConflict?.coreSuspense || '未填写' }}</span>
              <span class="preview-label">爽点模式</span><span class="preview-value">{{ formatPreviewList(previewData.settings?.payoff?.patterns) }}</span>
            </div>
          </div>
          <div class="preview-section" v-if="previewData.settings?.otherSettings || previewData.antiPlagiarismNotes">
            <h4>其他与规避建议</h4>
            <p v-if="previewData.settings?.otherSettings" class="preview-paragraph">{{ previewData.settings.otherSettings }}</p>
            <p v-if="previewData.antiPlagiarismNotes" class="preview-paragraph">{{ formatAntiPlagiarismNotes(previewData.antiPlagiarismNotes) }}</p>
          </div>
        </div>
        <template #footer>
          <template v-if="!previewData">
            <button type="button" class="m-btn" @click="showImportModal = false">取消</button>
            <button type="button" class="m-btn pri" :disabled="!importJsonText.trim()" @click="parseImportedSettings">解析并预览</button>
          </template>
          <template v-else>
            <button type="button" class="m-btn" @click="previewData = null">重新粘贴</button>
            <button type="button" class="m-btn pri" @click="confirmImportSettings">确认导入并填充</button>
          </template>
        </template>
      </V3Modal>

    <!-- 第一页：类型 + 字数 + 风格 -->
    <div v-if="currentStep === 0" class="wizard-page" id="wizard-page-1">
      <div class="form-sections">
        <section class="form-section paper-panel"><h3 class="section-title">作品名称（可稍后填写）</h3><V3Input :value="form.workingTitle" :disabled="creating || !!createdNovelId" placeholder="在作品契约中继续确认" @update:value="setWorkingTitle" /></section>
        <!-- 小说类型 -->
        <section class="form-section paper-panel">
          <h3 class="section-title">小说类型</h3>
          <div class="genre-grid">
            <button
              v-for="genre in genres"
              :key="genre.value"
              class="genre-btn"
              :class="{ 'genre-btn--active': form.genre === genre.value }"
              @click="selectGenre(genre.value)"
            >
              {{ genre.label }}
            </button>
          </div>

          <!-- 子类选择 -->
          <div v-if="selectedGenre" class="subgenre-section">
            <h4 class="subsection-title">选择子类</h4>
            <div class="genre-grid subgenre-grid">
              <button
                v-for="sub in selectedGenre.children"
                :key="sub.value"
                class="genre-btn sub-genre-btn"
                :class="{ 'genre-btn--active': form.subGenre === sub.value }"
                @click="form.subGenre = sub.value"
              >
                {{ sub.label }}
              </button>
            </div>
          </div>

          <!-- 题材标签 -->
          <div v-if="form.subGenre" class="tags-section">
            <h4 class="subsection-title">题材标签（可多选）</h4>
            <div class="tags-grid">
              <button
                v-for="tag in themeTags"
                :key="tag"
                type="button"
                class="m-chip"
                :class="{ on: form.tags.includes(tag) }"
                :aria-pressed="form.tags.includes(tag)"
                @click="toggleTag(tag)"
              >{{ tag }}</button>
            </div>
          </div>
        </section>

        <!-- 目标字数 -->
        <section class="form-section paper-panel">
          <h3 class="section-title">目标字数（万字）</h3>
          <p class="section-hint">可以不填，之后在作品契约里再定。</p>
          <div class="word-count-row">
            <V3Number
              :value="form.targetWordCountMin || null"
              :min="1"
              :max="form.targetWordCountMax || 999"
              clearable
              placeholder="最少"
              aria-label="最少字数（万字）"
              @update:value="form.targetWordCountMin = $event ?? 0"
              class="word-input"
            />
            <span class="word-sep">~</span>
            <V3Number
              :value="form.targetWordCountMax || null"
              :min="form.targetWordCountMin || 1"
              :max="999"
              clearable
              placeholder="最多"
              aria-label="最多字数（万字）"
              @update:value="form.targetWordCountMax = $event ?? 0"
              class="word-input"
            />
            <span class="word-unit">万字</span>
          </div>
        </section>

        <!-- 写作风格 -->
        <section class="form-section paper-panel">
          <h3 class="section-title">写作风格</h3>
          <p class="section-hint">可以不选，之后在作品契约里再定。再点一次取消选择。</p>
          <div class="style-dimensions">
            <div
              v-for="dim in styleDimensions"
              :key="dim.key"
              class="style-dimension"
            >
              <label class="dim-label">{{ dim.label }}</label>
              <div class="dim-options">
                <button
                  v-for="opt in dim.options"
                  :key="opt.value"
                  class="dim-btn"
                  :class="{ 'dim-btn--active': (form.writingStyle as any)[dim.key] === opt.value }"
                  :aria-pressed="(form.writingStyle as any)[dim.key] === opt.value"
                  @click="(form.writingStyle as any)[dim.key] = (form.writingStyle as any)[dim.key] === opt.value ? '' : opt.value"
                >
                  {{ opt.label }}
                </button>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>

    <!-- 第二页：核心设定 + 知识库 -->
    <div v-if="currentStep === 1" class="wizard-page" id="wizard-page-2">
      <div class="form-sections">
        <!-- 主角设定 -->
        <section class="form-section paper-panel">
          <h3 class="section-title">主角设定</h3>
          <p class="section-hint">所有项均为可选，填写越详细 AI 生成质量越高</p>
          <div class="m-form-grid">
            <V3Field label="姓名">
              <V3Input v-model:value="form.settings.protagonist.name" placeholder="主角姓名" />
            </V3Field>
            <V3Field label="性别">
              <V3Select
                v-model:value="form.settings.protagonist.gender"
                :options="[
                  { label: '男', value: '男' },
                  { label: '女', value: '女' },
                  { label: '其他', value: '其他' },
                ]"
                placeholder="选择性别"
              />
            </V3Field>
            <V3Field label="年龄">
              <V3Input v-model:value="form.settings.protagonist.age" placeholder="如 16 岁" />
            </V3Field>
            <V3Field label="身份背景" span>
              <V3Input
                v-model:value="form.settings.protagonist.background"
                type="textarea"
                placeholder="出身、身世、初始处境等"
                :rows="2"
              />
            </V3Field>
            <div class="m-field span-2" role="group" aria-label="性格特点">
              <span class="m-field-l">性格特点</span>
              <div class="tags-grid compact">
                <button
                  v-for="tag in personalityTags"
                  :key="tag"
                  type="button"
                  class="m-chip"
                  :class="{ on: form.settings.protagonist.personality.includes(tag) }"
                  :aria-pressed="form.settings.protagonist.personality.includes(tag)"
                  @click="togglePersonality(tag)"
                >{{ tag }}</button>
              </div>
            </div>
            <V3Field label="金手指 / 外挂" span>
              <V3Input
                v-model:value="form.settings.protagonist.cheatDescription"
                type="textarea"
                placeholder="系统、传承、血脉等特殊能力"
                :rows="2"
              />
            </V3Field>
          </div>
        </section>

        <!-- 世界观设定 -->
        <section class="form-section paper-panel">
          <h3 class="section-title">世界观设定</h3>
          <div class="m-form-grid">
            <V3Field label="世界类型">
              <V3Select
                v-model:value="form.settings.worldBuilding.worldType"
                :options="[
                  { label: '古代', value: '古代' },
                  { label: '现代', value: '现代' },
                  { label: '末世', value: '末世' },
                  { label: '星际', value: '星际' },
                  { label: '异世', value: '异世' },
                  { label: '混合', value: '混合' },
                ]"
                placeholder="选择世界类型"
              />
            </V3Field>
            <V3Field label="世界规模">
              <V3Select
                v-model:value="form.settings.worldBuilding.worldScale"
                :options="[
                  { label: '单大陆', value: '单大陆' },
                  { label: '多大陆', value: '多大陆' },
                  { label: '多星球', value: '多星球' },
                  { label: '多维度', value: '多维度' },
                ]"
                placeholder="选择世界规模"
              />
            </V3Field>
            <V3Field label="社会结构">
              <V3Input v-model:value="form.settings.worldBuilding.socialStructure" placeholder="宗门/王朝/帝国/家族/联邦" />
            </V3Field>
            <V3Field label="特殊规则" span>
              <V3Input
                v-model:value="form.settings.worldBuilding.specialRules"
                type="textarea"
                placeholder="这个世界有什么特别的规则？"
                :rows="2"
              />
            </V3Field>
          </div>
        </section>

        <!-- 力量体系 -->
        <section class="form-section paper-panel">
          <h3 class="section-title">力量体系</h3>
          <div class="m-form-grid">
            <V3Field label="体系名称">
              <V3Input v-model:value="form.settings.powerSystem.systemName" placeholder="修仙/斗气/超能力/魔法…" />
            </V3Field>
            <V3Field label="等级划分" span>
              <V3Input
                v-model:value="form.settings.powerSystem.levelHierarchy"
                type="textarea"
                placeholder="如：练气→筑基→金丹→元婴→化神→合体→大乘→渡劫"
                :rows="2"
              />
            </V3Field>
          </div>
        </section>

      </div>
    </div>
    <div v-if="currentStep === 2" class="wizard-page" id="wizard-page-3"><div class="form-sections">
        <!-- 核心冲突 -->
        <section class="form-section paper-panel">
          <h3 class="section-title">核心冲突</h3>
          <div class="m-form-grid">
            <V3Field label="主线矛盾">
              <V3Input v-model:value="form.settings.coreConflict.mainConflict" placeholder="复仇/崛起/拯救/探索…" />
            </V3Field>
            <V3Field label="主要反派">
              <V3Input v-model:value="form.settings.coreConflict.mainVillain" placeholder="反派设定描述" />
            </V3Field>
            <V3Field label="核心悬念" span>
              <V3Input
                v-model:value="form.settings.coreConflict.coreSuspense"
                type="textarea"
                placeholder="贯穿全书的核心悬念是什么？"
                :rows="2"
              />
            </V3Field>
          </div>
        </section>

        <!-- 感情线 -->
        <section class="form-section paper-panel">
          <h3 class="section-title">感情线</h3>
          <div class="m-form-grid">
            <V3Field label="感情类型">
              <V3Select
                v-model:value="form.settings.romance.romanceType"
                :options="[
                  { label: '无感情线', value: '无感情线' },
                  { label: '单女主', value: '单女主' },
                  { label: '多女主', value: '多女主' },
                  { label: '后宫', value: '后宫' },
                ]"
                placeholder="选择感情类型"
              />
            </V3Field>
            <V3Field label="发展节奏">
              <V3Select
                v-model:value="form.settings.romance.developmentPace"
                :options="[
                  { label: '早期展开', value: '早期展开' },
                  { label: '中期发展', value: '中期发展' },
                  { label: '后期爆发', value: '后期爆发' },
                ]"
                placeholder="选择节奏"
              />
            </V3Field>
            <V3Field label="感情基调变化" span>
              <V3Input
                v-model:value="form.settings.romance.toneChanges"
                placeholder="如：前期热烈→中期回避→后期释然"
              />
            </V3Field>
          </div>
        </section>

        <!-- 爽点设计 -->
        <section class="form-section paper-panel">
          <h3 class="section-title">爽点设计</h3>
          <div class="m-form-grid">
            <V3Field label="打脸频率">
              <V3Select
                v-model:value="form.settings.payoff.faceSlapFrequency"
                :options="[
                  { label: '高频（几乎每章）', value: '高' },
                  { label: '中频', value: '中' },
                  { label: '低频（关键节点）', value: '低' },
                ]"
                placeholder="选择频率"
              />
            </V3Field>
            <V3Field label="升级节奏">
              <V3Select
                v-model:value="form.settings.payoff.levelUpPace"
                :options="[
                  { label: '快速升级', value: '快' },
                  { label: '适中', value: '中' },
                  { label: '慢热积累', value: '慢' },
                ]"
                placeholder="选择节奏"
              />
            </V3Field>
            <div class="m-field span-2" role="group" aria-label="爽点模式（可多选）">
              <span class="m-field-l">爽点模式（可多选）</span>
              <div class="tags-grid compact">
                <button
                  v-for="pattern in payoffPatterns"
                  :key="pattern"
                  type="button"
                  class="m-chip"
                  :class="{ on: form.settings.payoff.patterns.includes(pattern) }"
                  :aria-pressed="form.settings.payoff.patterns.includes(pattern)"
                  @click="togglePayoffPattern(pattern)"
                >{{ pattern }}</button>
              </div>
            </div>
          </div>
        </section>

        <!-- 结构设计 -->
        <section class="form-section paper-panel">
          <h3 class="section-title">结构设计</h3>
          <div class="m-form-grid">
            <V3Field label="伏笔密度">
              <V3Select
                v-model:value="form.settings.structure.foreshadowingDensity"
                :options="[
                  { label: '低（直白爽文，一两处提示即可）', value: '低' },
                  { label: '中等（常规网文，自然过渡）', value: '中等' },
                  { label: '高（偏悬疑色彩，伏笔较多）', value: '高' },
                  { label: '烧脑（草蛇灰线，线索极其隐蔽）', value: '烧脑' }
                ]"
                placeholder="选择伏笔密度"
              />
            </V3Field>
          </div>
        </section>

        <!-- 其他设定 -->
        <section class="form-section paper-panel">
          <h3 class="section-title">其他设定</h3>
          <V3Input
            v-model:value="form.settings.otherSettings"
            type="textarea"
            placeholder="任何额外的创意补充、特殊要求、参考作品等"
            :rows="4"
          />
        </section>

      </div>
    </div>



<aside class="wizard-overview"><section class="wizard-current-settings paper-panel"><h2>本书设定</h2><p>根据当前选择整理，随填写即时更新。</p><dl><div><dt>小说类型</dt><dd>{{ selectedGenre?.label || '尚未选择' }}<small>{{ selectedGenre?.children.find(sub => sub.value === form.subGenre)?.label }}</small></dd></div><div><dt>目标字数</dt><dd>{{ wordTargetText(form.targetWordCountMin, form.targetWordCountMax, '万字') || '尚未填写' }}</dd></div><div><dt>写作风格</dt><dd>{{ currentStyleSummary || '尚未选择' }}</dd></div><div v-if="form.settings.protagonist.name"><dt>主角</dt><dd>{{ form.settings.protagonist.name }}</dd></div><div v-if="form.settings.coreConflict.coreSuspense"><dt>核心悬念</dt><dd>{{ form.settings.coreConflict.coreSuspense }}</dd></div></dl></section>      <section class="reference-import-panel paper-panel">
        <div class="reference-import-header">
          <div>
            <h3 class="section-title">参考小说设定</h3>
            <p class="import-hint">复制提示词给其他 AI 分析参考小说，再把返回的 JSON 粘贴回来一键填充设定。</p>
          </div>
          <div class="reference-import-actions">
            <button type="button" class="m-btn sm" @click="copyReferencePrompt">复制分析提示词</button>
            <button type="button" class="m-btn sm pri" @click="showImportModal = true">粘贴 / 导入设定</button>
          </div>
        </div>
      </section>        <section class="form-section paper-panel knowledge-mount-section">
          <div class="knowledge-mount-header">
            <div>
              <h3 class="section-title">挂载知识库</h3>
              <p class="section-hint">只读取本书勾选的资料，AI 自动写作和辅助写作都可以使用。每本小说的挂载关系独立保存。</p>
            </div>
            <V3Switch v-model:value="form.knowledgeEnabled" aria-label="为本书挂载知识库" />
          </div>
          <div v-if="form.knowledgeEnabled">
            <div v-if="availableKnowledgeBases.length" class="knowledge-mount-list" role="group" aria-label="要挂载的知识库">
              <label v-for="kb in availableKnowledgeBases" :key="kb.id" class="m-check knowledge-mount-check">
                <input v-model="selectedKnowledgeBaseIds" type="checkbox" :value="kb.id">
                <span class="knowledge-mount-item">
                  <strong>{{ kb.name }}</strong>
                  <small>{{ kb.entries.length }} 条资料{{ kb.description ? ` · ${kb.description}` : '' }}</small>
                </span>
              </label>
            </div>
            <p v-else class="section-hint">书架还没有知识库，请先返回书架创建。</p>
          </div>
        </section>
        <section class="form-section paper-panel">
          <h3 class="section-title">故事时间起点</h3>
          <p class="section-hint">故事日是本书的时间坐标。不确定可以先留空，之后在数据面板修改。</p>
          <V3Field label="起始故事日">
            <V3Number v-model:value="storyOriginDay" :min="0" :max="100000000" :step="0.01" clearable
              :disabled="creating || !!createdNovelId" aria-label="起始故事日" placeholder="明确填写，包括 0" />
          </V3Field>
          <V3Field label="起点名称（可选）">
            <V3Input v-model:value="storyOriginLabel" :disabled="creating || !!createdNovelId" placeholder="例如：玄历三年春，抵达当天" />
          </V3Field>
          <p role="status">{{ storyOriginDay === null ? '故事日待确认，可单独保存起点名称。' : `创建时将确认：故事日 ${storyOriginDay}${storyOriginLabel.trim() ? ` · ${storyOriginLabel.trim()}` : ''}` }}</p>
        </section>
      </aside>
    <!-- 底部操作栏 -->
    <div class="wizard-footer" id="wizard-footer">
      <button v-if="currentStep > 0" type="button" class="m-btn lg" @click="currentStep--">上一步</button>
      <div class="footer-spacer"></div>
      <p v-if="proceedIssue" class="footer-issue" role="status">{{ proceedIssue }}<button v-if="currentStep > 0 && proceedIssue.includes('第一步')" type="button" class="m-btn sm ghost" @click="currentStep = 0">回到第一步</button></p>
      <button
        v-if="currentStep < steps.length - 1"
        id="wizard-next-btn"
        type="button"
        class="m-btn pri lg"
        :disabled="!canProceed"
        @click="currentStep++"
      >下一步<V3Icon name="chevR" size="s" /></button>
      <button
        v-else
        id="wizard-create-btn"
        data-guide="create.save"
        type="button"
        class="m-btn pri lg"
        :aria-busy="creating"
        :disabled="(!createdNovelId && !canProceed) || creating"
        @click="handleCreate()"
      >{{ createdNovelId ? '打开已创建的作品' : '保存输入并创建，进入作品契约' }}</button>
      </div><!-- /wizard-footer -->
    </div><!-- /wizard-body -->
  </div>
</template>

<script setup lang="ts">
import { errorText } from '@/services/userFacingError'
import { ref, reactive, computed, onMounted, onBeforeUnmount, watch } from 'vue'
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'
import { useDialog, useMessage } from '@/v3/feedback'
import { registerWindowCloseGuard } from '@/services/windowClose'
import V3Icon from '@/v3/components/V3Icon.vue'
import V3Modal from '@/v3/components/V3Modal.vue'
import V3Field from '@/v3/components/form/V3Field.vue'
import V3Input from '@/v3/components/form/V3Input.vue'
import V3Number from '@/v3/components/form/V3Number.vue'
import V3Select from '@/v3/components/form/V3Select.vue'
import V3Switch from '@/v3/components/form/V3Switch.vue'
import { genres, themeTags } from '@/data/genres'
import { styleDimensions, personalityTags, payoffPatterns } from '@/data/styles'
import { useNovelStore } from '@/stores/novel'
import { useConfigStore } from '@/stores/config'
import { useKnowledgeStore } from '@/stores/knowledge'
import { useOnboardingStore } from '@/stores/onboarding'
import { useReconstructionWorkspaceStore } from '@/stores/reconstructionWorkspace'
import { prepareStoryCreation, suggestStoryCreationTitles } from '@/services/storyCreation'
import type { CreateWizardForm } from '@/types/novel'
import InspirationChat from '@/components/InspirationChat.vue'
import { findQuickNote } from '@/services/quickNotes'
import { followRhythm } from '@/v3/breakdown/structureHandoff'
import CreationModePicker from '@/v3/create/CreationModePicker.vue'
import QuickOutlinePreview from './QuickOutlinePreview.vue'
import { previewQuickOutline, type QuickOutline } from '@/services/quickOutline'
import { prepareQuickStory } from '@/services/quickStoryCreation'
import CreationOutlineInput from '@/components/CreationOutlineInput.vue'
import { creationSetupLabels, type CreationSetupMethod, type CreationOutlineInput as OutlineInput, type CreationEntryInput } from '@/types/creationEntry'
import { assertCreationEntryInput, creationOutlineInputSignature } from '@/services/creationEntryInput'
import { wordTargetText } from '@/utils/format'
import type { InspirationMessage, InspirationSettingsDraft } from '@/services/inspiration'
import type { TitleSuggestion } from '@/services/titleSuggestions'


defineProps<{ shellHeader?: boolean }>()
const router = useRouter()
const novelStore = useNovelStore()
const configStore = useConfigStore()
const knowledgeStore = useKnowledgeStore()
const reconstructionWorkspaceStore = useReconstructionWorkspaceStore()
const message = useMessage()
const dialog = useDialog()

const steps = ['类型与风格', '主角与世界', '冲突与确认']
const currentStep = ref(0)
const showImportModal = ref(false)
const importJsonText = ref('')
const previewData = ref<Record<string, any> | null>(null)
const choosingCreationOptions = ref(true)
const setupMethod = ref<CreationSetupMethod | null>(null)
// 从灵感速记进来：预选灵感对话，新开一个会话并把速记内容带进输入框。
const { quickNote, rhythm } = useRoute().query
const quickNoteIdea = findQuickNote(knowledgeStore.knowledgeBases, String(quickNote || ''))?.content || ''
if (quickNoteIdea) setupMethod.value = 'inspiration'
const outlineInput = ref<OutlineInput>(), savedOutlineInput = ref<OutlineInput>(), outlineReading = ref(false)
const outlineSaved = computed(() => !!savedOutlineInput.value && creationOutlineInputSignature(outlineInput.value) === creationOutlineInputSignature(savedOutlineInput.value))
const creationId = crypto.randomUUID()
let committedCreation: ReturnType<typeof prepareStoryCreation> | undefined
const creating = ref(false)
const createdNovelId = ref('')
const inspirationHistory = ref<InspirationMessage[]>([])
const activeInspirationSessionId = ref<string | null>(null)
const LAST_CREATED_INSPIRATION_SESSION_KEY = 'mojian-last-created-inspiration-session-id'
const titleOptions = ref<TitleSuggestion[]>([])
const titleBusy = ref(false)
const titleError = ref('')
let titleRequest: AbortController | undefined
const previousCreationState = ref<{
  setupMethod: CreationSetupMethod | null
  writingMode: CreateWizardForm['writingMode']
  currentStep: number
} | null>(null)
const showInspiration = computed(() => !choosingCreationOptions.value && setupMethod.value === 'inspiration')
const showEntry = computed(() => !choosingCreationOptions.value && !!setupMethod.value && setupMethod.value !== 'custom' && !showInspiration.value)
const showSettings = computed(() => !choosingCreationOptions.value && setupMethod.value === 'custom')
const availableKnowledgeBases = computed(() => knowledgeStore.knowledgeBases)
const entryKnowledgeOptions = computed(() => availableKnowledgeBases.value.map(base => ({ label: `${base.name}（${base.entries.length} 条）`, value: base.id })))
// 创建入口选的知识库：灵感对话和作品挂载共用
const entryKnowledgeIds = computed<string[]>({
  get: () => form.knowledgeEnabled ? (form.knowledgeBaseIds || []).filter(id => knowledgeStore.getKB(id)) : [],
  set: ids => { form.knowledgeBaseIds = [...ids]; form.knowledgeEnabled = ids.length > 0 },
})

function openCreationOptions() {
  if (choosingCreationOptions.value || creating.value) return
  previousCreationState.value = {
    setupMethod: setupMethod.value,
    writingMode: form.writingMode,
    currentStep: currentStep.value,
  }
  choosingCreationOptions.value = true
}

function startCreation() {
  if (!setupMethod.value || !form.writingMode || creating.value) return
  const previous = previousCreationState.value
  choosingCreationOptions.value = false
  if (previous?.setupMethod === setupMethod.value) {
    currentStep.value = previous.currentStep
  } else {
    currentStep.value = 0
    if (previous?.setupMethod !== setupMethod.value) resetTitleOptions()
  }
  previousCreationState.value = null
}
const quickOpen = ref(false), quickPreview = ref<QuickOutline>()
function saveOutlineInput(value: OutlineInput, quick = false) {
  const changed = creationOutlineInputSignature(savedOutlineInput.value) !== creationOutlineInputSignature(value)
  savedOutlineInput.value = JSON.parse(JSON.stringify(value))
  if (changed) {
    resetTitleOptions()
    quickPreview.value = undefined
  }
  if (quick) {
    try {
      quickPreview.value ||= previewQuickOutline(value.text, form.workingTitle)
      quickOpen.value = true
    } catch (cause) {
      message.error(errorText(cause, '大纲预览失败'))
    }
  }
}

function resetInspirationMeta() {
  titleEdited.value = false
  originEdited.value = false
  form.workingTitle = ''
  storyOriginDay.value = null
  storyOriginLabel.value = ''
  resetTitleOptions()
}

function updateInspirationDraft(settings: InspirationSettingsDraft) {
  if (!showInspiration.value || creating.value) return
  const { workingTitle, storyTimeOrigin, openingTimeSuggestion, titleSuggestions: _titleSuggestions, ...draft } = settings
  Object.assign(form, draft, { format: draft.format, workingTitle: titleEdited.value ? form.workingTitle : workingTitle || '', writingMode: form.writingMode,
    knowledgeEnabled: form.knowledgeEnabled, knowledgeBaseIds: form.knowledgeBaseIds })
  if (!originEdited.value) {
    storyOriginDay.value = storyTimeOrigin?.day ?? null
    storyOriginLabel.value = storyTimeOrigin?.label || openingTimeSuggestion || ''
  }
}

function applyInspiration(settings: InspirationSettingsDraft, history: InspirationMessage[]) {
  if (!showInspiration.value || creating.value) return
  if (createdNovelId.value) return handleCreate()
  updateInspirationDraft(settings)
  inspirationHistory.value = history
  return handleCreate(settings.titleSuggestions)
}

function resetTitleOptions() {
  titleRequest?.abort()
  titleOptions.value = []
  titleError.value = ''
  titleBusy.value = false
}

async function loadTitleOptions() {
  if (titleBusy.value) return
  const model = configStore.getModelForTask('chat') || configStore.getModelForTask('outline')
  if (!model?.apiKey.trim()) {
    titleError.value = '请先在设置中配置对话或大纲模型。'
    return
  }
  const request = new AbortController()
  titleRequest = request
  titleBusy.value = true
  titleError.value = ''
  try {
    const source = savedOutlineInput.value?.text
    const avoid = [...titleOptions.value.map(item => item.title), form.workingTitle || ''].filter(Boolean)
    const options = await suggestStoryCreationTitles(model, form, source, avoid, request.signal)
    if (!request.signal.aborted) titleOptions.value = options
  } catch (error) {
    if (!request.signal.aborted) titleError.value = errorText(error, '推荐书名失败')
  } finally {
    if (titleRequest === request) {
      titleRequest = undefined
      titleBusy.value = false
    }
  }
}
watch(outlineSaved, saved => {
  if (!saved && setupMethod.value === 'outline') resetTitleOptions()
})
onBeforeUnmount(() => titleRequest?.abort())

function handleInspirationHistoryChange(history: InspirationMessage[]) {
  inspirationHistory.value = history
}

const hasCreationInput = computed(() => !createdNovelId.value && (
  JSON.stringify({ ...form, writingMode: 'manual' }) !== initialFormSnapshot
  || storyOriginDay.value !== null || !!storyOriginLabel.value.trim()
  || !!outlineInput.value?.text.trim() || !!importJsonText.value.trim()
  || setupMethod.value === 'inspiration' && inspirationHistory.value.some(item => item.role === 'user')
))

function confirmLeave(): Promise<boolean> {
  return new Promise(resolve => {
    let settled = false
    const finish = (result: boolean) => {
      if (settled) return
      settled = true
      resolve(result)
    }
    dialog.warning({
      title: '退出创建？',
      content: '退出将丢弃本页尚未创建的作品名称、设定和大纲等输入。灵感对话可在历史会话中继续。确定退出吗？',
      positiveText: '退出创建',
      negativeText: '继续编辑',
      onPositiveClick: () => finish(true),
      onNegativeClick: () => finish(false),
      onClose: () => finish(false),
      onMaskClick: () => finish(false),
    })
  })
}

onBeforeRouteLeave(async () => {
  if (creating.value || !hasCreationInput.value) return true
  return confirmLeave()
})

function protectCreationInput(event: BeforeUnloadEvent) {
  if (!hasCreationInput.value) return
  event.preventDefault()
  event.returnValue = ''
}
let unregisterWindowClose: (() => void) | undefined
onMounted(() => {
  window.addEventListener('beforeunload', protectCreationInput)
  unregisterWindowClose = registerWindowCloseGuard(() => ({ dirty: hasCreationInput.value, inspiration: showInspiration.value }))
})
onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', protectCreationInput)
  unregisterWindowClose?.()
})

const referenceAnalysisPrompt = `你是一名资深网文策划编辑。请根据我提供的参考小说资料，自动识别这本小说的类型、世界观、主角设定、力量体系、核心冲突、爽点结构和写作风格，并整理成适合导入“AI 小说写作软件”的新书创建配置。
重要：不要联网搜索，不要调用 web_search、browser、插件、函数或任何外部工具；只能基于我粘贴的资料和你的类型经验进行推断，并以普通文本返回一个完整 JSON 对象。

我可能只会提供以下任意一种资料：
- 书名
- 小说简介
- 目录
- 前几章正文
- TXT 文件内容
- 片段摘录

即使资料不完整，也请你根据网文类型规律合理推断。不要要求我补充大量资料。

分类可选范围：
- 玄幻：东方玄幻、异世大陆、异术超能、远古神话、转世重生、西方奇幻、王朝争霸、高武世界
- 仙侠：幻想修仙、修真文明、古典仙侠、现代修仙
- 武侠：传统武侠、武侠幻想、国术无双
- 都市：都市生活、都市异能、商战职场、娱乐明星、神医、鉴宝、都市修真、神豪
- 现实：时代叙事、家庭伦理、社会乡土
- 历史：架空历史、秦汉三国、两晋隋唐、两宋元明、清史民国、上古先秦、外国历史
- 军事：军旅生涯、军事战争、战争幻想、抗战烽火、特种兵、谍战风云
- 游戏：电子竞技、虚拟网游、游戏异界、游戏生涯
- 科幻：星际文明、末世危机、超级科技、时空穿梭、进化变异、古武机甲、未来世界
- 悬疑：侦探推理、诡秘悬疑、探险异闻、恐怖惊悚
- 体育：篮球运动、足球运动、其他运动、体育赛事
- 轻小说：原生幻想、二次元、衍生同人、校园日常
- 诸天：诸天无限、综漫、影视同人
- 其他：种田经营、灵气复苏、系统流、重生、穿越

目标字数要求：
- targetWordCountMin 和 targetWordCountMax 单位是“万字”。
- 请根据题材常见篇幅给出合理范围，不要因为参考作品已写很多字就照抄超长篇幅。
- 普通新书建议 80~150 万字；长篇升级流建议 150~250 万字；只有明确需要超长连载时才写 300 万字以上。
- 最大值和最小值的差距必须控制在 20 万字以内。

重要要求：
1. 你不是复刻原作，而是提炼“类型结构”和“创作模式”。
2. 不要照搬原作的人物名、地名、势力名、道具名、特殊能力名、剧情桥段。
3. 所有专有名词都要改写成通用、原创的新设定。
4. 保留可以借鉴的：题材类型、节奏结构、爽点模式、冲突类型、成长路径、世界观逻辑。
5. 如果提供了小说平台，平台只用于辅助判断类型风格、读者偏好、节奏和文风，不要照搬该平台爆款套路，也不要把分析结果写成模板化设定。
6. 不要把“神秘老者/隐藏高人/隐藏身份/幕后大能/古修遗物/残魂传承”当作默认替代设定；只有参考资料明确以这类结构为核心，且用户希望保留该结构时，才可抽象改写。
7. 输出结果必须适合创作一本文风/类型相似但不侵权的新书。
8. 最终严格只输出 JSON，不要 Markdown 代码块，不要解释文字。
9. writingStyle 必须从以下 value 中选择，不要自造英文枚举：
- narrativePov: first-person / third-limited / third-omniscient / multi-pov
- toneStyle: hot-blooded / humorous / dark / classical / modern / healing / epic / calm-calculated
- descriptionDensity: detailed / balanced / concise
- dialogueStyle: crisp / colloquial / classical-chinese / humorous-retort / formal / restrained
- combatStyle: explosive / strategic / realistic / elegant / tactical
- pacingControl: fast / normal / slow / slow-burn
- emotionExpression: restrained / intense / nuanced

请输出以下 JSON 结构：
{
  "genreLabel": "必须从以下大类中选择一个：玄幻、仙侠、武侠、都市、现实、历史、军事、游戏、科幻、悬疑、体育、轻小说、诸天、其他",
  "subGenreLabel": "必须从所选大类的子类中选择一个，仙侠只能选：幻想修仙、修真文明、古典仙侠、现代修仙",
  "tags": ["题材标签，必须尽量从以下可选项中选择：长生、种田、系统、重生、穿越、无敌、打脸、扮猪吃老虎、后宫、单女主、无女主、群像、日常、轻松、暗黑、争霸、宗门、家族、学院、副本、诸天流、救赎、复仇、经商、基建、慢热、爽文"],
  "targetWordCountMin": 100,
  "targetWordCountMax": 120,
  "writingStyle": {
    "narrativePov": "third-limited",
    "toneStyle": "hot-blooded",
    "descriptionDensity": "balanced",
    "dialogueStyle": "colloquial",
    "combatStyle": "explosive",
    "pacingControl": "normal",
    "emotionExpression": "nuanced"
  },
  "settings": {
    "protagonist": {
      "name": "",
      "gender": "",
      "age": "",
      "background": "",
      "personality": [],
      "initialPower": "",
      "cheatDescription": "",
      "romanceTendency": ""
    },
    "supportingCharacters": [],
    "worldBuilding": {
      "worldType": "",
      "worldScale": "",
      "socialStructure": "",
      "techLevel": "",
      "specialRules": ""
    },
    "powerSystem": {
      "systemName": "",
      "levelHierarchy": "",
      "combatStyleDesc": "",
      "auxiliarySystems": ""
    },
    "coreConflict": {
      "mainConflict": "",
      "mainVillain": "",
      "factionConflicts": "",
      "coreSuspense": ""
    },
    "romance": {
      "romanceType": "",
      "developmentPace": "",
      "toneChanges": "",
      "emotionalConflict": ""
    },
    "payoff": {
      "faceSlapFrequency": "",
      "levelUpPace": "",
      "patterns": []
    },
    "structure": {
      "foreshadowingDensity": "中等"
    },
    "otherSettings": ""
  }
}

【参考小说资料】
请在这里粘贴
书名：
小说平台：
小说简介：
目录：
前几章正文：
TXT 内容或任意片段摘录：
资料可以不完整，请自动分析和推断。`

// 表单数据
// Author-owned inputs stay separate from AI/imported settings. They enter the
// creation aggregate only when the author clicks the final create action.
const storyOriginDay = ref<number | null>(null)
const storyOriginLabel = ref('')
const originEdited = ref(false)
const titleEdited = ref(false)
function setWorkingTitle(value: string) {
  form.workingTitle = value
  if (quickPreview.value) quickPreview.value.fields.title = value
  titleEdited.value = true
}
const form = reactive<CreateWizardForm>({
  workingTitle: '',
  writingMode: 'manual',
  knowledgeEnabled: false,
  knowledgeBaseIds: [],
  genre: '',
  subGenre: '',
  tags: [],
  targetWordCountMin: 0,
  targetWordCountMax: 0,
  writingStyle: novelStore.defaultWritingStyle(),
  settings: novelStore.defaultSettings(),
})
const initialFormSnapshot = JSON.stringify(form)

const selectedKnowledgeBaseIds = computed<string[]>({
  get: () => form.knowledgeBaseIds || [],
  set: value => { form.knowledgeBaseIds = value },
})

// 当前选中的大类
const selectedGenre = computed(() =>
  genres.find(g => g.value === form.genre) || null
)
const currentStyleSummary = computed(() => styleDimensions.map(dimension => dimension.options.find(option => option.value === (form.writingStyle as unknown as Record<string, string>)[dimension.key])?.label).filter(Boolean).slice(0, 4).join('、'))

// 字数可以都不填；输入框会把范围收在 1–999，只剩「填了最小值、没填最大值」要提醒。
const wordTargetValid = computed(() => form.targetWordCountMin <= form.targetWordCountMax)

/** 「下一步」不可用的原因（自选设定）；能继续时为空。 */
const proceedIssue = computed(() => {
  if (setupMethod.value !== 'custom' || canProceed.value) return ''
  const genre = genres.find(item => item.value === form.genre)
  const ask = currentStep.value > 0 ? '请在第一步' : '请'
  if (!genre) return ask + '选择小说大类'
  if (!genre.children.some(item => item.value === form.subGenre)) return `${ask}选择「${genre.label}」的子类`
  if (!wordTargetValid.value) return ask + '补上目标字数的最大值，或者两项都清空'
  return '起始故事日需在 0 到 1 亿之间，不确定可以清空'
})

// 是否可以进入下一步
const canProceed = computed(() => {
  const genre = genres.find(item => item.value === form.genre)
  const timeValid = storyOriginDay.value === null
    || (Number.isFinite(storyOriginDay.value) && storyOriginDay.value >= 0 && storyOriginDay.value <= 100000000)
  if (!timeValid) return false
  if (setupMethod.value === 'blank') return true
  if (setupMethod.value === 'outline') return outlineSaved.value && !outlineReading.value
  if (setupMethod.value === 'inspiration') return inspirationHistory.value.some(item => item.role === 'user' && item.content.trim())
  return Boolean(genre?.children.some(item => item.value === form.subGenre))
    && wordTargetValid.value
})

// 选择大类
function selectGenre(value: string) {
  form.genre = value
  form.subGenre = '' // 重置子类
}

// 切换题材标签
function toggleTag(tag: string) {
  const index = form.tags.indexOf(tag)
  if (index === -1) {
    form.tags.push(tag)
  } else {
    form.tags.splice(index, 1)
  }
}

// 切换性格标签
function togglePersonality(tag: string) {
  const arr = form.settings.protagonist.personality
  const index = arr.indexOf(tag)
  if (index === -1) {
    arr.push(tag)
  } else {
    arr.splice(index, 1)
  }
}

// 切换爽点模式
function togglePayoffPattern(pattern: string) {
  const arr = form.settings.payoff.patterns
  const index = arr.indexOf(pattern)
  if (index === -1) {
    arr.push(pattern)
  } else {
    arr.splice(index, 1)
  }
}

async function copyReferencePrompt() {
  try {
    await navigator.clipboard.writeText(referenceAnalysisPrompt)
    message.success('分析提示词已复制')
  } catch {
    message.error('复制失败，请手动复制')
  }
}

function extractJson(text: string): string {
  const codeBlock = text.match(/```(?:json)?\s*([\s\S]+?)```/i)
  if (codeBlock) return codeBlock[1].trim()
  const objectMatch = text.match(/\{[\s\S]*\}/)
  return objectMatch ? objectMatch[0] : text.trim()
}

function findGenreByLabel(label: string) {
  return genres.find(g => g.label === label || g.value === label)
}

function findSubGenreByLabel(genreValue: string, label: string) {
  const genre = genres.find(g => g.value === genreValue)
  if (!genre) return undefined
  const normalizedLabel = label.replace(/小说|类|文/g, '').trim()
  return genre.children.find(s => {
    const normalizedSubLabel = s.label.replace(/小说|类|文/g, '').trim()
    return s.label === label || s.value === label || normalizedSubLabel === normalizedLabel || s.label.includes(normalizedLabel) || normalizedLabel.includes(s.label)
  })
}

function normalizeTagText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[《》「」『』“”"'、，,。；;：:\s]/g, '')
    .replace(/小说|题材|类型|标签|流|文/g, '')
    .trim()
}

function findThemeTagByText(value: string): string | undefined {
  const normalized = normalizeTagText(value)
  if (!normalized) return undefined
  const exact = themeTags.find(tag => tag === value || normalizeTagText(tag) === normalized)
  if (exact) return exact

  const aliasMap: Record<string, string[]> = {
    长生: ['长生', '永生', '寿命', '不老', '长寿'],
    种田: ['种田', '经营', '农场', '灵田', '资源经营'],
    系统: ['系统', '面板', '金手指', '外挂'],
    重生: ['重生', '回到过去', '再来一次'],
    穿越: ['穿越', '异世', '魂穿', '身穿'],
    无敌: ['无敌', '碾压', '开局无敌'],
    打脸: ['打脸', '反转', '装逼'],
    扮猪吃老虎: ['扮猪吃虎', '藏拙', '低调', '伪装弱小'],
    后宫: ['后宫', '多女主'],
    单女主: ['单女主', '一女主', '唯一女主'],
    无女主: ['无女主', '无cp', '无感情线'],
    群像: ['群像', '多主角', '众生相'],
    日常: ['日常', '生活流'],
    轻松: ['轻松', '轻喜剧', '诙谐'],
    暗黑: ['暗黑', '黑暗', '压抑'],
    争霸: ['争霸', '势力', '战争', '宗门战争'],
    宗门: ['宗门', '门派', '修仙门派'],
    家族: ['家族', '世家'],
    学院: ['学院', '学宫', '书院'],
    副本: ['副本', '秘境', '试炼'],
    诸天流: ['诸天', '无限', '万界'],
    救赎: ['救赎', '治愈'],
    复仇: ['复仇', '报仇'],
    经商: ['经商', '商业', '商战'],
    基建: ['基建', '建设', '发展领地'],
    慢热: ['慢热', '凡人流', '苦修', '稳健成长', '草根成长'],
    爽文: ['爽文', '爽点', '快节奏'],
  }

  for (const [tag, aliases] of Object.entries(aliasMap)) {
    if (!themeTags.includes(tag)) continue
    if (aliases.some(alias => normalized.includes(normalizeTagText(alias)) || normalizeTagText(alias).includes(normalized))) {
      return tag
    }
  }
  return undefined
}

function inferThemeTags(data: Record<string, any>): string[] {
  const imported = Array.isArray(data.tags) ? data.tags.filter((v: unknown) => typeof v === 'string') as string[] : []
  const source = [
    ...imported,
    data.genreLabel,
    data.subGenreLabel,
    data.genre,
    data.subGenre,
    data.settings?.worldBuilding?.worldType,
    data.settings?.worldBuilding?.socialStructure,
    data.settings?.worldBuilding?.specialRules,
    data.settings?.powerSystem?.systemName,
    data.settings?.powerSystem?.levelHierarchy,
    data.settings?.coreConflict?.mainConflict,
    data.settings?.coreConflict?.coreSuspense,
    data.settings?.payoff?.faceSlapFrequency,
    data.settings?.payoff?.levelUpPace,
    ...(Array.isArray(data.settings?.payoff?.patterns) ? data.settings.payoff.patterns : []),
    data.settings?.otherSettings,
  ].filter(Boolean).join(' ')

  const matched = new Set<string>()
  for (const item of imported) {
    const tag = findThemeTagByText(item)
    if (tag) matched.add(tag)
  }
  for (const tag of themeTags) {
    if (source.includes(tag)) matched.add(tag)
  }
  for (const token of source.split(/[、，,。\s/；;：:]+/).filter(Boolean)) {
    const tag = findThemeTagByText(token)
    if (tag) matched.add(tag)
  }

  if (form.genre === 'xianxia' && matched.size === 0) {
    matched.add('慢热')
    matched.add('宗门')
  }
  return Array.from(matched).slice(0, 8)
}

function getFallbackSubGenre(genreValue: string, data: Record<string, any>) {
  const genre = genres.find(g => g.value === genreValue)
  if (!genre) return undefined
  const text = [data.subGenreLabel, data.subGenre, data.genreLabel, data.genre, data.settings?.worldBuilding?.worldType, data.settings?.powerSystem?.systemName, data.settings?.otherSettings]
    .filter(Boolean)
    .join(' ')
  if (genreValue === 'xianxia') {
    if (/现代|都市/.test(text)) return genre.children.find(s => s.label === '现代修仙')
    if (/文明|宗门|修真/.test(text)) return genre.children.find(s => s.label === '修真文明')
    if (/古典|传统/.test(text)) return genre.children.find(s => s.label === '古典仙侠')
    return genre.children.find(s => s.label === '幻想修仙')
  }
  return genre.children[0]
}

function assignString(target: Record<string, any>, source: Record<string, any>, key: string) {
  if (typeof source[key] === 'string' && source[key].trim()) target[key] = source[key].trim()
}

function mergeObject(target: Record<string, any>, source: unknown) {
  if (!source || typeof source !== 'object') return
  for (const [key, value] of Object.entries(source as Record<string, any>)) {
    if (Array.isArray(value)) {
      target[key] = value.filter(v => typeof v === 'string')
    } else if (typeof value === 'string' && value.trim()) {
      target[key] = value.trim()
    }
  }
}

function formatPreviewList(value: unknown): string {
  if (Array.isArray(value)) {
    const list = value.filter(v => typeof v === 'string' && v.trim())
    return list.length ? list.join('、') : '未填写'
  }
  if (typeof value === 'string' && value.trim()) return value.trim()
  return '未填写'
}

function formatAntiPlagiarismNotes(value: unknown): string {
  if (Array.isArray(value)) return formatPreviewList(value)
  if (typeof value === 'string' && value.trim()) return value.trim()
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .map(([key, item]) => `${key}：${formatPreviewList(item)}`)
      .join('；')
  }
  return '未填写'
}

function parseImportedSettings() {
  try {
    previewData.value = JSON.parse(extractJson(importJsonText.value))
  } catch {
    message.error('JSON 解析失败，请确认复制的是完整 JSON')
  }
}

function applyImportedData(data: Record<string, any>) {
  // 其他 AI 常把中文类名直接写进 genre / subGenre（提示词要的是 genreLabel），两种写法都按名称或取值识别；
  // 认不出的大类不改表单，免得填进一个不存在的类型，让「下一步」一直不可用。
  const labels = (...values: unknown[]) => values.filter((value): value is string => typeof value === 'string' && !!value.trim())
  const genre = labels(data.genre, data.genreLabel).map(findGenreByLabel).find(Boolean)
  if (genre) {
    form.genre = genre.value
    const sub = labels(data.subGenre, data.subGenreLabel).map(label => findSubGenreByLabel(genre.value, label)).find(Boolean)
      || getFallbackSubGenre(genre.value, data)
    form.subGenre = sub?.value || ''
  }

  form.tags = inferThemeTags(data)
  // 单位是万字；超出 1–999 或最小值大于最大值时保留表单原值。
  const min = data.targetWordCountMin, max = data.targetWordCountMax
  if ([min, max].every(value => Number.isInteger(value) && value >= 1 && value <= 999) && min <= max) {
    form.targetWordCountMin = min
    form.targetWordCountMax = max
  }

  mergeObject(form.writingStyle as Record<string, any>, data.writingStyle)

  const settings = data.settings || {}
  mergeObject(form.settings.protagonist, settings.protagonist)
  mergeObject(form.settings.worldBuilding, settings.worldBuilding)
  mergeObject(form.settings.powerSystem, settings.powerSystem)
  mergeObject(form.settings.coreConflict, settings.coreConflict)
  mergeObject(form.settings.romance, settings.romance)
  mergeObject(form.settings.payoff, settings.payoff)
  mergeObject(form.settings.structure, settings.structure)
  if (Array.isArray(settings.supportingCharacters)) form.settings.supportingCharacters = settings.supportingCharacters
  assignString(form.settings, settings, 'otherSettings')
}

function confirmImportSettings() {
  if (!previewData.value) return
  applyImportedData(previewData.value)
  showImportModal.value = false
  importJsonText.value = ''
  previewData.value = null
  message.success('设定已导入，可继续微调')
}

// 返回书架
function handleBack() {
  if (choosingCreationOptions.value && previousCreationState.value) {
    const previous = previousCreationState.value
    setupMethod.value = previous.setupMethod
    form.writingMode = previous.writingMode
    currentStep.value = previous.currentStep
    choosingCreationOptions.value = false
    previousCreationState.value = null
    return
  }
  router.push('/')
}

// 创建小说
async function handleCreate(inspirationTitles?: TitleSuggestion[], quick?: QuickOutline) {
  if ((!showSettings.value && !showEntry.value && !showInspiration.value) || !setupMethod.value || (!createdNovelId.value && !canProceed.value) || creating.value) return
  creating.value = true
  try {
    if (!createdNovelId.value) {
      const now = new Date().toISOString()
      const input: CreationEntryInput = { method: setupMethod.value, savedAt: now,
        ...(setupMethod.value === 'inspiration' ? {
          idea: inspirationHistory.value.find(item => item.role === 'user')?.content.slice(0, 4000), includeDiscussion: true,
          ...(inspirationTitles?.length ? { titleSuggestions: inspirationTitles } : {}),
        } : {}),
        ...(setupMethod.value === 'outline' ? { outline: savedOutlineInput.value } : {}) }
      assertCreationEntryInput(input)
      const captured = { ...form, creationInput: input,
        storyTimeOrigin: { day: storyOriginDay.value ?? undefined, label: storyOriginLabel.value.trim() } }
      const prepared = quick ? prepareQuickStory(captured, quick, now, creationId)
        : prepareStoryCreation(captured, setupMethod.value === 'inspiration' ? inspirationHistory.value : [], setupMethod.value, now, creationId)
      await reconstructionWorkspaceStore.persistInitialCreation(prepared.novel, prepared.workspace)
      try { useOnboardingStore().recordAchievement('first_book_created') } catch { /* ignore */ }
      // Commit identity before publishing or navigating: a retry must reuse this saved novel.
      committedCreation = prepared
      createdNovelId.value = prepared.novel.id
      if (setupMethod.value === 'inspiration' && activeInspirationSessionId.value) {
        try { localStorage.setItem(LAST_CREATED_INSPIRATION_SESSION_KEY, activeInspirationSessionId.value) } catch { /* ignore storage restrictions */ }
      }
      message.success(quick ? '已按原纲创建作品' : '小说已创建，请检查并确认作品契约')
      if (rhythm) {
        try { await followRhythm(String(rhythm), prepared.novel.id) }
        catch (error) { message.warning('节奏参考没有带到新书：' + errorText(error, '保存失败') + '可以在拆书页重新带到逐章细纲。') }
      }
    }
    if (committedCreation) {
      novelStore.publishCreatedNovel(committedCreation.novel)
      reconstructionWorkspaceStore.publishCreatedWorkspace(committedCreation.novel.id, committedCreation.workspace)
      void knowledgeStore.flushPendingSaves()
    }
    const first = committedCreation?.novel.chapters[0]
    const failure = await router.push(first ? '/write/' + createdNovelId.value + '/' + first.id : '/generate/' + createdNovelId.value)
    if (failure) throw new Error('页面未能打开，请点击“打开已创建的作品”重试。')
  } catch (error) {
    const detail = errorText(error, '操作失败')
    message.error(createdNovelId.value ? '作品已经保存，打开失败：' + detail : '创建失败：' + detail)
  } finally {
    creating.value = false
  }
}
</script>

<style scoped>

.creation-entry-panel h2,.creation-entry-panel h3,.creation-entry-panel p { margin:0; }
.creation-entry-panel p { line-height:1.8; } .creation-entry-panel label,.entry-origin { display:grid; gap:10px; }
@media(max-width:680px) { .creation-entry-body { padding:0 16px 20px; } .creation-entry-panel { padding:16px; } }
.reference-import-panel {
  margin-bottom: var(--space-lg);
}

.knowledge-mount-section { margin-top: var(--space-lg); }
.knowledge-mount-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
.knowledge-mount-list { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 16px; margin-top: 12px; }
.knowledge-mount-item { display: inline-flex; flex-direction: column; gap: 2px; }
.knowledge-mount-item small { color: var(--ink-3); font-size: 12px; line-height: 1.5; }
@media (max-width: 680px) {
  .knowledge-mount-list { grid-template-columns: minmax(0, 1fr); }
}

.settings-preview {
  display: flex;
  flex-direction: column;
  gap: var(--space-md);
  max-height: 62vh;
  overflow-y: auto;
  padding-right: 4px;
}

.preview-section {
  padding: 14px;
  border: 1px solid var(--line);
  border-radius: var(--r-m);
  background: var(--panel);
}

.preview-section h4 {
  font-family: var(--f-serif);
  margin-bottom: 10px;
  font-size: 15px;
  color: var(--ink);
}

.preview-grid {
  display: grid;
  grid-template-columns: 96px 1fr;
  gap: 8px 12px;
}

.preview-label {
  color: var(--ink-3);
  font-size: 13px;
}

.preview-value,
.preview-paragraph {
  color: var(--ink-2);
  font-size: 13px;
  line-height: 1.7;
  white-space: pre-wrap;
}

.reference-import-actions,
.import-modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  flex-shrink: 0;
}

.import-hint {
  margin-top: 6px;
  color: var(--ink-3);
  font-size: 13px;
}

.back-btn:hover {
  color: var(--ink);
  background: var(--hover);
}

/* 步骤指示器 */

.step-active .step-dot {
  background: var(--zhu-solid);
  border-color: var(--zhu);
  color: var(--paper);
  box-shadow: 0 0 0 4px var(--zhu-soft);
}

.step-completed .step-dot {
  background: var(--dai);
  border-color: var(--dai);
  color: var(--paper);
}

.step-label {
  font-size: 14px;
  color: var(--ink-3);
  font-weight: 500;
  transition: color var(--motion-normal);
}

.step-active .step-label {
  color: var(--ink);
  font-weight: 600;
}

.step-completed .step-label {
  color: var(--dai);
}

/* 表单区域 */

.section-title {
  font-family: var(--f-serif);
  font-size: 20px;
  font-weight: 600;
  color: var(--ink);
  margin-bottom: 16px;
}

.section-hint {
  font-size: 13px;
  color: var(--ink-3);
  margin-top: -8px;
  margin-bottom: var(--space-md);
}

.subsection-title {
  font-size: 14px;
  color: var(--ink-2);
  margin: var(--space-md) 0 var(--space-sm);
  font-weight: 500;
}

/* 类型选择网格 */
.genre-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.genre-btn:hover {
  border-color: var(--zhu);
  color: var(--zhu);
  background: var(--zhu-soft);
}

.genre-btn--active {
  background: var(--zhu-soft) !important;
  color: var(--zhu) !important;
  border-color: var(--zhu) !important;
  font-weight: 600;
}

.sub-genre-btn {
  font-size: 13px;
  padding: 6px 14px;
}

.subgenre-section {
  animation: fadeIn 0.3s ease;
}

/* 标签网格 */
.tags-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.tags-grid.compact {
  gap: 6px;
}

.tags-section {
  animation: fadeIn 0.3s ease;
}

/* 字数输入 */
.word-count-row {
  display: flex;
  align-items: center;
  gap: 12px;
}

.word-input {
  width: 140px;
}

.word-sep {
  font-size: 18px;
  color: var(--ink-3);
}

.word-unit {
  font-size: 14px;
  color: var(--ink-2);
}

/* 风格维度 */
.style-dimensions {
  display: flex;
  flex-direction: column;
  gap: var(--space-md);
}

.style-dimension {
  display: flex;
  align-items: flex-start;
  gap: 16px;
}

.dim-label {
  min-width: 80px;
  font-size: 14px;
  color: var(--ink-2);
  padding-top: 6px;
  font-weight: 500;
  flex-shrink: 0;
}

.dim-options {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.dim-btn {
  padding: 5px 14px;
  border: 1px solid var(--line-2);
  border-radius: 100px;
  background: transparent;
  color: var(--ink-2);
  font-size: 13px;
  cursor: pointer;
  transition: all var(--motion-fast);
}

.dim-btn:hover {
  border-color: var(--zhu);
  color: var(--zhu);
}

.dim-btn--active {
  background: var(--zhu-soft) !important;
  color: var(--zhu) !important;
  border-color: var(--zhu) !important;
  font-weight: 500;
}

.back-icon { transform: rotate(180deg); }
.creation-entry-body { max-width: 960px; width: 100%; margin: 18px auto 36px; padding: 0 24px; }
.creation-entry-panel { display: grid; gap: 18px; padding: 24px 26px; border: 1px solid var(--line); border-radius: 13px; background: var(--paper); box-shadow: var(--shadow-1); }
.entry-panel-head { display: flex; align-items: center; gap: 12px; padding-bottom: 14px; border-bottom: 1px solid var(--line); }
.entry-seal { display: grid; place-items: center; flex: 0 0 38px; width: 38px; height: 38px; border-radius: 9px; background: var(--zhu-solid); color: var(--on-solid); font: 700 22px/1 var(--f-serif); }
.entry-panel-head h2 { margin: 0 0 2px; font: 700 20px/1.3 var(--f-serif); color: var(--ink); }
.entry-panel-head p { margin: 0; font-size: 13px; color: var(--ink-3); }
.entry-section { display: grid; gap: 10px; }
.entry-section-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.entry-field-label { font-size: 13px; font-weight: 600; color: var(--ink-2); }
.entry-title-suggestions { display: grid; gap: 8px; }
.entry-title-options { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; width: 100%; }
@media (max-width: 780px) { .entry-title-options { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 480px) { .entry-title-options { grid-template-columns: minmax(0, 1fr); } }
.entry-title-options button {
  width: 100%; height: auto; min-height: 0; padding: 9px 11px;
  display: flex; align-items: flex-start; flex-direction: column; gap: 3px;
  text-align: left; white-space: normal; overflow-wrap: anywhere; border-radius: 8px;
}
.entry-title-options button strong { font-size: 13px; font-weight: 700; color: var(--ink); }
.entry-title-options button small { color: var(--ink-3); font-size: 12px; line-height: 1.45; white-space: normal; }
.entry-title-options button[aria-pressed="true"] { border-color: var(--zhu); color: var(--zhu); background: var(--zhu-soft); }
.entry-title-options button[aria-pressed="true"] strong { color: var(--zhu); }
.entry-error { color: var(--zhu); font-size: 12px; }
.entry-blank-note { font-size: 13px; color: var(--ink-3); padding: 10px 12px; border-radius: 8px; background: var(--panel); }
.entry-origin { display: grid; gap: 10px; padding-top: 14px; border-top: 1px solid var(--line); }
.entry-origin h3 { font: 600 14px/1.4 var(--f-serif); color: var(--ink); }
.entry-origin-grid { display: grid; grid-template-columns: minmax(160px, 220px) minmax(0, 1fr); gap: 12px; }
.entry-origin-grid label { display: grid; gap: 6px; font-size: 12.5px; color: var(--ink-2); }
@media (max-width: 640px) { .entry-origin-grid { grid-template-columns: minmax(0, 1fr); } }
.entry-origin-status { font-size: 12px; color: var(--ink-3); }
.entry-panel-footer { display: flex; align-items: center; justify-content: flex-end; gap: 12px; flex-wrap: wrap; padding-top: 14px; border-top: 1px solid var(--line); }
.entry-saved-note { margin-right: auto; font-size: 13px; color: var(--qing); }
/* 勾选框和说明文字在同一行 */
.creation-entry-panel .entry-knowledge { display: grid; gap: 6px; }
.creation-entry-panel .entry-knowledge-label { font-size: 13px; color: var(--ink-2); }
.creation-entry-panel .entry-knowledge small { color: var(--ink-3); font-size: 12px; }
.m-form-grid .span-2 { grid-column: 1 / -1; }

/* 底部操作栏 */

.footer-spacer {
  flex: 1;
}

/* ========= 向导布局 ========= */
.creation-combination { padding: 5px 12px; border: 1px solid var(--line-2); border-radius: 20px; color: var(--zhu); background: var(--hover); font-size: 13px; line-height: 1.6; }
.creation-writing-mode { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; padding-bottom: 20px; }
.wizard-layout > :deep(.inspiration-chat) { padding: 0 24px; box-sizing: border-box; }
@media (max-width: 1440px) {
  .wizard-footer { padding-left: 24px; padding-right: 24px; }
  .wizard-body { padding: 0 24px 80px; }
  .form-sections { max-width: 960px; }
}
@media (max-width: 768px) {
  .wizard-body { padding: 0 20px 24px; }
  .wizard-footer { padding: 16px 0; margin-top: 24px; }
  .steps-indicator { padding: 16px 20px; gap: 24px; }
  .form-section { padding: 20px 24px; }
  .reference-import-header { flex-direction: column; align-items: stretch; }
  .reference-import-actions { flex-wrap: wrap; }
  .style-dimension { flex-direction: column; gap: 4px; }
  .word-count-row { flex-wrap: wrap; }
}
@media (max-width: 390px) {
  .wizard-body { padding: 0 16px 20px; }
  .wizard-footer { padding: 12px 0; flex-wrap: wrap; }
  .steps-indicator { padding: 12px 16px; gap: 16px; }
  .form-section { padding: 16px 20px; }
  .wizard-footer .m-btn { flex: 1 1 100%; }
}
.footer-issue { display: flex; align-items: center; gap: 8px; margin: 0 12px 0 0; color: var(--zhu); font-size: 13px; }
.step-line {
  transition: width 0.4s ease;
  border-radius: 100px;
  background: var(--zhu-solid);
  height: 3px;
  left: 0;
  bottom: 0;
  position: absolute; display: none; }
.wizard-page {
  animation: fadeIn 0.3s ease; grid-column: 1; min-width: 0; max-width: none; width: 100%; margin: 0; }
.form-sections {
  margin: 0 auto;
  padding-bottom: 100px;
  flex-direction: column;
  display: flex; max-width: none; gap: 20px; }
.wizard-overview { grid-column: 2; grid-row: 1; display: grid; gap: 20px; min-width: 0; position: sticky; top: 0; }
.wizard-current-settings { padding: 28px; }
.wizard-current-settings h2 { font-size: 25px; margin-bottom: 8px; }
.wizard-current-settings > p { font-size: 13px; color: var(--ink-2); margin-bottom: 20px; }
.wizard-current-settings dl { border: 1px solid var(--line); border-radius: var(--r-m); padding: 8px 18px; }
.wizard-current-settings dl div { display: grid; grid-template-columns: 82px minmax(0, 1fr); gap: 12px; padding: 18px 0; border-bottom: 1px solid var(--line); font-size: 14px; }
.wizard-current-settings dl div:last-child { border-bottom: 0; }
.wizard-current-settings dt { color: var(--ink-2); }
.wizard-current-settings dd { margin: 0; overflow-wrap: anywhere; }
.wizard-current-settings small { display: block; color: var(--ink-3); margin-top: 4px; }
.reference-import-panel, .knowledge-mount-section { margin: 0; padding: 24px; }
.reference-import-header {
  justify-content: space-between; display: flex; flex-direction: column; align-items: stretch; gap: 18px; }
.reference-import-actions { flex-direction: column-reverse; }
.genre-btn {
  transition: all var(--motion-fast);
  cursor: pointer;
  font-size: 14px;
  color: var(--ink-2);
  background: var(--desk);
  border: 1px solid var(--line-2);
  padding: 8px 18px; border-radius: var(--r-m); min-height: 40px; }
@media (max-width: 1000px) { .wizard-body { grid-template-columns: minmax(0, 1fr); } .wizard-overview { grid-column: 1; grid-row: auto; position: static; } .steps-indicator { justify-content: flex-start; } }
@media (max-width: 650px) { .wizard-body { padding: 0 16px; } .steps-indicator { gap: 16px; padding: 0 0 20px; flex-wrap: wrap; } .step-item { gap: 8px; } .form-section, .wizard-current-settings { padding: 20px; } }
.wizard-layout {
  flex-direction: column;
  display: flex; height: auto; min-height: 0; overflow: visible; background: transparent; }
.wizard-layout.discussing-inspiration { flex: 1; overflow: hidden; }
@media (max-width: 850px) {
  .wizard-layout.discussing-inspiration > :deep(.inspiration-chat) { padding: 0; }
}
.wizard-combination-tools { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
@media (max-width: 760px) {
  :global(.v3 .top:has(#wizard-back-btn) .cmdk > span) { display: none; }
  .back-btn, .wizard-combination-tools .m-btn { padding-inline: 6px; }
}
@media (max-width: 540px) {
  .creation-combination { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
}
.back-btn {
  transition: all var(--motion-fast);
  cursor: pointer;
  font-size: 14px;
  background: transparent;
  border-radius: var(--r-s);
  border: none;
  padding: 6px 12px;
  gap: 6px;
  align-items: center;
  display: flex; color: var(--ink-2); white-space: nowrap; }
.steps-indicator { margin-bottom: 0; border: 0; background: none;
  display: flex;
  align-items: center;
  border-radius: 8px;
  position: relative;
  overflow: hidden;
  transition: background-color 0.25s ease; justify-content: flex-start; gap: 24px; padding: 0 0 16px; }.step-item { flex: 0 1 auto;
  display: flex;
  align-items: center;
  gap: 10px;
  z-index: 1; color: var(--ink-3); }
.step-dot {
  transition: all 0.25s ease;
  color: var(--ink-3);
  font-family: var(--f-serif);
  font-weight: 600;
  font-size: 14px;
  border: 2px solid var(--line-2);
  border-radius: 50%;
  justify-content: center;
  align-items: center;
  display: flex;
  height: 32px;
  width: 32px; background: var(--paper); border-color: var(--line-2); }.step-active .step-dot, .step-completed .step-dot { border-color: var(--zhu); background: var(--zhu-solid); color: var(--on-solid); }
.wizard-body { margin: 0 auto; width: 100%; align-items: start; display: grid;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden; max-width: none; grid-template-columns: minmax(0, 1.6fr) minmax(280px, .8fr); gap: 16px; padding: 0 0 28px; overflow: visible; }
.form-section, .wizard-current-settings, .reference-import-panel, .knowledge-mount-section { border-color: var(--line); border-radius: 8px; background: var(--paper); box-shadow: var(--shadow-1); }
.form-section { padding: 20px; }.creation-entry-body { min-height:0; flex:1; padding: 0 0 28px; overflow: visible; }
.creation-entry-panel { box-sizing:border-box; padding:24px; margin:0 auto; gap:20px; display:grid; max-width: none; border-color: var(--line); border-radius: var(--r-m); background: var(--paper); box-shadow: var(--shadow-1); }
.wizard-footer { z-index: 3; bottom: 0; margin: 0; max-width: none; width: 100%; grid-column: 1 / -1;
  position: sticky;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 20px 0;
  border-top: 1px solid var(--line-2);
  backdrop-filter: blur(12px);
  transition: background-color 0.25s ease; border-color: var(--line); background: var(--panel); }
@media (max-width: 1100px) {.wizard-body { grid-template-columns: minmax(0, 1fr); } .wizard-overview { grid-column: 1; grid-row: auto; position: static; } }

</style>
