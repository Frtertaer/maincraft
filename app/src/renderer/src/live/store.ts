import { create } from 'zustand'
import { RafBatcher } from '@modules/telemetry/src/index.js'
import type { BridgeAck, BridgeBatch, BridgeModeAck, BridgeStatus, ServerModeName } from '@shared/types'
import { api } from '../lib/store'
import { applyBridge, applySandbox, emptyLive, withLog, type LiveData, type SandboxFrame } from './model'
import { arena } from './arena'

/**
 * Стор «живого» режима. Источник один: песочница (Web Worker) или мост VPS (main-процесс). Оба кладут данные
 * в батчер, и модель обновляется раз за кадр (rAF); радар получает снапшоты сразу, мимо React.
 */

export type LiveMode = 'sandbox' | 'live'
export type SandboxRun = 'idle' | 'starting' | 'running' | 'paused' | 'ended' | 'error'

export const SPEEDS = [1, 2, 4, 8] as const
/** Кадров источника в очереди, пока rAF стоит (окно свёрнуто): 30 с при 20 кадрах в секунду. */
const KEEP_FRAMES = 600

interface LiveState {
  mode: LiveMode
  run: SandboxRun
  seed: string
  speed: number
  error: string | null
  link: BridgeStatus | null
  data: LiveData
  /** Кадров источника с запуска (песочница — показы раз в 50 мс, мост — пакеты). */
  frames: number
  setMode(mode: LiveMode): Promise<void>
  start(opts?: { seed?: string; speed?: number }): void
  stop(): void
  pause(paused: boolean): void
  setSpeed(n: number): void
  donate(d: { user: string; amount: number; message: string }): void
  refreshLink(): Promise<void>
  saveUrl(url: string): Promise<void>
  saveToken(token: string | null): Promise<void>
  connect(): Promise<void>
  disconnect(): Promise<void>
  chaos(effect: string, params: Record<string, string | number>, amount?: number): Promise<BridgeAck>
  /** control.mode on the server: CLEAN RUN or SHOW MODE. */
  setServerMode(mode: ServerModeName): Promise<BridgeModeAck>
}

type WorkerOut =
  | { ready: { seed: string; kinds: string[] } }
  | { frame: SandboxFrame; snapshot: Float32Array }
  | { donated: { status: string } }
  | { ended: true }
  | { error: string }

let worker: Worker | null = null
let bridgeHooked = false
let streamerId: number | null = null

const hasBridge = (): boolean => Boolean(api?.bridge)

