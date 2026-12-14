import { buildCanonicalMistakeAnnotations } from '../../lib/mistakeAnnotations'
import {
  buildReviewPrompt,
  copyTextToClipboard,
  formatCaseMaterialBlock,
  formatSingleQuestionBlock,
  sliceReviewBatch,
} from '../../lib/prompt'
import { isSubjectiveSettledItem, scoreQuestion } from '../../lib/scoring'
import type {
  CanonicalQuestionStat,
  CaseMaterial,
  MistakeAnnotation,
  Question,
  SubjectPack,
  SyncableProgress,
} from '../../types'
import type { CrossSubjectSearchHit } from './search/searchShared'

function collectLatestAttemptMap(progress: SyncableProgress, subjectCode: string) {
  const latestByCanonical = new Map<
    number,
    {
      selected: string[]
      settledAt: number
      isSubjective: boolean
      item: SyncableProgress['settledRuns'][string]['items'][number]
    }
  >()
  for (const run of Object.values(progress.settledRuns)) {
    if (run.subjectCode !== subjectCode) continue
    for (const item of run.items) {
      const isSubj = isSubjectiveSettledItem(item)
      if (isSubj) {
        const hasSubjAttempt =
          Boolean(item.textAnswer?.trim()) || item.gradingStatus === 'self' || item.gradingStatus === 'ai_assisted'
        if (!hasSubjAttempt) continue
      } else if (item.selected.length === 0) {
        continue
      }
      const prev = latestByCanonical.get(item.canonicalId)
      if (!prev || run.settledAt >= prev.settledAt) {
        latestByCanonical.set(item.canonicalId, {
          selected: item.selected,
          settledAt: run.settledAt,
          isSubjective: isSubj,
          item,
        })
      }
    }
  }
  return latestByCanonical
}

