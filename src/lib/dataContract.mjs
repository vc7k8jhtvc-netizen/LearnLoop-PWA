export function isSafeRelativeDataPath(file) {
  if (typeof file !== 'string' || !file || file.trim() !== file) return false
  if (/[:\\#?%\u0000-\u001f\u007f]/u.test(file)) return false
  return file
    .replace(/^\.\//, '')
    .split('/')
    .every((part) => part !== '' && part !== '.' && part !== '..')
}

export function isAnswerSetSizeValid(type, size) {
  return type === 'single_choice' ? size === 1 : type === 'multiple_choice' && size >= 2
}
