// 从仓库导入写作技能：GitHub 地址、本机文件夹或 ZIP。找出其中所有的 SKILL.md，
// 连同同一目录下的参考文件（.md / .txt）一起读出来；脚本只列出，不读内容、不执行。
import { parseSkillMarkdown, type ParsedSkill } from './skillImport'

export interface RepoSkillFile { path: string; kind: 'ref' | 'script'; text: string }
export interface RepoSkill { path: string; skill: ParsedSkill; files: RepoSkillFile[] }
export interface RepoSkills { origin: string; skills: RepoSkill[]; skipped: number }
/** 导入后记在技能上的来源：GitHub 的来源可以「检查更新」 */
export interface SkillSource { origin: string; path: string }

const MAX_SKILLS = 50
const MAX_TEXT_BYTES = 200_000
const MAX_ZIP_BYTES = 30 * 1024 * 1024
const REF = /\.(md|markdown|txt)$/i
const LICENSE = /(^|\/)(LICENSE|LICENCE|COPYING)[^/]*$/i
const SCRIPT =/\.(py|js|mjs|cjs|ts|sh|bash|ps1|bat|cmd|rb|pl)$/i
const isSkillFile = (path: string) => /(^|\/)SKILL\.md$/i.test(path)
const dirOf = (path: string) => path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : ''

interface Entry { path: string; size: number; read: () => Promise<string> }
const BOM = new RegExp('^\\uFEFF')

/** 同时最多 n 个读取：GitHub 仓库可能有上百个参考文件 */
function limit(n: number) {
  let active = 0
  const queue: (() => void)[] = []
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= n) await new Promise<void>(resolve => queue.push(resolve))
    active++
    try { return await task() } finally { active--; queue.shift()?.() }
  }
}

/** 按目录归拢：每个 SKILL.md 带上它所在目录里（不跨进下一个 SKILL.md 的目录）的参考文件和脚本。 */
async function collect(entries: Entry[], origin: string): Promise<RepoSkills> {
  const skillFiles = entries.filter(entry => isSkillFile(entry.path)).sort((a, b) => a.path < b.path ? -1 : 1)
  if (!skillFiles.length) throw new Error('没有找到 SKILL.md。请确认地址或文件夹里有技能文件。')
  const dirs = skillFiles.map(entry => dirOf(entry.path))
  const owner = (path: string) => dirs.filter(dir => path.startsWith(dir)).sort((a, b) => b.length - a.length)[0]
  const read = limit(8)
  let skipped = 0
  const results = await Promise.all(skillFiles.slice(0, MAX_SKILLS).map(async (entry): Promise<RepoSkill | null> => {
    const dir = dirOf(entry.path)
    const body = await read(entry.read)
    let skill: ParsedSkill
    try { skill = parseSkillMarkdown(body, entry.path.split('/').slice(-2, -1)[0] || 'SKILL') } catch { skipped++; return null }
    const own = entries.filter(file => file !== entry && !isSkillFile(file.path) && owner(file.path) === dir)
    const files = await Promise.all(own.map(async (file): Promise<RepoSkillFile | null> => {
      const path = file.path.slice(dir.length)
      if (SCRIPT.test(path)) return { path, kind: 'script', text: '' }
      if (!REF.test(path) || LICENSE.test(path) || file.size > MAX_TEXT_BYTES) return null
      const text = (await read(file.read)).replace(BOM, '').trim()
      return text.length <= MAX_TEXT_BYTES ? { path, kind: 'ref', text } : null
    }))
    return { path: entry.path, skill, files: files.filter(file => file !== null).sort((a, b) => a.path < b.path ? -1 : 1) }
  }))
  const skills = results.filter(skill => skill !== null)
  if (!skills.length) throw new Error('找到的 SKILL.md 都没有正文，无法导入。')
  return { origin, skills, skipped: skipped + Math.max(0, skillFiles.length - MAX_SKILLS) }
}