export const useLive = create<LiveState>((set, get) => {
  const frames = new RafBatcher<string, never, SandboxFrame>((_k, list) => {
    if (!list.length) return
    const batch = list.slice()
    set((s) => ({ data: applySandbox(s.data, batch), frames: s.frames + batch.length }))
  }, { maxList: KEEP_FRAMES })
  const batches = new RafBatcher<string, never, BridgeBatch>((_k, list) => {
    if (!list.length) return
    const msgs = list.flatMap((b) => b.msgs)
    const dropped = list.reduce((n, b) => n + b.dropped, 0)
    set((s) => {
      let data = applyBridge(s.data, msgs)
      if (dropped) data = withLog(data, `мост: пропущено ${dropped} сообщений (затор)`, 'warn')
      return { data, frames: s.frames + list.length }
    })
  }, { maxList: KEEP_FRAMES })

  const log = (text: string, tone: Parameters<typeof withLog>[2]) => set((s) => ({ data: withLog(s.data, text, tone) }))

  function onWorker(m: WorkerOut): void {
    if ('frame' in m) {
      if (m.frame.events.some((e) => e.t === 'scene')) arena.reset() // новый мир: не интерполировать между сценами
      arena.push(m.snapshot)
      worker?.postMessage({ recycle: m.snapshot }, [m.snapshot.buffer]) // Interpolator скопировал данные
      frames.append(m.frame)
    } else if ('ready' in m) {
      arena.setKinds(m.ready.kinds)
      arena.reset()
      set({ run: 'running', error: null })
    } else if ('donated' in m) {
      if (m.donated.status !== 'ok') log(`донат не принят шиной: ${m.donated.status}`, 'warn')
    } else if ('ended' in m) {
      set({ run: 'ended' })
      log('песочница: стрим закончился', 'info')
    } else if ('error' in m) {
      set({ error: m.error })
      log(`песочница: ${m.error}`, 'bad')
    }
  }

  function ensureWorker(): Worker {
    if (worker) return worker
    worker = new Worker(new URL('./sandbox.worker.js', import.meta.url), { type: 'module' })
    worker.onmessage = (e: MessageEvent<WorkerOut>) => onWorker(e.data)
    worker.onerror = (e) => {
      set({ run: 'error', error: e.message || 'воркер песочницы упал' })
    }
    return worker
  }

  function hookBridge(): void {
    if (bridgeHooked || !hasBridge()) return
    bridgeHooked = true
    api.on('bridge-state', (st) => {
      const prev = get().link
      set({ link: st })
      if (get().mode !== 'live' || prev?.state === st.state) return
      const tone = st.state === 'open' ? 'good' : st.state === 'unauthorized' || st.state === 'protocol_error' ? 'bad' : st.state === 'reconnecting' ? 'warn' : 'info'
      log(`мост: ${st.state}${st.info ? ` — ${st.info}` : ''}`, tone)
      if (st.state === 'open' && !st.info?.includes('resume')) arena.reset()
    })
    api.on('bridge-batch', (b) => {
      if (get().mode !== 'live') return
      for (const m of b.msgs) if (m.t === 'bot.status' && typeof m.d.entityId === 'number') streamerId = m.d.entityId
      if (b.world) arena.pushBridge(b.world.tick, b.world.entities, streamerId)
      batches.append(b)
    })
  }

  return {
    mode: 'sandbox',
    run: 'idle',
    seed: 'stream-1',
    speed: 1,
    error: null,
    link: null,
    data: emptyLive(),
    frames: 0,

    async setMode(mode) {
      if (get().mode === mode) return
      if (mode === 'live') {
        get().stop()
        hookBridge()
      } else if (hasBridge() && get().link && !['idle', 'stopped', 'unauthorized', 'protocol_error'].includes(get().link!.state)) {
        await get().disconnect()
      }
      arena.reset()
      streamerId = null
      set({ mode, data: emptyLive(), frames: 0, error: null })
      if (mode === 'live') await get().refreshLink()
    },

    start(opts = {}) {
      const seed = (opts.seed ?? get().seed).trim() || 'stream-1'
      const speed = opts.speed ?? get().speed
      arena.reset()
      set({ run: 'starting', seed, speed, data: emptyLive(), frames: 0, error: null })
      ensureWorker().postMessage({ start: { seed, speed, deepDarkShare: 0.5 } })
    },

    stop() {
      worker?.postMessage({ stop: true })
      if (get().run !== 'idle') set({ run: 'idle' })
    },

    pause(paused) {
      if (!worker || (get().run !== 'running' && get().run !== 'paused')) return
      worker.postMessage({ pause: paused })
      set({ run: paused ? 'paused' : 'running' })
    },

    setSpeed(n) {
      set({ speed: n })
      worker?.postMessage({ speed: n })
    },

    donate(d) {
      if (!worker || get().run === 'idle' || get().run === 'ended') throw new Error('Песочница не запущена')
      if (!(d.amount > 0)) throw new Error('Сумма доната должна быть больше нуля')
      worker.postMessage({ donate: d })
      log(`донат вручную: ${d.user || 'Зритель'} — ${d.amount} ₽${d.message ? ` «${d.message}»` : ''}`, 'info')
    },

    async refreshLink() {
      if (!hasBridge()) return
      hookBridge()
      set({ link: await api.bridge.status() })
    },

    async saveUrl(url) {
      set({ link: await api.bridge.setUrl(url) })
    },

    async saveToken(token) {
      set({ link: await api.bridge.setToken(token) })
    },

    async connect() {
      hookBridge()
      arena.reset()
      streamerId = null
      set({ data: emptyLive(), frames: 0 })
      set({ link: await api.bridge.connect() })
    },

    async disconnect() {
      set({ link: await api.bridge.disconnect() })
    },

    async chaos(effect, params, amount) {
      const ack = await api.bridge.chaos(effect, params, amount)
      log(ack.ok ? `control.chaos ${effect}: исполнено` : `control.chaos ${effect}: отказ — ${ack.reason ?? '?'}`, ack.ok ? 'good' : 'warn')
      return ack
    },

    async setServerMode(mode) {
      const ack = await api.bridge.setMode(mode)
      const label = mode === 'show' ? 'SHOW MODE' : 'CLEAN RUN'
      if (!ack.ok) log(`режим ${label}: отказ — ${ack.reason ?? '?'}`, 'warn')
      else log(`режим сервера: ${label}${ack.changed ? '' : ' (уже был)'}${ack.error ? ` · уборка: ${ack.error}` : ''}`, mode === 'show' ? 'warn' : 'good')
      set({ link: await api.bridge.status() })
      return ack
    }
  }
})
