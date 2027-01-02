import { isSafeDataImagePath } from './dataContract.mjs'
import type { AiImageContentPart, AiTextContentPart } from './aiClient'
import { AI_MAX_IMAGE_REQUEST_BODY_CHARS } from './aiBudget'

export interface AiImageSource {
  path: string
  label: string
}

export interface LoadAiImageOptions {
  timeoutMs?: number
  /** Override the encoded-character budget (primarily for tests). */
  maxTotalEncodedChars?: number
}

const MAX_INLINE_IMAGE_BYTES = 4 * 1024 * 1024
const MAX_INLINE_IMAGE_COUNT = 8
const DEFAULT_IMAGE_LOAD_TIMEOUT_MS = 20_000
const IMAGE_DATA_URL_PREFIX_ALLOWANCE = 64
/** Headroom for prompt text, labels, and JSON envelope inside the image request body cap. */
const IMAGE_REQUEST_BODY_RESERVE_CHARS = 64 * 1024
const MAX_TOTAL_ENCODED_IMAGE_CHARS = Math.max(0, AI_MAX_IMAGE_REQUEST_BODY_CHARS - IMAGE_REQUEST_BODY_RESERVE_CHARS)
const SUPPORTED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp'])

function resolveImageUrl(path: string): string {
  const cleanPath = path.replace(/^\.\//, '')
  if (typeof document === 'undefined') return cleanPath
  return new URL(cleanPath, document.baseURI).href
}

function inferMimeType(path: string): string | null {
  const extension = path.split('.').pop()?.toLowerCase()
  if (extension === 'jpg' || extension === 'jpeg') return 'image/jpeg'
  if (extension === 'png') return 'image/png'
  if (extension === 'gif') return 'image/gif'
  if (extension === 'webp') return 'image/webp'
  return null
}

function sniffImageMime(bytes: Uint8Array): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png'
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'image/gif'
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp'
  }
  return null
}

function resolveImageMimeType(blobType: string, path: string, bytes: Uint8Array): string | null {
  const normalizedBlobType = blobType.split(';')[0]?.trim().toLowerCase() ?? ''
  if (SUPPORTED_IMAGE_TYPES.has(normalizedBlobType)) return normalizedBlobType
  // An explicit contradictory server type (for example text/html SPA fallback with a
  // .png path) must not be overridden by the filename extension.
  const isGenericType =
    !normalizedBlobType ||
    normalizedBlobType === 'application/octet-stream' ||
    normalizedBlobType === 'binary/octet-stream'
  if (!isGenericType) return null
  const inferred = inferMimeType(path)
  const sniffed = sniffImageMime(bytes)
  return sniffed ?? inferred
}

function encodeBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  const chunkSize = 0x8000
  let binary = ''
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize))
  }
  return btoa(binary)
}

function createAbortError(): Error {
  const error = new Error('题目图片加载已取消')
  error.name = 'AbortError'
  return error
}

function runWithTimeout<T>(
  label: string,
  timeoutMs: number,
  outerSignal: AbortSignal | undefined,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (outerSignal?.aborted) return Promise.reject(createAbortError())
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | null = null
  const promise = new Promise<T>((resolve, reject) => {
    let settled = false
    const settle = (callback: () => void) => {
      if (settled) return
      settled = true
      callback()
    }
    onAbort = () => {
      controller.abort()
      settle(() => reject(createAbortError()))
    }
    outerSignal?.addEventListener('abort', onAbort, { once: true })
    timer = setTimeout(() => {
      controller.abort()
      settle(() => reject(new Error(`题目图片加载超时：${label}`)))
    }, timeoutMs)
    run(controller.signal).then(
      (value) => settle(() => resolve(value)),
      (error) => settle(() => reject(error)),
    )
  })
  return promise.finally(() => {
    if (timer !== undefined) clearTimeout(timer)
    if (onAbort) outerSignal?.removeEventListener('abort', onAbort)
  })
}

