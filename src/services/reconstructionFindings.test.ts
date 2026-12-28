import { describe, expect, it } from 'vitest'
import { buildContinuityFindings, createQuoteLocator, findingCategory, findingDetail, findingNeedsNewPlot, findingQuotes, findingReason, findingTitle, locateFindingQuotes,
  mergeReviewFindings, parseReviewFindings, plainFindingTitle, stripEmphasis } from './reconstructionFindings'
import { localFindingRange } from './reviewFindingCarry'

describe('structured reconstruction findings', () => {
  const input = {
    chapterId: 'chapter-1',
    sourceVersionId: 'content:v1',
    content: '林澈在第三天抵达学院，随后在第二天见到了守门人。',
  }

  it('converts continuity alerts into evidence-backed blocking findings', () => {
    const findings = buildContinuityFindings({
      ...input,
      alerts: [{ id: 'alert-1', level: 'warning', title: '时间线冲突', detail: '章节中的日期前后矛盾。', evidence: '第三天抵达学院' }],
    })
    expect(findings[0]).toMatchObject({ severity: 'blocker', blocksFinalization: true, type: 'continuity' })
    expect(findings[0].evidence[0]).toMatchObject({ quote: '第三天抵达学院', startOffset: 3 })
  })

  it('parses required and suggested report sections into separate findings', () => {
    const report = '## 必改问题\n1. [时间线冲突] 正文写成「第三天抵达学院」，但后文又说第二天。\n## 建议修改\n1. [节奏] 可以补充环境细节。'
    const findings = parseReviewFindings({ ...input, report })
    expect(findings).toHaveLength(2)
    expect(findings[0]).toMatchObject({ severity: 'blocker', type: 'timeline', blocksFinalization: true, quotedText: '第三天抵达学院' })
    expect(findings[1]).toMatchObject({ severity: 'suggestion', type: 'pacing', blocksFinalization: false })
    expect(findings[0].evidence).toHaveLength(1)
  })

  it('drops Markdown emphasis and list markers from finding titles', () => {
    const report = '## 必改问题\n- **人物称呼不一致**：前文叫「林澈」，这里写成「林彻」。\n## 建议修改\n1. [**节奏**] 可以补充环境细节。'
    const findings = parseReviewFindings({ ...input, report })
    expect(findings.map(finding => finding.title)).toEqual(['人物称呼不一致', '可以补充环境细节。'])
    expect(findingCategory(findings[1])).toBe('节奏')
    expect(plainFindingTitle('### 2. __时间线__')).toBe('时间线')
    expect(stripEmphasis('把**第三天**改成第二天')).toBe('把第三天改成第二天')
  })

  it.each([
    ['核心对峙及关键线索缺失', true],
    ['返航缺少关键决策过程', true],
    ['未兑现每章解开一个柜子来历的读者承诺', true],
    ['句子缺少主语', false],
    ['标点缺失', false],
    ['海风描写明显重复', false],
    ['夜间航行突然跳至正午', false],
  ] as const)('旧批注按具体标题判断是否补情节：%s', (title, expected) => {
    expect(findingNeedsNewPlot({ title: '剧情', explanation: '[剧情] ' + title })).toBe(expected)
  })

  it('改法类型优先于标题，不混入理由和建议，有替换正文时只改原句', () => {
    const report = `## 必改问题
1. [剧情] 返航缺少关键决策过程
- 改法类型：改原句
## 建议修改
1. [节奏] 转折太快
- 原文证据：“第三天抵达学院”
- 问题原因：没有写抵达前的经过。
- 修改建议：补一段问路的对话。
- **改法类型**：补情节
## 编辑建议
1. [剧情] 关键线索缺失
- 改法类型：补情节
- 替换正文：「第三天带着信抵达学院」`
    const findings = parseReviewFindings({ ...input, report })
    expect(findings.map(findingNeedsNewPlot)).toEqual([false, true, false])
    expect(findingReason(findings[1])).toBe('没有写抵达前的经过。')
    expect(findings[1]).toMatchObject({ quotedText: '第三天抵达学院', suggestedFix: '补一段问路的对话。' })
  })

  it('按正文顺序保存每条批注的真实引文，前文证据不参与定位', () => {
    const content = `十一点二十。
老梁心想，这小子迟早会发现底舱里的东西，得在天亮以前把他送回去。
正午的太阳照得甲板发白。
电台没有接电源，指示灯却亮着。
后来他们就回去了。
海风很冷，冷风从海上吹过来，吹得他身上很冷。
他门抬起头。木箱以经泡得发胀。
“七年前那晚，你在不在港里？”“不在。”老梁摇头。“五年前那晚我在县里喝喜酒，第二天才听说出了事。”`
    const report = `## 必改问题
4. [剧情连贯性] 夜间航行突然跳至正午
   - 原文证据：“十一点二十”“得在天亮以前把他送回去”“正午的太阳照得甲板发白”。
5. [剧情连贯性] 返航缺少关键决策过程
   - 原文证据：“电台没有接电源，指示灯却亮着。后来他们就回去了。”
2. [叙事质量] 突然切入老梁内心
   - 原文证据：“老梁心想，这小子迟早会发现底舱里的东西。”
3. [叙事质量] 海风描写明显重复
   - 原文证据：“海风很冷，冷风从海上吹过来，吹得他身上很冷。”
   - 修改建议：删除同义重复。
   - 替换正文：「海风迎面吹来，冷得他直打寒战。」
5. [叙事质量] 两处明显错别字
   - 原文证据：“他门抬起头”“木箱以经泡得发胀”。
   - 替换正文：「他们抬起头」「木箱已经泡得发胀」
1. [设定冲突检测] 七年前的事故被回答为五年前
   - 原文证据：“七年前那晚，你在不在港里？”“不在。……五年前那晚我在县里喝喜酒，第二天才听说出了事。”
   - 前文证据：第1章“七年前妹妹周棠出海那晚，缆绳绞断了那根指头，也绞断了船。”`
    const findings = parseReviewFindings({ ...input, content, report })
    const expected = [
      ['十一点二十', '得在天亮以前把他送回去', '正午的太阳照得甲板发白'],
      ['电台没有接电源，指示灯却亮着。\n后来他们就回去了。'],
      ['老梁心想，这小子迟早会发现底舱里的东西'],
      ['海风很冷，冷风从海上吹过来，吹得他身上很冷。'],
      ['他门抬起头', '木箱以经泡得发胀'],
      ['七年前那晚，你在不在港里？', '五年前那晚我在县里喝喜酒，第二天才听说出了事。'],
    ]
    expect(findings.map(row => row.evidence.map(item => item.quote))).toEqual(expected)
    const locate = createQuoteLocator(content)
    findings.forEach((row, index) => {
      expect(row.quotedText).toBe(expected[index][0])
      expect(row.evidence.map(item => content.slice(item.startOffset, item.endOffset))).toEqual(expected[index])
      const { found, missing } = locateFindingQuotes(content, row, locate)
      expect(missing).toEqual([])
      expect(found.map(hit => content.slice(hit.start, hit.end))).toEqual(expected[index])
      expect(found.every(hit => hit.exact)).toBe(index !== 2)
    })
    const wind = findings[3], typos = findings[4]
    expect(wind.title).toBe('海风描写明显重复')
    expect(findingCategory(wind)).toBe('叙事质量')
    expect(findingTitle({ ...wind, title: '叙事质量' })).toBe(wind.title)
    expect(findingDetail(wind)).toBe(wind.explanation.split('\n').slice(1).join('\n'))
    expect(wind.replacementText).toBe('海风迎面吹来，冷得他直打寒战。')
    expect(localFindingRange(content, wind)?.quote).toBe(expected[3][0])
    expect(typos.replacementText).toBeUndefined()
    expect(localFindingRange(content, typos)).toBeUndefined()
    expect(locateFindingQuotes(content, { ...typos, evidence: [] }).found.map(hit => hit.replacement))
      .toEqual(['他们抬起头', '木箱已经泡得发胀'])
  })

  it('理由里去掉另外显示的原句和改法，保留前文依据', () => {
    const [row, typo] = parseReviewFindings({ ...input, content: '左手小指。他门。', report: '## 必改\n1. [角色一致性] 小指重新出现\n   - 原文证据：“左手小指”\n   - 前文证据：第1章“左手没有小指”\n   - 问题原因：和前文矛盾。\n   - 修改建议：改用右手。\n     或增加险情。'
      + '\n2. [叙事质量] 错别字\n   - 原文证据：“他门”\n   - 替换正文：「他们」' })
    expect(findingReason(row)).toBe('前文证据：第1章“左手没有小指”\n和前文矛盾。')
    expect(findingReason(typo)).toBe('')
    expect(findingReason({ title: '天数对不上', explanation: '**天数对不上**\n第三天写成了第二天。' })).toBe('第三天写成了第二天。')
    // 只有一句话的编辑建议：标题已经是这句话。
    const [advice] = parseReviewFindings({ ...input, content: '海风很冷，冷风吹来。', report: '## 编辑建议\n1. “海风很冷，冷风吹来”重复表达较多，可压缩为一句。' })
    expect([findingTitle(advice), findingReason(advice)]).toEqual(['“海风很冷，冷风吹来”重复表达较多，可压缩为一句。', ''])
    expect(findingReason({ title: '“他门”疑似错字。', explanation: '[文字准确性] “他门”疑似错字。' })).toBe('')
    const long = '甲'.repeat(80) + '乙丙。'
    expect(findingTitle({ title: long, explanation: long }) + findingReason({ title: long, explanation: long })).toBe(long)
  })

  it('取子列表最外层引号，不取两对引号间的文字或其他标签里的证据', () => {
    const content = '他门说：“以经到家。”'
    const report = '## 必改\n1. [叙事质量] **错字**：\n- 证据：\n  - “他门”和“以经”\n- 前文依据：“到家”\n- 替换正文：「他们」「已经」'
      + '\n2. [对白]\n- 原文证据：“他门说：“以经到家。””\n- 替换正文：「他们说：「已经到家。」」'
    const [typos, dialogue] = parseReviewFindings({ ...input, content, report })
    expect(typos.title).toBe('错字')
    expect(locateFindingQuotes(content, typos).missing).toEqual([])
    expect(typos.evidence.map(item => item.quote)).toEqual(['他门', '以经'])
    expect(dialogue).toMatchObject({ title: '对白', quotedText: content, replacementText: '他们说：「已经到家。」' })
    expect(findingDetail({ title: '标题', explanation: '**标题**' })).toBe('标题')
  })

  it('一句话的建议只取开头连着写的引文，隔着别的字的是改法', () => {
    const content = '非常非常激动，心里非常激动。他门抬起头。'
    const quotes = (line: string) => parseReviewFindings({ ...input, content, report: '## 编辑建议\n1. ' + line }).map(row => findingQuotes(row).quotes)
    expect(quotes('“非常非常激动”“心里非常激动”连续重复，改为动作，例如“手指发抖”。')).toEqual([['非常非常激动', '心里非常激动']])
    expect(quotes('“非常非常激动”、“心里非常激动”重复。')).toEqual([['非常非常激动', '心里非常激动']])
    expect(quotes('“他门抬起头”疑似错字，应改为“他们抬起头”。')).toEqual([['他门抬起头']])
  })

  it('重叠处合并，省略号拆出的片段和数量不符的改法都不带替换', () => {
    const content = '甲乙丙丁戊己，庚辛壬癸'
    const ranges = (quotes: string, edits: string) => {
      const report = '## 必改\n1. 错字\n- 证据：' + quotes + '\n- 替换正文：' + edits
      const [row] = parseReviewFindings({ ...input, content, report })
      expect(row.replacementText).toBeUndefined()
      expect(localFindingRange(content, row)).toBeUndefined()
      return locateFindingQuotes(content, row).found
    }
    expect(ranges('“甲乙丙”“丙丁戊己”', '「甲」「丁」')).toEqual([{ start: 0, end: 6, exact: true }])
    const split = [{ start: 0, end: 4, exact: true }, { start: 7, end: 11, exact: true }]
    expect(ranges('“甲乙丙丁...庚辛壬癸”', '「甲」')).toEqual(split)
    expect(ranges('“甲乙丙丁”“庚辛壬癸”', '「甲」')).toEqual(split)
  })

  it('重复引文只认准确的记录偏移，局部替换还要求原文唯一', () => {
    const content = '他门和他门'
    const [row] = parseReviewFindings({ ...input, content, report: '## 必改\n1. 错字\n- 证据："他门"' })
    expect(locateFindingQuotes(content, { ...row, startOffset: 2 }).missing).toEqual([{ quote: '他门', hits: 2 }])
    expect(locateFindingQuotes(content, { ...row, startOffset: 3 }).found).toEqual([{ start: 3, end: 5, exact: true }])
    const evidence = [{ id: 'e', sourceType: 'chapter' as const, sourceId: row.chapterId, quote: '他门', startOffset: 0 }]
    expect(locateFindingQuotes(content, { ...row, evidence }).found).toEqual([{ start: 0, end: 2, exact: true }])
    expect(localFindingRange(content, { ...row, evidence })).toBeUndefined()
  })

  it('逐字优先，放宽时按实际字符数限制长度，保留代理对', () => {
    const content = '　甲「乙」, 丙\n𠮷　'
    const locate = createQuoteLocator(content)
    expect(locate('甲乙，丙𠮷')).toEqual([{ start: 1, end: content.length - 1, exact: true }])
    expect(locate('甲乙，丙𠮷！')).toEqual([{ start: 1, end: content.length - 1, exact: false }])
    expect(locate('甲乙，丙')).toEqual([])
    expect(locate('\ud842')).toEqual([])
    expect(locate('')).toEqual([])
    expect(createQuoteLocator('甲乙丙丁。甲 乙丙丁。')('甲乙丙丁。')).toEqual([{ start: 0, end: 5, exact: true }])
  })

  it('classifies explicit foreshadowing findings separately from plot findings', () => {
    const report = '## 建议修改\n1. [伏笔] 青灯线索尚未回收。\n2. [情节] 事件推进略显突兀。'
    const findings = parseReviewFindings({ ...input, report })
    expect(findings.map(item => item.type)).toEqual(['foreshadowing', 'plot'])
  })

  it('deduplicates findings from multiple review layers', () => {
    const finding = parseReviewFindings({ ...input, report: '## 建议修改\n1. [节奏] 可以补充环境细节。' })
    expect(mergeReviewFindings(finding, finding)).toHaveLength(1)
  })

  it('keeps evidence, explanation and suggested fixes inside their parent finding', () => {
    const report = `## 必改问题（只列严重问题）
1. [时间线] 前后顺序矛盾
   - 原文证据：“第三天抵达学院”
   - 问题原因：后文又说第二天。
   - 修改建议：统一为第三天。
2. [知情] 人物提前知道内容
   - 原文证据：“第二天见到了守门人”
   - 问题原因：尚未发生见面。
   - 修改建议：删除提前获知的内容。
## 建议修改（轻微问题）
- [节奏] 增加过渡
  - 修改建议：补一句环境描写。
    1. 保留当前视角。
    2. 不新增事件。
## 编辑建议（不影响通过）
1. 保留克制风格。`
    const findings = parseReviewFindings({ ...input, report })
    expect(findings).toHaveLength(4)
    expect(findings.filter(item => item.blocksFinalization)).toHaveLength(2)
    expect(findings[0]).toMatchObject({
      quotedText: '第三天抵达学院', suggestedFix: '统一为第三天。',
    })
    expect(findings[0].evidence[0]?.startOffset).toBe(3)
    expect(findings[1].suggestedFix).toBe('删除提前获知的内容。')
    expect(findings[2].explanation).toContain('不新增事件。')
    expect(findings[2].suggestedFix).toContain('不新增事件。')
  })

  it('recognizes unindented detail labels and markdown emphasis without inventing findings', () => {
    const report = '## 必改问题\n1. [时间线] 顺序矛盾\n- **原文证据**：“第三天抵达学院”\n- **问题原因**：先后矛盾。\n- **修改建议**：统一日期。\n2. [知情] 未知信息\n- 修改建议：保留未知。'
    const findings = parseReviewFindings({ ...input, report })
    expect(findings).toHaveLength(2)
    expect(findings[0].suggestedFix).toBe('统一日期。')
    expect(findings[1].suggestedFix).toBe('保留未知。')
  })

  it('ignores empty issue lists and resets list indentation between sections', () => {
    const report = '## 必改问题\n无\n## 建议修改\n  - [节奏] 调整段落\n    - 修改建议：留一行空白。\n  - [文风] 保持视角\n## 编辑建议\n1. 调整标点。'
    const findings = parseReviewFindings({ ...input, report })
    expect(findings).toHaveLength(3)
    expect(findings.every(item => !item.blocksFinalization)).toBe(true)
  })
  it('does not turn a no-issue explanation into a phantom blocker', () => {
    const findings = parseReviewFindings({ ...input, report: '## 必改问题\n无。本章时间线单向推进，人物知情与前文一致。\n- 年份与设定一致。\n## 建议修改\n1. [节奏] 可补充过渡。' })
    expect(findings).toHaveLength(1)
    expect(findings[0].blocksFinalization).toBe(false)
  })
  it('retains explicit real issues after a contradictory no-issue declaration', () => {
    const findings = parseReviewFindings({ ...input, report: '## 必改问题\n无。\n1. [时间线] 第三天和第二天倒置。\n- 问题原因：时序相反。' })
    expect(findings).toHaveLength(1)
    expect(findings[0].blocksFinalization).toBe(true)
  })
  it('does not treat a sentence starting with 无视 as an empty declaration', () => {
    const findings = parseReviewFindings({ ...input, report: '## 必改问题\n无视了前文确认的日期，存在倒序。' })
    expect(findings).toHaveLength(1)
    expect(findings[0].blocksFinalization).toBe(true)
  })
})
