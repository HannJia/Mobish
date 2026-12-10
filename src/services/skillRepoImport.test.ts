import { afterEach, describe, expect, it, vi } from 'vitest'
import JSZip from 'jszip'
import { mergeSkillInstructions, parseGithubUrl, readFolderSkills, readGithubSkills, readZipSkills } from './skillRepoImport'

const skillMd = (name: string) => `---\nname: ${name}\ndescription: ${name}的说明\n---\n\n# ${name}\n\n正文规则。`

describe('parseGithubUrl', () => {
  it('识别仓库首页、分支子目录和单个 SKILL.md 地址', () => {
    expect(parseGithubUrl('https://github.com/a/b')).toEqual({ owner: 'a', repo: 'b', dir: '' })
    expect(parseGithubUrl('github.com/a/b.git')).toEqual({ owner: 'a', repo: 'b', dir: '' })
    expect(parseGithubUrl('https://github.com/a/b/tree/main/skills/x')).toEqual({ owner: 'a', repo: 'b', ref: 'main', dir: 'skills/x/' })
    expect(parseGithubUrl('https://github.com/a/b/blob/dev/skills/x/SKILL.md')).toEqual({ owner: 'a', repo: 'b', ref: 'dev', dir: 'skills/x/' })
    expect(() => parseGithubUrl('https://gitlab.com/a/b')).toThrow('GitHub 仓库地址')
  })
})

describe('本机文件夹', () => {
  const file = (path: string, text: string) => Object.assign(new File([text], path.split('/').pop()!), { webkitRelativePath: path }) as File

  it('每个 SKILL.md 只带自己目录里的参考文件，脚本只列出不读内容', async () => {
    const found = await readFolderSkills([
      file('repo/README.md', '仓库说明'),
      file('repo/dialogue/SKILL.md', skillMd('对白')),
      file('repo/dialogue/references/examples.md', '﻿例句'),
      file('repo/dialogue/scripts/count.py', 'print(1)'),
      file('repo/dialogue/nested/SKILL.md', skillMd('嵌套')),
      file('repo/dialogue/nested/notes.txt', '嵌套参考'),
    ])
    expect(found.origin).toBe('repo')
    expect(found.skills.map(item => [item.path, item.skill.name])).toEqual([['repo/dialogue/SKILL.md', '对白'], ['repo/dialogue/nested/SKILL.md', '嵌套']])
    expect(found.skills[0].files).toEqual([
      { path: 'references/examples.md', kind: 'ref', text: '例句' },
      { path: 'scripts/count.py', kind: 'script', text: '' },
    ])
    expect(found.skills[1].files).toEqual([{ path: 'notes.txt', kind: 'ref', text: '嵌套参考' }])
    expect(mergeSkillInstructions(found.skills[0], new Set(['references/examples.md']))).toBe('# 对白\n\n正文规则。\n\n## 参考：references/examples.md\n\n例句')
  })

  it('没有 SKILL.md 时说明原因', async () => {
    await expect(readFolderSkills([file('repo/README.md', 'x')])).rejects.toThrow('没有找到 SKILL.md')
  })
})

describe('ZIP', () => {
  it('读出 GitHub 下载的 ZIP（外面套一层仓库名目录）', async () => {
    const zip = new JSZip()
    zip.file('skills-main/a/SKILL.md', skillMd('甲'))
    zip.file('skills-main/a/ref.md', '参考')
    const blob = await zip.generateAsync({ type: 'arraybuffer' })
    const found = await readZipSkills(new File([blob], 'skills-main.zip'))
    expect(found.origin).toBe('skills-main.zip')
    expect(found.skills[0]).toMatchObject({ path: 'skills-main/a/SKILL.md', files: [{ path: 'ref.md', kind: 'ref', text: '参考' }] })
  })

  it('不是 ZIP 时给出中文说明', async () => {
    await expect(readZipSkills(new File(['abc'], 'x.zip'))).rejects.toThrow('ZIP 打不开')
  })
})

describe('GitHub', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('地址带分支和子目录时只取子目录；没写分支时读默认分支', async () => {
    const fetch = vi.fn(async (url: string) => {
      if (url === 'https://api.github.com/repos/A/B') return Response.json({ default_branch: 'main' })
      if (url.endsWith('/git/trees/main?recursive=1')) return Response.json({ tree: [
        { path: 'skills/x/SKILL.md', type: 'blob', size: 50 },
        { path: 'other/SKILL.md', type: 'blob', size: 50 },
        { path: 'skills/x', type: 'tree' },
      ] })
      if (url.startsWith('https://raw.githubusercontent.com/A/B/main/') && url.endsWith('/SKILL.md')) return new Response(skillMd('乙'))
      return new Response('', { status: 404 })
    })
    vi.stubGlobal('fetch', fetch)
    const found = await readGithubSkills('https://github.com/A/B/tree/main/skills', new AbortController().signal)
    expect(found.origin).toBe('https://github.com/a/b/tree/main/skills')
    expect(found.skills.map(item => item.path)).toEqual(['skills/x/SKILL.md'])
    expect(fetch).not.toHaveBeenCalledWith('https://api.github.com/repos/A/B', expect.anything())
    const whole = await readGithubSkills('https://github.com/A/B', new AbortController().signal)
    expect(whole.skills.map(item => item.path)).toEqual(['other/SKILL.md', 'skills/x/SKILL.md'])
  })

  it('a skill imported from a non-default branch checks for updates on that branch', async () => {
    let name = '初版'
    const fetch = vi.fn(async (url: string) => {
      if (url.endsWith('/git/trees/writing%2Fv2?recursive=1')) {
        return Response.json({ tree: [{ path: '写作/对白/SKILL.md', type: 'blob', size: 50 }] })
      }
      if (url.startsWith('https://raw.githubusercontent.com/a/b/writing%2Fv2/')) return new Response(skillMd(name))
      throw new Error(`Unexpected URL ${url}`)
    })
    vi.stubGlobal('fetch', fetch)
    const { signal } = new AbortController()
    const original = await readGithubSkills('https://github.com/a/b/tree/writing%2Fv2/%E5%86%99%E4%BD%9C', signal)
    name = '新版'
    const updated = await readGithubSkills(original.origin, signal)
    expect(updated.origin).toBe(original.origin)
    expect(updated.skills[0]).toMatchObject({ path: original.skills[0].path, skill: { name: '新版' } })
  })

  it('连不上或被限流时引导改用 ZIP', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    await expect(readGithubSkills('https://github.com/a/b', new AbortController().signal)).rejects.toThrow('下载 ZIP')
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 403 })))
    await expect(readGithubSkills('https://github.com/a/b', new AbortController().signal)).rejects.toThrow('限制了访问次数')
  })
})
