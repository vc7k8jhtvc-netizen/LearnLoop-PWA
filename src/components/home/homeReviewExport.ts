import { buildCanonicalMistakeAnnotations } from '../../lib/mistakeAnnotations'
import { buildReviewPrompt, copyTextToClipboard, formatSingleQuestionBlock, sliceReviewBatch } from '../../lib/prompt'
import { isSubjectiveSettledItem, scoreQuestion } from '../../lib/scoring'
import type { CanonicalQuestionStat, MistakeAnnotation, Question, SubjectPack, SyncableProgress } from '../../types'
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

export async function copyHomeQuestionsForReview(
  ctx: HomeReviewExportContext,
  targetQuestions: readonly Question[],
  runTitle: string,
  scopeLabel: string,
  opts?: { batchIndex?: number; targetPack?: SubjectPack; template?: string },
): Promise<void> {
  const resolvedPack = opts?.targetPack ?? ctx.pack
  if (!resolvedPack || targetQuestions.length === 0) return
  const kpById = new Map(resolvedPack.knowledgePoints.map((k) => [k.id, k]))
  const subjectStats = ctx.statsBySubject?.[resolvedPack.subject.code] ?? ctx.stats
  const latestAttemptByCanonical = collectLatestAttemptMap(ctx.progress, resolvedPack.subject.code)
  const subjectAnnotations =
    resolvedPack === ctx.pack
      ? ctx.currentMistakeAnnotations
      : buildCanonicalMistakeAnnotations(resolvedPack, Object.values(ctx.progress.settledRuns))
  const { batch } = sliceReviewBatch(targetQuestions, opts?.batchIndex ?? 0, 30)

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
  const ok = await copyTextToClipboard(text)
  ctx.onNotify(
    ok ? `已复制 ${entries.length} 题 AI 复盘内容，粘贴给任意 AI 即可` : '复制失败，请检查浏览器剪贴板权限',
    ok ? 'success' : 'error',
  )
}

export async function copyHomeCrossSubjectSearchReview(
  ctx: Pick<HomeReviewExportContext, 'progress' | 'stats' | 'statsBySubject' | 'onNotify'>,
  hits: readonly CrossSubjectSearchHit[],
  runTitle: string,
  scopeLabel: string,
  opts?: { batchIndex?: number; template?: string },
): Promise<void> {
  if (hits.length === 0) return
  const { batch } = sliceReviewBatch(hits, opts?.batchIndex ?? 0, 30)
  const kpCache = new Map<string, Map<number, (typeof hits)[number]['pack']['knowledgePoints'][number]>>()
  const selectionCache = new Map<string, ReturnType<typeof collectLatestAttemptMap>>()
  const annotationCache = new Map<string, Map<number, MistakeAnnotation>>()
  const allSettledRuns = Object.values(ctx.progress.settledRuns)

  const blocks = batch.map((hit, idx) => {
    const code = hit.subjectCode
    let kpById = kpCache.get(code)
    if (!kpById) {
      kpById = new Map(hit.pack.knowledgePoints.map((k) => [k.id, k]))
      kpCache.set(code, kpById)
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
      return formatSingleQuestionBlock(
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
      )
    }
    const selected = latest?.selected ?? []
    const res = scoreQuestion(hit.question, selected)
    return formatSingleQuestionBlock(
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
  const ok = await copyTextToClipboard(text)
  ctx.onNotify(
    ok ? `已复制 ${batch.length} 题跨科 AI 复盘内容，粘贴给任意 AI 即可` : '复制失败，请检查浏览器剪贴板权限',
    ok ? 'success' : 'error',
  )
}
