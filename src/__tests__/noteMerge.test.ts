import { describe, expect, it } from 'vitest'
import {
  ACTIVE_RUN_NOTE_TAG,
  REVIEW_NOTE_TAG,
  extractCurrentRunNote,
  extractHistoricalNote,
  mergeActiveRunNoteIntoCanonicalNote,
  mergeReviewNoteIntoCanonicalNote,
} from '../lib/noteMerge'

describe('canonical note section merging', () => {
  it('keeps the first run note plain and only replaces the current run section afterwards', () => {
    expect(
      mergeActiveRunNoteIntoCanonicalNote({ existingCanonicalText: undefined, prevRunNote: '', nextRunNote: '本轮' }),
    ).toBe('本轮')
    expect(
      mergeActiveRunNoteIntoCanonicalNote({
        existingCanonicalText: '本轮',
        prevRunNote: '本轮',
        nextRunNote: '本轮修改',
      }),
    ).toBe('本轮修改')
    expect(
      mergeActiveRunNoteIntoCanonicalNote({
        existingCanonicalText: '本轮修改',
        prevRunNote: '本轮修改',
        nextRunNote: '',
      }),
    ).toBe('')
  })

  it('preserves historical notes while adding, editing, and clearing this round section', () => {
    const withRound = mergeActiveRunNoteIntoCanonicalNote({
      existingCanonicalText: '历史笔记',
      prevRunNote: '',
      nextRunNote: '本轮思路',
    })
    expect(withRound).toBe(`历史笔记\n${ACTIVE_RUN_NOTE_TAG} 本轮思路`)

    const edited = mergeActiveRunNoteIntoCanonicalNote({
      existingCanonicalText: withRound,
      prevRunNote: '本轮思路',
      nextRunNote: '本轮修改\n第二行',
    })
    expect(edited).toBe(`历史笔记\n${ACTIVE_RUN_NOTE_TAG} 本轮修改\n第二行`)

    const cleared = mergeActiveRunNoteIntoCanonicalNote({
      existingCanonicalText: edited,
      prevRunNote: '本轮修改\n第二行',
      nextRunNote: '',
    })
    expect(cleared).toBe('历史笔记')
    expect(
      mergeActiveRunNoteIntoCanonicalNote({
        existingCanonicalText: cleared,
        prevRunNote: '',
        nextRunNote: '',
      }),
    ).toBe('历史笔记')
  })

  it('merges settled review notes on top of tagged round notes without duplicating history', () => {
    const existing = `历史笔记\n${ACTIVE_RUN_NOTE_TAG} 本轮思路`
    const reviewed = mergeReviewNoteIntoCanonicalNote({
      existingCanonicalText: existing,
      originalNote: '本轮思路',
      nextReviewNote: '复盘A',
    })
    expect(reviewed).toBe(`${existing}\n${REVIEW_NOTE_TAG} 复盘A`)

    const edited = mergeReviewNoteIntoCanonicalNote({
      existingCanonicalText: reviewed,
      originalNote: '本轮思路',
      prevReviewNote: '复盘A',
      nextReviewNote: '复盘B',
    })
    expect(edited).toBe(`${existing}\n${REVIEW_NOTE_TAG} 复盘B`)

    const cleared = mergeReviewNoteIntoCanonicalNote({
      existingCanonicalText: edited,
      originalNote: '本轮思路',
      prevReviewNote: '复盘B',
      nextReviewNote: '',
    })
    expect(cleared).toBe(existing)
  })

  it('replaces or clears tagged sections at any position without duplicating old content', () => {
    const interleaved = `原始问题\n${REVIEW_NOTE_TAG} 旧复盘\n${ACTIVE_RUN_NOTE_TAG} 本轮思路`
    expect(
      mergeReviewNoteIntoCanonicalNote({
        existingCanonicalText: interleaved,
        originalNote: '本轮思路',
        prevReviewNote: '旧复盘',
        nextReviewNote: '新复盘',
      }),
    ).toBe(`原始问题\n${REVIEW_NOTE_TAG} 新复盘\n${ACTIVE_RUN_NOTE_TAG} 本轮思路`)
    expect(
      mergeReviewNoteIntoCanonicalNote({
        existingCanonicalText: interleaved,
        originalNote: '本轮思路',
        prevReviewNote: '旧复盘',
        nextReviewNote: '',
      }),
    ).toBe(`原始问题\n${ACTIVE_RUN_NOTE_TAG} 本轮思路`)

    const activeBeforeReview = `原始问题\n${ACTIVE_RUN_NOTE_TAG} 本轮思路\n${REVIEW_NOTE_TAG} 旧复盘`
    expect(
      mergeActiveRunNoteIntoCanonicalNote({
        existingCanonicalText: activeBeforeReview,
        prevRunNote: '本轮思路',
        nextRunNote: '新思路',
      }),
    ).toBe(`原始问题\n${ACTIVE_RUN_NOTE_TAG} 新思路\n${REVIEW_NOTE_TAG} 旧复盘`)
    expect(
      mergeActiveRunNoteIntoCanonicalNote({
        existingCanonicalText: activeBeforeReview,
        prevRunNote: '本轮思路',
        nextRunNote: '',
      }),
    ).toBe(`原始问题\n${REVIEW_NOTE_TAG} 旧复盘`)
  })

  it('extracts only the current round when re-entering a legacy draft storing the canonical note', () => {
    const canonical = `历史笔记\n${ACTIVE_RUN_NOTE_TAG} 本轮思路\n\n第二段`
    expect(extractCurrentRunNote(canonical, canonical)).toBe('本轮思路\n\n第二段')
    expect(extractCurrentRunNote('普通笔记', canonical)).toBe('普通笔记')
    expect(extractCurrentRunNote('', canonical)).toBe('')
  })

  it('excludes current round and review content from the historical note hint', () => {
    const canonical = `历史笔记\n${ACTIVE_RUN_NOTE_TAG} 本轮思路\n${REVIEW_NOTE_TAG} 复盘结论`
    expect(
      extractHistoricalNote(canonical, {
        currentOriginalNote: '本轮思路',
        currentReviewNote: '复盘结论',
      }),
    ).toBe('历史笔记')
    // Legacy unlabelled first-run note + review is not history either.
    expect(
      extractHistoricalNote(`本轮思路\n${REVIEW_NOTE_TAG} 复盘结论`, {
        currentOriginalNote: '本轮思路',
        currentReviewNote: '复盘结论',
      }),
    ).toBe('')
    expect(
      extractHistoricalNote(`更早笔记\n${REVIEW_NOTE_TAG} 复盘结论`, {
        currentOriginalNote: '本轮思路',
        currentReviewNote: '复盘结论',
      }),
    ).toBe('更早笔记')
    expect(extractHistoricalNote('本轮思路', { currentRunNote: '本轮思路' })).toBe('')
  })
})
