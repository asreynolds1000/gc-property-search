export interface Settled<T> {
  value?: T
  error?: string
  /** True when the deadline or the caller's cancel stopped this task before it finished. */
  incomplete?: boolean
}

/**
 * Run tasks together and stop waiting after `deadlineMs`. Finished tasks keep their results;
 * the rest are aborted and marked incomplete, so a slow county site returns a partial answer
 * inside the MCP client's request timeout instead of nothing.
 */
export async function settleWithin<T>(
  tasks: Array<(signal: AbortSignal) => Promise<T>>,
  deadlineMs: number,
  outer?: AbortSignal,
): Promise<Settled<T>[]> {
  const controller = new AbortController()
  const onOuterAbort = () => controller.abort(new Error('Cancelled'))
  if (outer?.aborted) controller.abort(new Error('Cancelled'))
  outer?.addEventListener('abort', onOuterAbort, { once: true })
  const timer = setTimeout(() => controller.abort(new Error('Deadline reached')), deadlineMs)

  try {
    const results = await Promise.allSettled(tasks.map((task) => task(controller.signal)))
    return results.map((r): Settled<T> => {
      if (r.status === 'fulfilled') return { value: r.value }
      const message = r.reason instanceof Error ? r.reason.message : String(r.reason)
      return controller.signal.aborted ? { error: message, incomplete: true } : { error: message }
    })
  } finally {
    clearTimeout(timer)
    outer?.removeEventListener('abort', onOuterAbort)
  }
}

/** Turn county text into one clean line: decode entities, drop tags, collapse whitespace. */
export function cleanText(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
}

export function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
}

/** Pull parcel numbers out of free text ("Portion of 0117000401800", "P004000100100 and ..."). */
export function extractPins(text: string): string[] {
  const found = text.match(/\b(?:[A-Z]\d{12}|\d{12,14})\b/g) || []
  return [...new Set(found)]
}
