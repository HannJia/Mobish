export interface StyleChecklistItem {
  id: string
  category: '视角' | '场景' | '对白' | '句法' | '用词' | '段落'
  instruction: string
  example: string
  sources: string[]
}

export const STYLE_CHECKLIST_SOURCES: Record<string, { name: string; url: string; license: string }> = {
  B: { name: 'blader/humanizer', url: 'https://github.com/blader/humanizer', license: 'MIT' },
  Z: { name: 'op7418/Humanizer-zh', url: 'https://github.com/op7418/Humanizer-zh', license: 'MIT' },
  L: { name: 'larashero3-dotcom/lieflat-less-ai-tone', url: 'https://github.com/larashero3-dotcom/lieflat-less-ai-tone', license: '未声明' },
  H: { name: 'KKKKhazix/human-writing', url: 'https://github.com/KKKKhazix/human-writing', license: 'MIT' },
  S: { name: 'MrGeDiao/shuorenhua', url: 'https://github.com/MrGeDiao/shuorenhua', license: 'MIT' },
  F: { name: 'deedeekong07-alt/fiction-humanizer-zh', url: 'https://github.com/deedeekong07-alt/fiction-humanizer-zh', license: 'MIT' },
}

export const STYLE_CHECKLIST: StyleChecklistItem[] = [
  { id: 'pov-1', category: '视角', instruction: '只写视角人物此刻能够察觉的事。', example: '她背对窗口，看见窗外的人眨了眨眼。', sources: ['H', 'F'] },
  { id: 'pov-2', category: '视角', instruction: '给传闻留着传话人的声音。', example: '上句是店伙计听来的，下句便断言少东家死了。', sources: ['Z', 'S'] },
  { id: 'pov-3', category: '视角', instruction: '让猜测保留原有的把握程度。', example: '将“她疑心钥匙被换过”润成“她果然猜对了”。', sources: ['Z', 'S'] },
  { id: 'pov-4', category: '视角', instruction: '同场几个动作要让人分得清谁动了手。', example: '老周扶住小许，他把他的刀收了。', sources: ['S', 'Z'] },
  { id: 'pov-5', category: '视角', instruction: '给人物的改口留下缘由。', example: '刚说肯定没见过，下一句便认定就是他，中间毫无触发。', sources: ['H', 'F'] },
  { id: 'scene-1', category: '场景', instruction: '重要转折写出改变局势的那一下。', example: '满堂反对。经过周旋，众人终于点头。', sources: ['F'] },
  { id: 'scene-2', category: '场景', instruction: '让上一场付出的代价留到下一场。', example: '她刚用米换了药，转身又拎着原袋米回家。', sources: ['F'] },
  { id: 'scene-3', category: '场景', instruction: '挑出会改变人物行动的环境细节。', example: '两人摸黑逃命，叙述停下来清点满园花色。', sources: ['F', 'H'] },
  { id: 'scene-4', category: '场景', instruction: '按人物眼下的需要安排观察顺序。', example: '孩子落水，父亲先端详桥栏上四种雕花。', sources: ['F', 'H'] },
  { id: 'scene-5', category: '场景', instruction: '荣辱和输赢落在场内可见的后果上。', example: '赌局结束只写“这一刻他赢回了一切”。', sources: ['F', 'B'] },
  { id: 'dialogue-1', category: '对白', instruction: '熟人之间省去双方早已熟知的履历。', example: '“哥哥，你也知道，我们是同年入伍的亲兄弟。”', sources: ['F', 'B'] },
  { id: 'dialogue-2', category: '对白', instruction: '让答话跟着说话人的利害走。', example: '债主追问钱在哪儿，欠债人从头讲解借贷制度。', sources: ['F'] },
  { id: 'dialogue-3', category: '对白', instruction: '给身份不同的人留下各自的用词。', example: '掌柜和学徒都说“此事亟待妥善处置”。', sources: ['F', 'H'] },
  { id: 'dialogue-4', category: '对白', instruction: '已经听得出的态度少补一层说明。', example: '“滚！”他愤怒地表达了自己的怒意。', sources: ['F', 'H'] },
  { id: 'dialogue-5', category: '对白', instruction: '留住有来由的结巴、口头禅和改口。', example: '把孩子喊的“爹，爹你回来”整成“父亲，请返回”。', sources: ['B', 'S'] },
  { id: 'syntax-1', category: '句法', instruction: '让读者及时读到关键动作。', example: '那把由祖父年轻时从南边带回又传给父亲的刀落了地。', sources: ['Z', 'L'] },
  { id: 'syntax-2', category: '句法', instruction: '给并列动作留清先后与同时的区别。', example: '将“门响时她正藏信”改成“门响后她藏起了信”。', sources: ['B', 'S'] },
  { id: 'syntax-3', category: '句法', instruction: '对比的两边各自要有来由。', example: '锅里只是糊了饭，旁白却说“糊的不是饭，是命运”。', sources: ['B', 'Z', 'H'] },
  { id: 'syntax-4', category: '句法', instruction: '连用相同句型时让每一句带来变化。', example: '她觉得屋里冷。她觉得屋里凉。她觉得屋里缺少暖意。', sources: ['B', 'L'] },
  { id: 'syntax-5', category: '句法', instruction: '给长停顿一个听得出的理由。', example: '他拿了伞——换了鞋——下了楼——拐了弯。', sources: ['B', 'Z'] },
  { id: 'word-1', category: '用词', instruction: '同一件东西沿用读者认得的称呼。', example: '同一张当票在一段里轮称“凭证、契纸、文书”。', sources: ['L', 'S'] },
  { id: 'word-2', category: '用词', instruction: '保留贴合人物出身和年代的字眼。', example: '将旧时船工说的“水头急”统一润成“环境严峻”。', sources: ['H', 'Z'] },
  { id: 'word-3', category: '用词', instruction: '相近的修饰语只留承担意思的部分。', example: '他迈着缓慢、迟缓而不迅速的步子。', sources: ['S', 'Z'] },
  { id: 'word-4', category: '用词', instruction: '比喻要接得上人物眼前的感受。', example: '从未见过海的幼童想起了远洋潮汐的轰鸣。', sources: ['F', 'H'] },
  { id: 'word-5', category: '用词', instruction: '情绪有了着落就让动作继续。', example: '她把第二副碗筷收回去，又想，这足见自己很孤单。', sources: ['F', 'H', 'B'] },
  { id: 'para-1', category: '段落', instruction: '从眼前发生的事情进入场景。', example: '开门即遇仇人，前面却先谈三段人生际遇。', sources: ['F', 'B'] },
  { id: 'para-2', category: '段落', instruction: '转场时交代读者缺的那点时间或位置。', example: '前句还在渡口等船，后句已在京城受审，两地相隔千里。', sources: ['F', 'S'] },
  { id: 'para-3', category: '段落', instruction: '重提旧事时让读者得到一点新东西。', example: '三段轮流复述那晚停电，每遍只有形容词不同。', sources: ['H', 'S'] },
  { id: 'para-4', category: '段落', instruction: '场景结尾留住尚在发生的影响。', example: '两人撕了婚书，末句只说“这件事意义非凡”。', sources: ['F', 'B'] },
  { id: 'para-5', category: '段落', instruction: '章末的悬念要在本章找得到依据。', example: '买菜回家，一切如常，末句突然宣告浩劫将至。', sources: ['F', 'Z'] },
]
