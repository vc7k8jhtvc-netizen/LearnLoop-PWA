import type { PackManifest, SubjectPack } from '../types'

const packCache = new Map<string, SubjectPack>()
let manifestCache: PackManifest | null = null

export async function loadManifest(): Promise<PackManifest> {
  if (manifestCache) return manifestCache
  const res = await fetch('./data/manifest.json')
  if (!res.ok) {
    throw new Error(`无法加载题库索引（HTTP ${res.status}）`)
  }
  manifestCache = (await res.json()) as PackManifest
  return manifestCache
}

export async function loadSubjectPack(file: string): Promise<SubjectPack> {
  const cached = packCache.get(file)
  if (cached) return cached
  const url = file.startsWith('./') || file.startsWith('/') ? file : `./${file}`
  const res = await fetch(url)
  if (!res.ok) {
    throw new Error(`无法加载题库包 ${file}（HTTP ${res.status}）`)
  }
  const pack = (await res.json()) as SubjectPack
  packCache.set(file, pack)
  return pack
}
