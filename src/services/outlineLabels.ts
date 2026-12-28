import type { Volume } from '@/types/novel'
import type { StoryContract } from '@/types/reconstruction'
import { parseVolumesFromText, normalizeVolumeTitle, volumeNumber } from './volumeParsing'

export const outlineFields = {
  title: '书名', genre: '类型', audience: '目标读者', pacingDirection: '篇幅与节奏',
  styleDirection: '视角与文风', coreTheme: '主题', readerPromise: '读者承诺',
  protagonistPremise: '主角', protagonistGoal: '主角目标', centralConflict: '主线冲突',
  romanceDirection: '感情线', worldRules: '世界规则', endingDirection: '结局方向', premise: '故事主线',
}
export type OutlineKey = keyof typeof outlineFields
export type OutlineFields = Record<OutlineKey, string>
export const fieldKeys = Object.keys(outlineFields) as OutlineKey[]
const aliases = new Map<string, OutlineKey>([
  ['推荐书名', 'title'], ['作品名称', 'title'], ['题材', 'genre'], ['作品类型', 'genre'], ['读者', 'audience'],
  ['文风', 'styleDirection'], ['风格', 'styleDirection'], ['篇幅', 'pacingDirection'], ['节奏', 'pacingDirection'],
  ['核心主题', 'coreTheme'], ['主人公', 'protagonistPremise'], ['主角设定', 'protagonistPremise'],
  ['核心冲突', 'centralConflict'], ['冲突', 'centralConflict'], ['主要矛盾', 'centralConflict'],
  ['结局', 'endingDirection'], ['最终结局', 'endingDirection'], ['世界观', 'worldRules'],
  ['小说简介', 'premise'], ['简介', 'premise'], ['主线', 'premise'], ['主线剧情走向', 'premise'],
  ['故事梗概', 'premise'], ['一句话概括', 'premise'], ['梗概', 'premise'],
])
for (const key of fieldKeys) aliases.set(outlineFields[key], key)

export interface QuickChapter { title: string; objective: string; index: number; volume: number }
export interface OutlineScan {
  fields: Partial<OutlineFields>
  volumes: Volume[]
  chapters: QuickChapter[]
  opening: string
  synopsis: string
  logline: string
}

const listMarker = /^(?:[-+*]\s+|\d+[.．、)]\s*|[①-⑳]\s*)/
const chapterHeading = /^第\s*([零〇一二两三四五六七八九十百千\d]+)\s*[章节回]\s*[：:、.．-]?\s*(.*)$/

function outlineLine(raw: string) {
  return raw.trim().replace(/^#{1,6}\s*|^[-+*]\s+/, '').replace(/\*\*|__/g, '').trim()
}

// 分卷解析保留了整卷章纲，骨架只需要第一章之前的说明。
export function volumeIntroduction(summary: string) {
  const lines = summary.split('\n')
  const first = lines.findIndex(line => chapterHeading.test(outlineLine(line)))
  return first < 0 ? summary : lines.slice(0, first).join('\n').trim()
}

export function scanOutline(source: string): OutlineScan {
  const fields: Partial<OutlineFields> = {}
  // 创书单独按章号计算各卷章数，保留跳号和重新编号。
  const volumes = parseVolumesFromText(source, undefined, false)
  const chapters: QuickChapter[] = []
  let volume = -1
  let current: QuickChapter | undefined
  let pending: { key: OutlineKey; name: string; value: string; inline: boolean } | undefined
  let opening = ''
  let synopsis = ''
  let logline = ''

  function finishField() {
    if (pending?.value) {
      const { key, name, value } = pending
      fields[key] ||= value
      // 快速创书沿用先出现的主线，骨架则分开使用简介和一句话。
      if (name === '一句话概括') logline ||= value
      else if (key === 'premise') synopsis ||= value
    }
    pending = undefined
  }

  for (const raw of source.split(/\r?\n/)) {
    const line = outlineLine(raw)
    if (!line) {
      if (pending?.inline) finishField()
      continue
    }
    const label = /^(?:【([^】]{1,12})】|([^：:]{1,12})(?=[：:]|$))[：:]?\s*(.*)$/.exec(line)
    if (label) {
      const name = (label[1] || label[2]).trim()
      const key = aliases.get(name)
      if (key) {
        finishField()
        current = undefined
        pending = { key, name, value: label[3].trim().slice(0, 1200), inline: !!label[3] }
        continue
      }
    }
    const isVolume = line.length < 240 && normalizeVolumeTitle(line).sourceVolumeNumber !== undefined
    const heading = chapterHeading.exec(line)
    const markdown = raw.trimStart().startsWith('#')
    if (pending && !isVolume && !heading && !markdown && !/^(?:【[^】]+】|[^：:]+[：:])/.test(line)
      && (!pending.inline || listMarker.test(raw.trimStart()))) {
      pending.value = (pending.value + '\n' + line).trim().slice(0, 1200)
      continue
    }
    finishField()
    if (isVolume) {
      volume = Math.min(volume + 1, volumes.length - 1)
      current = undefined
    } else if (heading) {
      const owner = Math.max(0, volume)
      const ordinal = volumeNumber(heading[1])
      const [name, ...body] = heading[2].split(/[：:]/)
      current = { title: name.trim() || '第' + heading[1] + '章', objective: body.join('：').trim(),
        index: ordinal ? ordinal - 1 : chapters.length, volume: owner }
      chapters.push(current)
    } else if (markdown) {
      current = undefined
    } else if (current) {
      if (current.objective.length < 1200) current.objective = (current.objective + '\n' + line).trim().slice(0, 1200)
    } else if (!opening && !/^《[^》]+》$/.test(line)) opening = line
  }
  finishField()
  const title = fields.title || source.match(/^[ \t]*(?:#+[ \t]*)?《([^》\n]{1,100})》/m)?.[1]
  if (title) fields.title = title.replace(/^《([^》]+)》$/, '$1')
  return { fields, volumes, chapters, opening, synopsis, logline }
}

/** 大纲里能直接填进作品契约的内容；没写的不出现。 */
export function contractFieldsFromOutline(source: string): Partial<StoryContract> {
  const { title: _title, premise: _premise, worldRules, ...fields } = scanOutline(source).fields
  if (!worldRules) return fields
  return { ...fields, worldRules: worldRules.split(/[\n；;]/).map(item => item.trim().replace(listMarker, '')).filter(Boolean).slice(0, 20) }
}
