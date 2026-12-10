import type { Chapter, Novel, NovelSettings } from '@/types/novel'

export type CharacterAvatarEra = 'ancient' | 'modern'
export type CharacterAvatarGender = 'female' | 'male'
export type CharacterAvatarCategory = 'heroine' | 'protagonist' | 'villain' | 'support' | 'mentor' | 'healer' | 'warrior' | 'scholar' | 'leader' | 'merchant' | 'traveler'
/** 图集里的一格：内置图集 4×4，通用头像 2×2；作者上传的图整张就是一格（grid 1）。 */
export interface AvatarImage { id: string; label: string; col: number; row: number; src: string; grid?: 1 | 2 }
export interface CharacterAvatar extends AvatarImage { role: string; era: CharacterAvatarEra; gender: CharacterAvatarGender; category: CharacterAvatarCategory }
/** 配头像要读的人物资料，正式人物可以直接传入。 */
export interface AvatarCharacter {
  id: string; name: string; identity?: string; aliases?: readonly string[]; description?: string
  avatarId?: string; avatarColor?: string; firstAppearChapter?: number
  autoAvatarId?: string // 自动专属头像的记录，只用于显示，不发给 AI
  gender?: CharacterAvatarGender; important?: boolean
  /** 作者上传的头像（data URL）；avatarOff：这个人物不使用头像 */
  avatarImage?: string; avatarOff?: boolean
}
/** 配头像要读的作品资料：人物、已写正文（算出场）、故事线、作品设定的主角。 */
export interface AvatarBook {
  characters: readonly AvatarCharacter[]
  chapters?: readonly Pick<Chapter, 'id' | 'content'>[]
  storyArcs?: readonly { title: string; characterIds?: readonly string[] }[]
  settings?: { protagonist?: Partial<Pick<NovelSettings['protagonist'], 'name' | 'gender' | 'age' | 'background'>> }
}
export const CHARACTER_AVATAR_ATLAS_URL = new URL('../assets/avatars/ink-atlas-v1.png', import.meta.url).href
const ancientHeroines = new URL('../assets/avatars/ink-ancient-heroines-v1.png', import.meta.url).href
const modernHeroines = new URL('../assets/avatars/ink-modern-heroines-v1.png', import.meta.url).href
const antagonists = new URL('../assets/avatars/ink-antagonists-v1.png', import.meta.url).href
const supporting = new URL('../assets/avatars/ink-supporting-v1.png', import.meta.url).href
const genericSrc = new URL('../assets/avatars/ink-generic-v1.webp', import.meta.url).href
const neutralSrc = new URL('../assets/avatars/ink-generic-neutral-v1.webp', import.meta.url).href

