import { isSafeDataImagePath } from './dataContract.mjs'
import type { AiImageContentPart, AiTextContentPart } from './aiClient'

export interface AiImageSource {
  path: string
  label: string
}

const MAX_INLINE_IMAGE_BYTES = 4 * 1024 * 1024
const MAX_INLINE_IMAGE_COUNT = 8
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

function encodeBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  const chunkSize = 0x8000
  let binary = ''
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize))
  }
  return btoa(binary)
}

async function loadImagePart(
  source: AiImageSource,
  signal?: AbortSignal,
): Promise<[AiTextContentPart, AiImageContentPart]> {
  if (!isSafeDataImagePath(source.path)) {
    throw new Error(`题目图片路径无效：${source.path}`)
  }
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
  const blob = await response.blob()
  if (blob.size > MAX_INLINE_IMAGE_BYTES) {
    throw new Error(`题目图片过大，无法发送给 AI：${source.label}`)
  }
  const mimeType = (blob.type || inferMimeType(source.path) || '').toLowerCase()
  if (!SUPPORTED_IMAGE_TYPES.has(mimeType)) {
    throw new Error(`题目图片格式不受 DeepSeek 支持：${source.label}`)
  }
  const dataUrl = `data:${mimeType};base64,${encodeBase64(await blob.arrayBuffer())}`
  return [
    { type: 'text', text: `[${source.label}]` },
    { type: 'image_url', image_url: { url: dataUrl, detail: 'high' } },
  ]
}

export async function loadAiImageParts(
  sources: readonly AiImageSource[],
  signal?: AbortSignal,
): Promise<Array<AiTextContentPart | AiImageContentPart>> {
  const boundedSources = sources.slice(0, MAX_INLINE_IMAGE_COUNT)
  const parts: Array<AiTextContentPart | AiImageContentPart> = []
  for (const source of boundedSources) {
    parts.push(...(await loadImagePart(source, signal)))
  }
  return parts
}
