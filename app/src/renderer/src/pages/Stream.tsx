import { useEffect, useMemo, useState } from 'react'
import { CATALOG, DANGER_TITLES } from '@modules/chaos-director/src/catalog.js'
import { Badge, Button, Field, Section, Segmented, Select, Slider, StatusDot, TextInput } from '../components/ui'
import { Radar, RADAR_LEGEND } from '../components/Radar'
import { FrameHud } from '../components/FrameHud'
import { attempt, useApp } from '../lib/store'
import { SPEEDS, useLive, type LiveMode } from '../live/store'
import type { OrderView } from '../live/model'
import type { ServerModeName } from '@shared/types'

const RUN_LABEL: Record<string, string> = { idle: 'остановлена', starting: 'запуск…', running: 'идёт', paused: 'пауза', ended: 'стрим закончился', error: 'ошибка' }
const LINK_LABEL: Record<string, string> = {
  idle: 'не подключено',
  connecting: 'подключение…',
  open: 'на связи',
  reconnecting: 'переподключение…',
  unauthorized: 'токен не принят',
  protocol_error: 'ошибка протокола',
  stopped: 'отключено'
}
const STATUS_LABEL: Record<string, string> = {
  queued: 'в очереди',
  telegraph: 'предупреждение',
  active: 'идёт',
  done: 'исполнено',
  failed: 'отказ',
  ended: 'закончилось',
  pooled: 'в копилке',
  voted: 'голосование',
  rejected: 'отклонено',
  cancelled: 'отменено',
  tribute: 'поддержка'
}
const STATUS_TONE: Record<string, 'neutral' | 'torch' | 'emerald' | 'redstone' | 'lapis'> = {
  done: 'emerald',
  active: 'torch',
  telegraph: 'torch',
  failed: 'redstone',
  rejected: 'redstone',
  queued: 'lapis',
  ended: 'neutral'
}

/** Донат вручную в песочнице: тексты команд зрителей (как в DonationAlerts), цена — базовая из каталога. */
const PRESETS: Array<{ effect: string; message: string }> = [
  { effect: 'taunt', message: '!насмешка Ты не пройдёшь!' },
  { effect: 'menace_surge', message: '!угроза' },
  { effect: 'inventory_curse', message: '!проклятие еда' },
  { effect: 'boss_mutation', message: '!мутация берсерк' },
  { effect: 'warden_lure', message: '!приманка' },
  { effect: 'nemesis', message: '!немезида агрессия Гриша' },
  { effect: 'vote_torture', message: '!голосование' }
]

/** Воздействия, которые исполняет сервер (control.chaos), и их параметры. */
const LIVE_EFFECTS = ['taunt', 'menace_surge', 'inventory_curse', 'boss_mutation', 'warden_lure', 'nemesis'] as const
type LiveEffect = (typeof LIVE_EFFECTS)[number]
const NEMESIS_KINDS = ['vindicator', 'zombie', 'husk', 'spider', 'enderman', 'creeper', 'witch', 'skeleton', 'pillager']

