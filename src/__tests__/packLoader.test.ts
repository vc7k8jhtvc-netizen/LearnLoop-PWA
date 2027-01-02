import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadSubjectLecturePack, validateLecturePack } from '../lib/lecturePackLoader'
import {
  clearPackCache,
  computeShortSha256,
  loadManifest,
  loadSubjectPack,
  normalizeLineEndingsToLfBytes,
  validateManifest,
  validateSubjectPack,
} from '../lib/packLoader'
import type { ManifestSubject, SubjectLecturePack, SubjectPack } from '../types'

function makeValidPack(): SubjectPack {
  return {
    schemaVersion: 1,
    exportedAt: '2026-11-29',
    baseline: 'test',
    subject: {
      code: 'fire_technical',
      name: '消防安全技术实务',
      shortName: '技术实务',
      exam: '一级注册消防工程师',
    },
    years: ['2026'],
    knowledgePoints: [
      {
        id: 1,
        code: 'kp1',
        title: '考点一',
        kind: 'section',
        group: '2026教材精讲班',
        sourceTitle: '测试',
        pageStart: 1,
        pageEnd: 2,
      },
    ],
    questions: [
      {
        id: 101,
        canonicalId: 101,
        sourceKey: 'fire-technical|2026|Q1',
        year: '2026',
        questionNo: 1,
        sourceLabel: '2026年真题 第1题',
        type: 'single_choice',
        stem: '测试题干',
        options: [
          { id: 'A', text: '选项A' },
          { id: 'B', text: '选项B' },
        ],
        correctOptionIds: ['A'],
        explanation: '参考解析',
        kpIds: [1],
      },
    ],
  }
}

async function shortSha256(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 12)
}

