import { Badge, Button, Empty, Section } from '../components/ui'
import { FrameHud } from '../components/FrameHud'
import { useApp } from '../lib/store'
import { useLive } from '../live/store'
import { KEEP, type PersonaView } from '../live/model'

const PHASE_TONE: Record<string, 'neutral' | 'torch' | 'emerald' | 'redstone' | 'lapis'> = { scout: 'lapis', pressure: 'torch', peak: 'redstone', relief: 'emerald' }

/** История угрозы: ломаная SVG (до 240 точек, обновляется вместе со стором — не чаще раза за кадр). */
function MenaceChart({ values }: { values: number[] }) {
  const W = 480
  const H = 96
  if (values.length < 2) return <div className="menace-chart is-empty">История появится через пару секунд</div>
  const step = W / (KEEP.menace - 1)
  const x0 = W - (values.length - 1) * step
  const pts = values.map((v, i) => `${(x0 + i * step).toFixed(1)},${(H - Math.max(0, Math.min(1, v)) * (H - 4) - 2).toFixed(1)}`).join(' ')
  return (
    <svg className="menace-chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="Угроза Директора за последние минуты">
      <line x1={0} x2={W} y1={H - 0.55 * (H - 4) - 2} y2={H - 0.55 * (H - 4) - 2} className="menace-peak-line" />
      <polyline points={pts} className="menace-line" />
    </svg>
  )
}

function PersonaCard({ p, focus }: { p: PersonaView; focus: boolean }) {
  const hp = p.hp !== null && p.maxHp ? Math.max(0, Math.min(100, (p.hp / p.maxHp) * 100)) : null
  return (
    <article className={`persona ${focus ? 'is-focus' : ''}`}>
      <header>
        <strong>{p.name}</strong>
        <span className="muted">{p.type}</span>
      </header>
      <div className="persona-badges">
        {p.badge && <Badge tone={p.chaos ? 'redstone' : p.nemesis ? 'torch' : 'neutral'}>{p.badge}</Badge>}
      </div>
      <p className="persona-emotion">{p.emotion}</p>
      <blockquote className="persona-thought">«{p.thought}»</blockquote>
      {(p.loves || p.hates) && (
        <dl className="persona-likes">
          {p.loves && (
            <>
              <dt>любит</dt>
              <dd>{p.loves}</dd>
            </>
          )}
          {p.hates && (
            <>
              <dt>ненавидит</dt>
              <dd>{p.hates}</dd>
            </>
          )}
        </dl>
      )}
      {hp !== null && (
        <div className="meter meter-thin" title={`здоровье ${p.hp} / ${p.maxHp}`}>
          <div className={`meter-fill ${hp < 35 ? 'is-bad' : ''}`} style={{ width: `${hp}%` }} />
        </div>
      )}
    </article>
  )
}

export function DirectorPage() {
  const mode = useLive((s) => s.mode)
  const run = useLive((s) => s.run)
  const director = useLive((s) => s.data.director)
  const menace = useLive((s) => s.data.menace)
  const adapt = useLive((s) => s.data.adapt)
  const personas = useLive((s) => s.data.personas)
  const card = useLive((s) => s.data.card)
  const scene = useLive((s) => s.data.scene)
  const go = useApp((s) => s.go)
  const idle = mode === 'sandbox' ? run === 'idle' : false
  // карточка в фокусе (немезида) — первой, если её нет в списке живых
  const list = card && !personas.some((p) => p.entityId === card.entityId) ? [card, ...personas] : personas

  return (
    <div className="page page-scroll">
      <header className="page-head">
        <div>
          <h1>Директор</h1>
          <p className="page-lead">
            <span>ИИ-Директор (Система B, чистая математика) ведёт угрозу и отряды; личности мобов — Система A</span>
          </p>
        </div>
        <div className="page-actions">
          <FrameHud compact />
        </div>
      </header>

      {idle ? (
        <Empty
          icon="eye"
          title="Песочница не запущена"
          action={
            <Button variant="primary" icon="stream" onClick={() => go({ page: 'stream' })}>
              Открыть «Стрим»
            </Button>
          }
        >
          Директор и личности оживают, когда идёт песочница или подключён мост VPS.
        </Empty>
      ) : (
        <div className="director-grid">
          <Section
            title="Угроза"
            aside={director ? <Badge tone={PHASE_TONE[director.phase] ?? 'neutral'} dot>{director.phaseTitle}</Badge> : undefined}
            description={mode === 'live' && !director ? 'Сервер ещё не прислал director.state (Paper-плагин этот канал не публикует)' : undefined}
          >
            <div className="menace-big">
              <span className="mono" data-menace={director?.menace ?? ''}>
                {director ? director.menace.toFixed(2) : '—'}
              </span>
              <span className="muted">{director?.risk != null ? `риск гибели ${director.risk.toFixed(2)}` : ''}</span>
              {mode === 'sandbox' && <span className="muted">сцена {scene}</span>}
            </div>
            <MenaceChart values={menace} />
          </Section>

          <Section title="Адаптация" description="Что Директор распознал в тактике бота и чем ответил">
            <ul className="log-list" data-count={adapt.length}>
              {adapt.map((a) => (
                <li key={a.id} className={`tone-${a.tone}`}>
                  <span className="mono muted">{new Date(a.at).toLocaleTimeString('ru-RU')}</span> {a.text}
                </li>
              ))}
              {!adapt.length && <li className="muted">Пока тихо</li>}
            </ul>
          </Section>

          <Section title="Личности мобов" description="Имя, характер, чувства и мысль — Система A без LLM (детерминированный фолбэк), обновление раз в секунду">
            {list.length ? (
              <div className="persona-grid" data-count={list.length}>
                {list.map((p) => (
                  <PersonaCard key={p.entityId} p={p} focus={card?.entityId === p.entityId} />
                ))}
              </div>
            ) : (
              <p className="muted">{mode === 'live' ? 'Сервер не присылал persona.update' : 'На сцене пока нет мобов с личностью'}</p>
            )}
          </Section>
        </div>
      )}
    </div>
  )
}
