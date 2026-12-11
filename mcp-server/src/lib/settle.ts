export interface Settled<T> {
  value?: T
  error?: string
  /** True when the deadline or the caller's cancel stopped this task before it finished. */
  incomplete?: boolean
}

/** One time budget for a whole tool call, shared by every request it makes. */
export interface Deadline {
  signal: AbortSignal
  remaining(): number
  done(): void
}

export function startDeadline(ms: number, outer?: AbortSignal): Deadline {
  const controller = new AbortController()
  const end = Date.now() + ms
  const onOuterAbort = () => controller.abort(new Error('Cancelled'))
  if (outer?.aborted) controller.abort(new Error('Cancelled'))
  outer?.addEventListener('abort', onOuterAbort, { once: true })
  const timer = setTimeout(() => controller.abort(new Error('Deadline reached')), ms)
  return {
    signal: controller.signal,
    remaining: () => Math.max(0, end - Date.now()),
    done: () => {
      clearTimeout(timer)
      outer?.removeEventListener('abort', onOuterAbort)
    },
  }
}

/**
 * Run tasks together and stop waiting after `deadlineMs`. Finished tasks keep their results;
 * the rest are aborted and marked incomplete, so a slow county site returns a partial answer
 * inside the MCP client's request timeout instead of nothing. A task that failed on its own,
 * before any abort, keeps its error and is not marked incomplete.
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
    return await Promise.all(
      tasks.map((task) =>
        task(controller.signal).then(
          (value): Settled<T> => ({ value }),
          (reason): Settled<T> => {
            const error = reason instanceof Error ? reason.message : String(reason)
            // Judge at the moment this task failed, not after every task has settled.
            return controller.signal.aborted ? { error, incomplete: true } : { error }
          },
        ),
      ),
    )
  } finally {
    clearTimeout(timer)
    outer?.removeEventListener('abort', onOuterAbort)
  }
}

/** A small time-limited cache for county pages that do not change once posted. */
export class TtlCache<T> {
  private entries = new Map<string, { value: T; at: number }>()
  constructor(private ttlMs: number, private maxEntries = 500) {}
  get(key: string): T | undefined {
    const hit = this.entries.get(key)
    if (!hit) return undefined
    if (Date.now() - hit.at > this.ttlMs) {
      this.entries.delete(key)
      return undefined
    }
    return hit.value
  }
  set(key: string, value: T): void {
    if (this.entries.size >= this.maxEntries) this.entries.delete(this.entries.keys().next().value as string)
    this.entries.set(key, { value, at: Date.now() })
  }
}

/** Turn county text into one clean line: decode entities, drop tags, collapse whitespace. */
export function cleanText(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
}

const NAMED_ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

/** Decode HTML entities in one pass, so "&amp;lt;" stays "&lt;". */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1))
      return Number.isFinite(code) ? String.fromCharCode(code) : whole
    }
    return NAMED_ENTITIES[name.toLowerCase()] ?? whole
  })
}

/** Pull parcel numbers out of free text ("Portion of 0117000401800", "P004000100100 and ..."). */
export function extractPins(text: string): string[] {
  const found = text.match(/\b(?:[A-Z]\d{12}|\d{12,14})\b/g) || []
  return [...new Set(found)]
}
