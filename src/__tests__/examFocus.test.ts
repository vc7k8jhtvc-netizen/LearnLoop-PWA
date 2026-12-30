import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  FOCUS_SUBJECT_CODE,
  isSubjectEntryVisible,
  resolveFocusSubjectCode,
  selectVisibleSubjects,
} from '../lib/examFocus'
import { validateManifest } from '../lib/packLoader'
import { HOT_OTHER_SAFETY_SEARCH_KEYWORDS, getHotSearchKeywords, getSearchKeywordExample } from '../lib/search'

const DATA_DIR = path.resolve(__dirname, '../../public/data')
const manifest = validateManifest(JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'manifest.json'), 'utf-8')))
const ALL_SUBJECT_CODES = manifest.subjects.map((subject) => subject.code)

describe('2027 exam focus and subject visibility', () => {
  it('shows every subject by default, including the three fire-engineer subjects', () => {
    expect(FOCUS_SUBJECT_CODE).toBe('other_safety')
    expect(ALL_SUBJECT_CODES).toEqual(['fire_technical', 'fire_comprehensive', 'fire_case', 'other_safety'])
    expect(selectVisibleSubjects(manifest.subjects).map((subject) => subject.code)).toEqual(ALL_SUBJECT_CODES)
    expect(isSubjectEntryVisible('fire_technical')).toBe(true)
    expect(isSubjectEntryVisible('fire_comprehensive')).toBe(true)
    expect(isSubjectEntryVisible('fire_case')).toBe(true)
    expect(isSubjectEntryVisible('other_safety')).toBe(true)
  })

  it('filters only subjects hidden in settings and always keeps at least one subject visible', () => {
    const hidden = ['fire_technical', 'fire_case']
    expect(selectVisibleSubjects(manifest.subjects, hidden).map((subject) => subject.code)).toEqual([
      'fire_comprehensive',
      'other_safety',
    ])
    expect(isSubjectEntryVisible('fire_technical', hidden)).toBe(false)
    expect(isSubjectEntryVisible('fire_comprehensive', hidden)).toBe(true)
    expect(isSubjectEntryVisible('other_safety', new Set(hidden))).toBe(true)

    // Even an all-hidden configuration falls back to the first manifest subject.
    expect(selectVisibleSubjects(manifest.subjects, new Set(ALL_SUBJECT_CODES)).map((subject) => subject.code)).toEqual(
      ['fire_technical'],
    )
    expect(selectVisibleSubjects([], hidden)).toEqual([])
  })

  it('resolves a visible preferred subject, falling back to focus and then the first visible subject', () => {
    expect(resolveFocusSubjectCode(manifest.subjects)).toBe('other_safety')
    expect(resolveFocusSubjectCode(manifest.subjects, 'fire_case')).toBe('fire_case')
    expect(resolveFocusSubjectCode(manifest.subjects, 'other_safety')).toBe('other_safety')
    expect(resolveFocusSubjectCode(manifest.subjects, 'fire_case', ['fire_case'])).toBe('other_safety')
    expect(resolveFocusSubjectCode(manifest.subjects, 'fire_case', ['fire_case', 'other_safety'])).toBe(
      'fire_technical',
    )
    expect(resolveFocusSubjectCode([], 'fire_technical')).toBe('other_safety')
  })

  it('uses subject-aware hot search keywords', () => {
    expect(getHotSearchKeywords('other_safety')).toEqual(HOT_OTHER_SAFETY_SEARCH_KEYWORDS)
    expect(getHotSearchKeywords('fire_technical')).toContain('防火间距')
    expect(getSearchKeywordExample('other_safety')).toBe('有限空间 作业')
    expect(getSearchKeywordExample('fire_case')).toBe('防火间距 厂房')
  })
})
