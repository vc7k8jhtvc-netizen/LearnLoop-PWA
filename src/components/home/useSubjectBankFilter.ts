import { useEffect, useState } from 'preact/hooks'
import type { BankFilterMode } from './WrongBankTab'
import { getBankTabState } from './homeTabStateCache'

/**
 * Keeps the wrong-bank filter coupled to the active subject: initializes from the
 * subject's tab cache and restores the cached filter whenever the subject changes,
 * including after the bank tab was unmounted while another tab was displayed.
 */
export function useSubjectBankFilter(subjectCode: string): readonly [BankFilterMode, (next: BankFilterMode) => void] {
  const [bankFilter, setBankFilter] = useState<BankFilterMode>(
    () => getBankTabState(subjectCode)?.filter ?? 'current_wrong',
  )

  useEffect(() => {
    setBankFilter(getBankTabState(subjectCode)?.filter ?? 'current_wrong')
  }, [subjectCode])

  return [bankFilter, setBankFilter] as const
}
