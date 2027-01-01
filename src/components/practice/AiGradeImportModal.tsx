import { createPortal } from 'preact/compat'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { useFocusTrap } from '../../hooks/useFocusTrap'
import { useVisualViewportFit } from '../../hooks/useVisualViewportFit'
import {
  captureAiGradeVersionSnapshot,
  computeAnswerDigest,
  type AiGradeBinding,
  type AiGradeQuestionScore,
  type AiGradeVersionSnapshot,
} from '../../lib/aiGradeBinding'
import {
  buildAiGradingSchemaSnippet,
  findMissingAiGradeQuestionIds,
  parseAiGradePayload,
  type ParsedAiGradeItem,
} from '../../lib/aiGradeImport'
import { AiRequestError, getAiGradingMaxTokens, requestAiChat, type AiRequestErrorCode } from '../../lib/aiClient'
import { AI_PROVIDER_LABEL, isAiConfigReady, loadAiConfig } from '../../lib/aiConfig'
import { buildAiDeepSeekGradingSystemPrompt } from '../../lib/aiPrompts'
import { copyTextToClipboard } from '../../lib/clipboard'
import type { Question } from '../../types'
import { AlertTriangleIcon, CheckCircleIcon, SparklesIcon, XIcon } from '../Icons'
import '../../styles/practice-ai.css'

interface AiGradeImportModalProps {
  open: boolean
  autoStart?: boolean
  runId: string
  subjectName?: string
  questions: readonly Question[]
  allRunQuestions?: readonly Question[]
  answerTextByQid: ReadonlyMap<number, string>
  currentScoreByQid: ReadonlyMap<number, AiGradeQuestionScore>
  triggerEl: HTMLElement | null
  onClose: () => void
  onApply: (
    items: readonly ParsedAiGradeItem[],
    opts: { appendCommentToNote: boolean; gradingVersionSnapshot?: AiGradeVersionSnapshot },
  ) => void
  onBuildGradingPrompt?: () => Promise<{ prompt: string; expectedQuestionIds: number[] }>
  onOpenSettings?: () => void
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

function formatNum(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1)
}

/**
 * Focus-trapped dialog allowing learners to paste external AI grading JSON
 * (raw JSON, Markdown ```json block, or JSON embedded inside prose),
 * preview parsed scores/warnings, and backfill subjective grades offline.
 */