export const characterAvatars: readonly CharacterAvatar[] = [
  { id: 'ink-scholar-f', label: '青衿·女', role: 'scholar', col: 0, row: 0, src: CHARACTER_AVATAR_ATLAS_URL, era: 'ancient', gender: 'female', category: 'scholar' },
  { id: 'ink-scholar-m', label: '青衿·男', role: 'scholar', col: 1, row: 0, src: CHARACTER_AVATAR_ATLAS_URL, era: 'ancient', gender: 'male', category: 'scholar' },
  { id: 'ink-mentor-f', label: '长者·女', role: 'mentor', col: 2, row: 0, src: CHARACTER_AVATAR_ATLAS_URL, era: 'ancient', gender: 'female', category: 'mentor' },
  { id: 'ink-mentor-m', label: '长者·男', role: 'mentor', col: 3, row: 0, src: CHARACTER_AVATAR_ATLAS_URL, era: 'ancient', gender: 'male', category: 'mentor' },
  { id: 'ink-warrior-f', label: '执剑·女', role: 'warrior', col: 0, row: 1, src: CHARACTER_AVATAR_ATLAS_URL, era: 'ancient', gender: 'female', category: 'warrior' },
  { id: 'ink-warrior-m', label: '执剑·男', role: 'warrior', col: 1, row: 1, src: CHARACTER_AVATAR_ATLAS_URL, era: 'ancient', gender: 'male', category: 'warrior' },
  { id: 'ink-leader-f', label: '执政·女', role: 'leader', col: 2, row: 1, src: CHARACTER_AVATAR_ATLAS_URL, era: 'ancient', gender: 'female', category: 'leader' },
  { id: 'ink-leader-m', label: '执政·男', role: 'leader', col: 3, row: 1, src: CHARACTER_AVATAR_ATLAS_URL, era: 'ancient', gender: 'male', category: 'leader' },
  { id: 'ink-healer-f', label: '杏林·女', role: 'healer', col: 0, row: 2, src: CHARACTER_AVATAR_ATLAS_URL, era: 'ancient', gender: 'female', category: 'healer' },
  { id: 'ink-healer-m', label: '杏林·男', role: 'healer', col: 1, row: 2, src: CHARACTER_AVATAR_ATLAS_URL, era: 'ancient', gender: 'male', category: 'healer' },
  { id: 'ink-merchant-f', label: '行商·女', role: 'merchant', col: 2, row: 2, src: CHARACTER_AVATAR_ATLAS_URL, era: 'ancient', gender: 'female', category: 'merchant' },
  { id: 'ink-merchant-m', label: '行商·男', role: 'merchant', col: 3, row: 2, src: CHARACTER_AVATAR_ATLAS_URL, era: 'ancient', gender: 'male', category: 'merchant' },
  { id: 'ink-traveler-f', label: '远行·女', role: 'traveler', col: 0, row: 3, src: CHARACTER_AVATAR_ATLAS_URL, era: 'ancient', gender: 'female', category: 'traveler' },
  { id: 'ink-traveler-m', label: '远行·男', role: 'traveler', col: 1, row: 3, src: CHARACTER_AVATAR_ATLAS_URL, era: 'ancient', gender: 'male', category: 'traveler' },
  { id: 'ink-modern-f', label: '今朝·女', role: 'modern', col: 2, row: 3, src: CHARACTER_AVATAR_ATLAS_URL, era: 'modern', gender: 'female', category: 'protagonist' },
  { id: 'ink-modern-m', label: '今朝·男', role: 'modern', col: 3, row: 3, src: CHARACTER_AVATAR_ATLAS_URL, era: 'modern', gender: 'male', category: 'protagonist' },
  { id: 'ancient-heroine-01', label: '青衿', role: 'heroine', col: 0, row: 0, src: ancientHeroines, era: 'ancient', gender: 'female', category: 'heroine' },
  { id: 'ancient-heroine-02', label: '执剑', role: 'heroine', col: 1, row: 0, src: ancientHeroines, era: 'ancient', gender: 'female', category: 'heroine' },
  { id: 'ancient-heroine-03', label: '杏林', role: 'heroine', col: 2, row: 0, src: ancientHeroines, era: 'ancient', gender: 'female', category: 'heroine' },
  { id: 'ancient-heroine-04', label: '逐风', role: 'heroine', col: 3, row: 0, src: ancientHeroines, era: 'ancient', gender: 'female', category: 'heroine' },
  { id: 'ancient-heroine-05', label: '金枝', role: 'heroine', col: 0, row: 1, src: ancientHeroines, era: 'ancient', gender: 'female', category: 'heroine' },
  { id: 'ancient-heroine-06', label: '观棋', role: 'heroine', col: 1, row: 1, src: ancientHeroines, era: 'ancient', gender: 'female', category: 'heroine' },
  { id: 'ancient-heroine-07', label: '临阵', role: 'heroine', col: 2, row: 1, src: ancientHeroines, era: 'ancient', gender: 'female', category: 'heroine' },
  { id: 'ancient-heroine-08', label: '听弦', role: 'heroine', col: 3, row: 1, src: ancientHeroines, era: 'ancient', gender: 'female', category: 'heroine' },
  { id: 'ancient-heroine-09', label: '霜华', role: 'heroine', col: 0, row: 2, src: ancientHeroines, era: 'ancient', gender: 'female', category: 'heroine' },
  { id: 'ancient-heroine-10', label: '春酿', role: 'heroine', col: 1, row: 2, src: ancientHeroines, era: 'ancient', gender: 'female', category: 'heroine' },
  { id: 'ancient-heroine-11', label: '挽弓', role: 'heroine', col: 2, row: 2, src: ancientHeroines, era: 'ancient', gender: 'female', category: 'heroine' },
  { id: 'ancient-heroine-12', label: '紫宸', role: 'heroine', col: 3, row: 2, src: ancientHeroines, era: 'ancient', gender: 'female', category: 'heroine' },
  { id: 'ancient-heroine-13', label: '书灯', role: 'heroine', col: 0, row: 3, src: ancientHeroines, era: 'ancient', gender: 'female', category: 'heroine' },
  { id: 'ancient-heroine-14', label: '问雪', role: 'heroine', col: 1, row: 3, src: ancientHeroines, era: 'ancient', gender: 'female', category: 'heroine' },
  { id: 'ancient-heroine-15', label: '藏锋', role: 'heroine', col: 2, row: 3, src: ancientHeroines, era: 'ancient', gender: 'female', category: 'heroine' },
  { id: 'ancient-heroine-16', label: '夜阑', role: 'heroine', col: 3, row: 3, src: ancientHeroines, era: 'ancient', gender: 'female', category: 'heroine' },
  { id: 'modern-heroine-01', label: '知行', role: 'heroine', col: 0, row: 0, src: modernHeroines, era: 'modern', gender: 'female', category: 'heroine' },
  { id: 'modern-heroine-02', label: '白衣', role: 'heroine', col: 1, row: 0, src: modernHeroines, era: 'modern', gender: 'female', category: 'heroine' },
  { id: 'modern-heroine-03', label: '向晴', role: 'heroine', col: 2, row: 0, src: modernHeroines, era: 'modern', gender: 'female', category: 'heroine' },
  { id: 'modern-heroine-04', label: '寻真', role: 'heroine', col: 3, row: 0, src: modernHeroines, era: 'modern', gender: 'female', category: 'heroine' },
  { id: 'modern-heroine-05', label: '筑梦', role: 'heroine', col: 0, row: 1, src: modernHeroines, era: 'modern', gender: 'female', category: 'heroine' },
  { id: 'modern-heroine-06', label: '望舒', role: 'heroine', col: 1, row: 1, src: modernHeroines, era: 'modern', gender: 'female', category: 'heroine' },
  { id: 'modern-heroine-07', label: '绮墨', role: 'heroine', col: 2, row: 1, src: modernHeroines, era: 'modern', gender: 'female', category: 'heroine' },
  { id: 'modern-heroine-08', label: '竞风', role: 'heroine', col: 3, row: 1, src: modernHeroines, era: 'modern', gender: 'female', category: 'heroine' },
  { id: 'modern-heroine-09', label: '暖冬', role: 'heroine', col: 0, row: 2, src: modernHeroines, era: 'modern', gender: 'female', category: 'heroine' },
  { id: 'modern-heroine-10', label: '明律', role: 'heroine', col: 1, row: 2, src: modernHeroines, era: 'modern', gender: 'female', category: 'heroine' },
  { id: 'modern-heroine-11', label: '书栖', role: 'heroine', col: 2, row: 2, src: modernHeroines, era: 'modern', gender: 'female', category: 'heroine' },
  { id: 'modern-heroine-12', label: '新程', role: 'heroine', col: 3, row: 2, src: modernHeroines, era: 'modern', gender: 'female', category: 'heroine' },
  { id: 'modern-heroine-13', label: '从容', role: 'heroine', col: 0, row: 3, src: modernHeroines, era: 'modern', gender: 'female', category: 'heroine' },
  { id: 'modern-heroine-14', label: '未央', role: 'heroine', col: 1, row: 3, src: modernHeroines, era: 'modern', gender: 'female', category: 'heroine' },
  { id: 'modern-heroine-15', label: '流音', role: 'heroine', col: 2, row: 3, src: modernHeroines, era: 'modern', gender: 'female', category: 'heroine' },
  { id: 'modern-heroine-16', label: '青锋', role: 'heroine', col: 3, row: 3, src: modernHeroines, era: 'modern', gender: 'female', category: 'heroine' },
  { id: 'ink-antagonist-01', label: '朝堂', role: 'villain', col: 0, row: 0, src: antagonists, era: 'ancient', gender: 'male', category: 'villain' },
  { id: 'ink-antagonist-02', label: '冷玉', role: 'villain', col: 1, row: 0, src: antagonists, era: 'ancient', gender: 'female', category: 'villain' },
  { id: 'ink-antagonist-03', label: '玄谋', role: 'villain', col: 2, row: 0, src: antagonists, era: 'ancient', gender: 'male', category: 'villain' },
  { id: 'ink-antagonist-04', label: '凌霜', role: 'villain', col: 3, row: 0, src: antagonists, era: 'ancient', gender: 'female', category: 'villain' },
  { id: 'ink-antagonist-05', label: '苍狼', role: 'villain', col: 0, row: 1, src: antagonists, era: 'ancient', gender: 'male', category: 'villain' },
  { id: 'ink-antagonist-06', label: '惊鸿', role: 'villain', col: 1, row: 1, src: antagonists, era: 'ancient', gender: 'female', category: 'villain' },
  { id: 'ink-antagonist-07', label: '白策', role: 'villain', col: 2, row: 1, src: antagonists, era: 'ancient', gender: 'male', category: 'villain' },
  { id: 'ink-antagonist-08', label: '凤仪', role: 'villain', col: 3, row: 1, src: antagonists, era: 'ancient', gender: 'female', category: 'villain' },
  { id: 'ink-antagonist-09', label: '争锋', role: 'villain', col: 0, row: 2, src: antagonists, era: 'modern', gender: 'male', category: 'villain' },
  { id: 'ink-antagonist-10', label: '寒星', role: 'villain', col: 1, row: 2, src: antagonists, era: 'modern', gender: 'female', category: 'villain' },
  { id: 'ink-antagonist-11', label: '城府', role: 'villain', col: 2, row: 2, src: antagonists, era: 'modern', gender: 'male', category: 'villain' },
  { id: 'ink-antagonist-12', label: '绮局', role: 'villain', col: 3, row: 2, src: antagonists, era: 'modern', gender: 'female', category: 'villain' },
  { id: 'ink-antagonist-13', label: '暗涌', role: 'villain', col: 0, row: 3, src: antagonists, era: 'modern', gender: 'male', category: 'villain' },
  { id: 'ink-antagonist-14', label: '赤焰', role: 'villain', col: 1, row: 3, src: antagonists, era: 'modern', gender: 'female', category: 'villain' },
  { id: 'ink-antagonist-15', label: '骄阳', role: 'villain', col: 2, row: 3, src: antagonists, era: 'modern', gender: 'male', category: 'villain' },
  { id: 'ink-antagonist-16', label: '鉴心', role: 'villain', col: 3, row: 3, src: antagonists, era: 'modern', gender: 'female', category: 'villain' },
  { id: 'ink-support-01', label: '书友', role: 'support', col: 0, row: 0, src: supporting, era: 'ancient', gender: 'male', category: 'support' },
  { id: 'ink-support-02', label: '春桃', role: 'support', col: 1, row: 0, src: supporting, era: 'ancient', gender: 'female', category: 'support' },
  { id: 'ink-support-03', label: '行商', role: 'support', col: 2, row: 0, src: supporting, era: 'ancient', gender: 'male', category: 'support' },
  { id: 'ink-support-04', label: '济世', role: 'support', col: 3, row: 0, src: supporting, era: 'ancient', gender: 'female', category: 'support' },
  { id: 'ink-support-05', label: '长青', role: 'support', col: 0, row: 1, src: supporting, era: 'ancient', gender: 'male', category: 'support' },
  { id: 'ink-support-06', label: '知礼', role: 'support', col: 1, row: 1, src: supporting, era: 'ancient', gender: 'female', category: 'support' },
  { id: 'ink-support-07', label: '守城', role: 'support', col: 2, row: 1, src: supporting, era: 'ancient', gender: 'male', category: 'support' },
  { id: 'ink-support-08', label: '乡邻', role: 'support', col: 3, row: 1, src: supporting, era: 'ancient', gender: 'female', category: 'support' },
  { id: 'ink-support-09', label: '同舟', role: 'support', col: 0, row: 2, src: supporting, era: 'modern', gender: 'male', category: 'support' },
  { id: 'ink-support-10', label: '清和', role: 'support', col: 1, row: 2, src: supporting, era: 'modern', gender: 'female', category: 'support' },
  { id: 'ink-support-11', label: '慈父', role: 'support', col: 2, row: 2, src: supporting, era: 'modern', gender: 'male', category: 'support' },
  { id: 'ink-support-12', label: '知暖', role: 'support', col: 3, row: 2, src: supporting, era: 'modern', gender: 'female', category: 'support' },
  { id: 'ink-support-13', label: '秉公', role: 'support', col: 0, row: 3, src: supporting, era: 'modern', gender: 'male', category: 'support' },
  { id: 'ink-support-14', label: '同窗', role: 'support', col: 1, row: 3, src: supporting, era: 'modern', gender: 'female', category: 'support' },
  { id: 'ink-support-15', label: '格物', role: 'support', col: 2, row: 3, src: supporting, era: 'modern', gender: 'male', category: 'support' },
  { id: 'ink-support-16', label: '烟火', role: 'support', col: 3, row: 3, src: supporting, era: 'modern', gender: 'female', category: 'support' },
]

