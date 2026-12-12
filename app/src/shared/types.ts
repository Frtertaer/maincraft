// Types shared by the main process, the preload bridge and the UI.

export type ProviderId = 'anthropic' | 'compatible' | 'local'

export interface AiSettings {
  provider: ProviderId
  baseUrl: string
  model: string
}

export interface BudgetSettings {
  /** Max LLM requests one bot may make per session. */
  maxRequestsPerSession: number
  /** Max tokens one bot may spend per session. */
  maxTokensPerSession: number
  maxRequestsPerMinute: number
}

export type Difficulty = 'peaceful' | 'easy' | 'normal' | 'hard'
export type GameMode = 'survival' | 'creative' | 'adventure'

export interface ServerSettings {
  version: string
  port: number
  ramMb: number
  difficulty: Difficulty
  gamemode: GameMode
  seed: string
  motd: string
  viewDistance: number
  pvp: boolean
  eulaAccepted: boolean
}

export interface VoiceSettings {
  /** Speak character lines through the PC speakers. */
  enabled: boolean
  volume: number
}

export interface AppSettings {
  schema: 1
  onboarded: boolean
  /** The human player's Minecraft nickname; bots obey and talk to this player. */
  playerName: string
  ai: AiSettings
  budget: BudgetSettings
  server: ServerSettings
  voice: VoiceSettings
}

export interface SettingsView {
  settings: AppSettings
  hasApiKey: boolean
  /** False when the OS keychain is unavailable and the key is stored obfuscated only. */
  keyEncrypted: boolean
}

export type CharacterRole = 'companion' | 'settler' | 'speedrun'
export type BrainMode = 'auto' | 'hybrid' | 'listen' | 'observe'
export type CombatMode = 'auto' | 'hold' | 'off'

export interface Traits {
  friendliness: number
  humor: number
  courage: number
  talkativeness: number
  curiosity: number
}

export interface Appearance {
  skin: string
  hair: string
  eyes: string
  shirt: string
  hairStyle: number
}

export interface Character {
  id: string
  /** Name used in speech, may be Cyrillic ("Бублик"). */
  name: string
  /** Minecraft nickname of the bot: Latin letters, digits, underscore. */
  username: string
  role: CharacterRole
  appearance: Appearance
  bio: string
  speech: string
  traits: Traits
  likes: string[]
  dislikes: string[]
  favoriteFoods: string[]
  hatedFoods: string[]
  fears: string[]
  /** What the character pursues right after joining. */
  goal: string
  behavior: {
    mode: BrainMode
    combat: CombatMode
    thinkEverySec: number
    obeys: 'me' | 'everyone'
    talksTo: 'me' | 'everyone'
  }
  voice: { enabled: boolean; voice: string; rate: number; pitch: number }
  vision: { enabled: boolean; everyNTicks: number }
  /** 'all' or a list of custom command ids available to this character. */
  commands: 'all' | string[]
  createdAt: number
  updatedAt: number
}

export type StepValue = string | number | boolean
export interface ScriptStep {
  type: string
  [param: string]: StepValue
}

export interface CustomCommand {
  id: string
  name: string
  description: string
  triggers: string[]
  enabled: boolean
  access: 'controllers' | 'everyone'
  /** Also react to the phrase in plain chat, without "!" or the bot's name. */
  matchPlain: boolean
  kind: 'ai' | 'script'
  prompt: string
  steps: ScriptStep[]
  reply: string
  createdAt: number
  updatedAt: number
}

export interface RuntimeState {
  javaReady: boolean
  javaVersion: string | null
  paperReady: boolean
  paperBuild: number | null
  paperVersion: string | null
  worldExists: boolean
  installing: boolean
}

export type InstallStage = 'java' | 'paper'
export interface InstallProgress {
  stage: InstallStage
  phase: 'resolve' | 'download' | 'verify' | 'extract' | 'done' | 'error'
  received: number
  total: number
  message: string
}

export type ServerState = 'not-installed' | 'stopped' | 'starting' | 'running' | 'stopping' | 'crashed'