export function AiGradeImportModal({
  open,
  autoStart = false,
  runId,
  subjectName = '当前科目',
  questions,
  allRunQuestions,
  answerTextByQid,
  currentScoreByQid,
  triggerEl,
  onClose,
  onApply,
  onBuildGradingPrompt,
  onOpenSettings,
  onNotify,
}: AiGradeImportModalProps) {
  const stateQuestions = useMemo(
    () =>
      questions.filter(
        (question) => question.type === 'short_answer' && (answerTextByQid.get(question.id) ?? '').trim().length > 0,
      ),
    [questions, answerTextByQid],
  )
  const allRunQuestionsList = allRunQuestions ?? questions
  const [rawText, setRawText] = useState('')
  const [appendCommentToNote, setAppendCommentToNote] = useState(false)
  const [aiLoading, setAiLoading] = useState(false)
  const [aiAutoGradeIncomplete, setAiAutoGradeIncomplete] = useState(false)
  const [aiError, setAiError] = useState<{ message: string; code?: AiRequestErrorCode } | null>(null)
  const [aiModelLabel, setAiModelLabel] = useState('')
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const closeBtnRef = useRef<HTMLButtonElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const aiAbortRef = useRef<AbortController | null>(null)
  const aiSeqRef = useRef(0)
  const autoStartedRef = useRef(false)
  const runIdRef = useRef(runId)
  const questionsRef = useRef(stateQuestions)
  const allRunQuestionsRef = useRef(allRunQuestionsList)
  const currentGradeVersionsRef = useRef(currentScoreByQid)
  const capturedGradingSnapshotRef = useRef<AiGradeVersionSnapshot | null>(null)
  const snapshotRunIdRef = useRef(runId)
  const gradingPromptCacheRef = useRef<{ runId: string; targetSignature: string; prompt: string } | null>(null)
  const promptPrefetchSeqRef = useRef(0)
  const onBuildGradingPromptRef = useRef(onBuildGradingPrompt)
  runIdRef.current = runId
  questionsRef.current = stateQuestions
  allRunQuestionsRef.current = allRunQuestionsList
  currentGradeVersionsRef.current = currentScoreByQid
  onBuildGradingPromptRef.current = onBuildGradingPrompt
  if (snapshotRunIdRef.current !== runId) {
    snapshotRunIdRef.current = runId
    capturedGradingSnapshotRef.current = null
  }
  const viewportFit = useVisualViewportFit(open)

  useEffect(() => {
    if (!open) {
      setRawText('')
      setAppendCommentToNote(false)
      setAiLoading(false)
      setAiAutoGradeIncomplete(false)
      setAiError(null)
      setAiModelLabel('')
      autoStartedRef.current = false
      capturedGradingSnapshotRef.current = null
      aiSeqRef.current += 1
      aiAbortRef.current?.abort()
      aiAbortRef.current = null
    }
  }, [open])

  useEffect(() => {
    return () => {
      aiSeqRef.current += 1
      aiAbortRef.current?.abort()
      aiAbortRef.current = null
    }
  }, [])

  useFocusTrap({
    active: open,
    containerRef: dialogRef,
    initialFocusRef: autoStart ? closeBtnRef : textareaRef,
    triggerEl,
    onEscape: onClose,
  })

  const binding = useMemo<AiGradeBinding>(() => {
    const answerDigests = new Map<number, string>()
    for (const question of stateQuestions) {
      const text = answerTextByQid.get(question.id) ?? ''
      if (!text.trim()) continue
      answerDigests.set(question.id, computeAnswerDigest(text))
    }
    return { runId, answerDigests }
  }, [runId, stateQuestions, answerTextByQid])
  const bindingRef = useRef(binding)
  bindingRef.current = binding
  const targetSignature = useMemo(
    () =>
      Array.from(binding.answerDigests.entries())
        .sort(([a], [b]) => a - b)
        .map(([questionId, digest]) => `${questionId}:${digest}`)
        .join('|'),
    [binding],
  )
  const targetSignatureRef = useRef(targetSignature)
  targetSignatureRef.current = targetSignature

  function captureCurrentGradingSnapshot(): AiGradeVersionSnapshot {
    const snapshot = captureAiGradeVersionSnapshot(
      runIdRef.current,
      questionsRef.current.map((question) => question.id),
      currentGradeVersionsRef.current,
    )
    capturedGradingSnapshotRef.current = snapshot
    return snapshot
  }

  function ensurePasteGradingSnapshot(): void {
    if (!capturedGradingSnapshotRef.current) captureCurrentGradingSnapshot()
  }

  const parseResult = useMemo(() => {
    if (!open || !rawText.trim()) return null
    return parseAiGradePayload(rawText, stateQuestions, binding, { allQuestions: allRunQuestionsList })
  }, [open, rawText, stateQuestions, binding, allRunQuestionsList])

  const subjectiveCount = stateQuestions.length
  const hasGradableQuestions = subjectiveCount > 0
  const alreadyGradedCount = useMemo(
    () =>
      stateQuestions.reduce((count, q) => {
        const current = currentScoreByQid.get(q.id)
        return count + (current && current.gradingStatus && current.gradingStatus !== 'pending' ? 1 : 0)
      }, 0),
    [stateQuestions, currentScoreByQid],
  )

  function primeGradingPromptCache() {
    const builder = onBuildGradingPromptRef.current
    if (!open || !hasGradableQuestions || !builder) return
    if (
      gradingPromptCacheRef.current?.runId === runId &&
      gradingPromptCacheRef.current.targetSignature === targetSignatureRef.current
    ) {
      return
    }
    const startedRunId = runIdRef.current
    const startedSignature = targetSignatureRef.current
    const seq = ++promptPrefetchSeqRef.current
    void builder()
      .then(({ prompt }) => {
        if (
          seq !== promptPrefetchSeqRef.current ||
          runIdRef.current !== startedRunId ||
          targetSignatureRef.current !== startedSignature
        ) {
          return
        }
        gradingPromptCacheRef.current = { runId: startedRunId, targetSignature: startedSignature, prompt }
      })
      .catch(() => {
        // Prefetch failures are surfaced when the user explicitly requests the prompt.
      })
  }

  useEffect(() => {
    gradingPromptCacheRef.current = null
    promptPrefetchSeqRef.current += 1
    if (!open || !hasGradableQuestions || !onBuildGradingPromptRef.current) return
    primeGradingPromptCache()
    return () => {
      promptPrefetchSeqRef.current += 1
    }
    // The builder is read through a ref so identity churn does not restart prefetching.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, runId, hasGradableQuestions])

  const canConfirm = Boolean(
    !aiLoading &&
    !aiAutoGradeIncomplete &&
    !aiError &&
    parseResult &&
    parseResult.errors.length === 0 &&
    parseResult.items.length > 0,
  )

  async function handleAiAutoGrade() {
    if (aiLoading || !onBuildGradingPrompt || !hasGradableQuestions) return
    const startedRunId = runIdRef.current
    const startedTargetSignature = targetSignatureRef.current
    captureCurrentGradingSnapshot()
    const seq = ++aiSeqRef.current
    aiAbortRef.current?.abort()
    const controller = new AbortController()
    aiAbortRef.current = controller
    setAiLoading(true)
    setAiAutoGradeIncomplete(false)
    setAiError(null)
    setRawText('')
    try {
      const config = await loadAiConfig()
      if (seq !== aiSeqRef.current || runIdRef.current !== startedRunId) return
      if (!isAiConfigReady(config)) {
        setAiError({
          message: '尚未配置 AI 助手。请先在「设置 → AI 助手」填写模型名称与 API Key。',
          code: 'not_configured',
        })
        return
      }
      setAiModelLabel(`${AI_PROVIDER_LABEL} · ${config.model}`)
      const { prompt, expectedQuestionIds } = await onBuildGradingPrompt()
      if (seq !== aiSeqRef.current || controller.signal.aborted || runIdRef.current !== startedRunId) return
      gradingPromptCacheRef.current = {
        runId: startedRunId,
        targetSignature: startedTargetSignature,
        prompt,
      }
      const res = await requestAiChat(
        config,
        [
          { role: 'system', content: buildAiDeepSeekGradingSystemPrompt(subjectName) },
          { role: 'user', content: prompt },
        ],
        {
          maxTokens: getAiGradingMaxTokens(expectedQuestionIds.length, config.reasoningEffort),
          responseFormat: { type: 'json_object' as const },
          signal: controller.signal,
        },
      )
      if (seq !== aiSeqRef.current) return
      if (runIdRef.current !== startedRunId) {
        aiSeqRef.current += 1
        return
      }
      setRawText(res.text)
      const result = parseAiGradePayload(res.text, questionsRef.current, bindingRef.current, {
        allQuestions: allRunQuestionsRef.current,
      })
      const missingQuestionIds = findMissingAiGradeQuestionIds(expectedQuestionIds, result.items)
      const incompleteFinish = Boolean(res.finishReason && res.finishReason !== 'stop')
      const incomplete = result.errors.length > 0 || missingQuestionIds.length > 0 || incompleteFinish
      setAiAutoGradeIncomplete(incomplete)
      if (incomplete) {
        const details = [
          missingQuestionIds.length > 0
            ? `缺少 ${missingQuestionIds.length} 道题（${missingQuestionIds.join('、')}）`
            : '',
          res.finishReason === 'length' ? '模型输出达到 token 上限' : '',
          result.errors.length > 0 ? '返回内容未通过评分回执校验' : '',
          incompleteFinish && res.finishReason !== 'length' ? '模型未正常结束响应' : '',
        ].filter(Boolean)
        const message = `AI 自动批改结果不完整（${details.join('；')}），已阻止一键回填。可重试，或编辑 JSON 后按预览手动确认。`
        setAiError({ message, code: 'bad_response' })
        onNotify('AI 自动批改结果不完整，已阻止一键回填', 'error')
        return
      }
      setAiError(null)
      onNotify('AI 已返回评分结果，已自动生成解析预览，请核对后确认回填', 'success')
    } catch (err) {
      if (seq !== aiSeqRef.current) return
      if (err instanceof AiRequestError && err.code === 'aborted') return
      setAiError({
        message: err instanceof Error ? err.message : 'AI 自动批改失败，请稍后重试',
        ...(err instanceof AiRequestError ? { code: err.code } : {}),
      })
      onNotify('AI 自动批改未完成，请查看弹窗内提示', 'error')
    } finally {
      if (seq === aiSeqRef.current) setAiLoading(false)
    }
  }

  const handleAiAutoGradeRef = useRef(handleAiAutoGrade)
  handleAiAutoGradeRef.current = handleAiAutoGrade

  useEffect(() => {
    if (!open || !autoStart || !onBuildGradingPrompt || autoStartedRef.current || !hasGradableQuestions) return
    autoStartedRef.current = true
    void handleAiAutoGradeRef.current()
  }, [open, autoStart, onBuildGradingPrompt, hasGradableQuestions])

  async function handleCopySchema() {
    const snippet = buildAiGradingSchemaSnippet(stateQuestions, binding)
    const ok = await copyTextToClipboard(snippet)
    onNotify(
      ok ? '已复制 JSON 示例模板（含本轮 runId 与作答摘要）' : '复制失败，请检查剪贴板权限',
      ok ? 'success' : 'error',
    )
  }

  function handleCopyGradingPrompt() {
    if (aiLoading || !onBuildGradingPrompt) return
    if (!hasGradableQuestions) {
      onNotify('本轮没有已作答的主观题可批改，请先完成主观题作答或使用手动自评', 'error')
      return
    }
    const systemPrompt = buildAiDeepSeekGradingSystemPrompt(subjectName)
    captureCurrentGradingSnapshot()
    const notifyCopyResult = (ok: boolean) => {
      onNotify(
        ok ? '已复制本轮判分 Prompt，可发给外部 AI 后把回复粘贴回下方' : '复制失败，请检查剪贴板权限',
        ok ? 'success' : 'error',
      )
    }
    const cached = gradingPromptCacheRef.current
    if (cached && cached.runId === runId && cached.targetSignature === targetSignatureRef.current) {
      // Invoke the clipboard write synchronously inside the click gesture for iOS Safari.
      void copyTextToClipboard(`${systemPrompt}\n\n${cached.prompt}`).then(notifyCopyResult)
      return
    }
    const startedRunId = runIdRef.current
    const startedSignature = targetSignatureRef.current
    const seq = ++promptPrefetchSeqRef.current
    void onBuildGradingPrompt()
      .then(({ prompt }) => {
        if (
          seq === promptPrefetchSeqRef.current &&
          runIdRef.current === startedRunId &&
          targetSignatureRef.current === startedSignature
        ) {
          gradingPromptCacheRef.current = { runId: startedRunId, targetSignature: startedSignature, prompt }
        }
        return copyTextToClipboard(`${systemPrompt}\n\n${prompt}`)
      })
      .then(notifyCopyResult)
      .catch((err) => {
        onNotify(err instanceof Error ? err.message : '生成本轮判分 Prompt 失败，请重试', 'error')
      })
  }

  if (!open) return null
  const backdropStyle = viewportFit
    ? { top: `${viewportFit.top}px`, bottom: 'auto', height: `${viewportFit.height}px` }
    : undefined

  return createPortal(
    <div
      className="summaryBackdrop aiImportBackdrop"
      style={backdropStyle}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <section
        ref={dialogRef}
        className="summarySheet aiImportSheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ai-grade-import-title"
        aria-describedby="ai-grade-import-desc"
      >
        <div className="summaryContent">
          <header className="summaryHead">
            <div className="summaryHeadTop">
              <div>
                <span className="summaryEyebrow">{autoStart ? 'AI 自动批改' : 'AI 评分回填'}</span>
                <h2 id="ai-grade-import-title">{autoStart ? 'AI 主观题自动批改' : '导入 AI 主观题评分 JSON'}</h2>
              </div>
              <button
                ref={closeBtnRef}
                type="button"
                className="iconToolBtn sm"
                aria-label="关闭 AI 评分导入弹窗"
                onClick={onClose}
              >
                <XIcon size={16} />
              </button>
            </div>
            <p id="ai-grade-import-desc" className="summaryIntro">
              可直接点击「AI 自动批改」直连模型评分；也可先点「复制本轮判分 Prompt」发给外部 AI（ChatGPT / Gemini /
              Claude / DeepSeek 等），再将其完整回复粘贴回下方自动提取评分（本次含 {subjectiveCount} 道已作答主观题）。
            </p>
            <details className="aiImportTechDetails">
              <summary>手动 JSON 回填格式与校验规则</summary>
              <p>
                系统会自动提取回复中的 <code>```json</code> 代码块并校验要点分值。回执必须携带本轮 <code>runId</code>{' '}
                与各题 <code>answerDigest</code>（「复制本轮判分 Prompt」与「复制 JSON 格式示例」都会带出本轮 runId
                与各题 answerDigest）；旧轮次、重练同题或修改作答后的旧回执会被拒绝，避免误贴评分。
              </p>
            </details>
            <div className="aiImportHelperRow">
              {onBuildGradingPrompt && (
                <>
                  <button
                    type="button"
                    className="btn sm ai"
                    disabled={aiLoading || !hasGradableQuestions}
                    onClick={() => void handleAiAutoGrade()}
                  >
                    <SparklesIcon size={13} />
                    <span>{aiLoading ? 'AI 批改中…' : 'AI 自动批改'}</span>
                  </button>
                  <button
                    type="button"
                    className="btn sm ghost"
                    disabled={aiLoading || !hasGradableQuestions}
                    onPointerDown={() => primeGradingPromptCache()}
                    onClick={handleCopyGradingPrompt}
                  >
                    复制本轮判分 Prompt
                  </button>
                </>
              )}
              <button type="button" className="btn sm ghost" onClick={() => void handleCopySchema()}>
                复制 JSON 格式示例
              </button>
            </div>
          </header>

          <div className="summaryBody aiImportBody">
            {!hasGradableQuestions && (
              <div className="aiImportAlert warn" role="status">
                <div className="aiImportAlertHead">
                  <AlertTriangleIcon size={15} />
                  <strong>暂无可批改的主观题</strong>
                </div>
                <p>本轮没有已作答的主观题可批改，请先完成主观题作答或使用手动自评。</p>
              </div>
            )}
            {alreadyGradedCount > 0 && (
              <div className="aiImportAlert warn" role="status">
                <div className="aiImportAlertHead">
                  <AlertTriangleIcon size={15} />
                  <strong>覆盖提醒</strong>
                </div>
                <p>
                  {`本次 ${subjectiveCount} 道主观题中有 ${alreadyGradedCount} 道已有评分，确认回填会覆盖原评分${
                    alreadyGradedCount === subjectiveCount && subjectiveCount > 0
                      ? '（将重新批改全部已作答主观题）'
                      : ''
                  }`}
                </p>
              </div>
            )}
            {hasGradableQuestions && aiError && (
              <div className="aiImportAlert error" role="alert">
                <div className="aiImportAlertHead">
                  <AlertTriangleIcon size={15} />
                  <strong>AI 自动批改未完成</strong>
                </div>
                <p className="aiAssistantErrorText">{aiError.message}</p>
                <div className="aiAssistantErrorActions">
                  {aiError.code === 'not_configured' && onOpenSettings && (
                    <button type="button" className="btn sm soft" onClick={onOpenSettings}>
                      前往设置配置 AI 助手
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn sm soft"
                    disabled={aiLoading}
                    onClick={() => void handleAiAutoGrade()}
                  >
                    重试
                  </button>
                </div>
              </div>
            )}
            {hasGradableQuestions && aiModelLabel && !aiError && (
              <div className="aiImportModelHint" role="status">
                当前 AI 渠道：{aiModelLabel}
                {aiLoading ? ' · 正在批改…' : ''}
              </div>
            )}
            <label htmlFor="ai-grade-json-input" className="srOnly">
              粘贴 AI 返回的评分 JSON 内容
            </label>
            <textarea
              ref={textareaRef}
              id="ai-grade-json-input"
              className="aiImportTextarea"
              rows={7}
              value={rawText}
              readOnly={aiLoading}
              placeholder={
                '粘贴 AI 回复全文或 JSON，例如：\n{"runId":"<本轮 runId>","grades":[{"questionId":910025,"answerDigest":"<该题 answerDigest>","rubricScores":{"r1":1,"r2":0.5},"comment":"要点1准确"}]}'
              }
              onPaste={() => ensurePasteGradingSnapshot()}
              onInput={(e) => {
                const nextValue = (e.target as HTMLTextAreaElement).value
                if (!nextValue.trim()) {
                  capturedGradingSnapshotRef.current = null
                } else {
                  ensurePasteGradingSnapshot()
                }
                setRawText(nextValue)
                setAiAutoGradeIncomplete(false)
                setAiError(null)
              }}
            />

            <label className="aiImportCheckboxRow">
              <input
                type="checkbox"
                checked={appendCommentToNote}
                onChange={(e) => setAppendCommentToNote((e.target as HTMLInputElement).checked)}
              />
              <span>同时将 AI 评语追加到题目复盘笔记中</span>
            </label>

            <div className="aiImportFeedback">
              {parseResult && parseResult.errors.length > 0 && (
                <div className="aiImportAlert error" role="alert">
                  <div className="aiImportAlertHead">
                    <AlertTriangleIcon size={15} />
                    <strong>发现 {parseResult.errors.length} 处错误，已阻止回填</strong>
                  </div>
                  <ul>
                    {parseResult.errors.map((err, i) => (
                      <li key={i}>{err}</li>
                    ))}
                  </ul>
                </div>
              )}

              {parseResult && parseResult.warnings.length > 0 && (
                <div className="aiImportAlert warn" role="status">
                  <div className="aiImportAlertHead">
                    <AlertTriangleIcon size={15} />
                    <strong>提示</strong>
                  </div>
                  <ul>
                    {parseResult.warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}

              {parseResult && parseResult.items.length > 0 && (
                <div className="aiImportPreviewWrap">
                  <div className="aiImportPreviewHead">
                    <CheckCircleIcon size={15} />
                    <strong>可回填 {parseResult.items.length} 道主观题预览</strong>
                  </div>
                  <div className="aiImportTableScroll">
                    <table className="aiImportTable">
                      <thead>
                        <tr>
                          <th scope="col">题号</th>
                          <th scope="col">当前得分</th>
                          <th scope="col">回填后</th>
                          <th scope="col">评语 / 提醒</th>
                        </tr>
                      </thead>
                      <tbody>
                        {parseResult.items.map((item) => {
                          const prev = currentScoreByQid.get(item.questionId)
                          const prevLabel =
                            !prev || prev.gradingStatus === 'pending' || prev.earnedScore === undefined
                              ? '待评'
                              : `${formatNum(prev.earnedScore)} 分`
                          return (
                            <tr key={item.questionId}>
                              <td>
                                <div className="aiImportSource">{item.sourceLabel}</div>
                                <small className="aiImportQid">#{item.questionId}</small>
                              </td>
                              <td>{prevLabel}</td>
                              <td>
                                <strong className="aiImportNewScore">
                                  {formatNum(item.computedScore)} / {formatNum(item.maxScore)} 分
                                </strong>
                              </td>
                              <td>
                                {item.comment && <div className="aiImportComment">{item.comment}</div>}
                                {item.warnings.map((w, idx) => (
                                  <div key={idx} className="aiImportRowWarn">
                                    ⚠ {w}
                                  </div>
                                ))}
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        <footer className="summaryFooter">
          <button type="button" className="btn soft summaryBackEdit" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn primary summarySubmit"
            disabled={!canConfirm}
            onClick={() => {
              if (!parseResult || !canConfirm) return
              onApply(parseResult.items, {
                appendCommentToNote,
                ...(capturedGradingSnapshotRef.current
                  ? { gradingVersionSnapshot: capturedGradingSnapshotRef.current }
                  : {}),
              })
              onClose()
            }}
          >
            确认回填{parseResult && canConfirm ? `（${parseResult.items.length} 题）` : ''}
          </button>
        </footer>
      </section>
    </div>,
    document.body,
  )
}