describe('packLoader validation and integrity recovery', () => {
  afterEach(() => {
    clearPackCache()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('rejects unsafe subject file paths in manifest validation', () => {
    const baseSub = {
      code: 'fire_technical',
      name: '消防安全技术实务',
      shortName: '技术实务',
      exam: '一级注册消防工程师',
      sha: 'abcdef123456',
      questionCount: 1,
      eligibleCount: 1,
      kpCount: 1,
      years: ['2026'],
    }

    for (const badFile of ['../escape.json', 'https://evil.example/pack.json', '/etc/passwd', '//cdn/x.json']) {
      expect(() =>
        validateManifest({
          schemaVersion: 1,
          updatedAt: '2026-11-29',
          subjects: [{ ...baseSub, file: badFile }],
        }),
      ).toThrow(/路径非法|字段缺失/)
    }
  })

  it('rejects empty or malformed manifest SHA values instead of skipping verification', () => {
    const baseSub = {
      code: 'fire_technical',
      name: '消防安全技术实务',
      shortName: '技术实务',
      exam: '一级注册消防工程师',
      file: 'data/fire_technical.json',
      sha: 'abcdef123456',
      questionCount: 1,
      eligibleCount: 1,
      kpCount: 1,
      years: ['2026'],
    }
    for (const badSha of ['', 'abc', 'ABCDEF123456', 'zzzzzzzzzzzz']) {
      expect(() =>
        validateManifest({
          schemaVersion: 1,
          updatedAt: '2026-11-29',
          subjects: [{ ...baseSub, sha: badSha }],
        }),
      ).toThrow(/字段缺失/)
    }
    expect(() =>
      validateManifest({
        schemaVersion: 1,
        updatedAt: '2026-11-29',
        subjects: [
          {
            ...baseSub,
            lectureFile: 'data/fire_technical_lectures.json',
            lectureSha: '',
          },
        ],
      }),
    ).toThrow(/字段缺失/)
    for (const badFile of ['fire_technical.json', 'data/images/fire_technical.json', './data/sub/fire.json']) {
      expect(() =>
        validateManifest({
          schemaVersion: 1,
          updatedAt: '2026-11-29',
          subjects: [{ ...baseSub, file: badFile }],
        }),
      ).toThrow(/字段缺失/)
    }
  })

  it('rejects questions missing explanation, sourceLabel, duplicate options, or invalid choice answer counts', () => {
    const missingExpl = makeValidPack()
    delete (missingExpl.questions[0] as unknown as Record<string, unknown>).explanation
    expect(() => validateSubjectPack(missingExpl)).toThrow(/格式错误/)

    const badOption = makeValidPack()
    badOption.questions[0].options = [{ id: '', text: '无ID选项' }]
    expect(() => validateSubjectPack(badOption)).toThrow(/格式错误/)

    const dupOption = makeValidPack()
    dupOption.questions[0].options = [
      { id: 'A', text: '选项1' },
      { id: 'a', text: '选项2' },
    ]
    expect(() => validateSubjectPack(dupOption)).toThrow(/格式错误/)

    const singleWithTwoAnswers = makeValidPack()
    singleWithTwoAnswers.questions[0].correctOptionIds = ['A', 'B']
    expect(() => validateSubjectPack(singleWithTwoAnswers)).toThrow(/格式错误/)

    const multiWithOneAnswer = makeValidPack()
    multiWithOneAnswer.questions[0].type = 'multiple_choice'
    multiWithOneAnswer.questions[0].correctOptionIds = ['A']
    expect(() => validateSubjectPack(multiWithOneAnswer)).toThrow(/格式错误/)

    const multiWithDupAnswers = makeValidPack()
    multiWithDupAnswers.questions[0].type = 'multiple_choice'
    multiWithDupAnswers.questions[0].correctOptionIds = ['A', 'a']
    expect(() => validateSubjectPack(multiWithDupAnswers)).toThrow(/格式错误/)
  })

  it('strictly validates acceptedAnswerSets and rejects invalid sets or duplicate identifiers', () => {
    const validAlternate = makeValidPack()
    validAlternate.questions[0].acceptedAnswerSets = [[' b '], ['A']]
    const validated = validateSubjectPack(validAlternate)
    expect(validated.questions[0].acceptedAnswerSets).toEqual([['B'], ['A']])

    const validMultiAlternate = makeValidPack()
    validMultiAlternate.questions[0].type = 'multiple_choice'
    validMultiAlternate.questions[0].options.push({ id: 'C', text: '选项C' })
    validMultiAlternate.questions[0].correctOptionIds = ['A', 'B']
    validMultiAlternate.questions[0].acceptedAnswerSets = [
      ['A', 'B'],
      ['A', 'C'],
    ]
    expect(validateSubjectPack(validMultiAlternate).questions[0].acceptedAnswerSets).toEqual([
      ['A', 'B'],
      ['A', 'C'],
    ])

    const invalidAcceptedCases: Array<[string, unknown]> = [
      ['non-array', 'A'],
      ['empty outer array', []],
      ['non-array item', ['A']],
      ['empty set', [[]]],
      ['non-string option', [[1]]],
      ['blank option', [[' ']]],
      ['unknown option', [['C']]],
      ['duplicate option within set', [['A', 'a']]],
      ['wrong set size for single choice', [['A', 'B']]],
    ]
    for (const [label, accepted] of invalidAcceptedCases) {
      const pack = makeValidPack()
      ;(pack.questions[0] as unknown as Record<string, unknown>).acceptedAnswerSets = accepted
      expect(() => validateSubjectPack(pack), label).toThrow(/acceptedAnswerSets/)
    }

    const shortAnswerAccepted = makeValidPack()
    shortAnswerAccepted.questions = [
      {
        ...shortAnswerAccepted.questions[0],
        id: 201,
        canonicalId: 201,
        sourceKey: 'fire-technical|2026|Q201',
        type: 'short_answer',
        options: [],
        correctOptionIds: [],
        referenceAnswer: '参考答案',
        rubric: [{ id: 'r1', text: '完整答出关键处置步骤及依据', score: 1 }],
        maxScore: 1,
        acceptedAnswerSets: [['A']],
      },
    ]
    expect(() => validateSubjectPack(shortAnswerAccepted)).toThrow(/acceptedAnswerSets/)

    const duplicateId = makeValidPack()
    duplicateId.questions.push({
      ...duplicateId.questions[0],
      canonicalId: 102,
      sourceKey: 'fire-technical|2026|Q2',
    })
    expect(() => validateSubjectPack(duplicateId)).toThrow(/重复题目 id/)

    const duplicateCanonical = makeValidPack()
    duplicateCanonical.questions.push({
      ...duplicateCanonical.questions[0],
      id: 102,
      sourceKey: 'fire-technical|2026|Q2',
    })
    expect(() => validateSubjectPack(duplicateCanonical)).toThrow(/重复 canonicalId/)

    const duplicateSourceKey = makeValidPack()
    duplicateSourceKey.questions.push({
      ...duplicateSourceKey.questions[0],
      id: 102,
      canonicalId: 102,
    })
    expect(() => validateSubjectPack(duplicateSourceKey)).toThrow(/重复 sourceKey/)

    const missingSourceKey = makeValidPack()
    delete (missingSourceKey.questions[0] as unknown as Record<string, unknown>).sourceKey
    expect(() => validateSubjectPack(missingSourceKey)).toThrow(/格式错误/)
  })

  it('retries once with cache: reload on SHA mismatch and throws if integrity still fails', async () => {
    const validText = JSON.stringify(makeValidPack())
    const expectedSha = await shortSha256(validText)
    const staleText = JSON.stringify({ ...makeValidPack(), baseline: 'stale-copy' })
    const expectedSubject: ManifestSubject = {
      code: 'fire_technical',
      name: '消防安全技术实务',
      shortName: '技术实务',
      exam: '一级注册消防工程师',
      file: 'data/fire_technical.json',
      sha: expectedSha,
      questionCount: 1,
      eligibleCount: 1,
      kpCount: 1,
      years: ['2026'],
    }

    let calls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string | URL, init?: RequestInit) => {
        calls += 1
        if (calls === 1) {
          return new Response(staleText, { status: 200 })
        }
        expect(init?.cache).toBe('reload')
        return new Response(validText, { status: 200 })
      }),
    )

    const recovered = await loadSubjectPack(expectedSubject.file, expectedSubject)
    expect(calls).toBe(2)
    expect(recovered.subject.code).toBe('fire_technical')

    // If reload still returns mismatched bytes, reject with integrity error
    clearPackCache()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(staleText, { status: 200 })),
    )
    await expect(loadSubjectPack(expectedSubject.file, expectedSubject)).rejects.toThrow(/完整性校验失败/)
  })

  it('retries once with cache reload when HTTP cache serves a 200 HTML/MIME-poisoned pack (P2-5)', async () => {
    const validText = JSON.stringify(makeValidPack())
    const expectedSha = await shortSha256(validText)
    const expectedSubject: ManifestSubject = {
      code: 'fire_technical',
      name: '消防安全技术实务',
      shortName: '技术实务',
      exam: '一级注册消防工程师',
      file: 'data/fire_technical.json',
      sha: expectedSha,
      questionCount: 1,
      eligibleCount: 1,
      kpCount: 1,
      years: ['2026'],
    }

    let calls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string | URL, init?: RequestInit) => {
        calls += 1
        if (calls === 1) {
          return new Response('<!doctype html><html><body>stale cache page</body></html>', {
            status: 200,
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          })
        }
        expect(init?.cache).toBe('reload')
        return new Response(validText, {
          status: 200,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
        })
      }),
    )

    const pack = await loadSubjectPack(expectedSubject.file, expectedSubject)
    expect(calls).toBe(2)
    expect(pack.subject.code).toBe('fire_technical')
  })

  it('evicts DATA_CACHE_NAME and notifies SW controller on SHA mismatch even when cachedBuf is null', async () => {
    const staleText = JSON.stringify({ ...makeValidPack(), baseline: 'poisoned' })
    const expectedSubject: ManifestSubject = {
      code: 'fire_technical',
      name: '消防安全技术实务',
      shortName: '技术实务',
      exam: '一级注册消防工程师',
      file: 'data/fire_technical.json',
      sha: 'deadbeef1234',
      questionCount: 1,
      eligibleCount: 1,
      kpCount: 1,
      years: ['2026'],
    }
    const manifestJson = JSON.stringify({
      schemaVersion: 1,
      updatedAt: '2026-11-30',
      subjects: [expectedSubject],
    })

    const cacheDelete = vi.fn(async () => true)
    const cacheMatch = vi.fn(async () => undefined)
    const cachePut = vi.fn(async () => {})
    const cachesOpen = vi.fn(async () => ({
      match: cacheMatch,
      put: cachePut,
      delete: cacheDelete,
    }))
    const postMessage = vi.fn()

    vi.stubGlobal('location', { href: 'https://example.github.io/LearnLoop-PWA/' })
    vi.stubGlobal('caches', { open: cachesOpen })
    vi.stubGlobal('navigator', {
      serviceWorker: {
        controller: { postMessage },
      },
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) => {
        if (String(url).includes('manifest.json')) {
          return new Response(manifestJson, { status: 200 })
        }
        return new Response(staleText, { status: 200 })
      }),
    )

    await loadManifest()
    await expect(loadSubjectPack(expectedSubject.file, expectedSubject)).rejects.toThrow(/完整性校验失败/)

    const expectedFullUrl = 'https://example.github.io/LearnLoop-PWA/data/fire_technical.json'
    expect(cacheDelete).not.toHaveBeenCalled()
    expect(postMessage).toHaveBeenCalledWith({
      type: 'EVICT_DATA_CACHE',
      url: expectedFullUrl,
      stamp: expect.stringMatching(/^[a-f0-9]{12}$/),
    })
  })

  it('validates knowledge-point fields, kpIds references, lectureRef shape, and question years at runtime', () => {
    const missingGroup = makeValidPack()
    delete (missingGroup.knowledgePoints[0] as unknown as Record<string, unknown>).group
    expect(() => validateSubjectPack(missingGroup)).toThrow(/考点记录/)

    const invalidPages = makeValidPack()
    invalidPages.knowledgePoints[0].pageStart = 20
    invalidPages.knowledgePoints[0].pageEnd = 10
    expect(() => validateSubjectPack(invalidPages)).toThrow(/考点记录/)

    const missingKpRef = makeValidPack()
    missingKpRef.questions[0].kpIds = [999]
    expect(() => validateSubjectPack(missingKpRef)).toThrow(/格式错误/)

    const badLectureRef = makeValidPack()
    badLectureRef.questions[0].lectureRef = { kpId: 1, page: 0, matchType: 'topic' }
    expect(() => validateSubjectPack(badLectureRef)).toThrow(/格式错误/)

    const mismatchedLectureRef = makeValidPack()
    mismatchedLectureRef.questions[0].lectureRef = { kpId: 1, page: 1, matchType: 'verbatim' }
    mismatchedLectureRef.questions[0].kpIds = []
    expect(() => validateSubjectPack(mismatchedLectureRef)).toThrow(/格式错误/)

    const badYear = makeValidPack()
    badYear.questions[0].year = '2024'
    expect(() => validateSubjectPack(badYear)).toThrow(/格式错误/)
  })

  it('fails closed when Web Crypto is unavailable for manifest or pack SHA verification', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubGlobal('crypto', {})
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(makeValidPack()), { status: 200 })),
    )
    await expect(loadManifest()).rejects.toThrow(/Web Crypto/)
    await expect(
      loadSubjectPack('data/fire_technical.json', {
        code: 'fire_technical',
        name: '消防安全技术实务',
        shortName: '技术实务',
        exam: '一级注册消防工程师',
        file: 'data/fire_technical.json',
        sha: 'abcdef123456',
        questionCount: 1,
        eligibleCount: 1,
        kpCount: 1,
        years: ['2026'],
      }),
    ).rejects.toThrow(/Web Crypto/)
    expect(warnSpy).toHaveBeenCalled()
  })

  it('warns via console.warn when crypto.subtle is unavailable', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubGlobal('crypto', {})
    const sha = await computeShortSha256(new TextEncoder().encode('hello'))
    expect(sha).toBeNull()
    expect(warnSpy).toHaveBeenCalledTimes(1)
  })

  it('normalizes CRLF to LF before SHA-256 check and deduplicates concurrent fetches', async () => {
    const lfText = JSON.stringify(makeValidPack(), null, 2) + '\n'
    const crlfText = lfText.replace(/\n/g, '\r\n')
    const expectedSha = await shortSha256(lfText)
    const expectedSubject: ManifestSubject = {
      code: 'fire_technical',
      name: '消防安全技术实务',
      shortName: '技术实务',
      exam: '一级注册消防工程师',
      file: 'data/fire_technical.json',
      sha: expectedSha,
      questionCount: 1,
      eligibleCount: 1,
      kpCount: 1,
      years: ['2026'],
    }

    const fetchMock = vi.fn(async () => new Response(crlfText, { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const [a, b] = await Promise.all([
      loadSubjectPack(expectedSubject.file, expectedSubject),
      loadSubjectPack(expectedSubject.file, expectedSubject),
    ])

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(a.subject.code).toBe('fire_technical')
    expect(b).toBe(a)
  })

  it('validates relative question/explanation/option image paths and rejects unsafe URLs or traversal paths', () => {
    const safePack = makeValidPack()
    safePack.questions[0].imagePaths = ['./data/images/fire_technical/1.webp']
    safePack.questions[0].imageAltTexts = ['题图：湿式报警阀组结构剖面与水流路径']
    safePack.questions[0].explanationImagePaths = ['data/images/fire_technical/1_exp.webp']
    safePack.questions[0].explanationImageAltTexts = ['解析图：末端试水装置压力表读数与流量对应关系']
    safePack.questions[0].options[0].imagePath = 'data/images/fire_technical/opt_a.webp'
    safePack.questions[0].options[0].imageAltText = '接线图：中性线与保护线全程分开'
    const validated = validateSubjectPack(safePack)
    expect(validated.questions[0].imagePaths).toEqual(['./data/images/fire_technical/1.webp'])
    expect(validated.questions[0].explanationImagePaths).toEqual(['data/images/fire_technical/1_exp.webp'])
    expect(validated.questions[0].options[0].imageAltText).toBe('接线图：中性线与保护线全程分开')

    const badAltPack = makeValidPack()
    badAltPack.questions[0].options[0].imageAltText = '   '
    expect(() => validateSubjectPack(badAltPack)).toThrow(/格式错误/)

    for (const badPath of [
      'https://evil.example/img.png',
      '../secret/img.png',
      '/abs/img.png',
      '//cdn.example/img.png',
    ]) {
      const badStemPack = makeValidPack()
      badStemPack.questions[0].imagePaths = [badPath]
      expect(() => validateSubjectPack(badStemPack)).toThrow(/格式错误/)

      const badExpPack = makeValidPack()
      badExpPack.questions[0].explanationImagePaths = [badPath]
      expect(() => validateSubjectPack(badExpPack)).toThrow(/格式错误/)

      const badOptPack = makeValidPack()
      badOptPack.questions[0].options[0].imagePath = badPath
      expect(() => validateSubjectPack(badOptPack)).toThrow(/格式错误/)
    }
  })

  it('validates lectureFile in manifest and loads/recovers lecture packs with SHA-256 verification', async () => {
    const baseSub = {
      code: 'fire_technical',
      name: '消防安全技术实务',
      shortName: '技术实务',
      exam: '一级注册消防工程师',
      file: 'data/fire_technical.json',
      sha: 'abcdef123456',
      questionCount: 1,
      eligibleCount: 1,
      kpCount: 1,
      years: ['2026'],
    }
    expect(() =>
      validateManifest({
        schemaVersion: 1,
        updatedAt: '2026-12-02',
        subjects: [{ ...baseSub, lectureFile: '../evil.json', lectureSha: '1234567890ab' }],
      }),
    ).toThrow(/路径非法|字段缺失/)

    expect(() =>
      validateManifest({
        schemaVersion: 1,
        updatedAt: '2026-12-02',
        subjects: [{ ...baseSub, lectureFile: 'data/fire_technical_lectures.json' }],
      }),
    ).toThrow(/路径非法|字段缺失/)

    const lecturePack: SubjectLecturePack = {
      schemaVersion: 1,
      subjectCode: 'fire_technical',
      sourceTitle: '2026 消防安全技术实务 教材精讲班 黄明峰',
      lectures: [
        {
          kpId: 1,
          code: 'fire_technical.lecture2026.lesson001',
          lessonNo: 1,
          title: '第01讲 燃烧的本质与条件',
          chapter: '第一篇 消防基础知识 · 第一章 燃烧',
          pageStart: 2,
          pageEnd: 5,
          outline: ['一、燃烧条件'],
          sections: [
            {
              id: 's1',
              title: '一、燃烧条件',
              pageStart: 2,
              pageEnd: 5,
              blocks: [{ kind: 'text', page: 3, text: '燃烧三要素：可燃物、助燃物、引火源。' }],
            },
          ],
        },
      ],
    }

    expect(() => validateLecturePack(lecturePack, 'fire_comprehensive')).toThrow(/科目不匹配/)
    expect(validateLecturePack(lecturePack, 'fire_technical').lectures).toHaveLength(1)

    const duplicateLecture = {
      ...lecturePack,
      lectures: [...lecturePack.lectures, { ...lecturePack.lectures[0] }],
    }
    expect(() => validateLecturePack(duplicateLecture, 'fire_technical')).toThrow(/无效讲次/)

    const duplicateSection = {
      ...lecturePack,
      lectures: [
        {
          ...lecturePack.lectures[0],
          sections: [lecturePack.lectures[0].sections[0], { ...lecturePack.lectures[0].sections[0] }],
        },
      ],
    }
    expect(() => validateLecturePack(duplicateSection, 'fire_technical')).toThrow(/无效小节/)

    const validText = JSON.stringify(lecturePack)
    const expectedSha = await shortSha256(validText)
    const staleText = JSON.stringify({ ...lecturePack, sourceTitle: 'stale' })

    let calls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string | URL, init?: RequestInit) => {
        calls += 1
        if (calls === 1) return new Response(staleText, { status: 200 })
        expect(init?.cache).toBe('reload')
        return new Response(validText, { status: 200 })
      }),
    )

    const loaded = await loadSubjectLecturePack('data/fire_technical_lectures.json', {
      sha: expectedSha,
      subjectCode: 'fire_technical',
      shortName: '技术实务',
    })
    expect(calls).toBe(2)
    expect(loaded.lectures[0]?.title).toBe('第01讲 燃烧的本质与条件')

    // Subsequent call hits in-memory cache without another fetch
    const cached = await loadSubjectLecturePack('data/fire_technical_lectures.json', {
      sha: expectedSha,
      subjectCode: 'fire_technical',
    })
    expect(calls).toBe(2)
    expect(cached).toBe(loaded)
  })

  it('evicts malformed manifest cache and retries once with cache reload', async () => {
    const validManifest = {
      schemaVersion: 1,
      updatedAt: '2026-12-03',
      subjects: [
        {
          code: 'fire_technical',
          name: '消防安全技术实务',
          shortName: '技术实务',
          exam: '一级注册消防工程师',
          file: 'data/fire_technical.json',
          sha: 'abcdef123456',
          questionCount: 1,
          eligibleCount: 1,
          kpCount: 1,
          years: ['2026'],
        },
      ],
    }
    const calls: Array<RequestCache | undefined> = []
    let attempt = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string | URL, init?: RequestInit) => {
        calls.push(init?.cache)
        attempt += 1
        if (attempt === 1) {
          return new Response('{not-json', {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        return new Response(JSON.stringify(validManifest), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }),
    )

    const manifest = await loadManifest()
    expect(manifest.subjects[0].code).toBe('fire_technical')
    expect(calls).toEqual(['no-cache', 'reload'])
  })

  it('uses zero-copy fast path for pure LF bytes and strips CR bytes for CRLF input', () => {
    const lfBytes = new TextEncoder().encode('{"ok":true}\n')
    const lfResult = normalizeLineEndingsToLfBytes(lfBytes)
    expect(lfResult.buffer).toBe(lfBytes.buffer)
    expect(new TextDecoder().decode(lfResult)).toBe('{"ok":true}\n')

    const crlfBytes = new TextEncoder().encode('{"ok":true}\r\n')
    const crlfResult = normalizeLineEndingsToLfBytes(crlfBytes)
    expect(crlfResult.buffer).not.toBe(crlfBytes.buffer)
    expect(new TextDecoder().decode(crlfResult)).toBe('{"ok":true}\n')
  })

  it('recovers from SW HTTP 409 X-LearnLoop-Stamp-Mismatch by retrying once with default cache and no stale stamp header', async () => {
    const { fetchPackBuffer } = await import('../lib/packCache')
    const seenRequests: Array<{ cache?: RequestCache; stamp: string | null }> = []

    vi.stubGlobal('navigator', { serviceWorker: { controller: {} } })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers)
        seenRequests.push({ cache: init?.cache, stamp: headers.get('X-LearnLoop-Data-Stamp') })
        if (seenRequests.length === 1) {
          return new Response('Data stamp mismatch', {
            status: 409,
            headers: { 'X-LearnLoop-Stamp-Mismatch': '1' },
          })
        }
        return new Response('{"recovered":true}', {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }),
    )

    const buf = await fetchPackBuffer(
      './data/fire_technical.json',
      'data/fire_technical.json',
      undefined,
      'oldstamp1234',
    )
    expect(new TextDecoder().decode(buf)).toBe('{"recovered":true}')
    expect(seenRequests).toEqual([
      { cache: undefined, stamp: 'oldstamp1234' },
      { cache: 'default', stamp: null },
    ])
  })

  describe('runtime pack and lecture validation parity', () => {
    const baseManifestSubject = {
      code: 'fire_technical',
      name: '消防安全技术实务',
      shortName: '技术实务',
      exam: '一级注册消防工程师',
      file: 'data/fire_technical.json',
      sha: 'abcdef123456',
      questionCount: 1,
      eligibleCount: 1,
      kpCount: 1,
      years: ['2026'],
    }

    function lectureEntry(kpId: number, lessonNo: number, title: string) {
      return {
        kpId,
        code: `fire_technical.lecture2026.lesson${String(kpId).padStart(3, '0')}`,
        lessonNo,
        title,
        chapter: lessonNo === 0 ? '导学 · 科目导学' : '第一篇 消防基础知识',
        pageStart: 1,
        pageEnd: 2,
        outline: ['一、测试'],
        sections: [
          {
            id: 's1',
            title: '一、测试',
            pageStart: 1,
            pageEnd: 2,
            blocks: [{ kind: 'text', page: 1, text: '测试内容。' }],
          },
        ],
      }
    }

    function lecturePackWithBlocks(blocks: unknown[]) {
      return {
        schemaVersion: 1,
        subjectCode: 'fire_technical',
        sourceTitle: '测试讲义',
        lectures: [
          {
            ...lectureEntry(1, 1, '第01讲 测试'),
            sections: [{ id: 's1', title: '一、测试', pageStart: 1, pageEnd: 2, blocks }],
          },
        ],
      }
    }

    it('validates manifest updatedAt, examConfig shape and pack examConfig consistency at runtime', () => {
      expect(() =>
        validateManifest({
          schemaVersion: 1,
          updatedAt: '2026-13-40',
          subjects: [baseManifestSubject],
        }),
      ).toThrow(/updatedAt/)
      expect(() =>
        validateManifest({
          schemaVersion: 1,
          updatedAt: '2026-11-29',
          subjects: [
            {
              ...baseManifestSubject,
              examConfig: { fullScore: 100, durationSec: 5400, paperSummary: '100 分', mockPolicy: 123 },
            },
          ],
        }),
      ).toThrow(/字段缺失/)

      const pack = makeValidPack()
      pack.examConfig = {
        fullScore: 100,
        durationSec: 5400,
        paperSummary: '100 分 · 测试',
        mockPolicy: 'standard_80_20',
      }
      const expected = { ...baseManifestSubject, examConfig: { ...pack.examConfig } }
      expect(validateSubjectPack(pack, expected).examConfig).toEqual(pack.examConfig)
      expect(() =>
        validateSubjectPack(pack, {
          ...expected,
          examConfig: { ...expected.examConfig, mockPolicy: 'case_3_3' },
        }),
      ).toThrow(/examConfig 与 manifest 不一致/)
      expect(() => validateSubjectPack(makeValidPack(), expected)).toThrow(/examConfig 与 manifest 不一致/)
    })

    it('enforces runtime rubric sums, unique rubric ids, non-empty explanations, image alt counts and notice rules', () => {
      const makeShortAnswer = () => {
        const pack = makeValidPack()
        pack.questions = [
          {
            ...pack.questions[0],
            type: 'short_answer',
            options: [],
            correctOptionIds: [],
            referenceAnswer: '参考答案要点。',
            maxScore: 2,
            rubric: [
              { id: 'r1', text: '完整答出第一项关键处置要求', score: 1 },
              { id: 'r2', text: '完整答出第二项关键处置要求', score: 1 },
            ],
          },
        ]
        return pack
      }
      expect(validateSubjectPack(makeShortAnswer()).questions[0].rubric).toHaveLength(2)

      const badSum = makeShortAnswer()
      badSum.questions[0].rubric![1].score = 0.5
      expect(() => validateSubjectPack(badSum)).toThrow(/格式错误/)

      const duplicateRubric = makeShortAnswer()
      duplicateRubric.questions[0].rubric![1].id = 'r1'
      expect(() => validateSubjectPack(duplicateRubric)).toThrow(/格式错误/)

      const blankExplanation = makeValidPack()
      blankExplanation.questions[0].explanation = '   '
      expect(() => validateSubjectPack(blankExplanation)).toThrow(/格式错误/)

      const shortAlt = makeValidPack()
      shortAlt.questions[0].imagePaths = ['data/images/fire_technical/a.webp', 'data/images/fire_technical/b.webp']
      shortAlt.questions[0].imageAltTexts = ['仅一条说明']
      expect(() => validateSubjectPack(shortAlt)).toThrow(/格式错误/)
      shortAlt.questions[0].imageAltTexts = ['说明一', '说明二', '多余说明']
      expect(() => validateSubjectPack(shortAlt)).toThrow(/格式错误/)

      const conflictNotice = makeValidPack()
      conflictNotice.questions[0].notice = { level: 'resolved_update', label: '提示', detail: '按现行规范应选B。' }
      expect(() => validateSubjectPack(conflictNotice)).toThrow(/notice 明确推荐答案/)
      conflictNotice.questions[0].notice.detail = '按现行规范答案为A。'
      expect(validateSubjectPack(conflictNotice).questions[0].notice?.detail).toContain('答案为A')

      const blankNotice = makeValidPack()
      blankNotice.questions[0].notice = { level: 'verification_pending', label: '提示', detail: '  ' }
      expect(() => validateSubjectPack(blankNotice)).toThrow(/notice/)

      const markedIssue = makeValidPack()
      markedIssue.questions[0].notice = { level: 'substantive_issue', label: '争议', detail: '缺条件' }
      expect(validateSubjectPack(markedIssue).questions[0].isolated).toBeUndefined()

      for (const level of ['source_pending', 'verification_pending', 'answer_disputed', 'substantive_issue'] as const) {
        const marked = makeValidPack()
        marked.questions[0].notice = { level, label: '待处理', detail: '该题已标记，请结合现行标准核对。' }
        expect(validateSubjectPack(marked).questions[0].isolated, level).toBeUndefined()
      }

      const acceptedRisk = makeValidPack()
      acceptedRisk.questions[0].options.push({ id: 'C', text: '选项C' })
      acceptedRisk.questions[0].acceptedAnswerSets = [['C']]
      acceptedRisk.questions[0].notice = {
        level: 'resolved_update',
        label: '双解已登记',
        detail: '现行标准下存在双解，已配置两种可接受答案。',
      }
      expect(validateSubjectPack(acceptedRisk).questions[0].acceptedAnswerSets).toEqual([['C']])
    })

    it('enforces runtime lecture table markdown, header and image alt rules', () => {
      const validTable = {
        caption: '示例表',
        rows: [
          {
            isHeader: true,
            cells: [
              { text: '项目', isHeader: true },
              { text: '数值', isHeader: true },
            ],
          },
          { cells: [{ text: '甲' }, { text: '1' }] },
        ],
      }
      const validBlock = {
        kind: 'table',
        page: 1,
        text: '示例表\n\n| 项目 | 数值 |\n| --- | --- |\n| 甲 | 1 |',
        table: validTable,
      }
      expect(validateLecturePack(lecturePackWithBlocks([validBlock]), 'fire_technical').lectures).toHaveLength(1)
      expect(
        validateLecturePack(lecturePackWithBlocks([{ ...validBlock, text: '' }]), 'fire_technical').lectures,
      ).toHaveLength(1)

      const missingSeparator = {
        ...validBlock,
        text: '示例表\n\n| 项目 | 数值 |\n| -- | -- |\n| 甲 | 1 |',
      }
      expect(() => validateLecturePack(lecturePackWithBlocks([missingSeparator]))).toThrow(/分隔行/)

      const rowMismatch = { ...validBlock, text: '示例表\n\n| 项目 | 数值 |\n| --- | --- |' }
      expect(() => validateLecturePack(lecturePackWithBlocks([rowMismatch]))).toThrow(/行数/)

      const cellMismatch = {
        ...validBlock,
        text: '示例表\n\n| 项目 | 数值 |\n| --- | --- |\n| 乙 | 1 |',
      }
      expect(() => validateLecturePack(lecturePackWithBlocks([cellMismatch]))).toThrow(/与结构化表格不一致/)

      const noHeaderMarker = {
        ...validBlock,
        table: {
          caption: '示例表',
          rows: [{ cells: [{ text: '项目' }, { text: '数值' }] }, { cells: [{ text: '甲' }, { text: '1' }] }],
        },
        text: '示例表\n\n| 项目 | 数值 |\n| --- | --- |\n| 甲 | 1 |',
      }
      expect(() => validateLecturePack(lecturePackWithBlocks([noHeaderMarker]))).toThrow(/isHeader/)

      const firstRowNotHeader = {
        ...validBlock,
        table: {
          caption: '示例表',
          rows: [
            { isHeader: false, cells: [{ text: '项目' }, { text: '数值' }] },
            { isHeader: false, cells: [{ text: '甲', isHeader: true }, { text: '1' }] },
          ],
        },
        text: '示例表\n\n| 项目 | 数值 |\n| --- | --- |\n| 甲 | 1 |',
      }
      expect(() => validateLecturePack(lecturePackWithBlocks([firstRowNotHeader]))).toThrow(/首行未标记为表头/)

      const missingAlt = {
        kind: 'text',
        page: 1,
        text: '图示说明。',
        imagePaths: ['data/images/fire_technical/a.webp', 'data/images/fire_technical/b.webp'],
        imageAltTexts: ['仅一条'],
      }
      expect(() => validateLecturePack(lecturePackWithBlocks([missingAlt]))).toThrow(/无效小节/)
    })

    it('enforces runtime lecture lessonNo uniqueness, intro ordering and markdown match', () => {
      const makePack = (lectures: unknown[]) => ({
        schemaVersion: 1,
        subjectCode: 'other_safety',
        sourceTitle: '测试讲义',
        lectures,
      })
      const intro2 = lectureEntry(1, 0, '第0-2讲 科目导学（三）')
      const intro3 = lectureEntry(2, 0, '第0-3讲 科目导学（二）')
      const intro4 = lectureEntry(3, 0, '第0-4讲 科目导学（一）')
      const main = lectureEntry(4, 1, '第01讲 机械安全技术（一）')
      expect(validateLecturePack(makePack([intro2, intro3, intro4, main]), 'other_safety').lectures).toHaveLength(4)

      const duplicateLessonNo = { ...main, kpId: 5 }
      expect(() => validateLecturePack(makePack([main, duplicateLessonNo]), 'other_safety')).toThrow(/重复 lessonNo/)

      expect(() => validateLecturePack(makePack([main, intro2]), 'other_safety')).toThrow(/导学讲次|讲次顺序/)

      expect(() => validateLecturePack(makePack([intro4, intro3, intro2, main]), 'other_safety')).toThrow(
        /导学讲次必须按第0-2、0-3、0-4讲顺序排列/,
      )
      expect(() =>
        validateLecturePack(
          makePack([{ ...lectureEntry(1, 0, '第0-2讲 普通讲次'), chapter: '专业安全技术' }]),
          'other_safety',
        ),
      ).toThrow(/仅允许用于导学讲次/)
    })
  })
})