/** 普通配角用的通用头像：没有五官的水墨胸像，只分时代和男女；看不出性别时用斗笠垂纱（古代）或兜帽（现代）那张。 */
export const genericAvatars: readonly (AvatarImage & { era: CharacterAvatarEra; gender?: CharacterAvatarGender })[] = [
  { id: 'generic-ancient-male', label: '通用·古代男', col: 0, row: 0, src: genericSrc, grid: 2, era: 'ancient', gender: 'male' },
  { id: 'generic-ancient-female', label: '通用·古代女', col: 1, row: 0, src: genericSrc, grid: 2, era: 'ancient', gender: 'female' },
  { id: 'generic-modern-male', label: '通用·现代男', col: 0, row: 1, src: genericSrc, grid: 2, era: 'modern', gender: 'male' },
  { id: 'generic-modern-female', label: '通用·现代女', col: 1, row: 1, src: genericSrc, grid: 2, era: 'modern', gender: 'female' },
  { id: 'generic-ancient', label: '通用·古代', col: 0, row: 0, src: neutralSrc, grid: 2, era: 'ancient' },
  { id: 'generic-modern', label: '通用·现代', col: 0, row: 1, src: neutralSrc, grid: 2, era: 'modern' },
]

type AvatarAge = 'young' | 'middle' | 'old'
type AvatarRole = 'lead' | 'villain' | 'parent' | 'servant' | 'healer' | 'mentor' | 'traveler' | 'warrior' | 'noble' | 'leader' | 'merchant' | 'artist' | 'mystic' | 'student' | 'scholar'
// 按画面补的标注：第一个是年纪，后面是这张图还适合的身份（原来的 role、category 照样算数）。
const LOOK: Record<string, [AvatarAge, ...AvatarRole[]]> = {
  'ink-scholar-f': ['young'], 'ink-scholar-m': ['young', 'lead'], 'ink-mentor-f': ['old'], 'ink-mentor-m': ['old'],
  'ink-warrior-f': ['young'], 'ink-warrior-m': ['young', 'lead'], 'ink-leader-f': ['middle', 'noble'], 'ink-leader-m': ['middle'],
  'ink-healer-f': ['young'], 'ink-healer-m': ['young'], 'ink-merchant-f': ['middle', 'parent'], 'ink-merchant-m': ['middle', 'parent'],
  'ink-traveler-f': ['young'], 'ink-traveler-m': ['young', 'lead'], 'ink-modern-f': ['young', 'lead'], 'ink-modern-m': ['young', 'lead'],
  'ancient-heroine-01': ['young', 'scholar'], 'ancient-heroine-02': ['young', 'warrior'], 'ancient-heroine-03': ['young', 'healer'],
  'ancient-heroine-04': ['young', 'traveler'], 'ancient-heroine-05': ['young', 'noble'], 'ancient-heroine-06': ['young', 'scholar'],
  'ancient-heroine-07': ['young', 'warrior'], 'ancient-heroine-08': ['young', 'artist'], 'ancient-heroine-09': ['young', 'mystic'],
  'ancient-heroine-10': ['young', 'merchant'], 'ancient-heroine-11': ['young', 'warrior', 'traveler'], 'ancient-heroine-12': ['middle', 'noble', 'leader'],
  'ancient-heroine-13': ['young', 'scholar'], 'ancient-heroine-14': ['young'], 'ancient-heroine-15': ['young'], 'ancient-heroine-16': ['young', 'mystic'],
  'modern-heroine-01': ['young', 'leader'], 'modern-heroine-02': ['young', 'healer'], 'modern-heroine-03': ['young', 'student'],
  'modern-heroine-04': ['young', 'warrior'], 'modern-heroine-05': ['young', 'scholar'], 'modern-heroine-06': ['young'],
  'modern-heroine-07': ['young', 'artist'], 'modern-heroine-08': ['young', 'student'], 'modern-heroine-09': ['middle', 'parent'],
  'modern-heroine-10': ['young', 'leader'], 'modern-heroine-11': ['young', 'scholar', 'student'], 'modern-heroine-12': ['young'],
  'modern-heroine-13': ['middle', 'leader'], 'modern-heroine-14': ['young', 'student'], 'modern-heroine-15': ['young', 'artist'], 'modern-heroine-16': ['young', 'warrior'],
  'ink-antagonist-01': ['middle'], 'ink-antagonist-02': ['young'], 'ink-antagonist-03': ['young'], 'ink-antagonist-04': ['young'],
  'ink-antagonist-05': ['middle'], 'ink-antagonist-06': ['young'], 'ink-antagonist-07': ['old'], 'ink-antagonist-08': ['middle'],
  'ink-antagonist-09': ['young'], 'ink-antagonist-10': ['young'], 'ink-antagonist-11': ['young'], 'ink-antagonist-12': ['young'],
  'ink-antagonist-13': ['middle'], 'ink-antagonist-14': ['young'], 'ink-antagonist-15': ['young'], 'ink-antagonist-16': ['young'],
  'ink-support-01': ['young', 'scholar', 'lead'], 'ink-support-02': ['young', 'servant'], 'ink-support-03': ['middle', 'merchant', 'parent'],
  'ink-support-04': ['young', 'healer'], 'ink-support-05': ['old', 'mentor'], 'ink-support-06': ['young', 'noble'],
  'ink-support-07': ['middle', 'warrior'], 'ink-support-08': ['middle', 'parent'], 'ink-support-09': ['young', 'lead'],
  'ink-support-10': ['young', 'lead'], 'ink-support-11': ['middle', 'parent'], 'ink-support-12': ['middle', 'parent'],
  'ink-support-13': ['old', 'leader'], 'ink-support-14': ['young', 'student'], 'ink-support-15': ['young', 'scholar', 'lead'], 'ink-support-16': ['middle', 'merchant', 'parent'],
}
const portraits = characterAvatars.map(avatar => {
  const [age, ...roles] = LOOK[avatar.id]
  return { avatar, age, roles: new Set<string>([avatar.role, avatar.category, ...roles]) }
})
type Portrait = typeof portraits[number]
const portraitsById = new Map(portraits.map(portrait => [portrait.avatar.id, portrait] as const))

