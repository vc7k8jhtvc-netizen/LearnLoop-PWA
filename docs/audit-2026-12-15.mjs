// Offline v1.21.1 audit. Run from the checkout root with Node 22 after npm ci.
// Reports observations, not a pass/fail gate. All progress and network responses are synthetic.
import console from 'node:console'
import process from 'node:process'
import { Buffer } from 'node:buffer'
import { performance } from 'node:perf_hooks'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
// Use Vite's installed esbuild to load the repository's TypeScript without writing a bundle.
const esbuild = require('esbuild')
const src = [
  'merge',
  'runBuilder',
  'mockExamBuilder',
  'scoring',
  'stats',
  'adaptive',
  'aiGradeImport',
  'backupSnapshot',
  'historyArchiveOps',
  'crypto',
  'githubSync',
  'historyDiagnostics/summary',
]
const { outputFiles } = esbuild.buildSync({
  stdin: { contents: src.map((x) => "export * from './src/lib/" + x + ".ts'").join('\n'), resolveDir: process.cwd() },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
})
const lib = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'))
const {
  createEmptyProgress,
  restoreProgressFromBackup,
  abandonActiveRun,
  mergeProgress,
  parseImportedBackupWithReport,
  buildSettledRunFromActive,
  buildMockExamQuestions,
  scoreQuestion,
  getQuestionMaxScore,
  scoreSubjectiveQuestion,
  buildSubjectStats,
  buildKnowledgePointAdaptiveStats,
  parseAiGradePayload,
} = lib
const [p, c, k] = ['technical', 'comprehensive', 'case'].map((x) => require('../public/data/fire_' + x + '.json'))
const start = 1780000000000,
  q = p.questions[0],
  id = 'run_audit'
