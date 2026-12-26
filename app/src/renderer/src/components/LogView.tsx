import { memo, useEffect, useRef } from 'react'
import type { LogLine } from '@shared/types'
import { formatClock } from '../lib/format'

// Paper ("[12:34:56 INFO]: ") and the agent ("[12:34:56] ") stamp lines themselves; we show our own time column.
const OWN_STAMP = /^\[\d{2}:\d{2}:\d{2}(?: (\w+))?\]:? /

/** Max rows kept in the DOM. Older lines stay in memory and are reachable through the filter. */
const MAX_ROWS = 1000

interface Parsed {
  id: number
  tone: string
  text: string
  level: string | null
  lower: string
}

// Each LogLine object is parsed once: a stable id for React keys and the precomputed tone/text.
// Index-based keys made React re-key every row whenever the list shifted by one line.
const parsedCache = new WeakMap<LogLine, Parsed>()
let nextId = 1

function parse(line: LogLine): Parsed {
  let p = parsedCache.get(line)
  if (p) return p
  const m = line.text.match(OWN_STAMP)
  const text = m ? line.text.slice(m[0].length) : line.text
  const level = m && m[1] && m[1] !== 'INFO' ? m[1] : null
  let tone = ''
  if (line.stream === 'app') tone = 'is-app'
  else if (line.stream === 'err' || /\b(ERROR|SEVERE|FATAL|Exception)\b/.test(line.text)) tone = 'is-err'
  else if (/\bWARN\b/.test(line.text)) tone = 'is-warn'
  else if (/joined the game|left the game|Done \(/.test(line.text)) tone = 'is-good'
  p = { id: nextId++, tone, text, level, lower: line.text.toLowerCase() }
  parsedCache.set(line, p)
  return p
}

const LogRow = memo(function LogRow({ line }: { line: LogLine }) {
  const p = parse(line)
  return (
    <div className={`logline ${p.tone}`}>
      <time>{formatClock(line.ts)}</time>
      <span>
        {p.level && <b className="loglevel">{p.level}</b>}
        {p.text}
      </span>
    </div>
  )
})

export function LogView({ lines, filter = '', empty = 'Пока пусто' }: { lines: LogLine[]; filter?: string; empty?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const q = filter.trim().toLowerCase()
  const shown = (q ? lines.filter((l) => parse(l).lower.includes(q)) : lines).slice(-MAX_ROWS)

  useEffect(() => {
    const el = ref.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [shown.length, lines])

  return (
    <div
      className="logview selectable"
      ref={ref}
      onScroll={(e) => {
        const el = e.currentTarget
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 30
      }}
    >
      {shown.length === 0 ? (
        <div className="logview-empty">{empty}</div>
      ) : (
        shown.map((line) => <LogRow key={parse(line).id} line={line} />)
      )}
    </div>
  )
}
