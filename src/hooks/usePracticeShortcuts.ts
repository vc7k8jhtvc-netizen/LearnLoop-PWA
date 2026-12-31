import { useLayoutEffect, useRef } from 'preact/hooks'
import type { DisplayedOption } from '../lib/shuffle'

function hasHorizontallyScrollableAncestor(el: HTMLElement | null): boolean {
  let node: HTMLElement | null = el
  while (node) {
    if (node.scrollWidth > node.clientWidth + 4) {
      const overflowX = window.getComputedStyle(node).overflowX
      if (overflowX === 'auto' || overflowX === 'scroll') return true
    }
    node = node.parentElement
  }
  return false
}

export interface UsePracticeShortcutsOptions {
  blocked: boolean
  disableCharacterShortcuts: boolean
  isSettled: boolean
  hasActiveRun: boolean
  isStudyMode: boolean
  isRevealed: boolean
  isSubjective?: boolean
  hasCurrentQuestion: boolean
  currentIndex: number
  questionsLength: number
  displayedOptions: DisplayedOption[]
  hasSelected: boolean
  isTimedRun: boolean
  hasPrevQuestion?: boolean
  hasNextQuestion?: boolean
  onGoPrev?: () => void
  onGoNext?: () => void
  onGoToIndex: (index: number) => void
  onToggleFlag?: () => void
  onCheckStudyAnswer: () => void
  onSelectOption: (originalId: string) => void
  onExcludeOption: (originalId: string) => void
}

/**
 * Registers desktop keyboard shortcuts during a practice session while ignoring
 * IME composition, form inputs (except Ctrl/Cmd+Enter inside subjective answer box),
 * interactive elements on Enter, and open dialogs.
 */
export function usePracticeShortcuts(options: UsePracticeShortcutsOptions): void {
  const optionsRef = useRef(options)
  optionsRef.current = options

  useLayoutEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const opts = optionsRef.current
      if (e.isComposing || e.keyCode === 229 || e.repeat) return
      if (opts.blocked) return
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return
      const rawTarget = e.target
      const targetEl = rawTarget instanceof Element ? rawTarget : null
      const targetHtml = rawTarget instanceof HTMLElement ? rawTarget : null

      const isEditableTarget = Boolean(
        targetEl &&
        (targetEl.tagName === 'TEXTAREA' ||
          targetEl.tagName === 'INPUT' ||
          targetEl.tagName === 'SELECT' ||
          targetHtml?.isContentEditable),
      )
      const isSubjectiveTextarea = Boolean(
        targetHtml && targetHtml.tagName === 'TEXTAREA' && targetHtml.dataset.subjectiveAnswer === 'true',
      )

      // Allow Ctrl/Cmd+Enter on subjective study cards (inside answer textarea or outside other inputs)
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key === 'Enter' && (isSubjectiveTextarea || !isEditableTarget)) {
        if (opts.isSubjective && opts.isStudyMode && !opts.isSettled && opts.hasActiveRun && !opts.isRevealed) {
          e.preventDefault()
          opts.onCheckStudyAnswer()
          return
        }
        if (isSubjectiveTextarea) return
      }

      if (isEditableTarget) {
        return
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return

      if (e.key === 'ArrowLeft') {
        if (e.shiftKey || hasHorizontallyScrollableAncestor(targetHtml)) return
        if (opts.hasPrevQuestion ?? opts.currentIndex > 0) {
          e.preventDefault()
          if (opts.onGoPrev) opts.onGoPrev()
          else opts.onGoToIndex(opts.currentIndex - 1)
        }
        return
      }
      if (e.key === 'ArrowRight') {
        if (e.shiftKey || hasHorizontallyScrollableAncestor(targetHtml)) return
        if (opts.hasNextQuestion ?? opts.currentIndex < opts.questionsLength - 1) {
          e.preventDefault()
          if (opts.onGoNext) opts.onGoNext()
          else opts.onGoToIndex(opts.currentIndex + 1)
        }
        return
      }
      if (e.key === 'Enter' && !opts.isSettled && opts.hasActiveRun) {
        const interactiveSelector =
          'button, a, summary, [role="button"], [role="tab"], [role="checkbox"], [role="radio"], [role="switch"], [role="link"]'
        // Pointer clicks focus option buttons too; treat that focus as non-keyboard so Enter
        // still performs the global check/next action instead of activating the native button.
        const pointerFocusedOption = Boolean(targetEl?.closest('[data-pointer-focus="true"]'))
        if (
          !pointerFocusedOption &&
          targetEl &&
          (targetEl.matches(interactiveSelector) || targetEl.closest(interactiveSelector))
        ) {
          return
        }
        e.preventDefault()
        if (opts.isStudyMode && !opts.isRevealed && (opts.hasSelected || opts.isSubjective)) {
          opts.onCheckStudyAnswer()
        } else if (opts.hasNextQuestion ?? opts.currentIndex < opts.questionsLength - 1) {
          if (opts.onGoNext) opts.onGoNext()
          else opts.onGoToIndex(opts.currentIndex + 1)
        }
        return
      }

      if (opts.disableCharacterShortcuts) return
      if (e.shiftKey) {
        if (!opts.isTimedRun && !opts.isRevealed && opts.hasCurrentQuestion && !opts.isSubjective) {
          const match = opts.displayedOptions.find((d) => d.displayLetter === e.key.toUpperCase())
          if (match) {
            e.preventDefault()
            opts.onExcludeOption(match.originalId)
          }
        }
        return
      }
      if (e.key.toUpperCase() === 'F' && !opts.isSettled && opts.hasActiveRun && opts.hasCurrentQuestion) {
        e.preventDefault()
        opts.onToggleFlag?.()
        return
      }

      if (!opts.isRevealed && opts.hasCurrentQuestion && !opts.isSubjective) {
        const keyUpper = e.key.toUpperCase()
        const digitIdx = ['1', '2', '3', '4', '5'].indexOf(keyUpper)
        const match =
          digitIdx >= 0
            ? opts.displayedOptions[digitIdx]
            : opts.displayedOptions.find((d) => d.displayLetter === keyUpper)
        if (match) {
          e.preventDefault()
          opts.onSelectOption(match.originalId)
        }
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])
}
