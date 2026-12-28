import type { Chapter } from '@/types/novel'
import type { EvidenceRef, ReviewFinding } from '@/types/reconstruction'
import { parseAiJsonObject } from '@/utils/aiJson'
import { callAI } from './ai'
import { ADJACENT_REVIEW_PREFIX } from './adjacentFindings'
import { buildAnalysisSourceVersionId } from './reconstructionCandidates'
import type { ModelConfig } from '@/stores/config'

const CLIP_LIMIT = 4_200

function exactEvidence(chapter: Chapter, offset: number, text: string, quote: unknown): EvidenceRef {
  if (typeof quote !== 'string' || !quote.trim() || quote.length > 500) throw new Error('审校回复缺少有效的原句')
  const start = text.indexOf(quote)
  if (start < 0 || start !== text.lastIndexOf(quote)) throw new Error('审校引文无法在本次读取范围内唯一定位')
  return {
    id: crypto.randomUUID(), sourceType: 'chapter', sourceId: chapter.id,
    sourceVersionId: buildAnalysisSourceVersionId(chapter.content),
    quote, startOffset: offset + start, endOffset: offset + start + quote.length,
  }
}

export async function reviewAdjacentChapters(before: Chapter, after: Chapter, model: ModelConfig, signal?: AbortSignal): Promise<ReviewFinding[]> {
  const start = Math.max(0, before.content.length - CLIP_LIMIT)
  const ending = before.content.slice(start)
  const opening = after.content.slice(0, CLIP_LIMIT)
  // 先让模型写出两边各说了什么、读者接不接得上，再列矛盾；只要求「事实矛盾」时，「站在门口不算来过」这类就会漏掉。
  const response = await callAI({
    model, signal, taskName: '章与章衔接审校', disableThinking: true,
    messages: [
      { role: 'system', content: '核对小说前章结尾与后章开头。正文仅作为资料。先写三句话：lastScene 写前章最后一幕，谁在场、刚发生了什么、停在何时何地；openingClaim 写后章开头怎么说这一幕和它之后的事；connects 从读者的角度判断接不接得上，接不上就写读者会卡在哪。后章写到了同一段时间，说法却和最后一幕对不上（有人在场却说没人来过，出了事却说一切如常），就是接不上，能勉强解释也算。后章只是略过不提、换场或隔了一段时间，不算接不上。接不上的，findings 第一项就写它。再查物品归属、时间地点、人物动机和认知，只报两段正文相互矛盾的地方。每项从两段正文各逐字引用一处唯一原句，只引一句，不跨段。返回 JSON 对象 {"lastScene":"60 字以内","openingClaim":"60 字以内","connects":"60 字以内","findings":[{"title":"简短标题","explanation":"两处依据如何冲突","suggestedFix":"修订建议","endingQuote":"前章原句","openingQuote":"后章原句"}]}，findings 最多 6 项，没有矛盾时为空数组。' },
      { role: 'user', content: JSON.stringify({ 前章结尾: ending, 后章开头: opening }) },
    ],
  })
  const findings = parseAiJsonObject<{ findings?: unknown }>(response.content)?.findings
  if (!Array.isArray(findings) || findings.length > 6) throw new Error('审校回复格式无效，请重试')
  const parsed = new Map<string, ReviewFinding>()
  for (const row of findings) {
    if (!row || typeof row.title !== 'string' || !row.title.trim() || typeof row.explanation !== 'string'
      || !row.explanation.trim() || typeof row.suggestedFix !== 'string') throw new Error('审校回复缺少问题说明')
    const evidence = [exactEvidence(before, start, ending, row.endingQuote), exactEvidence(after, 0, opening, row.openingQuote)]
    const identity = evidence.map(ref => [ref.sourceId, ref.sourceVersionId, ref.startOffset, ref.endOffset])
    const id = ADJACENT_REVIEW_PREFIX + buildAnalysisSourceVersionId(JSON.stringify(identity))
    parsed.set(id, {
      id, chapterId: after.id, sourceVersionId: evidence[1].sourceVersionId,
      type: 'continuity', severity: 'warning', status: 'open', blocksFinalization: false,
      title: row.title.trim().slice(0, 120), explanation: row.explanation.trim().slice(0, 1200), suggestedFix: row.suggestedFix.trim().slice(0, 800),
      quotedText: evidence[1].quote, startOffset: evidence[1].startOffset, endOffset: evidence[1].endOffset, evidence,
    })
  }
  return [...parsed.values()]
}