function active(pack, qs, runId = id) {
  return {
    id: runId,
    subjectCode: pack.subject.code,
    title: 'test',
    subtitle: 'test',
    scopeKind: 'kp',
    mode: 'exam',
    questionIds: qs.map((x) => x.id),
    currentIndex: 0,
    createdAt: start,
    updatedAt: start,
    drafts: Object.fromEntries(
      qs.map((x) => [x.id, { selected: x.correctOptionIds, excluded: [], note: '', updatedAt: start }]),
    ),
  }
}
const read = (x) => parseImportedBackupWithReport(JSON.parse(JSON.stringify(x))).progress
const old = read({ ...createEmptyProgress(), activeRuns: { [id]: active(p, [q]) } })
const dropped = abandonActiveRun(old, id, start + 100)
for (const [label, base] of [
  ['clean', createEmptyProgress()],
  ['abandoned', dropped],
]) {
  const r = restoreProgressFromBackup(base, old, start + 200)
  console.log(
    'restore',
    label,
    'reported',
    r.importedActiveCount + r.restoredActiveCount,
    'actual',
    Object.keys(read(r.progress).activeRuns).length,
    'after sync',
    Object.keys(mergeProgress(r.progress, dropped).activeRuns).length,
  )
}
// Exercise every answer subset against the project scoring rules and deterministic mock papers.
for (const pack of [p, c, k]) {
  const qs = pack.questions
  const obj = qs.filter((x) => x.type !== 'short_answer')
  const sub = qs.filter((x) => x.type === 'short_answer')
  const mismatches = []
  let checks = 0
  for (const x of obj)
    for (let i = 0; i < 2 ** x.options.length; i++) {
      const selected = x.options.filter((_, j) => i & (1 << j)).map((z) => z.id)
      const key = x.correctOptionIds
      const expected = selected.some((a) => !key.includes(a))
        ? 0
        : selected.length === key.length
          ? x.type === 'single_choice'
            ? 1
            : 2
          : Math.min(1.5, selected.length * 0.5)
      checks++
      if (expected !== scoreQuestion(x, selected).earnedScore) mismatches.push(x.id)
    }
  const sims = {}
  const history = new Map(
    qs.map((question, index) => [
      question.canonicalId,
      {
        reviewStage: ['wrong', 'consolidating', 'unseen', 'mastered'][index % 4],
        isDueForReview: index % 4 === 1,
      },
    ]),
  )
  for (const strategy of ['weak_first', 'balanced']) {
    let invalid = 0,
      low = 999,
      high = 0
    for (let i = 0; i < 500; i++) {
      const mock = buildMockExamQuestions(qs, i < 250 ? new Map() : history, {
        strategy,
        seed: 'audit' + i,
        policy: pack.examConfig?.mockPolicy,
      })
      const total = mock.reduce((s, x) => s + getQuestionMaxScore(x), 0)
      low = Math.min(total, low)
      high = Math.max(total, high)
      if (
        total !== 120 ||
        new Set(mock.map((x) => x.id)).size !== mock.length ||
        (sub.length
          ? ['short_answer', 'indefinite_choice'].some(
              (t) => new Set(mock.filter((x) => x.type === t).map((x) => x.caseId)).size !== 3,
            )
          : mock.length !== 100 || mock.filter((x) => x.type === 'single_choice').length !== 80)
      )
        invalid++
    }
    sims[strategy] = { invalid, low, high }
  }
  const full = sub.filter(
    (x) =>
      scoreSubjectiveQuestion({
        ...x,
        gradingStatus: 'self',
        rubricScores: Object.fromEntries(x.rubric.map((r) => [r.id, 1])),
      }).earnedScore !== x.maxScore,
  )
  const halfItems = sub.flatMap((x) =>
    x.rubric
      .filter((r) => r.score === 0.5)
      .map((r) => scoreSubjectiveQuestion({ ...x, gradingStatus: 'self', rubricScores: { [r.id]: 0.5 } }).earnedScore),
  )
  console.log(pack.subject.code, {
    singleHalfHitZeros: halfItems.filter((value) => value === 0).length,
    estimated: sub.filter((x) => x.scoreSource === 'estimated').length,
    checks,
    mismatches: mismatches.length,
    fullRubricFails: full.map((x) => x.id),
    sims,
    notices: qs.filter((x) => x.notice).length,
    missingRef: qs.filter((x) => !x.lectureRef).length,
    sole: [...buildKnowledgePointAdaptiveStats(pack, createEmptyProgress(), start).values()].filter(
      (x) => x.questionCount === 1,
    ).length,
  })
  for (const year of new Set(qs.map((x) => x.year))) {
    const paper = qs.filter((x) => x.year === year)
    const { settled } = buildSettledRunFromActive(active(pack, paper), pack, {}, { now: start + 200 })
    const result = read({ ...createEmptyProgress(), schemaVersion: 2, settledRuns: { [id]: settled } }).settledRuns[id]
    assert.equal(result?.maxScore, 120, pack.subject.code + ' ' + year)
  }
}
// Compare normal restoration, archive restoration, and delayed clear.
const { clearProgressRecords, clearProgressRecordsUpTo, pruneSettledRuns, restoreHistoryArchive } = lib
const snapshot = (pack, a, now) =>
  read({
    ...createEmptyProgress(),
    schemaVersion: 2,
    updatedAt: now,
    settledRuns: { [a.id]: buildSettledRunFromActive(a, pack, {}, { now }).settled },
  })
