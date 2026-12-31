import fs from 'node:fs'
import path from 'node:path'
import { h } from 'preact'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppToast } from '../components/app/AppOverlays'
import { ExplanationText } from '../components/ExplanationText'
import { AnnualPapersTab } from '../components/home/AnnualPapersTab'
import { SearchControlsPanel } from '../components/home/search/SearchControlsPanel'
import { clearHomeTabStateCacheForTests } from '../components/home/homeTabStateCache'
import { LectureBlockList } from '../components/lecture/LectureBlockList'
import type { LectureEntry } from '../types'
import { type MiniDomHandle, flushMicrotasks, installMiniDom, renderComponent } from './helpers/miniDom'
import { makeSampleSubjectPack } from './helpers/testPackFixture'

const ROOT = path.resolve(__dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

describe('audit regression fixes', () => {
  let dom: MiniDomHandle

  beforeEach(() => {
    dom = installMiniDom()
    clearHomeTabStateCacheForTests()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    dom.teardown()
  })

  it('uses hyphenated SVG presentation attributes so Preact renders rings, gauges, and gradients', () => {
    const camelSvgAttr =
      /\b(strokeDasharray|strokeDashoffset|strokeWidth|strokeLinecap|strokeLinejoin|stopColor|stopOpacity|textAnchor|fillOpacity|fillRule|clipPath|clipRule)\s*=/
    const files = [
      'src/components/home/LearningHeroCard.tsx',
      'src/components/history/HistorySummaryDashboard.tsx',
      'src/components/history/TrendChartCard.tsx',
    ]
    for (const file of files) {
      expect(read(file), `${file} must not pass camelCase SVG attributes to Preact`).not.toMatch(camelSvgAttr)
    }
    const hero = read('src/components/home/LearningHeroCard.tsx')
    expect(hero).toContain('stroke-dasharray=')
    const gauge = read('src/components/history/HistorySummaryDashboard.tsx')
    expect(gauge).toContain('stroke-dasharray=')
    const trend = read('src/components/history/TrendChartCard.tsx')
    expect(trend).toContain('stop-color=')
    expect(trend).toContain('stop-opacity=')
    expect(trend).toContain('text-anchor=')
    expect(trend).toContain('stroke-width=')
  })

  it('portals toast live regions outside #app so focus-trap inert never silences announcements', () => {
    const appRoot = dom.document.createElement('div')
    appRoot.id = 'app'
    dom.document.body.appendChild(appRoot)
    renderComponent(h(AppToast, { toast: { msg: '已复制回复', tone: 'success' } }), appRoot)
    expect(appRoot.querySelector('.toast')).toBeNull()
    expect(appRoot.querySelector('[role="status"]')).toBeNull()
    const toast = dom.document.body.querySelector('.toast')
    expect(toast?.textContent).toContain('已复制回复')
    const status = dom.document.querySelectorAll('[role="status"]').find((el) => el.textContent.includes('已复制回复'))
    expect(status).toBeTruthy()
    renderComponent(null, appRoot)
    dom.document.body.removeChild(appRoot)
  })

  it('cancels auto-advance when an explanation image opens in the lightbox', async () => {
    const onImageZoom = vi.fn()
    renderComponent(
      h(ExplanationText, {
        text: '参考解析',
        imagePaths: ['data/images/fire_technical/2021_q10_stem.webp'],
        imageAltTexts: ['题图说明'],
        onImageZoom,
      }),
      dom.container,
    )
    await flushMicrotasks()
    const button = dom.container.querySelector('button.explanationImageBtn')
    expect(button).toBeTruthy()
    button!.click()
    await flushMicrotasks()
    expect(onImageZoom).toHaveBeenCalledTimes(1)
    expect(read('src/components/practice/ResultExplanationPanel.tsx')).toContain('onImageZoom={onCancelAutoAdvance}')
  })

  it('shows search target counts only for the active target instead of a misleading (0)', async () => {
    const baseProps = {
      subjectCode: 'fire_technical',
      subjectShortName: '技术实务',
      searchQuery: '防火',
      searchScope: 'all' as const,
      lectureScope: 'all' as const,
      searchType: 'all' as const,
      searchYear: 'all',
      crossSubject: false,
      canSearchLectures: true,
      canCrossSearch: false,
      hasLoadedTargetLectures: true,
      searchTokens: ['防火'],
      isQueryPending: false,
      availableYears: ['2026', '2025'],
      matchesBySubject: [],
      isMultiSubjectResult: false,
      onQueryInput: vi.fn(),
      onClearQuery: vi.fn(),
      onSelectHotKeyword: vi.fn(),
      onChangeTarget: vi.fn(),
      onChangeCrossSubject: vi.fn(),
      onChangeSearchScope: vi.fn(),
      onChangeSearchType: vi.fn(),
      onChangeSearchYear: vi.fn(),
      onChangeLectureScope: vi.fn(),
      onStartSearchPractice: vi.fn(),
    }
    const targetButtonTexts = () =>
      dom.container
        .querySelectorAll('.modeSegment button')
        .map((b) => (b.textContent ?? '').replace(/\s+/g, ' ').trim())
        .filter((text) => text.startsWith('真题题库') || text.startsWith('2026 讲义'))

    renderComponent(
      h(SearchControlsPanel, { ...baseProps, searchTarget: 'lectures', searchMatches: [], lectureMatchesCount: 3 }),
      dom.container,
    )
    expect(targetButtonTexts()).toEqual(['真题题库', '2026 讲义 (3)'])

    renderComponent(
      h(SearchControlsPanel, {
        ...baseProps,
        searchTarget: 'questions',
        searchMatches: [{} as never],
        lectureMatchesCount: 0,
      }),
      dom.container,
    )
    expect(targetButtonTexts()).toEqual(['真题题库 (1)', '2026 讲义'])
  })

  it('updates the annual paper toggle label between expand and collapse', async () => {
    const pack = makeSampleSubjectPack()
    renderComponent(
      h(AnnualPapersTab, {
        subjectCode: 'fire_technical',
        yearSummaries: [
          {
            year: '2025',
            totalCount: 3,
            eligibleCount: 3,
            isolatedCount: 0,
            answeredCount: 0,
            correctLatestCount: 0,
            wrongLatestCount: 0,
          },
        ],
        eligibleQuestions: pack.questions,
        onStartAnnualPaper: vi.fn(),
      }),
      dom.container,
    )
    await flushMicrotasks()
    const toggle = () => dom.container.querySelectorAll('button').find((b) => b.getAttribute('aria-expanded') !== null)!
    expect(toggle().getAttribute('aria-label')).toBe('展开 2025 年专项入口')
    toggle().click()
    await flushMicrotasks()
    expect(toggle().getAttribute('aria-label')).toBe('收起 2025 年专项入口')
    expect(toggle().getAttribute('aria-expanded')).toBe('true')
  })

  it('guards native SVG attributes with hyphenated light/dark frame-blocker theming', () => {
    const css = read('public/frame-blocker.css')
    expect(css).not.toContain('prefers-color-scheme')
    expect(css).toContain("html[data-theme='dark'] #frame-blocker")
  })

  it('renders lecture heading figures, groups multi-figure blocks, and marks figures as zoomable', async () => {
    const headingBlock = {
      kind: 'heading' as const,
      page: 9,
      text: '（三）自燃点',
      imagePaths: ['data/images/fire_technical/lecture_p009_1.webp'],
      imageAltTexts: ['实验装置剖面图'],
    }
    const multiBlock = {
      kind: 'text' as const,
      page: 9,
      text: '多图段落',
      imagePaths: ['data/images/fire_technical/lecture_p009_2.webp', 'data/images/fire_technical/lecture_p009_3.webp'],
      imageAltTexts: ['配图一', '配图二'],
    }
    const singleBlock = {
      kind: 'text' as const,
      page: 10,
      text: '单图段落',
      imagePaths: ['data/images/fire_technical/lecture_p010_1.webp'],
      imageAltTexts: ['配图三'],
    }
    const sec = {
      id: 'sec-1',
      title: '一、燃烧',
      pageStart: 9,
      pageEnd: 10,
      blocks: [headingBlock, multiBlock, singleBlock],
    }
    const lecture: LectureEntry = {
      kpId: 1,
      code: 'L01',
      lessonNo: 1,
      title: '第01讲 燃烧',
      chapter: '第一篇',
      pageStart: 9,
      pageEnd: 10,
      outline: [],
      sections: [sec],
    }
    renderComponent(
      h(LectureBlockList, {
        lecture,
        subjectCode: 'fire_technical',
        isTargetLecture: false,
        searchTokens: [],
        searchHitCount: 0,
        lectureMetaMatched: false,
        filteredSections: [
          {
            sec,
            sectionTitleHit: false,
            visibleBlocks: [headingBlock, multiBlock, singleBlock].map((blk, origIndex) => ({
              blk,
              origIndex,
              isSearchMatch: false,
            })),
          },
        ],
        maskTableNumbers: false,
        maskableTableCellCount: 0,
        expandAllExamples: false,
        expandedExamples: {},
        revealedAnswers: {},
        questionMetaById: new Map(),
        onToggleExample: vi.fn(),
        onToggleExampleAnswer: vi.fn(),
        onDisableTableMask: vi.fn(),
        onClearSearch: vi.fn(),
        onClose: vi.fn(),
      }),
      dom.container,
    )
    await flushMicrotasks()

    const headingWrap = dom.container.querySelector('.lectureHeadingWrap')!
    expect(headingWrap.querySelector('h4.lectureSubHeading')?.textContent).toContain('自燃点')
    expect(headingWrap.querySelector('.lectureBlockImages img')?.getAttribute('alt')).toBe('实验装置剖面图')
    expect(dom.container.querySelectorAll('.lectureBlockImages.multi img')).toHaveLength(2)
    expect(dom.container.querySelectorAll('.lectureBlockImages:not(.multi) img')).toHaveLength(2)
    expect(dom.container.querySelectorAll('.lectureImageZoomHint')).toHaveLength(4)
  })

  it('shows linked question notice labels on lecture examples and full detail only after answer reveal', async () => {
    const exampleBlock = {
      kind: 'example' as const,
      page: 12,
      linkedQuestionId: 7001,
      text: '1．下列检查结果中，符合现行国家标准的有（ ）。\nA．甲\nB．乙\n【答案】A\n【解析】按现行标准。',
    }
    const sec = {
      id: 'sec-ex-1',
      title: '随堂例题',
      pageStart: 12,
      pageEnd: 12,
      blocks: [exampleBlock],
    }
    const lecture: LectureEntry = {
      kpId: 1,
      code: 'L01',
      lessonNo: 1,
      title: '第01讲 例题',
      chapter: '第一篇',
      pageStart: 12,
      pageEnd: 12,
      outline: [],
      sections: [sec],
    }
    const questionMetaById = new Map([
      [
        7001,
        {
          canonicalId: 7001,
          year: '2026',
          questionNo: 1,
          isolated: false,
          notice: { level: 'verification_pending' as const, label: '现行标准提示', detail: '详细说明待核对' },
        },
      ],
    ])
    const renderList = (expandedExamples: Record<string, boolean>, revealedAnswers: Record<string, boolean>) =>
      renderComponent(
        h(LectureBlockList, {
          lecture,
          subjectCode: 'fire_technical',
          isTargetLecture: false,
          searchTokens: [],
          searchHitCount: 0,
          lectureMetaMatched: false,
          filteredSections: [
            {
              sec,
              sectionTitleHit: false,
              visibleBlocks: [{ blk: exampleBlock, origIndex: 0, isSearchMatch: false }],
            },
          ],
          maskTableNumbers: false,
          maskableTableCellCount: 0,
          expandAllExamples: false,
          expandedExamples,
          revealedAnswers,
          questionMetaById,
          onToggleExample: vi.fn(),
          onToggleExampleAnswer: vi.fn(),
          onDisableTableMask: vi.fn(),
          onClearSearch: vi.fn(),
          onClose: vi.fn(),
        }),
        dom.container,
      )
    renderList({}, {})
    await flushMicrotasks()
    expect(dom.container.textContent).toContain('现行标准提示')
    expect(dom.container.textContent).not.toContain('详细说明待核对')
    renderList({ 'sec-ex-1-0': true }, { 'sec-ex-1-0': true })
    await flushMicrotasks()
    expect(dom.container.textContent).toContain('详细说明待核对')
  })
})
