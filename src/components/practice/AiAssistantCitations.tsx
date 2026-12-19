import type { AiCitation } from '../../lib/aiClient'
import { sanitizeMarkdownHref } from '../../lib/markdown'
import { SearchIcon } from '../Icons'

export function safeCitationHref(raw: string): string | null {
  const href = sanitizeMarkdownHref(raw)
  if (!href) return null
  try {
    const parsed = new URL(href)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? href : null
  } catch {
    return null
  }
}

export function uniqueCitations(citations: AiCitation[] | undefined): AiCitation[] {
  const seen = new Set<string>()
  const unique: AiCitation[] = []
  for (const citation of citations ?? []) {
    const href = safeCitationHref(citation.url)
    if (!href || seen.has(href)) continue
    seen.add(href)
    unique.push({ ...citation, url: href })
  }
  return unique
}

function citationHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

export function AiCitationList({ citations }: { citations?: AiCitation[] }) {
  const unique = uniqueCitations(citations)
  if (unique.length === 0) return null
  return (
    <div className="aiAssistantSources">
      <div className="aiAssistantSourcesHead">
        <SearchIcon size={12} />
        <span>参考来源</span>
      </div>
      <ol className="aiAssistantSourcesList">
        {unique.map((citation, index) => {
          const href = safeCitationHref(citation.url)
          if (!href) return null
          const host = citationHost(href)
          const title = citation.title.trim() || host
          return (
            <li key={href + '-' + index}>
              <a href={href} target="_blank" rel="noopener noreferrer nofollow">
                {title}
              </a>
              {title !== host && <span className="aiAssistantSourceHost">{host}</span>}
            </li>
          )
        })}
      </ol>
    </div>
  )
}
