import { h } from 'preact'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KnowledgePointsTab } from '../components/home/KnowledgePointsTab'
import { clearHomeTabStateCacheForTests, getKpTabState, setKpTabState } from '../components/home/homeTabStateCache'
import { type MiniDomHandle, flushMicrotasks, installMiniDom, renderComponent } from './helpers/miniDom'
import { makeSampleSubjectPack } from './helpers/testPackFixture'

describe('KnowledgePointsTab merged practice selection (issue #42 P3-15)', () => {
  let dom: MiniDomHandle

  beforeEach(() => {
    dom = installMiniDom()
    clearHomeTabStateCacheForTests()
  })

  afterEach(() => {
    clearHomeTabStateCacheForTests()
    dom.teardown()
  })

  it('clears live and cached selections before starting a merged run so remounts do not restore them', async () => {
    const pack = makeSampleSubjectPack()
    const eligible = pack.questions.filter((q) => !q.isolated)
    setKpTabState(pack.subject.code, {
      search: '',
      group: '全部',
      filter: 'all',
      sort: 'order',
      openChapterKeys: undefined,
      filteredVisibleCount: 20,
      selectedKpIds: [10],
    })
    const onStartRun = vi.fn()
    const tabProps = {
      pack,
      eligibleQuestions: eligible,
      stats: new Map(),
      adaptiveStats: new Map(),
      onSelectionCountChange: vi.fn(),
      onStartRun,
      onNotify: vi.fn(),
    }
    renderComponent(h(KnowledgePointsTab, tabProps), dom.container)
    await flushMicrotasks()
    expect(dom.container.querySelector('.stickySelectionBar')).not.toBeNull()

    const startBtn = Array.from(dom.container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('合并开练'),
    )!
    startBtn.click()
    expect(onStartRun).toHaveBeenCalledTimes(1)
    expect(getKpTabState(pack.subject.code)?.selectedKpIds).toEqual([])

    // Simulate returning to the homepage tab: cached selection must stay empty.
    renderComponent(null, dom.container)
    await flushMicrotasks()
    renderComponent(h(KnowledgePointsTab, tabProps), dom.container)
    await flushMicrotasks()
    expect(dom.container.querySelector('.stickySelectionBar')).toBeNull()
  })
})
