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

  it('disables the citations toggle before an API key is configured so no unsavable dirty state forms', async () => {
    const dom = installMiniDom()
    try {
      renderComponent(h(AiAssistantSettingsCard, { onNotify: vi.fn() }), dom.container)
      await flushAllMicrotasks()
      const checkbox = dom.container.querySelector('#ai-show-citations') as unknown as HTMLInputElement
      expect(checkbox.disabled).toBe(true)
      expect(dom.container.textContent).toContain('配置并保存 API Key 后可修改此偏好')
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

  it('blocks a dirty save from resurrecting a cleared config and requires re-entering the API Key', async () => {
    await saveAiConfig({ ...VALID_CONFIG, showCitations: true })
    const dom = installMiniDom()
    const notify = vi.fn()
    try {
      renderComponent(h(AiAssistantSettingsCard, { onNotify: notify }), dom.container)
      await flushAllMicrotasks()
      const modelInput = dom.container.querySelector('#ai-model') as unknown as HTMLInputElement
      modelInput.value = 'deepseek-flash-dirty'
      modelInput.dispatchEvent(new MiniEvent('input', { bubbles: true }) as unknown as Event)
      await flushAllMicrotasks()
      fakeIdb.delete(AI_CONFIG_KEY)

      const saveButton = Array.from(dom.container.querySelectorAll('button')).find((button) =>
        button.textContent?.includes('保存 AI 配置'),
      )!
      saveButton.click()
      await flushAllMicrotasks()
      expect(fakeIdb.has(AI_CONFIG_KEY)).toBe(false)
      expect((dom.container.querySelector('#ai-api-key') as unknown as HTMLInputElement).value).toBe('')
      expect(dom.container.textContent).toContain('已清除 AI 配置')
      expect(notify).toHaveBeenCalledWith(expect.stringContaining('已清除 AI 配置'), 'error')

      const apiKeyInput = dom.container.querySelector('#ai-api-key') as unknown as HTMLInputElement
      apiKeyInput.value = 'sk-reentered-key'
      apiKeyInput.dispatchEvent(new MiniEvent('input', { bubbles: true }) as unknown as Event)
      await flushAllMicrotasks()
      saveButton.click()
      await flushAllMicrotasks()
      const raw = fakeIdb.get(AI_CONFIG_KEY) as { data: AiConfig }
      expect(raw.data.apiKey).toBe('sk-reentered-key')
      expect(notify).toHaveBeenCalledWith(expect.stringContaining('已保存'), 'success')
    } finally {
      dom.teardown()
    }
  })

  it('blocks a dirty save from overwriting a rotated key and requires re-entering the API Key', async () => {
    await saveAiConfig({ ...VALID_CONFIG, showCitations: true })
    const dom = installMiniDom()
    const notify = vi.fn()
    try {
      renderComponent(h(AiAssistantSettingsCard, { onNotify: notify }), dom.container)
      await flushAllMicrotasks()
      const modelInput = dom.container.querySelector('#ai-model') as unknown as HTMLInputElement
      modelInput.value = 'deepseek-flash-edited'
      modelInput.dispatchEvent(new MiniEvent('input', { bubbles: true }) as unknown as Event)
      await flushAllMicrotasks()

      fakeIdb.set(AI_CONFIG_KEY, {
        __v: 1,
        revision: 12,
        savedAt: 3,
        data: { ...VALID_CONFIG, apiKey: 'sk-other-tab-key', showCitations: true },
        schemaVersion: 2,
      })
      const saveButton = Array.from(dom.container.querySelectorAll('button')).find((button) =>
        button.textContent?.includes('保存 AI 配置'),
      )!
      saveButton.click()
      await flushAllMicrotasks()
      const afterConflict = fakeIdb.get(AI_CONFIG_KEY) as { revision: number; data: AiConfig }
      expect(afterConflict.data.apiKey).toBe('sk-other-tab-key')
      expect(afterConflict.revision).toBe(12)
      expect((dom.container.querySelector('#ai-api-key') as unknown as HTMLInputElement).value).toBe('')
      expect(dom.container.textContent).toContain('已更换 API Key')
      expect(notify).toHaveBeenCalledWith(expect.stringContaining('已更换 API Key'), 'error')

      const apiKeyInput = dom.container.querySelector('#ai-api-key') as unknown as HTMLInputElement
      apiKeyInput.value = 'sk-new-confirmed-key'
      apiKeyInput.dispatchEvent(new MiniEvent('input', { bubbles: true }) as unknown as Event)
      await flushAllMicrotasks()
      saveButton.click()
      await flushAllMicrotasks()
      const saved = fakeIdb.get(AI_CONFIG_KEY) as { revision: number; data: AiConfig }
      expect(saved.data.apiKey).toBe('sk-new-confirmed-key')
      expect(saved.data.model).toBe('deepseek-flash-edited')
      expect(saved.revision).toBeGreaterThan(12)
    } finally {
      dom.teardown()
    }
  })

  it('clears the stale key and marks a dirty form when another tab rotates the key via broadcast', async () => {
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
      const modelInput = dom.container.querySelector('#ai-model') as unknown as HTMLInputElement
      modelInput.value = 'deepseek-flash-local-edit'
      modelInput.dispatchEvent(new MiniEvent('input', { bubbles: true }) as unknown as Event)
      await flushAllMicrotasks()

      fakeIdb.set(AI_CONFIG_KEY, {
        __v: 1,
        revision: 22,
        savedAt: 4,
        data: { ...VALID_CONFIG, apiKey: 'sk-rotated-broadcast', showCitations: true },
        schemaVersion: 2,
      })
      external.postMessage({ type: 'storage-updated', key: AI_CONFIG_KEY, revision: 22, senderId: 'other-tab' })
      await flushAllMicrotasks(8)
      expect((dom.container.querySelector('#ai-api-key') as unknown as HTMLInputElement).value).toBe('')
      expect(dom.container.textContent).toContain('已清空本页旧输入')
      expect(dom.container.textContent).toContain('有未保存更改')
      expect(notify).toHaveBeenCalledWith(expect.stringContaining('旧 API Key 已清空'), 'error')
    } finally {
      external.close()
      dom.teardown()
      vi.unstubAllGlobals()
    }
  })

  it('syncs non-sensitive fields and the rotated key when toggling citations after an external update', async () => {
    await saveAiConfig({ ...VALID_CONFIG, showCitations: true })
    const dom = installMiniDom()
    const notify = vi.fn()
    try {
      renderComponent(h(AiAssistantSettingsCard, { onNotify: notify }), dom.container)
      await flushAllMicrotasks()
      fakeIdb.set(AI_CONFIG_KEY, {
        __v: 1,
        revision: 15,
        savedAt: 5,
        data: {
          baseUrl: 'https://api.deepseek.com',
          model: 'deepseek-chat',
          apiKey: 'sk-rotated-toggle',
          reasoningEffort: 'max',
          temperature: 1.5,
          showCitations: true,
        },
        schemaVersion: 2,
      })
      const checkbox = dom.container.querySelector('#ai-show-citations') as unknown as HTMLInputElement
      checkbox.checked = false
      checkbox.dispatchEvent(new MiniEvent('change', { bubbles: true }) as unknown as Event)
      await flushAllMicrotasks(8)
      const raw = fakeIdb.get(AI_CONFIG_KEY) as { revision: number; data: AiConfig }
      expect(raw.revision).toBeGreaterThan(15)
      expect(raw.data.apiKey).toBe('sk-rotated-toggle')
      expect(raw.data.model).toBe('deepseek-chat')
      expect(raw.data.reasoningEffort).toBe('max')
      expect(raw.data.temperature).toBe(1.5)
      expect(raw.data.showCitations).toBe(false)
      expect((dom.container.querySelector('#ai-api-key') as unknown as HTMLInputElement).value).toBe(
        'sk-rotated-toggle',
      )
      expect((dom.container.querySelector('#ai-model') as unknown as HTMLInputElement).value).toBe('deepseek-chat')
      expect((dom.container.querySelector('#ai-reasoning-effort') as unknown as HTMLSelectElement).value).toBe('max')
      expect((dom.container.querySelector('#ai-temperature') as unknown as HTMLInputElement).value).toBe('1.5')
    } finally {
      dom.teardown()
    }
  })

  it('restores focus to a stable fallback control after confirming clear unmounts the trigger', async () => {
    await saveAiConfig({ ...VALID_CONFIG, showCitations: true })
    const dom = installMiniDom()
    const notify = vi.fn()
    try {
      renderComponent(h(AiAssistantSettingsCard, { onNotify: notify }), dom.container)
      await flushAllMicrotasks()
      const clearButton = Array.from(dom.container.querySelectorAll('button')).find((button) =>
        button.textContent?.includes('清除 AI 配置'),
      )!
      clearButton.focus()
      clearButton.click()
      await flushAllMicrotasks()
      const confirmButton = Array.from(dom.document.body.querySelectorAll('button')).find((button) =>
        button.textContent?.includes('确认清除'),
      )!
      confirmButton.click()
      await flushAllMicrotasks(8)
      expect(fakeIdb.has(AI_CONFIG_KEY)).toBe(false)
      const saveButton = Array.from(dom.container.querySelectorAll('button')).find((button) =>
        button.textContent?.includes('保存 AI 配置'),
      )
      expect(dom.document.activeElement).toBe(saveButton)
      expect(clearButton.isConnected).toBe(false)
      expect(dom.document.activeElement).not.toBe(dom.document.body)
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
