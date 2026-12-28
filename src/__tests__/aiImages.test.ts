import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadAiImageParts } from '../lib/aiImages'

describe('AI image preparation', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('loads a bundled image and converts it to a DeepSeek data URL', async () => {
    const fetchMock = vi.fn(
      async () => new Response(new Uint8Array([0, 1, 2]), { headers: { 'Content-Type': 'image/webp' } }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const parts = await loadAiImageParts([{ path: 'data/images/test.webp', label: '题干图示：接线图' }])

    expect(fetchMock).toHaveBeenCalledWith(
      'data/images/test.webp',
      expect.objectContaining({ credentials: 'same-origin', redirect: 'error' }),
    )
    expect(parts).toEqual([
      { type: 'text', text: '[题干图示：接线图]' },
      { type: 'image_url', image_url: { url: 'data:image/webp;base64,AAEC', detail: 'high' } },
    ])
  })

  it('rejects paths outside the bundled image allow-list', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    await expect(loadAiImageParts([{ path: 'https://example.com/question.webp', label: '外部图片' }])).rejects.toThrow(
      '题目图片路径无效',
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