/** 识别 github.com/作者/仓库，以及 /tree/分支/子目录、/blob/分支/路径/SKILL.md。 */
export function parseGithubUrl(input: string): { owner: string; repo: string; ref?: string; dir: string } {
  const match = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/(tree|blob)\/([^/]+)(?:\/(.*))?)?\/?$/i.exec(input.trim())
  if (!match) throw new Error('请填 GitHub 仓库地址，例如 https://github.com/作者/仓库')
  const [, owner, repo, kind, ref, rest = ''] = match
  const dir = kind === 'blob' ? dirOf(rest) : rest && !rest.endsWith('/') ? rest + '/' : rest
  return { owner, repo, ...(ref ? { ref: decodeURIComponent(ref) } : {}), dir: decodeURIComponent(dir) }
}

function githubOrigin(owner: string, repo: string, ref?: string, dir = ''): string {
  const root = `https://github.com/${owner.toLowerCase()}/${repo.toLowerCase()}`
  if (!ref) return root
  const subdirectory = dir.split('/').filter(Boolean).map(encodeURIComponent).join('/')
  return `${root}/tree/${encodeURIComponent(ref)}${subdirectory ? `/${subdirectory}` : ''}`
}

async function github(url: string, signal: AbortSignal): Promise<Response> {
  let response: Response
  try { response = await fetch(url, { signal, headers: url.startsWith('https://api.') ? { Accept: 'application/vnd.github+json' } : {} }) } catch (cause) {
    if (signal.aborted) throw cause
    throw new Error('连不上 GitHub。国内网络打不开时，可以在仓库页下载 ZIP，再从「本机文件夹或 ZIP」导入。')
  }
  if (response.status === 404) throw new Error('找不到这个仓库或分支。私有仓库读不到，请确认地址，或下载 ZIP 后从本机导入。')
  if (response.status === 403 || response.status === 429) throw new Error('GitHub 暂时限制了访问次数，请过一小时再试，或下载 ZIP 后从本机导入。')
  if (!response.ok) throw new Error(`GitHub 返回错误（${response.status}），请稍后再试。`)
  return response
}

export async function readGithubSkills(input: string, signal: AbortSignal): Promise<RepoSkills> {
  const { owner, repo, ref: given, dir } = parseGithubUrl(input)
  const api = `https://api.github.com/repos/${owner}/${repo}`
  const ref = given || (await (await github(api, signal)).json() as { default_branch: string }).default_branch
  const tree = await (await github(`${api}/git/trees/${encodeURIComponent(ref)}?recursive=1`, signal)).json() as { tree: { path: string; type: string; size?: number }[] }
  const raw = (path: string) => `https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(ref)}/${path.split('/').map(encodeURIComponent).join('/')}`
  const entries = tree.tree.filter(item => item.type === 'blob' && item.path.startsWith(dir))
    .map(item => ({ path: item.path, size: item.size ?? 0, read: async () => (await github(raw(item.path), signal)).text() }))
  return collect(entries, githubOrigin(owner, repo, given, dir))
}

export async function readZipSkills(file: File): Promise<RepoSkills> {
  if (file.size > MAX_ZIP_BYTES) throw new Error('ZIP 超过 30 MB。技能仓库一般很小，请确认选对了文件。')
  const JSZip = (await import('jszip')).default
  let zip: Awaited<ReturnType<typeof JSZip.loadAsync>>
  try { zip = await JSZip.loadAsync(await file.arrayBuffer()) } catch { throw new Error('这个 ZIP 打不开，请重新下载后再试。') }
  const entries = Object.values(zip.files).filter(item => !item.dir).map(item => ({
    path: item.name.replace(/\\/g, '/'),
    // 解压前不知道大小，读出来再按字数判断
    size: 0,
    read: () => item.async('string'),
  }))
  return collect(entries, file.name)
}

/** 本机文件夹：浏览器的「选择文件夹」给出带相对路径的文件列表 */
export async function readFolderSkills(files: readonly File[]): Promise<RepoSkills> {
  const entries = files.map(file => ({ path: (file.webkitRelativePath || file.name).replace(/\\/g, '/'), size: file.size, read: () => file.text() }))
  return collect(entries, files[0]?.webkitRelativePath.split('/')[0] || '本机文件夹')
}

/** 规则正文：SKILL.md 正文后面接上勾选的参考文件。 */
export function mergeSkillInstructions(skill: RepoSkill, picked: ReadonlySet<string>): string {
  return [skill.skill.instructions, ...skill.files.filter(file => file.kind === 'ref' && picked.has(file.path) && file.text)
    .map(file => `## 参考：${file.path}\n\n${file.text}`)].join('\n\n')
}