export interface ServerStatus {
  state: ServerState
  players: string[]
  port: number
  version: string
  startedAt: number | null
  message: string | null
}

export type BotState =
  | 'offline'
  | 'starting'
  | 'checking-api'
  | 'connecting'
  | 'online'
  | 'reconnecting'
  | 'stopping'
  | 'error'

export interface BotLive {
  username: string
  health: number
  food: number
  xpLevel: number
  position: { x: number; y: number; z: number }
  dimension: string
  timeOfDay: number
  isDay: boolean
  gameMode: string | null
  mode: string | null
  goal: string | null
  plan: string[]
  paused: boolean
  lastThink: string | null
  lastAction: { type: string | null; ok: boolean; message: string } | null
  lastError: string | null
  activeCommand: { text: string; from: string; turns: number } | null
  budget: { requestsUsed: number; requestLimit: number | null; tokensUsed: number; tokenLimit: number | null } | null
  combat: { mode: string | null } | null
  inventory: Array<{ name: string; count: number }>
  players: Array<{ name: string; distance: number | null }>
}

export interface BotStatus {
  characterId: string
  state: BotState
  message: string | null
  viewerUrl: string | null
  startedAt: number | null
  live: BotLive | null
}

export type FeedKind =
  | 'chat'
  | 'say'
  | 'think'
  | 'join'
  | 'leave'
  | 'death'
  | 'command'
  | 'system'
  | 'error'

export interface FeedItem {
  id: string
  ts: number
  kind: FeedKind
  characterId?: string
  author?: string
  text: string
  detail?: string
  ok?: boolean
}

export interface LogLine {
  ts: number
  stream: 'out' | 'err' | 'app'
  text: string
}

export interface AiTestResult {
  ok: boolean
  message: string
  model?: string
  latencyMs?: number
  sample?: string
}

export interface VoiceInfo {
  id: string
  label: string
  gender: 'male' | 'female'
  native: boolean
}

export interface SpeechEvent {
  characterId: string
  text: string
  audio: Uint8Array
  mime: string
}

export interface AppInfo {
  version: string
  platform: NodeJS.Platform | string
  dataDir: string
  totalMemMb: number
  agentFound: boolean
}

export type Unsubscribe = () => void

/** Live VPS Bridge: the app is a client of the server's bridge (role "app"); the token never leaves the main process. */
export type BridgeLinkState = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'unauthorized' | 'protocol_error' | 'stopped'

export interface BridgeLinkStats {
  connects: number
  reconnects: number
  resumed: number
  messages: number
  keyframes: number
  deltas: number
  errors: number
  rttMs: number | null
  acks: number
  resent: number
}

export interface BridgeStatus {
  state: BridgeLinkState
  url: string
  hasToken: boolean
  /** False when the OS keychain is unavailable and the token is stored obfuscated only. */
  tokenEncrypted: boolean
  /** Claims of the stored token (not secret): role and expiry, ms Unix. */
  tokenRole: string | null
  tokenExpiresAt: number | null
  /** Human-readable reason of the last state change (close code, retry delay). */
  info: string | null
  sessionId: string | null
  channels: string[]
  stats: BridgeLinkStats | null
  /** Server mode while the link is open (welcome, then mode.state); null when not connected. */
  serverMode: BridgeServerMode | null
}

/** clean — honest run: the server refuses every world-changing command; show — Director, effects, donations. */
export type ServerModeName = 'clean' | 'show'

export interface BridgeServerMode {
  mode: ServerModeName
  /** Indicator text: CLEAN RUN or SHOW MODE. */
  label: string
  /** When the server switched to it, ms Unix (null until a mode.state arrives). */
  since: number | null
  /** Who switched it: config, env, control, command, … */
  source: string | null
}

/** An entity of the bridge world (type is the Minecraft entity type, e.g. "zombie"). */
export interface BridgeEntity {
  id: number
  type: string
  x: number
  y: number
  z: number
  yaw: number
  hp: number
  maxHp: number
  flags: number
}