// 身份类型：按顺序认，认到第一个就停。主角另外判断（和作品设定的主角同名也算）。
const ROLES: Array<[AvatarRole, string, RegExp]> = [
  ['villain', '反派', /反派|反角|对手|敌人|仇敌|恶人|宿敌|幕后|villain|antagonist|rival/i],
  ['lead', '主角', /主角|男主|女主|主人公|男一|女一/],
  ['parent', '长辈', /父亲|母亲|爸爸|妈妈|爹|娘亲|岳父|岳母|公公|养父|养母/],
  ['servant', '仆从', /丫鬟|侍女|婢|仆|小厮|书童|伙计|跑堂|小二/],
  ['healer', '医者', /医|药|大夫|郎中|护士|healer|doctor/i],
  ['mentor', '长者', /师父|师尊|长老|导师|老者|老人|婆婆|爷爷|太傅|mentor|elder/i],
  ['traveler', '远行', /游侠|浪子|游子|旅人|行者|镖|信使|驿|流浪/],
  ['warrior', '武者', /将军|武将|军(?!师)|剑客|侠|战士|武者|侍卫|护卫|密探|探子|暗卫|捕快|捕头|刺客|警|侦探|保镖|刀|剑|枪|弓|习武|武功|warrior|soldier/i],
  ['noble', '贵胄', /公主|郡主|王妃|皇后|贵妃|千金|小姐|世子|王爷|皇子|太子/],
  ['leader', '掌权者', /帝|君王|国王|女王|统领|宗主|掌门|首领|领主|董事|总裁|总监|经理|官员|部长|知府|县令|大人|律师|leader|ruler/i],
  ['merchant', '商人', /商|掌柜|店主|老板|账房|摊|merchant/i],
  ['artist', '艺人', /乐师|琴|歌|舞|伶|画师|画家|演员|设计师|乐手|艺人/],
  ['mystic', '仙灵', /仙|神女|圣女|妖|狐|灵/],
  ['student', '学生', /学生|同学|大学|高中|中学|校/],
  ['scholar', '文人', /书生|学者|文人|谋士|军师|书吏|文书|师爷|幕僚|秀才|状元|先生|教授|老师|研究|程序员|作家|记者|编辑|scholar/i],
]
const ROLE_LABEL = Object.fromEntries(ROLES.map(([key, label]) => [key, label])) as Record<AvatarRole, string>
const FEMALE = /女|姑娘|女士|小姐|夫人|娘子|少女|婆婆|母亲|妈妈|娘亲|妻|姐|妹|姑姑|阿姨|千金|公主|郡主|王妃|皇后|贵妃|female|woman/i
const MALE = /男|公子|少爷|少年|郎君|爷爷|老汉|父亲|爸爸|爹|丈夫|夫君|哥|弟(?!子)|叔|伯父|王爷|皇子|太子|世子|\bmale\b|\bman\b/i
const OLD = /老人|老者|老妇|老翁|老汉|老仆|年迈|年老|白发|花甲|古稀|爷爷|奶奶|祖父|祖母|外公|外婆|婆婆|太傅|长老|老太|老爷子/
const MIDDLE = /中年|父亲|母亲|爸爸|妈妈|爹|娘亲|叔|婶|掌柜|岳父|岳母|养父|养母/
const YOUNG = /少年|少女|年轻|青年|学徒|弟子|学生|同学|小姐|公子|少爷|姑娘|书童|丫鬟|世子/
const AGE_LABEL: Record<AvatarAge, string> = { young: '年轻', middle: '中年', old: '老年' }
const CN_DIGIT: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }

