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

  it('rejects an explicit unsupported Content-Type even when the path has an image extension', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response('<html>SPA fallback</html>', {
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        }),
    )
    vi.stubGlobal('fetch', fetchMock)
    await expect(loadAiImageParts([{ path: 'data/images/fallback.png', label: '伪装图' }])).rejects.toThrow(
      '格式不受 DeepSeek 支持',
    )
  })

  it('falls back to extension then magic bytes when the response MIME type is missing or generic', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'application/octet-stream' } }),
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), {
          headers: { 'Content-Type': 'application/octet-stream' },
        }),
      )
    vi.stubGlobal('fetch', fetchMock)

    const extensionParts = await loadAiImageParts([{ path: 'data/images/photo.png', label: '扩展名回退' }])
    expect((extensionParts[1] as { image_url?: { url?: string } }).image_url?.url).toMatch(/^data:image\/png;base64,/)
    const magicParts = await loadAiImageParts([{ path: 'data/images/scan.avif', label: '魔数回退' }])
    expect((magicParts[1] as { image_url?: { url?: string } }).image_url?.url).toMatch(/^data:image\/png;base64,/)
  })

  it('fetches images concurrently instead of sequentially blocking on each source', async () => {
    const resolvers: Array<(response: Response) => void> = []
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolvers.push(resolve)
        }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const promise = loadAiImageParts([
      { path: 'data/images/a.webp', label: 'A' },
      { path: 'data/images/b.webp', label: 'B' },
    ])
    expect(fetchMock).toHaveBeenCalledTimes(2)
    for (const resolve of resolvers) {
      resolve(new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'image/webp' } }))
    }
    const parts = await promise
    expect(parts).toHaveLength(4)
  })

  it('times out image loading instead of hanging indefinitely', async () => {
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}))
    vi.stubGlobal('fetch', fetchMock)
    await expect(
      loadAiImageParts([{ path: 'data/images/hang.webp', label: '超时图' }], undefined, { timeoutMs: 20 }),
    ).rejects.toThrow('题目图片加载超时')
  })

  it('enforces a cumulative encoded-byte budget before base64 and limits image count accordingly', async () => {
    const arrayBuffer = vi.fn(async () => new ArrayBuffer(1))
    const fetchMock = vi.fn(async () => ({
      ok: true,
      blob: async () => ({ size: 4 * 1024 * 1024, type: 'image/png', arrayBuffer }),
    }))
    vi.stubGlobal('fetch', fetchMock)
    const parts = await loadAiImageParts([
      { path: 'data/images/big1.png', label: '大图1' },
      { path: 'data/images/big2.png', label: '大图2' },
      { path: 'data/images/big3.png', label: '大图3' },
    ])
    // Two 4MB images fit the 16MB request-body budget; the third is skipped with an explicit omission notice.
    expect(parts).toHaveLength(5)
    expect(arrayBuffer).toHaveBeenCalledTimes(2)
    expect(parts[4]).toMatchObject({ type: 'text' })
    expect((parts[4] as { text?: string }).text).toContain('大图3')
    expect((parts[4] as { text?: string }).text).toContain('未附上')

    const tinyFetch = vi.fn(async () => ({
      ok: true,
      blob: async () => ({ size: 90, type: 'image/png', arrayBuffer: vi.fn(async () => new ArrayBuffer(90)) }),
    }))
    vi.stubGlobal('fetch', tinyFetch)
    await expect(
      loadAiImageParts([{ path: 'data/images/a.png', label: '小图' }], undefined, { maxTotalEncodedChars: 100 }),
    ).rejects.toThrow('总大小超出')
    const limited = await loadAiImageParts(
      [
        { path: 'data/images/a.png', label: '小图1' },
        { path: 'data/images/b.png', label: '小图2' },
      ],
      undefined,
      { maxTotalEncodedChars: 300 },
    )
    expect(limited).toHaveLength(3)
    expect((limited[2] as { text?: string }).text).toContain('小图2')
    expect((limited[2] as { text?: string }).text).toContain('未附上')
  })

  it('reports images omitted by the per-request count cap instead of silently dropping them', async () => {
    const fetchMock = vi.fn(
      async () => new Response(new Uint8Array([0xff, 0xd8, 0xff]), { headers: { 'Content-Type': 'image/jpeg' } }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const sources = Array.from({ length: 10 }, (_, index) => ({
      path: `data/images/img-${index + 1}.jpg`,
      label: `图示${index + 1}`,
    }))
    const parts = await loadAiImageParts(sources)
    expect(fetchMock).toHaveBeenCalledTimes(8)
    expect(parts).toHaveLength(8 * 2 + 1)
    const notice = (parts[parts.length - 1] as { text?: string }).text ?? ''
    expect(notice).toContain('2 张图片')
    expect(notice).toContain('图示9')
    expect(notice).toContain('图示10')
  })
})