/** A channel message from the server (bot.status, warden.state, chaos.event, telemetry.server, …). */
export interface BridgeWireMessage {
  t: string
  tick: number
  d: Record<string, unknown>
}

/** Messages of the last ~50 ms plus the world when it changed. */
export interface BridgeBatch {
  msgs: BridgeWireMessage[]
  world: { tick: number; entities: BridgeEntity[] } | null
  /** Messages dropped because the batch overflowed (the renderer shows it). */
  dropped: number
}

export interface BridgeAck {
  requestId: string
  ok: boolean
  reason: string | null
}

export interface BridgeModeAck extends BridgeAck {
  /** Mode after the command (null on refusal). */
  mode: ServerModeName | null
  changed: boolean
  /** Cleanup error on the server (the mode is switched anyway). */
  error: string | null
}

export interface MaincraftEvents {
  'server-status': ServerStatus
  'server-log': LogLine
  'bot-status': BotStatus
  'bot-log': { characterId: string; line: LogLine }
  feed: FeedItem
  'install-progress': InstallProgress
  'runtime-state': RuntimeState
  speech: SpeechEvent
  'bridge-state': BridgeStatus
  'bridge-batch': BridgeBatch
}

type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] }
export type SettingsPatch = DeepPartial<AppSettings>

/** The API exposed to the UI as window.maincraft. */
export interface MaincraftApi {
  app: {
    info(): Promise<AppInfo>
    openFolder(which: 'data' | 'server' | 'logs' | 'backups'): Promise<void>
    openExternal(url: string): Promise<void>
  }
  settings: {
    get(): Promise<SettingsView>
    update(patch: SettingsPatch): Promise<SettingsView>
    setApiKey(key: string | null): Promise<SettingsView>
    testAi(draft?: { ai: AiSettings; key?: string }): Promise<AiTestResult>
  }
  characters: {
    list(): Promise<Character[]>
    save(character: Character): Promise<Character>
    remove(id: string): Promise<void>
  }
  commands: {
    list(): Promise<CustomCommand[]>
    save(command: CustomCommand): Promise<CustomCommand>
    remove(id: string): Promise<void>
  }
  runtime: {
    state(): Promise<RuntimeState>
    install(): Promise<RuntimeState>
  }
  server: {
    status(): Promise<ServerStatus>
    start(): Promise<ServerStatus>
    stop(): Promise<ServerStatus>
    restart(): Promise<ServerStatus>
    send(command: string): Promise<void>
    logs(): Promise<LogLine[]>
    backup(): Promise<string>
    resetWorld(): Promise<void>
  }
  bots: {
    statuses(): Promise<BotStatus[]>
    start(characterId: string): Promise<BotStatus>
    stop(characterId: string): Promise<BotStatus>
    say(characterId: string, text: string): Promise<void>
    command(characterId: string, text: string): Promise<void>
    logs(characterId: string): Promise<LogLine[]>
  }
  feed: {
    recent(): Promise<FeedItem[]>
  }
  voice: {
    list(): Promise<VoiceInfo[]>
    preview(voice: string, rate: number, pitch: number, text: string): Promise<SpeechEvent>
  }
  bridge: {
    status(): Promise<BridgeStatus>
    /** wss://host/path, or ws:// to a loopback address (SSH tunnel). */
    setUrl(url: string): Promise<BridgeStatus>
    /** Stored encrypted in the main process; null removes it. Never returned to the UI. */
    setToken(token: string | null): Promise<BridgeStatus>
    connect(): Promise<BridgeStatus>
    disconnect(): Promise<BridgeStatus>
    /** control.chaos: an effect from the catalog; resolves with the server's ack. */
    chaos(effect: string, params: Record<string, string | number>, amount?: number): Promise<BridgeAck>
    /** control.mode: clean or show; switching to clean removes everything viewers and the Director added. */
    setMode(mode: ServerModeName): Promise<BridgeModeAck>
  }
  on<E extends keyof MaincraftEvents>(event: E, listener: (payload: MaincraftEvents[E]) => void): Unsubscribe
}
