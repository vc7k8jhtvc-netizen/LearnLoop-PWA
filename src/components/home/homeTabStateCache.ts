import type { MistakeReason } from '../../types'
import type { LectureSearchScope, SearchFieldScope, SearchTypeFilter } from '../../lib/search'
import type { KpFilterMode, KpSortMode } from './KnowledgePointControls'
import type { SearchTargetMode } from './search/searchShared'
import type { BankFilterMode } from './WrongBankTab'

export interface KpTabStateSnapshot {
  search: string
  group: string
  filter: KpFilterMode
  sort: KpSortMode
  openChapterKeys: string[] | undefined
  filteredVisibleCount: number
  selectedKpIds?: number[]
}

export interface SearchTabStateSnapshot {
  query: string
  target: SearchTargetMode
  scope: SearchFieldScope
  lectureScope: LectureSearchScope
  type: SearchTypeFilter
  year: string
  crossSubject: boolean
  visibleLimit: number
  expandedIds: Record<string, boolean>
}

export interface BankTabStateSnapshot {
  filter: BankFilterMode
  reasonFilter: MistakeReason | 'all'
  advancedFiltersOpen: boolean
  visibleLimit: number
  expandedIds: Record<string, boolean>
}

export interface AnnualTabStateSnapshot {
  expandedYear: string | null
}

const kpCache = new Map<string, KpTabStateSnapshot>()
const searchCache = new Map<string, SearchTabStateSnapshot>()
const bankCache = new Map<string, BankTabStateSnapshot>()
const annualCache = new Map<string, AnnualTabStateSnapshot>()

export function getKpTabState(subjectCode: string): KpTabStateSnapshot | undefined {
  return kpCache.get(subjectCode)
}

export function setKpTabState(subjectCode: string, state: KpTabStateSnapshot): void {
  kpCache.set(subjectCode, state)
}

export function getSearchTabState(subjectCode: string): SearchTabStateSnapshot | undefined {
  return searchCache.get(subjectCode)
}

export function setSearchTabState(subjectCode: string, state: SearchTabStateSnapshot): void {
  searchCache.set(subjectCode, state)
}

export function getBankTabState(subjectCode: string): BankTabStateSnapshot | undefined {
  return bankCache.get(subjectCode)
}

export function setBankTabState(subjectCode: string, state: BankTabStateSnapshot): void {
  bankCache.set(subjectCode, state)
}

export function getAnnualTabState(subjectCode: string): AnnualTabStateSnapshot | undefined {
  return annualCache.get(subjectCode)
}

export function setAnnualTabState(subjectCode: string, state: AnnualTabStateSnapshot): void {
  annualCache.set(subjectCode, state)
}

export function clearHomeTabStateCacheForTests(): void {
  kpCache.clear()
  searchCache.clear()
  bankCache.clear()
  annualCache.clear()
}