export function inferAvatarEra(text: string): CharacterAvatarEra {
  return /都市|现代|职场|商战|公司|总裁|董事|总监|经理|地产|金融|公务|政府|官员|大学|同学|记者|律师|警察|医生|程序员|科技|末世|科幻|urban|modern|sci.?fi|cyber/i.test(text) ? 'modern' : 'ancient'
}

/** 按作品题材和世界类型判断用古代还是现代头像。 */
export function novelAvatarEra(novel: Pick<Novel, 'genre' | 'subGenre' | 'genreLabel' | 'settings'>): CharacterAvatarEra {
  return inferAvatarEra([novel.genre, novel.subGenre, novel.genreLabel, novel.settings?.worldBuilding?.worldType].filter(Boolean).join(' '))
}

/** 「二十二」「17岁」这类写法换成数字；认不出返回 0。 */
function ageNumber(text: string): number {
  const digits = /(\d{1,3})\s*岁/.exec(text) || /^\s*(\d{1,3})\s*$/.exec(text)
  if (digits) return Number(digits[1])
  const cn = /([一二三四五六七八九]?十[一二三四五六七八九]?|[一二三四五六七八九])\s*(岁|$)/.exec(text)
  if (!cn) return 0
  const [tens, ones] = cn[1].includes('十') ? cn[1].split('十') : ['', cn[1]]
  return (cn[1].includes('十') ? (CN_DIGIT[tens] || 1) * 10 : 0) + (CN_DIGIT[ones] || 0)
}
const ageBand = (years: number): AvatarAge | '' => !years ? '' : years <= 30 ? 'young' : years < 55 ? 'middle' : 'old'

