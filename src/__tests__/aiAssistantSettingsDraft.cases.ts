import { h } from 'preact'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fakeIdb } from './helpers/aiAssistantIdbMock'
import { AiAssistantSettingsCard } from '../components/settings/AiAssistantSettingsCard'
import { AI_CONFIG_KEY, saveAiConfig, type AiConfig } from '../lib/aiConfig'
import { installMiniDom, MiniEvent, renderComponent } from './helpers/miniDom'
import { flushAllMicrotasks, VALID_CONFIG } from './helpers/aiAssistantTestSupport'

describe('AI settings draft persistence', () => {
  afterEach(() => {
    fakeIdb.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  function makeMemoryStorage(): Storage & { dump: () => Record<string, string> } {
    const map = new Map<string, string>()
    return {
      get length() {
        return map.size
      },
      clear: () => map.clear(),
      getItem: (key: string) => map.get(key) ?? null,
      key: (index: number) => Array.from(map.keys())[index] ?? null,
      removeItem: (key: string) => {
        map.delete(key)
      },
      setItem: (key: string, value: string) => {
        map.set(key, String(value))
      },
      dump: () => Object.fromEntries(map),
    }
  }

  it('restores non-sensitive drafts from sessionStorage, never stores API Key, clears on save, and warns before unload', async () => {
    await saveAiConfig({ ...VALID_CONFIG, showCitations: true })
    const dom = installMiniDom()
    const storage = makeMemoryStorage()
    dom.window.sessionStorage = storage
    const notify = vi.fn()
    try {
      renderComponent(h(AiAssistantSettingsCard, { onNotify: notify }), dom.container)
      await flushAllMicrotasks()
      const modelInput = dom.container.querySelector('#ai-model') as unknown as HTMLInputElement
      const effortSelect = dom.container.querySelector('#ai-reasoning-effort') as unknown as HTMLSelectElement
      const tempInput = dom.container.querySelector('#ai-temperature') as unknown as HTMLInputElement
      const citationsCheckbox = dom.container.querySelector('#ai-show-citations') as unknown as HTMLInputElement
      const apiKeyInput = dom.container.querySelector('#ai-api-key') as unknown as HTMLInputElement

      modelInput.value = 'deepseek-draft-model'
      modelInput.dispatchEvent(new MiniEvent('input', { bubbles: true }) as unknown as Event)
      effortSelect.value = 'max'
      effortSelect.dispatchEvent(new MiniEvent('change', { bubbles: true }) as unknown as Event)
      tempInput.value = '1.1'
      tempInput.dispatchEvent(new MiniEvent('input', { bubbles: true }) as unknown as Event)
      citationsCheckbox.checked = false
      citationsCheckbox.dispatchEvent(new MiniEvent('change', { bubbles: true }) as unknown as Event)
      apiKeyInput.value = 'sk-never-persist-me'
      apiKeyInput.dispatchEvent(new MiniEvent('input', { bubbles: true }) as unknown as Event)
      await flushAllMicrotasks()

      const stored = JSON.stringify(storage.dump())
      expect(stored).toContain('deepseek-draft-model')
      expect(stored).not.toContain('sk-never-persist-me')
      expect(stored).not.toContain('sk-test-secret-key')

      renderComponent(null, dom.container)
      await flushAllMicrotasks()
      renderComponent(h(AiAssistantSettingsCard, { onNotify: notify }), dom.container)
      await flushAllMicrotasks()
      expect((dom.container.querySelector('#ai-model') as unknown as HTMLInputElement).value).toBe(
        'deepseek-draft-model',
      )
      expect((dom.container.querySelector('#ai-reasoning-effort') as unknown as HTMLSelectElement).value).toBe('max')
      expect((dom.container.querySelector('#ai-temperature') as unknown as HTMLInputElement).value).toBe('1.1')
      expect((dom.container.querySelector('#ai-show-citations') as unknown as HTMLInputElement).checked).toBe(false)
      expect((dom.container.querySelector('#ai-api-key') as unknown as HTMLInputElement).value).toBe(
        'sk-test-secret-key',
      )
      expect(dom.container.textContent).toContain('有未保存更改')

      const beforeUnloadEvent = new MiniEvent('beforeunload', { cancelable: true })
      ;(dom.window.dispatchEvent as (event: Event) => boolean)(beforeUnloadEvent as unknown as Event)
      expect(beforeUnloadEvent.defaultPrevented).toBe(true)

      const saveButton = Array.from(dom.container.querySelectorAll('button')).find((button) =>
        button.textContent?.includes('保存 AI 配置'),
      )!
      saveButton.click()
      await flushAllMicrotasks()
      expect(storage.getItem('learnloop:ai-config-draft-v1')).toBeNull()
      expect(JSON.stringify(storage.dump())).not.toContain('sk-test-secret-key')

      const afterSaveEvent = new MiniEvent('beforeunload', { cancelable: true })
      ;(dom.window.dispatchEvent as (event: Event) => boolean)(afterSaveEvent as unknown as Event)
      expect(afterSaveEvent.defaultPrevented).toBe(false)
      expect(dom.container.textContent).not.toContain('有未保存更改')
    } finally {
      dom.teardown()
    }
  })

  it('never writes back a cleared API key or overwrites a rotated key when toggling citations (issue #42 P2-8)', async () => {
    await saveAiConfig({ ...VALID_CONFIG, showCitations: true })
    const dom = installMiniDom()
    const notify = vi.fn()
    try {
      renderComponent(h(AiAssistantSettingsCard, { onNotify: notify }), dom.container)
      await flushAllMicrotasks()
      expect((dom.container.querySelector('#ai-api-key') as unknown as HTMLInputElement).value).toBe(
        'sk-test-secret-key',
      )

      // Another tab cleared the config without this tab receiving a broadcast.
      fakeIdb.delete(AI_CONFIG_KEY)
      const checkbox = dom.container.querySelector('#ai-show-citations') as unknown as HTMLInputElement
      checkbox.checked = false
      checkbox.dispatchEvent(new MiniEvent('change', { bubbles: true }) as unknown as Event)
      await flushAllMicrotasks()
      expect(fakeIdb.has(AI_CONFIG_KEY)).toBe(false)
      expect((dom.container.querySelector('#ai-api-key') as unknown as HTMLInputElement).value).toBe('')
      expect(dom.container.textContent).toContain('未配置')

      // Another tab rotated the key; toggling citations keeps the rotated key intact.
      fakeIdb.set(AI_CONFIG_KEY, {
        __v: 1,
        revision: 9,
        savedAt: 2,
        data: { ...VALID_CONFIG, apiKey: 'sk-rotated-key', showCitations: true },
        schemaVersion: 2,
      })
      renderComponent(null, dom.container)
      await flushAllMicrotasks()
      renderComponent(h(AiAssistantSettingsCard, { onNotify: notify }), dom.container)
      await flushAllMicrotasks()
      const rotatedCheckbox = dom.container.querySelector('#ai-show-citations') as unknown as HTMLInputElement
      rotatedCheckbox.checked = false
      rotatedCheckbox.dispatchEvent(new MiniEvent('change', { bubbles: true }) as unknown as Event)
      await flushAllMicrotasks()
      const raw = fakeIdb.get(AI_CONFIG_KEY) as { revision: number; data: AiConfig }
      expect(raw.revision).toBeGreaterThan(9)
      expect(raw.data.apiKey).toBe('sk-rotated-key')
      expect(raw.data.showCitations).toBe(false)
      expect((dom.container.querySelector('#ai-api-key') as unknown as HTMLInputElement).value).toBe('sk-rotated-key')
    } finally {
      dom.teardown()
    }
  })

  it('reloads the form when another tab broadcasts an AI config change', async () => {
    await saveAiConfig({ ...VALID_CONFIG, showCitations: true })
    const channels = new Set<MockBroadcastChannel>()
    class MockBroadcastChannel {
      name: string
      onmessage: ((event: MessageEvent) => void) | null = null
      closed = false
      constructor(name: string) {
        this.name = name
        channels.add(this)
      }
      postMessage(data: unknown) {
        for (const ch of channels) {
          if (ch !== this && !ch.closed && ch.name === this.name) {
            ch.onmessage?.({ data } as MessageEvent)
          }
        }
      }
      close() {
        this.closed = true
        channels.delete(this)
      }
    }
    vi.stubGlobal('BroadcastChannel', MockBroadcastChannel)
    const dom = installMiniDom()
    const notify = vi.fn()
    const external = new MockBroadcastChannel('learnloop-progress-sync')
    try {
      renderComponent(h(AiAssistantSettingsCard, { onNotify: notify }), dom.container)
      await flushAllMicrotasks()
      expect((dom.container.querySelector('#ai-api-key') as unknown as HTMLInputElement).value).toBe(
        'sk-test-secret-key',
      )
      fakeIdb.delete(AI_CONFIG_KEY)
      external.postMessage({ type: 'storage-updated', key: AI_CONFIG_KEY, revision: 42, senderId: 'other-tab' })
      await flushAllMicrotasks()
      expect((dom.container.querySelector('#ai-api-key') as unknown as HTMLInputElement).value).toBe('')
      expect(dom.container.textContent).toContain('未配置')
    } finally {
      external.close()
      dom.teardown()
      vi.unstubAllGlobals()
    }
  })
})
