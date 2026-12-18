import { buildAiQuestionPrompt } from '../../lib/aiPrompts'
import type { AiProviderId } from '../../lib/aiConfig'
import type { CaseMaterial, KnowledgePoint } from '../../types'
import {
  type CollectPracticeReviewParams,
  buildSubjectiveGradingPromptText,
  collectPracticeReviewEntries,
} from './practiceReviewHelper'

type PracticeReviewContext = Omit<CollectPracticeReviewParams, 'scope'>

export interface PracticeSinglePromptParams {
  mode: 'explain' | 'mistake'
  subjectName: string
  runTitle: string
  kpById: Map<number, KnowledgePoint>
  caseMaterial?: CaseMaterial
  review: PracticeReviewContext
}

export function buildPracticeSingleAiPrompt({
  mode,
  subjectName,
  runTitle,
  kpById,
  caseMaterial,
  review,
}: PracticeSinglePromptParams): string {
  const { entries } = collectPracticeReviewEntries({ ...review, scope: 'single' })
  const entry = entries[0]
  if (!entry) throw new Error('未能构建本题内容，请返回后重试')
  return buildAiQuestionPrompt({
    mode,
    subjectName,
    runTitle,
    entry,
    kpById,
    ...(caseMaterial ? { caseMaterial } : {}),
  })
}

export interface PracticeGradingPromptParams {
  provider: AiProviderId
  subjectName: string
  runTitle: string
  kpById: Map<number, KnowledgePoint>
  caseMaterials?: readonly CaseMaterial[]
  runId: string
  review: PracticeReviewContext
}

export function buildPracticeSubjectiveGradingPrompt({
  provider,
  subjectName,
  runTitle,
  kpById,
  caseMaterials,
  runId,
  review,
}: PracticeGradingPromptParams): { prompt: string; expectedQuestionIds: number[] } {
  const built = buildSubjectiveGradingPromptText({
    ...review,
    subjectName,
    runTitle,
    kpById,
    caseMaterials,
    runId,
    directJson: provider === 'deepseek',
  })
  if (!built) throw new Error('当前没有可提交判分的主观题')
  return { prompt: built.prompt, expectedQuestionIds: built.expectedQuestionIds }
}
