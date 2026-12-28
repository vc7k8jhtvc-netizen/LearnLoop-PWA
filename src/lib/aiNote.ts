import { clipAiText } from './aiBudget'

export const AI_NOTE_MAX_CHARS = 12000

export interface AiNoteAppendResult {
  note: string
  appendedChars: number
  truncated: boolean
  fits: boolean
  reason?: 'empty' | 'no_space'
}

const AI_NOTE_HEADER = '【AI 笔记】\n'

/**
 * Appends an AI reply to a question note without silently truncating.
 * Returns the resulting note plus whether the reply was appended in full,
 * partially, or could not fit at all.
 */
export function appendAiReplyToNote(
  existingNote: string,
  reply: string,
  maxChars = AI_NOTE_MAX_CHARS,
): AiNoteAppendResult {
  const trimmedReply = reply.trim()
  if (!trimmedReply) {
    return { note: existingNote, appendedChars: 0, truncated: false, fits: false, reason: 'empty' }
  }

  const hasExistingNote = existingNote.trim().length > 0
  const separator = hasExistingNote ? '\n\n' : ''
  const prefix = hasExistingNote ? `${existingNote}${separator}` : ''
  const availableChars = maxChars - prefix.length - AI_NOTE_HEADER.length
  if (!Number.isFinite(availableChars) || availableChars < 1) {
    return { note: existingNote, appendedChars: 0, truncated: false, fits: false, reason: 'no_space' }
  }

  const fitsFully = trimmedReply.length <= availableChars
  const appendedText = fitsFully ? trimmedReply : clipAiText(trimmedReply, availableChars)
  const note = `${prefix}${AI_NOTE_HEADER}${appendedText}`
  return {
    note,
    appendedChars: separator.length + AI_NOTE_HEADER.length + appendedText.length,
    truncated: !fitsFully,
    fits: true,
  }
}
