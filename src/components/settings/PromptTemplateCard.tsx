import { useEffect, useRef, useState } from 'preact/hooks'
import { DEFAULT_PROMPT_TEMPLATE, PROMPT_PRESETS } from '../../lib/prompt'
import { SparklesIcon } from '../Icons'

interface Props {
  committedTemplate?: string
  onUpdatePromptTemplate: (text: string) => void
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void
}

/**
 * Settings section for choosing built-in AI review prompt presets or editing
 * and persisting a custom review prompt template.
 */
export function PromptTemplateCard({ committedTemplate, onUpdatePromptTemplate, onNotify }: Props) {
  const [promptDraft, setPromptDraft] = useState(committedTemplate ?? DEFAULT_PROMPT_TEMPLATE)
  const promptDirtyRef = useRef(false)

  function markPromptDirty(dirty: boolean) {
    promptDirtyRef.current = dirty
  }

  useEffect(() => {
    if (!promptDirtyRef.current) {
      setPromptDraft(committedTemplate ?? DEFAULT_PROMPT_TEMPLATE)
    }
  }, [committedTemplate])

  return (
    <section id="settings-review" className="sectionCard" tabIndex={-1} aria-labelledby="prompt-template-title">
      <div className="sectionTitleWithIcon">
        <SparklesIcon size={18} />
        <h2 id="prompt-template-title" className="sectionTitle">
          AI 复盘提示词模板
        </h2>
      </div>
      <p className="sectionSub">
        点击「AI 复盘」时自动附在错题、个人笔记与关联讲义之前，加密同步时也会随进度一并同步。
      </p>
      <div className="presetPills" role="group" aria-label="AI 复盘模板预设">
        {PROMPT_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className={`pillTab${promptDraft.trim() === preset.text.trim() ? ' active' : ''}`}
            title={preset.description}
            onClick={() => {
              setPromptDraft(preset.text)
              markPromptDirty(false)
              onUpdatePromptTemplate(preset.text)
              onNotify(`已切换为「${preset.label}」复盘模板`, 'success')
            }}
          >
            {preset.label}
          </button>
        ))}
      </div>
      <div className="fieldGroup">
        <textarea
          aria-label="AI 复盘提示词模板"
          className="noteTextarea promptTextarea"
          value={promptDraft}
          onInput={(e) => {
            const value = (e.target as HTMLTextAreaElement).value
            markPromptDirty(true)
            setPromptDraft(value)
          }}
        />
      </div>
      <div className="settingsActions">
        <button
          type="button"
          className="btn primary"
          onClick={() => {
            onUpdatePromptTemplate(promptDraft)
            markPromptDirty(false)
            onNotify('AI 复盘提示词模板已保存', 'success')
          }}
        >
          保存模板
        </button>
        <button
          type="button"
          className="btn ghost"
          onClick={() => {
            setPromptDraft(DEFAULT_PROMPT_TEMPLATE)
            markPromptDirty(false)
            onUpdatePromptTemplate(DEFAULT_PROMPT_TEMPLATE)
            onNotify('已恢复默认提示词模板', 'info')
          }}
        >
          恢复默认
        </button>
      </div>
    </section>
  )
}
