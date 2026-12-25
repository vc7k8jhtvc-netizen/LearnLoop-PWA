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

describe('2027 exam focus and subject visibility', () => {
  it('hides the three fire-engineer entries and resolves every fallback to other safety', () => {
    expect(FOCUS_SUBJECT_CODE).toBe('other_safety')
    expect(selectVisibleSubjects(manifest.subjects).map((subject) => subject.code)).toEqual(['other_safety'])
    expect(isSubjectEntryVisible('fire_technical')).toBe(false)
    expect(isSubjectEntryVisible('fire_comprehensive')).toBe(false)
    expect(isSubjectEntryVisible('fire_case')).toBe(false)
    expect(isSubjectEntryVisible('other_safety')).toBe(true)

    expect(resolveFocusSubjectCode(manifest.subjects)).toBe('other_safety')
    expect(resolveFocusSubjectCode(manifest.subjects, 'fire_case')).toBe('other_safety')
    expect(resolveFocusSubjectCode(manifest.subjects, 'other_safety')).toBe('other_safety')
    expect(resolveFocusSubjectCode([], 'fire_technical')).toBe('other_safety')
  })

  it('uses other-safety hot search keywords instead of fire-engineer examples', () => {
    expect(getHotSearchKeywords('other_safety')).toEqual(HOT_OTHER_SAFETY_SEARCH_KEYWORDS)
    expect(getHotSearchKeywords('fire_technical')).toContain('防火间距')
    expect(getSearchKeywordExample('other_safety')).toBe('有限空间 作业')
    expect(getSearchKeywordExample('fire_case')).toBe('防火间距 厂房')
  })
})