/** 他 / 她 哪个多：只提到别人的称呼时不会被带偏。 */
function pronounGender(text: string): CharacterAvatarGender | '' {
  const she = text.match(/她/g)?.length || 0, he = text.match(/他/g)?.length || 0
  return she > he ? 'female' : he > she ? 'male' : ''
}

function stableHash(value: string): number {
  let hash = 0x811c9dc5
  for (const char of value) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0
  return hash
}

interface Traits { era: CharacterAvatarEra; gender: CharacterAvatarGender | ''; age: AvatarAge | ''; role: AvatarRole | ''; trait: AvatarRole | ''; isLead: boolean; explicit: boolean }

/** 读出人物的性别、年纪、身份类型。资料里填了性别就用它；作品设定的主角用设定里的性别和年纪。 */
function readTraits(character: AvatarCharacter, book: AvatarBook, era: CharacterAvatarEra): Traits {
  const lead = book.settings?.protagonist
  const isLead = Boolean(lead?.name) && [character.name, ...(character.aliases || [])].includes(lead!.name!)
  const identity = (character.identity || '') + (isLead && !character.identity ? lead!.background || '' : '')
  const description = character.description || ''
  const firstLine = description.split(/[。！？\n]/)[0].slice(0, 40)
  const roleOf = (text: string) => ROLES.find(([, , pattern]) => pattern.test(text))?.[0] || ''
  let role: AvatarRole | '' = roleOf(identity) || roleOf(firstLine)
  if (isLead && role !== 'villain') role = 'lead'
  // 主角再看第二个身份：「主角，少年剑客」优先配执剑的那几张
  const trait = role === 'lead' ? ROLES.find(([key, , pattern]) => key !== 'lead' && key !== 'villain' && (pattern.test(identity) || pattern.test(firstLine)))?.[0] || '' : ''
  const leadGender = isLead ? lead!.gender || '' : ''
  const gender = character.gender || (/女/.test(leadGender) ? 'female' : /男/.test(leadGender) ? 'male'
    : FEMALE.test(identity) ? 'female' : MALE.test(identity) ? 'male' : pronounGender(identity + description))
  const age = (isLead && ageBand(ageNumber(lead!.age || ''))) || ageBand(ageNumber(identity + description))
    || (OLD.test(identity + firstLine) ? 'old' : MIDDLE.test(identity + firstLine) ? 'middle' : YOUNG.test(identity + firstLine) ? 'young' : '')
  return { era, gender, age, role, trait, isLead, explicit: Boolean(character.gender) }
}

