import { describe, expect, it } from 'vitest'
import { useVisualViewportFit } from '../hooks/useVisualViewportFit'
import { AI_REASONING_EFFORT_OPTIONS, createEmptyAiConfig } from '../lib/aiConfig'
import { AI_NOTE_MAX_CHARS, appendAiReplyToNote } from '../lib/aiNote'
import { installMiniDom, renderHook } from './helpers/miniDom'

function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true
      i += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

describe('appendAiReplyToNote', () => {
  it('appends a full trimmed reply with the AI note header', () => {
    expect(AI_NOTE_MAX_CHARS).toBe(12000)

    const emptyNote = appendAiReplyToNote('', '  第一段讲解  ')
    expect(emptyNote).toEqual({
      note: '【AI 笔记】\n第一段讲解',
      appendedChars: '【AI 笔记】\n第一段讲解'.length,
      truncated: false,
      fits: true,
    })

    const existingNote = '已有笔记'
    const combinedResult = appendAiReplyToNote(existingNote, '补充')
    expect(combinedResult.note).toBe('已有笔记\n\n【AI 笔记】\n补充')
    expect(combinedResult.appendedChars).toBe(combinedResult.note.length - existingNote.length)
    expect(combinedResult).toMatchObject({ fits: true, truncated: false })

    const whitespaceOnly = appendAiReplyToNote('   ', '补充', 13)
    expect(whitespaceOnly.note).toBe('【AI 笔记】\n补充')
    expect(whitespaceOnly.appendedChars).toBe('【AI 笔记】\n补充'.length)
    expect(whitespaceOnly).toMatchObject({ fits: true, truncated: false })
  })

  it('truncates partially fitting replies within maxChars and keeps surrogate pairs intact', () => {
    const reply = '😀abcdefghijklmnopqrstuvwxyz'
    const maxChars = 12
    const result = appendAiReplyToNote('', reply, maxChars)
    expect(result.fits).toBe(true)
    expect(result.truncated).toBe(true)
    expect(result.reason).toBeUndefined()
    expect(result.note.length).toBeLessThanOrEqual(maxChars)
    expect(result.note.startsWith('【AI 笔记】\n')).toBe(true)
    expect(result.note.endsWith('…')).toBe(true)
    expect(result.appendedChars).toBe(result.note.length)
    expect(hasLoneSurrogate(result.note)).toBe(false)

    const tightCut = appendAiReplyToNote('', '😀abcdefgh', 10)
    expect(tightCut.note.length).toBeLessThanOrEqual(10)
    expect(tightCut.truncated).toBe(true)
    expect(hasLoneSurrogate(tightCut.note)).toBe(false)
  })

  it('refuses with no_space when the header and one body character cannot fit', () => {
    const existingNote = 'x'.repeat(20)
    const result = appendAiReplyToNote(existingNote, '新回复', 20)
    expect(result).toEqual({
      note: existingNote,
      appendedChars: 0,
      truncated: false,
      fits: false,
      reason: 'no_space',
    })

    const headerOnly = appendAiReplyToNote('', 'abc', '【AI 笔记】\n'.length)
    expect(headerOnly).toMatchObject({
      note: '',
      appendedChars: 0,
      fits: false,
      reason: 'no_space',
    })
    expect(headerOnly.truncated).toBe(false)
  })

  it('ignores blank replies without touching the note', () => {
    const existingNote = '已有笔记'
    const result = appendAiReplyToNote(existingNote, '  \n\t ')
    expect(result).toEqual({
      note: existingNote,
      appendedChars: 0,
      truncated: false,
      fits: false,
      reason: 'empty',
    })
  })
})

describe('AI assistant defaults', () => {
  it('defaults to high reasoning effort and visible citations', () => {
    const config = createEmptyAiConfig()
    expect(config.reasoningEffort).toBe('high')
    expect(config.showCitations).toBe(true)
    expect(config.temperature).toBe(0.3)

    const labels = Object.fromEntries(AI_REASONING_EFFORT_OPTIONS.map((option) => [option.id, option.label]))
    expect(labels).toEqual({
      none: '关闭',
      low: '低',
      high: '高（默认）',
      max: '最高',
    })
  })
})

describe('useVisualViewportFit', () => {
  it('reports the visible viewport on a keyboard-sized shrink and clears listeners on disable', () => {
    const dom = installMiniDom()
    try {
      const listeners = new Map<string, Set<() => void>>()
      const viewport = {
        scale: 1,
        height: 844,
        offsetTop: 0,
        addEventListener: (type: string, fn: () => void) => {
          const set = listeners.get(type) ?? new Set<() => void>()
          set.add(fn)
          listeners.set(type, set)
        },
        removeEventListener: (type: string, fn: () => void) => {
          listeners.get(type)?.delete(fn)
        },
      }
      dom.window.visualViewport = viewport
      const hook = renderHook((enabled: boolean) => useVisualViewportFit(enabled), true as boolean, dom)
      expect(hook.result.current).toBeNull()
      expect(listeners.get('resize')?.size).toBe(1)
      expect(listeners.get('scroll')?.size).toBe(1)

      viewport.height = 520
      viewport.offsetTop = 36
      for (const fn of listeners.get('resize') ?? []) fn()
      expect(hook.result.current).toEqual({ height: 520, top: 36 })

      viewport.scale = 1.2
      for (const fn of listeners.get('scroll') ?? []) fn()
      expect(hook.result.current).toBeNull()

      viewport.scale = 1
      viewport.height = 780
      viewport.offsetTop = 0
      for (const fn of listeners.get('resize') ?? []) fn()
      expect(hook.result.current).toBeNull()

      hook.rerender(false)
      expect(hook.result.current).toBeNull()
      expect(listeners.get('resize')?.size).toBe(0)
      expect(listeners.get('scroll')?.size).toBe(0)
      hook.unmount()
    } finally {
      dom.teardown()
    }
  })

  it('returns null when visualViewport is missing or lacks event listeners', () => {
    const dom = installMiniDom()
    try {
      dom.window.visualViewport = undefined
      const missing = renderHook((enabled: boolean) => useVisualViewportFit(enabled), true as boolean, dom)
      expect(missing.result.current).toBeNull()
      missing.unmount()

      dom.window.visualViewport = { scale: 1, height: 400 }
      const noListeners = renderHook((enabled: boolean) => useVisualViewportFit(enabled), true as boolean, dom)
      expect(noListeners.result.current).toBeNull()
      noListeners.unmount()
    } finally {
      dom.teardown()
    }
  })
})
