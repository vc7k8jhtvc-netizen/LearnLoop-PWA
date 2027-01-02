export function isSafeRelativeDataPath(file) {
  if (typeof file !== 'string' || !file || file.trim() !== file) return false
  if (/[:\\#?%\u0000-\u001f\u007f]/u.test(file)) return false
  return file
    .replace(/^\.\//, '')
    .split('/')
    .every((part) => part !== '' && part !== '.' && part !== '..')
}

/** Strict allow-list for subject/lecture pack files served through the SW /data/ namespace. */
export function isSafePackDataPath(file) {
  if (!isSafeRelativeDataPath(file)) return false
  const clean = file.replace(/^\.\//, '')
  return /^data\/[a-z0-9_]+\.json$/.test(clean)
}

/** Strict allow-list for bundled question-bank images under data/images/. */
const DATA_IMAGE_PATH_RE = /^(?:\.\/)?data\/images\/[A-Za-z0-9_./-]+\.(?:webp|png|jpe?g|gif|svg|avif)$/i

export function isSafeDataImagePath(file) {
  return isSafeRelativeDataPath(file) && DATA_IMAGE_PATH_RE.test(file)
}

export const VALID_QUESTION_TYPES = new Set(['single_choice', 'multiple_choice', 'indefinite_choice', 'short_answer'])

export function isValidQuestionType(type) {
  return VALID_QUESTION_TYPES.has(type)
}

export function isAnswerSetSizeValid(type, size) {
  if (type === 'single_choice') return size === 1
  if (type === 'multiple_choice') return size >= 2
  if (type === 'indefinite_choice') return size >= 1
  if (type === 'short_answer') return size === 0
  return false
}

export function isValidHalfStepScore(value) {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= 0 &&
    Math.abs(value * 2 - Math.round(value * 2)) < 1e-6
  )
}