const first = snapshot(p, active(p, [q]), start + 10)
const stat = buildSubjectStats(p, first, start + 50).get(q.canonicalId)
console.log('first', stat.attemptCount, stat.consecutiveCorrect, stat.reviewStage)
const next = active(p, [q], 'new_run')
next.createdAt = next.updatedAt = start + 200
const later = snapshot(p, next, start + 300)
const remote = mergeProgress(first, later)
const cleared = clearProgressRecords(remote, {}, start + 100).progress
console.log(
  'offline clear',
  Object.keys(cleared.settledRuns),
  cleared.deletedRunIds,
  'after sync B',
  Object.keys(mergeProgress(cleared, later).settledRuns),
  'control',
  Object.keys(clearProgressRecordsUpTo(remote, {}, start + 100).progress.settledRuns),
)
const pruned = pruneSettledRuns(first, [id], start + 400).progress
const restored = restoreHistoryArchive(pruned, first, start + 500)
const backup = restoreProgressFromBackup(createEmptyProgress(), read(restored.progress), start + 600)
console.log(
  'archive restore',
  Object.keys(restored.progress.settledRuns),
  restored.progress.restoredRunIds,
  'fresh backup',
  Object.keys(backup.progress.settledRuns),
  backup.progress.restoredRunIds,
  'rejoin old',
  Object.keys(mergeProgress(backup.progress, pruned).settledRuns),
  'original rejoin',
  Object.keys(mergeProgress(restored.progress, pruned).settledRuns),
)
// Two devices submit different text to the same run. Only the second receives a grade.
const subj = k.questions.find((x) => x.type === 'short_answer'),
  b = active(k, [subj])
const draft = b.drafts[subj.id]
draft.textAnswer = 'first'
const A = snapshot(k, b, start + 10)
draft.textAnswer = 'different'
const B = snapshot(k, b, start + 20)
const r = B.settledRuns[id]
Object.assign(r.items[0], {
  earnedScore: subj.maxScore,
  outcome: 'correct',
  gradingStatus: 'self',
  selfGradedAt: start + 100,
  manualScoreOverride: subj.maxScore,
})
delete r.pendingCount
Object.assign(r, { correctCount: 1, skippedCount: 0, totalScore: subj.maxScore, updatedAt: start + 100 })
const pair = mergeProgress(A, read(B)).settledRuns[id]
console.log(
  'conflicting answers',
  pair.items[0].textAnswer,
  pair.totalScore,
  pair.items[0].gradingStatus,
  pair.maxScore,
  'reimport',
  read({ ...A, settledRuns: { [id]: pair } }).settledRuns[id]?.totalScore,
)
console.log(
  'ai import',
  parseAiGradePayload(JSON.stringify({ grades: [{ questionId: subj.id, manualScoreOverride: subj.maxScore }] }), [
    subj,
  ]),
)
const all = k.questions.filter((x) => x.rubric)
console.log(
  'half-item-no-credit',
  all.filter((x) => x.rubric.some((r) => r.score === 0.5)).length,
  all.flatMap((x) => x.rubric).filter((r) => r.score === 0.5).length,
)
for (const pack of [p, c, k]) {
  const qs = pack.questions
  const group = Object.groupBy(qs, (x) =>
    JSON.stringify([x.stem.trim().replace(/\s/g, ''), x.options.map((o) => o.text), x.caseId, x.imagePaths]),
  )
  console.log(
    pack.subject.code,
    'duplicate',
    Object.values(group)
      .filter((g) => g.length > 1)
      .map((g) => g.map((x) => x.id)),
    'notice',
    Object.fromEntries(Object.entries(Object.groupBy(qs, (x) => x.notice?.level)).map(([k, v]) => [k, v.length])),
  )
}