function fitsHard({ avatar, age }: Portrait, info: Traits): boolean {
  const old = info.age === 'old' || info.role === 'mentor'
  return avatar.era === info.era && (!info.gender || avatar.gender === info.gender)
    && (info.role === 'villain' ? avatar.category === 'villain' : avatar.category !== 'villain') && (old || age !== 'old')
}

/** 由严到宽的几组候选：先挑完全贴合的，用完了再放宽；性别、正反派和「不配白发老人」不放宽。 */
function tiers(info: Traits): Portrait[][] {
  const hard = portraits.filter(portrait => fitsHard(portrait, info))
  const fitsRole = ({ avatar, roles }: Portrait) => info.role === 'lead' ? roles.has('lead') || avatar.category === 'heroine'
    : info.role && info.role !== 'villain' ? roles.has(info.role) : avatar.category === 'support' || avatar.category === 'heroine'
  const fitsAge = ({ age }: Portrait) => !info.age || age === info.age
  const fitsTrait = ({ roles }: Portrait) => Boolean(info.trait) && roles.has(info.trait)
  // 同类的用完了，先换普通配角那几张，再放宽到全部
  const plain = ({ avatar }: Portrait) => avatar.category === 'support'
  return [hard.filter(p => fitsRole(p) && fitsTrait(p) && fitsAge(p)), hard.filter(p => fitsRole(p) && fitsAge(p)), hard.filter(fitsRole),
    hard.filter(p => plain(p) && fitsAge(p)), hard.filter(plain), hard.filter(fitsAge), hard].filter(tier => tier.length)
}

// 每章出现了哪些人物：正文和人物名单没变就沿用，写作时只重算正在改的那一章
const chapterHits = new Map<string, { content: string; names: string; ids: string[] }>()
function appearances(book: AvatarBook, people: readonly AvatarCharacter[]): { counts: Map<string, number>; written: number } {
  const names = people.map(person => [person.id, person.name, ...(person.aliases || [])].join('\u0001')).join('\u0002')
  const counts = new Map<string, number>()
  let written = 0
  for (const chapter of book.chapters || []) {
    if (!/\S/.test(chapter.content)) continue
    written++
    let hit = chapterHits.get(chapter.id)
    if (!hit || hit.content !== chapter.content || hit.names !== names) {
      hit = { content: chapter.content, names, ids: people.filter(person => [person.name, ...(person.aliases || [])].some(name => name && chapter.content.includes(name))).map(person => person.id) }
      chapterHits.set(chapter.id, hit)
    }
    for (const id of hit.ids) counts.set(id, (counts.get(id) || 0) + 1)
  }
  return { counts, written }
}

export interface AvatarMatch {
  /** 选了「不使用」时没有图 */
  avatar?: AvatarImage
  /** 作者自己定的：内置水墨、上传图片或不使用 */
  manual: boolean
  /** 重要人物：主角、反派、写进故事线的、出场较多的，或作者标的 */
  important: boolean
  /** 这次是怎么判断的，编辑人物时给作者看 */
  why: string
  /** 怎样能配得更准，比如去填性别 */
  hint: string
}

function dedicatedAutoAvatarId({ avatar, manual, important }: AvatarMatch): string | undefined {
  return !manual && important && avatar && portraitsById.has(avatar.id) ? avatar.id : undefined
}

/**
 * 给整本书配头像。重要人物按性别、年纪、身份配专属头像，按出场顺序挑，同一本书尽量不重复；
 * 其余配角用通用头像，只分时代和男女，撞了也没关系；看不出性别时用不分男女的那张。
 * draft：编辑弹窗里正在填的人物（新建的排在最后），用它代替已保存的资料。
 */