const fmtTime = (tick: number) => {
  const sec = Math.floor(tick / 20)
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`
}

function ModeSwitch() {
  const mode = useLive((s) => s.mode)
  const setMode = useLive((s) => s.setMode)
  return (
    <Segmented<LiveMode>
      value={mode}
      onChange={(m) => void attempt(() => setMode(m))}
      options={[
        { value: 'sandbox', label: 'Песочница' },
        { value: 'live', label: 'Live VPS' }
      ]}
    />
  )
}

function SandboxControls() {
  const run = useLive((s) => s.run)
  const seed = useLive((s) => s.seed)
  const speed = useLive((s) => s.speed)
  const tick = useLive((s) => s.data.tick)
  const simMs = useLive((s) => s.data.simMs)
  const start = useLive((s) => s.start)
  const stop = useLive((s) => s.stop)
  const pause = useLive((s) => s.pause)
  const setSpeed = useLive((s) => s.setSpeed)
  const [draft, setDraft] = useState(seed)
  const active = run === 'running' || run === 'paused' || run === 'starting'
  return (
    <div className="live-controls">
      <Field label="Сид стрима" hint="Один сид — одни и те же зрители, донаты и сцены">
        <TextInput mono value={draft} maxLength={40} onChange={(e) => setDraft(e.target.value)} disabled={active} />
      </Field>
      <Field label="Скорость игры">
        <Segmented size="sm" value={String(speed)} onChange={(v) => setSpeed(Number(v))} options={SPEEDS.map((n) => ({ value: String(n), label: `×${n}` }))} />
      </Field>
      <div className="live-buttons">
        {active ? (
          <>
            <Button icon={run === 'paused' ? 'play' : 'stop'} onClick={() => pause(run !== 'paused')} disabled={run === 'starting'}>
              {run === 'paused' ? 'Продолжить' : 'Пауза'}
            </Button>
            <Button variant="ghost" icon="close" onClick={stop}>
              Остановить
            </Button>
          </>
        ) : (
          <Button variant="primary" icon="play" onClick={() => start({ seed: draft })}>
            Запустить песочницу
          </Button>
        )}
      </div>
      <p className="live-meta mono" data-run={run} data-tick={tick}>
        <StatusDot tone={run === 'running' ? 'on' : run === 'error' ? 'error' : run === 'paused' || run === 'starting' ? 'busy' : 'off'} pulse={run === 'running'} /> {RUN_LABEL[run]} · время стрима {fmtTime(tick)}
        {simMs !== null && ` · симуляция ${simMs.toFixed(2)} мс/показ (в воркере)`}
      </p>
    </div>
  )
}

/** Server mode: CLEAN RUN (the server refuses every world-changing command) or SHOW MODE; switching asks to confirm. */
function ServerModeBar() {
  const link = useLive((s) => s.link)
  const setServerMode = useLive((s) => s.setServerMode)
  const [confirm, setConfirm] = useState<ServerModeName | null>(null)
  const [busy, setBusy] = useState(false)
  const sm = link?.serverMode ?? null
  if (!link || link.state !== 'open' || !sm) return null
  const target: ServerModeName = sm.mode === 'show' ? 'clean' : 'show'
  const run = async (m: ServerModeName): Promise<void> => {
    setBusy(true)
    await attempt(
      async () => {
        const ack = await setServerMode(m)
        if (!ack.ok) throw new Error(`Сервер отказал: ${ack.reason ?? 'без причины'}`)
      },
      m === 'show' ? 'Сервер в SHOW MODE' : 'Сервер в CLEAN RUN: всё от зрителей и Директора снято'
    )
    setBusy(false)
    setConfirm(null)
  }
  return (
    <div className={`server-mode is-${sm.mode}`} data-server-mode={sm.mode}>
      <Badge tone={sm.mode === 'show' ? 'torch' : 'emerald'} dot>
        {sm.label}
      </Badge>
      <span className="muted">
        {sm.mode === 'show' ? 'Директор, воздействия и донаты включены' : 'честный забег: сервер отклоняет всё, что меняет мир'}
        {sm.since ? ` · с ${new Date(sm.since).toLocaleTimeString('ru-RU')}` : ''}
      </span>
      {link.tokenRole !== 'operator' ? (
        <span className="muted" data-mode-locked="1">
          смена режима — только с токеном роли operator (консоль владельца)
        </span>
      ) : confirm ? (
        <span className="server-mode-confirm">
          <Button size="sm" variant="primary" busy={busy} onClick={() => run(confirm)}>
            Подтвердить: {confirm === 'show' ? 'SHOW MODE' : 'CLEAN RUN'}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirm(null)}>
            Отмена
          </Button>
        </span>
      ) : (
        <Button size="sm" onClick={() => setConfirm(target)}>
          {target === 'show' ? 'Включить SHOW MODE' : 'Вернуть CLEAN RUN'}
        </Button>
      )}
    </div>
  )
}

function LiveControls() {
  const link = useLive((s) => s.link)
  const saveUrl = useLive((s) => s.saveUrl)
  const saveToken = useLive((s) => s.saveToken)
  const connect = useLive((s) => s.connect)
  const disconnect = useLive((s) => s.disconnect)
  const [url, setUrl] = useState(link?.url ?? '')
  const [token, setToken] = useState('')
  useEffect(() => setUrl(link?.url ?? ''), [link?.url])
  if (!link) return <p className="muted">Мост недоступен в этой сборке.</p>
  const busy = link.state === 'connecting' || link.state === 'reconnecting' || link.state === 'open'
  const exp = link.tokenExpiresAt ? new Date(link.tokenExpiresAt) : null
  const expired = exp ? exp.getTime() <= Date.now() : false
  return (
    <div className="live-controls">
      <Field label="Адрес моста" hint="wss://твой-домен/bridge (Caddy на VPS) или ws://127.0.0.1:8765/bridge через SSH-туннель">
        <div className="inline-field">
          <TextInput mono value={url} placeholder="wss://bridge.example.org/bridge" onChange={(e) => setUrl(e.target.value)} disabled={busy} />
          <Button size="sm" disabled={busy || url.trim() === link.url} onClick={() => attempt(() => saveUrl(url), 'Адрес сохранён')}>
            Сохранить
          </Button>
        </div>
      </Field>
      <Field
        label="Токен моста (роль operator)"
        hint={
          link.hasToken
            ? `Сохранён${link.tokenEncrypted ? ' в связке ключей системы' : ' (без связки ключей — только с правами пользователя)'} · роль ${link.tokenRole ?? '?'}${exp ? ` · ${expired ? 'истёк' : 'действует до'} ${exp.toLocaleString('ru-RU')}` : ''}`
            : 'Выпускается на сервере: node scripts/bridge-token.mjs --role operator (роль app — без смены режима). В интерфейс он больше не возвращается.'
        }
      >
        <div className="inline-field">
          <TextInput mono type="password" autoComplete="off" value={token} placeholder={link.hasToken ? '•••••• (заменить)' : 'вставь токен'} onChange={(e) => setToken(e.target.value)} disabled={busy} />
          <Button
            size="sm"
            disabled={busy || !token.trim()}
            onClick={async () => {
              await attempt(() => saveToken(token), 'Токен сохранён')
              setToken('')
            }}
          >
            Сохранить
          </Button>
          {link.hasToken && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => attempt(() => saveToken(null), 'Токен удалён')}>
              Удалить
            </Button>
          )}
        </div>
      </Field>
      <div className="live-buttons">
        {busy ? (
          <Button icon="stop" onClick={() => attempt(disconnect)}>
            Отключиться
          </Button>
        ) : (
          <Button variant="primary" icon="play" disabled={!link.url || !link.hasToken} onClick={() => attempt(connect)}>
            Подключиться
          </Button>
        )}
      </div>
      <p className="live-meta mono" data-state={link.state}>
        <StatusDot tone={link.state === 'open' ? 'on' : link.state === 'unauthorized' || link.state === 'protocol_error' ? 'error' : busy ? 'busy' : 'off'} pulse={busy && link.state !== 'open'} /> {LINK_LABEL[link.state] ?? link.state}
        {link.info && ` — ${link.info}`}
        {link.stats && link.state === 'open' && ` · RTT ${link.stats.rttMs ?? '—'} мс · сообщений ${link.stats.messages} · переподключений ${link.stats.reconnects}`}
      </p>
      <ServerModeBar />
    </div>
  )
}

function Hud() {
  const hud = useLive((s) => s.data.hud)
  const director = useLive((s) => s.data.director)
  const threat = useLive((s) => s.data.threat)
  const telemetry = useLive((s) => s.data.telemetry)
  const deep = useLive((s) => s.data.deep)
  const hpPct = hud.hp !== null ? Math.max(0, Math.min(100, (hud.hp / (hud.maxHp || 20)) * 100)) : 0
  return (
    <div className="hud-strip">
      <div className="hud-cell">
        <span className="eyebrow">Здоровье{hud.streamer ? ` · ${hud.streamer}` : ''}</span>
        <div className="meter">
          <div className={`meter-fill ${hpPct < 35 ? 'is-bad' : ''}`} style={{ width: `${hpPct}%` }} />
        </div>
        <span className="mono">
          {hud.hp ?? '—'} / {hud.maxHp ?? 20} · еда {hud.food ?? '—'}
        </span>
      </div>
      <div className="hud-cell">
        <span className="eyebrow">Угроза Директора</span>
        <div className="meter">
          <div className={`meter-fill is-menace phase-${director?.phase ?? 'none'}`} style={{ width: `${Math.round((director?.menace ?? 0) * 100)}%` }} />
        </div>
        <span className="mono">
          {director ? `${director.menace.toFixed(2)} · ${director.phaseTitle}` : '—'}
          {threat.risk !== null && ` · риск ${threat.risk.toFixed(2)}`}
        </span>
      </div>
      <div className="hud-cell">
        <span className="eyebrow">Варден{deep ? ' · Глубокая тьма' : ''}</span>
        {threat.warden ? (
          <span className={`mono ${threat.warden.hunting ? 'is-error' : ''}`}>
            {threat.warden.pose || '—'} · гнев {threat.warden.anger}
            {threat.warden.dist !== null && ` · ${threat.warden.dist} бл.`}
            {threat.warden.hunting && ' · ОХОТИТСЯ'}
          </span>
        ) : (
          <span className="muted">не рядом</span>
        )}
      </div>
      <div className="hud-cell">
        <span className="eyebrow">Попытка</span>
        <span className="mono">
          {hud.attempts} · смертей {hud.deaths}
        </span>
      </div>
      {telemetry && (
        <div className="hud-cell">
          <span className="eyebrow">Сервер</span>
          <span className="mono">
            TPS {telemetry.tps ?? '—'} · mspt p99 {telemetry.msptP99 ?? '—'} · мост p99 {telemetry.bridgeP99 ?? '—'} мс
          </span>
        </div>
      )}
      {hud.items && <div className="hud-items mono">{hud.items}</div>}
    </div>
  )
}

function OrderRow({ o }: { o: OrderView }) {
  return (
    <li className="order">
      <Badge tone={STATUS_TONE[o.status] ?? 'neutral'}>{STATUS_LABEL[o.status] ?? o.status}</Badge>
      <div className="order-text">
        <strong>
          {o.title}
          {o.danger !== null && o.danger > 0 && <span className={`danger danger-${o.danger}`} title={`опасность: ${DANGER_TITLES[o.danger]}`} />}
        </strong>
        <span>
          {[o.donor && `от ${o.donor}`, o.target && `цель: ${o.target}`, o.inSec !== null && o.status === 'telegraph' && `через ${o.inSec} с`, o.reason && `причина: ${o.reason}`].filter(Boolean).join(' · ')}
        </span>
        {o.text && <span className="order-beat">{o.text}</span>}
      </div>
    </li>
  )
}

function DonationForm() {
  const donate = useLive((s) => s.donate)
  const run = useLive((s) => s.run)
  const [user, setUser] = useState('Зритель')
  const [amount, setAmount] = useState(500)
  const [message, setMessage] = useState('!немезида агрессия Гриша')
  const live = run === 'running' || run === 'paused'
  const send = (m: string, a: number) => {
    try {
      donate({ user, amount: a, message: m })
    } catch (e) {
      useApp.getState().toast(e instanceof Error ? e.message : String(e), 'error')
    }
  }
  return (
    <div className="donate">
      <div className="grid-2">
        <Field label="Зритель">
          <TextInput value={user} maxLength={32} onChange={(e) => setUser(e.target.value)} />
        </Field>
        <Field label="Сумма, ₽">
          <TextInput mono inputMode="numeric" value={String(amount)} onChange={(e) => setAmount(Number(e.target.value.replace(/\D/g, '')) || 0)} />
        </Field>
      </div>
      <Field label="Сообщение" hint="Команда — слово с «!»: режиссёр решит, исполнить, отложить в копилку или поставить в голосование">
        <TextInput value={message} maxLength={200} onChange={(e) => setMessage(e.target.value)} />
      </Field>
      <div className="presets">
        {PRESETS.map((p) => (
          <button
            type="button"
            key={p.effect}
            disabled={!live}
            onClick={() => {
              setMessage(p.message)
              setAmount(CATALOG[p.effect].price)
              send(p.message, CATALOG[p.effect].price)
            }}
            title={`${p.message} — ${CATALOG[p.effect].price} ₽`}
          >
            {CATALOG[p.effect].title} · {CATALOG[p.effect].price} ₽
          </button>
        ))}
      </div>
      <Button variant="primary" icon="send" disabled={!live || !(amount > 0)} onClick={() => send(message, amount)}>
        Отправить донат
      </Button>
    </div>
  )
}

function LiveChaosForm() {
  const link = useLive((s) => s.link)
  const chaos = useLive((s) => s.chaos)
  const [effect, setEffect] = useState<LiveEffect>('nemesis')
  const [donor, setDonor] = useState('Зритель')
  const [kind, setKind] = useState('vindicator')
  const [hpMul, setHpMul] = useState(1.5)
  const [amountK, setAmountK] = useState(0.3)
  const [variant, setVariant] = useState('rotten_food')
  const [archetype, setArchetype] = useState('berserker')
  const [duration, setDuration] = useState(60)
  const [text, setText] = useState('Ты не пройдёшь!')
  const [rub, setRub] = useState(0)
  const [busy, setBusy] = useState(false)
  const open = link?.state === 'open'
  const clean = open && link?.serverMode?.mode !== 'show'
  const params = useMemo((): Record<string, string | number> => {
    switch (effect) {
      case 'nemesis':
        return { kind, donor, name: donor, hpMul }
      case 'menace_surge':
        return { amount: amountK }
      case 'inventory_curse':
        return { variant, duration }
      case 'boss_mutation':
        return { archetype, duration }
      case 'taunt':
        return { text, donor }
      default:
        return {}
    }
  }, [effect, kind, donor, hpMul, amountK, variant, archetype, duration, text])
  return (
    <div className="donate">
      <Field label="Воздействие (control.chaos)">
        <Select<LiveEffect> value={effect} onChange={setEffect} options={LIVE_EFFECTS.map((e) => ({ value: e, label: `${CATALOG[e].title} · опасность ${DANGER_TITLES[CATALOG[e].danger]}` }))} />
      </Field>
      {(effect === 'nemesis' || effect === 'taunt') && (
        <Field label="Зритель">
          <TextInput value={donor} maxLength={16} onChange={(e) => setDonor(e.target.value)} />
        </Field>
      )}
      {effect === 'nemesis' && (
        <div className="grid-2">
          <Field label="Моб">
            <Select value={kind} onChange={setKind} options={NEMESIS_KINDS.map((k) => ({ value: k, label: k }))} />
          </Field>
          <Field label="Здоровье">
            <Slider value={hpMul} min={1} max={3} step={0.25} onChange={setHpMul} format={(v) => `×${v.toFixed(2)}`} />
          </Field>
        </div>
      )}
      {effect === 'menace_surge' && (
        <Field label="Сила волны">
          <Slider value={amountK} min={0.05} max={1} step={0.05} onChange={setAmountK} format={(v) => `${v.toFixed(2)} → ${Math.max(1, Math.min(4, Math.round(v * 10)))} моб.`} />
        </Field>
      )}
      {effect === 'inventory_curse' && (
        <Field label="Проклятие">
          <Segmented
            size="sm"
            value={variant}
            onChange={setVariant}
            options={[
              { value: 'rotten_food', label: 'гнилая еда' },
              { value: 'shuffle_hotbar', label: 'перемешать хотбар' }
            ]}
          />
        </Field>
      )}
      {effect === 'boss_mutation' && (
        <Field label="Характер">
          <Segmented
            size="sm"
            value={archetype}
            onChange={setArchetype}
            options={[
              { value: 'berserker', label: 'берсерк' },
              { value: 'stalker', label: 'сталкер' },
              { value: 'food_hunter', label: 'охотник за едой' }
            ]}
          />
        </Field>
      )}
      {(effect === 'inventory_curse' || effect === 'boss_mutation') && (
        <Field label="Длительность">
          <Slider value={duration} min={10} max={180} step={5} onChange={setDuration} format={(v) => `${v} с`} />
        </Field>
      )}
      {effect === 'taunt' && (
        <Field label="Текст">
          <TextInput value={text} maxLength={120} onChange={(e) => setText(e.target.value)} />
        </Field>
      )}
      <Field label="Сумма доната, ₽ (для ленты; 0 — без суммы)">
        <TextInput mono inputMode="numeric" value={String(rub)} onChange={(e) => setRub(Number(e.target.value.replace(/\D/g, '')) || 0)} />
      </Field>
      <p className="muted">{CATALOG[effect].beats.counterplay && `Контригра: ${CATALOG[effect].beats.counterplay}`}</p>
      {clean && <p className="server-mode-note">CLEAN RUN: сервер отклоняет воздействия. Чтобы отправить, включи SHOW MODE в панели моста.</p>}
      <Button
        variant="primary"
        icon="bolt"
        busy={busy}
        disabled={!open || clean}
        onClick={async () => {
          setBusy(true)
          await attempt(async () => {
            const ack = await chaos(effect, params, rub > 0 ? rub : undefined)
            if (!ack.ok) throw new Error(`Сервер отказал: ${ack.reason ?? 'без причины'}`)
          }, 'Сервер исполнил воздействие')
          setBusy(false)
        }}
      >
        Отправить на сервер
      </Button>
    </div>
  )
}

function Feeds() {
  const mode = useLive((s) => s.mode)
  const orders = useLive((s) => s.data.orders)
  const donations = useLive((s) => s.data.donations)
  const vote = useLive((s) => s.data.vote)
  const pools = useLive((s) => s.data.pools)
  const log = useLive((s) => s.data.log)
  const taunts = useLive((s) => s.data.taunts)
  const poolList = Object.values(pools).filter((p) => !p.closed && p.value > 0)
  return (
    <>
      {vote && vote.status !== 'closed' && vote.options.length > 0 && (
        <Section title="Голосование чата" description={vote.left !== null ? `осталось ${Math.max(0, Math.round(vote.left))} с · голосов ${vote.voters}` : undefined}>
          <ul className="vote">
            {vote.options.map((o, i) => {
              const total = vote.tally.reduce((a, b) => a + b, 0) || 1
              const v = vote.tally[i] ?? 0
              return (
                <li key={o.n} className={vote.winner === o.n ? 'is-winner' : ''}>
                  <span className="mono">!{o.n}</span> {o.title}
                  <div className="meter">
                    <div className="meter-fill" style={{ width: `${(v / total) * 100}%` }} />
                  </div>
                  <span className="mono">{v}</span>
                </li>
              )
            })}
          </ul>
        </Section>
      )}
      {poolList.length > 0 && (
        <Section title="Копилки">
          <ul className="pools">
            {poolList.map((p) => (
              <li key={p.effect}>
                {p.title}
                <span className="mono">
                  {Math.round(p.value)}
                  {p.price ? ` / ${Math.round(p.price)}` : ''} ₽
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Section title="Заказы хаоса" description={orders.length ? undefined : 'Пока пусто'}>
        <ul className="orders" data-count={orders.length}>
          {orders.map((o) => (
            <OrderRow key={o.key} o={o} />
          ))}
        </ul>
      </Section>
      {mode === 'sandbox' && (
        <Section title="Донаты">
          <ul className="donations" data-count={donations.length}>
            {donations.map((d) => (
              <li key={d.id}>
                <strong>{d.viewer}</strong> <span className="mono">{d.amount} {d.currency === 'RUB' ? '₽' : d.currency}</span>
                <span className="muted"> · {d.title}</span>
                {d.message && <div className="donation-msg">{d.message}</div>}
              </li>
            ))}
          </ul>
        </Section>
      )}
      {taunts.length > 0 && (
        <Section title="Насмешки голосом мобов">
          <ul className="log-list">
            {taunts.map((t) => (
              <li key={t.id}>
                <strong>{t.name ?? 'оверлей'}</strong>: «{t.text}» <span className="muted">— {t.donor}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Section title="Журнал источника">
        <ul className="log-list" data-count={log.length}>
          {log.map((l) => (
            <li key={l.id} className={`tone-${l.tone}`}>
              <span className="mono muted">{new Date(l.at).toLocaleTimeString('ru-RU')}</span> {l.text}
            </li>
          ))}
        </ul>
      </Section>
    </>
  )
}

export function StreamPage() {
  const mode = useLive((s) => s.mode)
  const refreshLink = useLive((s) => s.refreshLink)
  useEffect(() => {
    if (mode === 'live') void refreshLink()
  }, [mode, refreshLink])
  return (
    <div className="page page-scroll">
      <header className="page-head">
        <div>
          <h1>Стрим</h1>
          <p className="page-lead">
            <span>Хаос зрителей, донаты и Варден — в песочнице без сервера или вживую с VPS через мост</span>
          </p>
        </div>
        <div className="page-actions">
          <FrameHud />
          <ModeSwitch />
        </div>
      </header>

      <div className="live-grid">
        <div className="live-main">
          <section className="panel">
            <header className="panel-head">
              <h3>{mode === 'sandbox' ? 'Offline Sandbox' : 'Live VPS Bridge'}</h3>
              <Badge tone={mode === 'sandbox' ? 'lapis' : 'torch'}>{mode === 'sandbox' ? 'симуляция в Web Worker' : 'роль app, wss://'}</Badge>
            </header>
            {mode === 'sandbox' ? <SandboxControls /> : <LiveControls />}
          </section>
          <section className="panel radar-panel">
            <Radar />
            <ul className="legend">
              {RADAR_LEGEND.map((l) => (
                <li key={l.label}>
                  <span className={`legend-dot ${l.ring ? 'is-ring' : ''}`} style={{ [l.ring ? 'borderColor' : 'background']: l.color }} />
                  {l.label}
                </li>
              ))}
            </ul>
          </section>
          <Hud />
        </div>
        <div className="live-side">
          <Section title={mode === 'sandbox' ? 'Донат вручную' : 'Команда серверу'} description={mode === 'sandbox' ? 'Идёт в шину зрителей песочницы, как донат с DonationAlerts' : 'Через мост: лимит 2 команды в секунду, ответ сервера — ниже'}>
            {mode === 'sandbox' ? <DonationForm /> : <LiveChaosForm />}
          </Section>
          <Feeds />
        </div>
      </div>
    </div>
  )
}