// Offline simulation. Do not send any HTTP requests.
const originalFetch = globalThis.fetch
const phrase = 'offline-fixture'
const encoded = await lib.encryptProgress(remote, phrase)
let uploaded
globalThis.fetch = async (_url, init) => {
  if (init?.method === 'PUT') {
    uploaded = JSON.parse(Buffer.from(JSON.parse(init.body).content, 'base64').toString())
    return globalThis.Response.json({ content: { sha: 'b'.repeat(40) } })
  }
  return globalThis.Response.json({
    type: 'file',
    sha: 'a'.repeat(40),
    encoding: 'base64',
    content: Buffer.from(JSON.stringify(encoded)).toString('base64'),
  })
}
try {
  const result = await lib.syncWithGitHub(
    clearProgressRecords(first, {}, start + 100).progress,
    { githubOwner: 'test', githubRepo: 'test', githubPath: 'progress.json', githubBranch: 'sync' },
    { githubToken: 'fixture', syncPassphrase: phrase },
    { clearOptions: {}, clearRequestedAt: start + 100, clearOperationId: 'testclear' },
  )
  const back = await lib.decryptProgress(uploaded, phrase)
  console.log(
    'cloud recheck',
    result.pushed,
    Object.keys(back.settledRuns),
    back.deletedRunIds,
    'rejoin B',
    Object.keys(mergeProgress(later, back).settledRuns),
  )
} finally {
  globalThis.fetch = originalFetch
}
const pending = snapshot(
  k,
  active(
    k,
    k.questions.filter((x) => x.year === subj.year),
  ),
  start + 500,
).settledRuns[id]
console.log(
  'pending full paper',
  pending.totalScore,
  pending.maxScore,
  pending.pendingCount,
  lib.buildHistorySummary([pending]).recentRuns,
)
const partial = globalThis.structuredClone(B)
Object.assign(partial.settledRuns[id].items[0], { earnedScore: 3, manualScoreOverride: 3, outcome: 'omission' })
Object.assign(partial.settledRuns[id], { totalScore: 3, correctCount: 0, omissionCount: 1 })
const part = read(partial)
console.log(
  'partial',
  buildSubjectStats(k, part).get(subj.canonicalId)?.reviewStage,
  lib.buildHistorySummary(Object.values(part.settledRuns)).correctRatePct,
)
// Check the exact passing boundary on a fully graded, valid annual paper.
const boundary = active(
  p,
  p.questions.filter((x) => x.year === q.year),
)
let singles = 0
for (const question of p.questions.filter((x) => x.year === q.year)) {
  const item = boundary.drafts[question.id]
  if (question.type === 'single_choice') {
    if (++singles > 71) item.selected = []
  } else item.selected = []
}
const multi = p.questions.find((x) => x.year === q.year && x.type === 'multiple_choice')
boundary.drafts[multi.id].selected = multi.correctOptionIds.slice(0, 1)
const paper = snapshot(p, boundary, start + 200).settledRuns[id]
const summary = lib.buildHistorySummary([paper])
console.log('boundary', paper.totalScore, paper.maxScore, summary.avgPct, summary.passRatePct)
const unseen = lib.selectAdaptiveReviewQuestions(p, createEmptyProgress(), p.questions, { nowMs: start })
console.log('new user adaptive', unseen.questions.length, unseen.coverageKpCount)

// Timings are indicative CPU measurements, without IndexedDB, rendering, or network I/O.
for (const count of [30, 180, 365]) {
  const runs = {}
  for (let j = 0; j < count; j++) {
    const a = active(p, p.questions.slice(0, 100), 'exam_' + j)
    const now = start - (count - j) * 86400000
    a.createdAt = a.updatedAt = now
    runs[a.id] = buildSettledRunFromActive(a, p, {}, { now: now + 2000 }).settled
  }
  const data = { ...createEmptyProgress(), settledRuns: runs }
  const json = JSON.stringify(data)
  function time(fn) {
    const times = []
    for (let j = 0; j < 5; j++) {
      const t = performance.now()
      fn()
      times.push(performance.now() - t)
    }
    return times.sort((a, b) => a - b)[2].toFixed(1)
  }
  console.log(
    count,
    (Buffer.byteLength(json) / 1048576).toFixed(2),
    'MiB',
    'serialize',
    time(() => JSON.stringify(data)),
    'read',
    time(() => parseImportedBackupWithReport(JSON.parse(json))),
    'stats',
    time(() => buildSubjectStats(p, data)),
    'adaptive',
    time(() => buildKnowledgePointAdaptiveStats(p, data)),
  )
}
