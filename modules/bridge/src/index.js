/**
 * Bridge Protocol v1 — часть, которая работает и в браузере: протокол, мир, хаб (для песочницы в Web Worker)
 * и клиент. Серверная часть на Node (WebSocket-сервер, токены) — в ./server.js.
 */
export {
  PROTO,
  VERSION,
  LIMITS,
  CLOSE,
  CHANNELS,
  ROLES,
  FLAGS,
  SERVER_TYPES,
  CLIENT_TYPES,
  MODES,
  MODE_DEFAULT,
  GATED,
  modeLabel,
  ProtocolError,
  channelOf,
  grantedChannels,
  canWrite,
  isRole,
  envelope,
  encode,
  encodeBatch,
  decode,
  unpack,
  utf8Length,
  quantizeEntity,
  entityDelta,
  splitKeyframe,
  WorldTracker,
  WorldState,
} from "./protocol.js";
export { BridgeHub } from "./hub.js";
export { BridgeClient } from "./client.js";