export interface HomeReviewExportContext {
  pack: SubjectPack | null
  progress: SyncableProgress
  stats: Map<number, CanonicalQuestionStat>
  statsBySubject?: Record<string, Map<number, CanonicalQuestionStat>>
  currentMistakeAnnotations: Map<number, MistakeAnnotation>
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

export function buildHomeQuestionsReviewText(
  ctx: Omit<HomeReviewExportContext, 'onNotify'>,
  targetQuestions: readonly Question[],
  runTitle: string,
  scopeLabel: string,
  opts?: { batchIndex?: number; targetPack?: SubjectPack; template?: string },
): { text: string; count: number } | null {
  const resolvedPack = opts?.targetPack ?? ctx.pack
  if (!resolvedPack || targetQuestions.length === 0) return null
  const kpById = new Map(resolvedPack.knowledgePoints.map((k) => [k.id, k]))
  const subjectStats = ctx.statsBySubject?.[resolvedPack.subject.code] ?? ctx.stats
  const latestAttemptByCanonical = collectLatestAttemptMap(ctx.progress, resolvedPack.subject.code)
  const subjectAnnotations =
    resolvedPack === ctx.pack
      ? ctx.currentMistakeAnnotations
      : buildCanonicalMistakeAnnotations(resolvedPack, Object.values(ctx.progress.settledRuns))
  const { batch } = sliceReviewBatch(targetQuestions, opts?.batchIndex ?? 0, 30)
  if (batch.length === 0) return null

  const entries = batch.map((q: Question, idx: number) => {
    const latest = latestAttemptByCanonical.get(q.canonicalId)
    const note = ctx.progress.questionNotes[String(q.canonicalId)]?.text ?? ''
    const mistakeAnnotation = subjectAnnotations.get(q.canonicalId)
    if (q.type === 'short_answer' && latest?.isSubjective) {
      const it = latest.item
      return {
        index: (opts?.batchIndex ?? 0) * 30 + idx,
        question: q,
        selected: [],
        outcome: it.outcome,
        earnedScore: it.earnedScore,
        maxScore: it.maxScore,
        textAnswer: it.textAnswer ?? '',
        gradingStatus: it.gradingStatus ?? 'pending',
        ...(it.rubricScores ? { rubricScores: it.rubricScores } : {}),
        ...(it.manualScoreOverride !== undefined ? { manualScoreOverride: it.manualScoreOverride } : {}),
        ...(it.aiComment ? { aiComment: it.aiComment } : {}),
        note,
        ...(mistakeAnnotation ? { mistakeAnnotation } : {}),
        historyStat: subjectStats.get(q.canonicalId),
      }
    }
    const selected = latest?.selected ?? []
    const res = scoreQuestion(q, selected)
    return {
      index: (opts?.batchIndex ?? 0) * 30 + idx,
      question: q,
      selected,
      outcome: res.outcome,
      earnedScore: res.earnedScore,
      maxScore: res.maxScore,
      note,
      ...(mistakeAnnotation ? { mistakeAnnotation } : {}),
      historyStat: subjectStats.get(q.canonicalId),
    }
  })

  const text = buildReviewPrompt({
    subjectName: resolvedPack.subject.name,
    runTitle,
    entries,
    kpById,
    caseMaterials: resolvedPack.caseMaterials,
    template: opts?.template ?? ctx.progress.promptTemplate?.text,
    scopeLabel,
  })
  return { text, count: entries.length }
}

export async function copyHomeQuestionsForReview(
  ctx: HomeReviewExportContext,
  targetQuestions: readonly Question[],
  runTitle: string,
  scopeLabel: string,
  opts?: { batchIndex?: number; targetPack?: SubjectPack; template?: string },
): Promise<void> {
  const built = buildHomeQuestionsReviewText(ctx, targetQuestions, runTitle, scopeLabel, opts)
  if (!built) return
  const ok = await copyTextToClipboard(built.text)
  ctx.onNotify(
    ok ? `已复制 ${built.count} 题 AI 复盘内容，粘贴给任意 AI 即可` : '复制失败，请检查浏览器剪贴板权限',
    ok ? 'success' : 'error',
  )
}

export function buildHomeCrossSubjectSearchReviewText(
  ctx: Pick<HomeReviewExportContext, 'progress' | 'stats' | 'statsBySubject'>,
  hits: readonly CrossSubjectSearchHit[],
  runTitle: string,
  scopeLabel: string,
  opts?: { batchIndex?: number; template?: string },
): { text: string; count: number } | null {
  if (hits.length === 0) return null
  const { batch } = sliceReviewBatch(hits, opts?.batchIndex ?? 0, 30)
  if (batch.length === 0) return null
  const kpCache = new Map<string, Map<number, (typeof hits)[number]['pack']['knowledgePoints'][number]>>()
  const caseCache = new Map<string, Map<string, CaseMaterial>>()
  const emittedCaseKeys = new Set<string>()
  const selectionCache = new Map<string, ReturnType<typeof collectLatestAttemptMap>>()
  const annotationCache = new Map<string, Map<number, MistakeAnnotation>>()
  const allSettledRuns = Object.values(ctx.progress.settledRuns)

  const blocks: string[] = []
  batch.forEach((hit, idx) => {
    const code = hit.subjectCode
    let kpById = kpCache.get(code)
    if (!kpById) {
      kpById = new Map(hit.pack.knowledgePoints.map((k) => [k.id, k]))
      kpCache.set(code, kpById)
    }
    let caseById = caseCache.get(code)
    if (!caseById) {
      caseById = new Map((hit.pack.caseMaterials ?? []).map((cm) => [cm.id, cm]))
      caseCache.set(code, caseById)
    }
    const cid = hit.question.caseId
    if (cid) {
      const caseKey = `${code}:${cid}`
      if (!emittedCaseKeys.has(caseKey)) {
        const mat = caseById.get(cid)
        if (mat) {
          emittedCaseKeys.add(caseKey)
          blocks.push(formatCaseMaterialBlock(mat))
        }
      }
    }
    let latestMap = selectionCache.get(code)
    if (!latestMap) {
      latestMap = collectLatestAttemptMap(ctx.progress, code)
      selectionCache.set(code, latestMap)
    }
    let annMap = annotationCache.get(code)
    if (!annMap) {
      annMap = buildCanonicalMistakeAnnotations(hit.pack, allSettledRuns)
      annotationCache.set(code, annMap)
    }
    const subjectStats = ctx.statsBySubject?.[code] ?? ctx.stats
    const latest = latestMap.get(hit.question.canonicalId)
    const note = ctx.progress.questionNotes[String(hit.question.canonicalId)]?.text ?? ''
    const mistakeAnnotation = annMap.get(hit.question.canonicalId)
    if (hit.question.type === 'short_answer' && latest?.isSubjective) {
      const it = latest.item
      blocks.push(
        formatSingleQuestionBlock(
          {
            index: (opts?.batchIndex ?? 0) * 30 + idx,
            question: hit.question,
            selected: [],
            outcome: it.outcome,
            earnedScore: it.earnedScore,
            maxScore: it.maxScore,
            textAnswer: it.textAnswer ?? '',
            gradingStatus: it.gradingStatus ?? 'pending',
            ...(it.rubricScores ? { rubricScores: it.rubricScores } : {}),
            ...(it.manualScoreOverride !== undefined ? { manualScoreOverride: it.manualScoreOverride } : {}),
            ...(it.aiComment ? { aiComment: it.aiComment } : {}),
            note,
            ...(mistakeAnnotation ? { mistakeAnnotation } : {}),
            historyStat: subjectStats.get(hit.question.canonicalId),
          },
          kpById,
        ),
      )
      return
    }
    const selected = latest?.selected ?? []
    const res = scoreQuestion(hit.question, selected)
    blocks.push(
      formatSingleQuestionBlock(
        {
          index: (opts?.batchIndex ?? 0) * 30 + idx,
          question: hit.question,
          selected,
          outcome: res.outcome,
          earnedScore: res.earnedScore,
          maxScore: res.maxScore,
          note,
          ...(mistakeAnnotation ? { mistakeAnnotation } : {}),
          historyStat: subjectStats.get(hit.question.canonicalId),
        },
        kpById,
      ),
    )
  })

  const header = (opts?.template ?? ctx.progress.promptTemplate?.text ?? '').trim()
  const basePrompt = buildReviewPrompt({
    subjectName: Array.from(new Set(batch.map((h) => h.subjectShortName))).join(' + ') + '联查',
    runTitle,
    entries: [],
    kpById: new Map(),
    template: header,
    scopeLabel: `${scopeLabel}，实际复制 ${batch.length} 题`,
    entryCount: batch.length,
  }).trimEnd()

  const text = `${basePrompt}\n\n${blocks.join('\n\n---\n\n')}\n`
  return { text, count: batch.length }
}

export async function copyHomeCrossSubjectSearchReview(
  ctx: Pick<HomeReviewExportContext, 'progress' | 'stats' | 'statsBySubject' | 'onNotify'>,
  hits: readonly CrossSubjectSearchHit[],
  runTitle: string,
  scopeLabel: string,
  opts?: { batchIndex?: number; template?: string },
): Promise<void> {
  const built = buildHomeCrossSubjectSearchReviewText(ctx, hits, runTitle, scopeLabel, opts)
  if (!built) return
  const ok = await copyTextToClipboard(built.text)
  ctx.onNotify(
    ok ? `已复制 ${built.count} 题跨科 AI 复盘内容，粘贴给任意 AI 即可` : '复制失败，请检查浏览器剪贴板权限',
    ok ? 'success' : 'error',
  )
}