interface LoadedImageBlob {
  source: AiImageSource
  blob: Blob
}

async function fetchImageBlob(
  source: AiImageSource,
  timeoutMs: number,
  outerSignal: AbortSignal | undefined,
): Promise<LoadedImageBlob> {
  const blob = await runWithTimeout(source.label, timeoutMs, outerSignal, async (signal) => {
    const response = await fetch(resolveImageUrl(source.path), {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'force-cache',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal,
    })
    if (!response.ok) {
      throw new Error(`题目图片加载失败：${source.label}`)
    }
    return response.blob()
  })
  if (blob.size > MAX_INLINE_IMAGE_BYTES) {
    throw new Error(`题目图片过大，无法发送给 AI：${source.label}`)
  }
  if (blob.size <= 0) {
    throw new Error(`题目图片为空，无法发送给 AI：${source.label}`)
  }
  return { source, blob }
}

export async function loadAiImageParts(
  sources: readonly AiImageSource[],
  signal?: AbortSignal,
  options: LoadAiImageOptions = {},
): Promise<Array<AiTextContentPart | AiImageContentPart>> {
  const boundedSources = sources.slice(0, MAX_INLINE_IMAGE_COUNT)
  const omittedLabels = sources.slice(MAX_INLINE_IMAGE_COUNT).map((source) => source.label)
  if (boundedSources.length === 0 && omittedLabels.length === 0) return []
  for (const source of boundedSources) {
    if (!isSafeDataImagePath(source.path)) {
      throw new Error(`题目图片路径无效：${source.path}`)
    }
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_IMAGE_LOAD_TIMEOUT_MS
  const maxTotalEncodedChars = options.maxTotalEncodedChars ?? MAX_TOTAL_ENCODED_IMAGE_CHARS
  // Fetch images concurrently instead of serially blocking on each request.
  const loaded = await Promise.all(boundedSources.map((source) => fetchImageBlob(source, timeoutMs, signal)))
  // Enforce a cumulative encoded-size budget before allocating base64 payloads.
  let totalEncodedChars = 0
  const accepted: LoadedImageBlob[] = []
  for (let index = 0; index < loaded.length; index += 1) {
    const item = loaded[index]
    const estimatedChars = Math.ceil(item.blob.size / 3) * 4 + IMAGE_DATA_URL_PREFIX_ALLOWANCE
    if (totalEncodedChars + estimatedChars > maxTotalEncodedChars) {
      if (accepted.length === 0) {
        throw new Error('题目图片总大小超出单次 AI 请求上限，请减少图片数量或压缩图片后重试。')
      }
      omittedLabels.push(...loaded.slice(index).map((entry) => entry.source.label))
      break
    }
    totalEncodedChars += estimatedChars
    accepted.push(item)
  }
  const parts: Array<AiTextContentPart | AiImageContentPart> = []
  for (const item of accepted) {
    const buffer = await item.blob.arrayBuffer()
    const mimeType = resolveImageMimeType(item.blob.type, item.source.path, new Uint8Array(buffer))
    if (!mimeType || !SUPPORTED_IMAGE_TYPES.has(mimeType)) {
      throw new Error(`题目图片格式不受 DeepSeek 支持：${item.source.label}`)
    }
    const dataUrl = `data:${mimeType};base64,${encodeBase64(buffer)}`
    parts.push(
      { type: 'text', text: `[${item.source.label}]` },
      { type: 'image_url', image_url: { url: dataUrl, detail: 'high' } },
    )
  }
  if (omittedLabels.length > 0) {
    parts.push({
      type: 'text',
      text: `[系统提示] 以下 ${omittedLabels.length} 张图片因单次 AI 请求数量或大小上限未附上：${omittedLabels.join('、')}。请仅依据已提供的图片与文字说明作答，并明确提醒用户图片不完整。`,
    })
  }
  return parts
}