export function matchBookAvatars(book: AvatarBook, era: CharacterAvatarEra, draft?: AvatarCharacter): Map<string, AvatarMatch> {
  if (draft) {
    // 像保存前一样先记住原来的配图，但只写在预览副本上。
    const matches = matchBookAvatars(book, era)
    const characters = book.characters.map(person => ({
      ...(person.id === draft.id ? draft : person),
      autoAvatarId: dedicatedAutoAvatarId(matches.get(person.id)!),
    }))
    if (!matches.has(draft.id)) characters.push({ ...draft, autoAvatarId: undefined })
    return matchBookAvatars({ ...book, characters }, era)
  }
  const people = book.characters
  const order = people.map((person, index) => ({ person, index }))
    .sort((a, b) => (a.person.firstAppearChapter ?? Infinity) - (b.person.firstAppearChapter ?? Infinity) || a.index - b.index)
  const manual = new Map(people.map(person => [person.id, characterAvatars.find(avatar => avatar.id === person.avatarId)]))
  const used = new Set([...manual.values()].map(avatar => avatar?.id))
  for (const person of people) if (person.autoAvatarId) used.add(person.autoAvatarId)
  const { counts, written } = appearances(book, people)
  const result = new Map<string, AvatarMatch>()
  for (const { person } of order) {
    const chosen = manual.get(person.id)
    const info = readTraits(person, book, era)
    const arc = book.storyArcs?.find(item => item.characterIds?.includes(person.id))
    const count = counts.get(person.id) || 0
    const rank = person.important !== undefined ? { important: person.important, reason: person.important ? '你标为重要人物' : '你标为普通配角' }
      : info.role === 'lead' || info.role === 'villain' ? { important: true, reason: '' }
      : arc ? { important: true, reason: `在故事线「${arc.title}」里` }
      : { important: count >= Math.max(3, Math.ceil(written / 10)), reason: written ? `出场 ${count} 章` : '' }
    if (person.avatarOff || person.avatarImage || chosen) {
      const avatar = person.avatarOff ? undefined : person.avatarImage ? { id: 'upload:' + person.id, label: '上传的图', col: 0, row: 0, src: person.avatarImage, grid: 1 as const } : chosen
      result.set(person.id, { avatar, manual: true, important: rank.important, why: '', hint: '' })
      continue
    }
    const kind = info.role === 'lead' ? '主角' : info.role === 'villain' ? '反派' : rank.important ? '重要配角' : '普通配角'
    const parts = [info.era === 'modern' ? '现代' : '古代', info.gender === 'female' ? '女' : info.gender === 'male' ? '男' : '看不出性别',
      rank.important && info.age ? AGE_LABEL[info.age] : '', kind, info.trait ? ROLE_LABEL[info.trait] : '',
      rank.important && info.role && info.role !== 'lead' && info.role !== 'villain' ? ROLE_LABEL[info.role] : ''].filter(Boolean)
    const notes = [info.isLead ? '作品设定的主角' : '', rank.reason, info.explicit ? '性别按资料里填的' : ''].filter(Boolean)
    const why = parts.join(' · ') + (notes.length ? '（' + notes.join('，') + '）' : '')
    // 看不出性别，或普通配角：通用头像
    if (!info.gender || !rank.important) {
      result.set(person.id, { avatar: genericAvatars.find(item => item.era === era && item.gender === (info.gender || undefined))!, manual: false, important: rank.important,
        why: why + (info.gender ? '；用通用头像' : '；先用不分男女的通用头像'),
        hint: info.gender ? '' : `在「性别」里选男或女，或在「身份」里写上（如「少女」「父亲」），就会换成${rank.important ? '专属头像' : '分男女的通用头像'}。` })
      continue
    }
    const pinned = person.autoAvatarId ? portraitsById.get(person.autoAvatarId) : undefined
    if (pinned && fitsHard(pinned, info)) {
      result.set(person.id, { avatar: pinned.avatar, manual: false, important: true, why, hint: '' })
      continue
    }
    const groups = tiers(info)
    const seed = stableHash(person.id || person.name)
    let picked: CharacterAvatar | undefined
    for (const group of groups) {
      for (let k = 0; k < group.length && !picked; k++) { const { avatar } = group[(seed + k) % group.length]; if (!used.has(avatar.id)) picked = avatar }
      if (picked) break
    }
    const first = groups[0][seed % groups[0].length].avatar
    used.add((picked ||= first).id)
    result.set(person.id, { avatar: picked, manual: false, important: true, why: why + (picked !== first ? '；同类那张本书已有人用，换了一张' : ''), hint: '' })
  }
  return result
}

/** 只在事务副本上补记自动专属头像，通用头像和手动设置不保留记录。 */
export function pinAutoAvatars(book: AvatarBook, era: CharacterAvatarEra, onlyId?: string) {
  const matches = matchBookAvatars(book, era)
  for (const person of book.characters) {
    if (onlyId !== undefined && person.id !== onlyId) continue
    const id = dedicatedAutoAvatarId(matches.get(person.id)!)
    if (id === undefined) delete person.autoAvatarId
    else if (id !== person.autoAvatarId) person.autoAvatarId = id
  }
}
