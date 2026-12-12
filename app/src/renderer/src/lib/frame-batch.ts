import { useEffect, useState } from 'react'
import { RafBatcher } from '@modules/telemetry/src/index.js'
import type { LogLine } from '@shared/types'

/** Lines kept per log in memory. */
export const LOG_KEEP = 2000

/**
 * A log fed by an event stream, updated at most once per animation frame.
 * Before: every incoming line copied the whole array and re-rendered the view (hundreds of times
 * per second when the server spams). Now lines are buffered and applied in one state update per frame.
 */
export function useFrameBatchedLog(
  load: () => Promise<LogLine[]>,
  subscribe: (push: (line: LogLine) => void) => () => void,
  deps: unknown[]
): LogLine[] {
  const [lines, setLines] = useState<LogLine[]>([])
  useEffect(() => {
    let alive = true
    setLines([])
    const batcher = new RafBatcher<string, never, LogLine>((_keyed, list) => {
      if (!alive || !list.length) return
      const incoming = list.slice()
      setLines((prev) => {
        const next = prev.length + incoming.length > LOG_KEEP ? prev.slice(prev.length + incoming.length - LOG_KEEP) : prev.slice()
        for (const line of incoming) next.push(line)
        return next.length > LOG_KEEP ? next.slice(-LOG_KEEP) : next
      })
    }, { maxList: LOG_KEEP })
    void load().then((initial) => {
      if (alive) setLines((prev) => [...initial.slice(-LOG_KEEP), ...prev].slice(-LOG_KEEP))
    })
    const off = subscribe((line) => batcher.append(line))
    return () => {
      alive = false
      off()
    }
  }, deps)
  return lines
}
