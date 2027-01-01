export const QUESTION_NOTICE_LEVELS = Object.freeze([
  'resolved_update',
  'historical_only',
  'source_pending',
  'verification_pending',
  'answer_disputed',
  'substantive_issue',
])
const QUESTION_NOTICE_LEVEL_SET = new Set(QUESTION_NOTICE_LEVELS)
const BLOCKING_QUESTION_NOTICE_LEVEL_SET = new Set([
  'source_pending',
  'verification_pending',
  'answer_disputed',
  'substantive_issue',
])

const NOTICE_RISK_SEMANTICS_RE =
  /(?:答案(?:将|会|可能)?(?:发生)?变化|答案(?:有误|错误|不唯一|冲突|存疑)|双解|(?:请|待|需|建议|应)[^。；\n]{0,20}(?:复核|核对)|存在(?:一定)?争议|不能直接沿用|不再准确|不再稳妥|保留原(?:真题|题库)?答案|历史原卷口径)/
const NOTICE_ACTIVE_UNRESOLVED_SEMANTICS_RE =
  /(?:答案(?:将|会|可能)(?:发生)?变化|(?:请|待|需|建议|应)[^。；\n]{0,20}(?:复核|核对)|存在(?:一定)?争议|双解风险|不能直接沿用|不再准确|不再稳妥|保留原(?:真题|题库)?答案|历史原卷口径|均不再准确|需重新设置)/
const NOTICE_RESOLVED_SEMANTICS_RE =
  /(?:已(?:按.{0,24})?(?:复核|修订|更新|修正|订正|校订|勘误|补全|确认)|答案(?:保持|维持)?不变|答案仍(?:为|是|选)|仍选|原答案.{0,12}(?:不变|有效|正确)|本题答案(?:为|是|选)|核心结论未变|结论不变|已澄清|已恢复原真题解析)/

export function isValidQuestionNoticeLevel(level) {
  return typeof level === 'string' && QUESTION_NOTICE_LEVEL_SET.has(level)
}

export function isBlockingQuestionNoticeLevel(level) {
  return typeof level === 'string' && BLOCKING_QUESTION_NOTICE_LEVEL_SET.has(level)
}

export function getQuestionNoticeSemanticViolation({ level, text, hasAcceptedAnswerSets = false, isolated = false }) {
  if (!isValidQuestionNoticeLevel(level)) {
    return `notice level 不受支持：${String(level)}`
  }
  // Issue markers are visible risk labels, not a quarantine mechanism. They may
  // remain available in the normal pool; callers still retain the optional
  // `isolated` field for other workflows.
  if (isBlockingQuestionNoticeLevel(level)) return null
  const normalizedText = String(text ?? '')
  if (isolated || !NOTICE_RISK_SEMANTICS_RE.test(normalizedText)) return null

  const resolvedByAcceptedSets = hasAcceptedAnswerSets === true
  const resolvedByText =
    level === 'resolved_update' &&
    NOTICE_RESOLVED_SEMANTICS_RE.test(normalizedText) &&
    !NOTICE_ACTIVE_UNRESOLVED_SEMANTICS_RE.test(normalizedText)
  if (resolvedByAcceptedSets || resolvedByText) return null

  return 'notice 含未解决答案语义，应改为 verification_pending/answer_disputed/substantive_issue，或标记为 resolved_update 并写明已修订结论，或配置 acceptedAnswerSets'
}

export const RUBRIC_MIN_TEXT_LENGTH = 10
const GENERIC_RUBRIC_TEXT_RE =
  /^(?:不符合要求|不符合|不正确|错误|其他|其余|以上皆非|酌情给分|答对即可|无|略)[。．.!！]*$/

export function isValidRubricText(text) {
  if (typeof text !== 'string') return false
  const trimmed = text.trim()
  return trimmed.length >= RUBRIC_MIN_TEXT_LENGTH && !GENERIC_RUBRIC_TEXT_RE.test(trimmed)
}

function normalizeRubricComparisonText(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, '')
}

export function hasConsistentRubricKeywords(text, keywords) {
  if (keywords === undefined) return true
  if (!Array.isArray(keywords) || keywords.length === 0) return false
  const normalizedText = normalizeRubricComparisonText(text)
  const seen = new Set()
  for (const keyword of keywords) {
    if (typeof keyword !== 'string' || !keyword.trim()) return false
    const normalizedKeyword = normalizeRubricComparisonText(keyword)
    if (!normalizedKeyword || seen.has(normalizedKeyword) || !normalizedText.includes(normalizedKeyword)) return false
    seen.add(normalizedKeyword)
  }
  return true
}
