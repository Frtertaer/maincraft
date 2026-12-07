/**
 * Chaos / Donation Director (Система B): единая шина событий зрителей, разбор команд, каталог воздействий
 * с драмой, режиссёрский лимитер анти-фрустрации с динамической ценой, голосования «выбери пытку»,
 * оффлайн-симулятор потока донатов и чата.
 * Живые подключения к DonationAlerts, Twitch EventSub и YouTube Live Chat — в ../net (сеть вне Системы B).
 */
export { SOURCES, TYPES, PAID_TYPES, RATES, TWITCH_SUB_USD, normalize, isPaid, valueOf, cleanName, cleanMessage } from "./events.js";
export { ViewerBus } from "./bus.js";
export { parseCommand, EFFECT_WORDS, TRAIT_WORDS, MUTATION_WORDS, CURSE_WORDS } from "./commands.js";
export { CATALOG, EFFECTS, DANGER_TITLES, DANGER_TOKENS, NEMESIS_KINDS, TRAIT_TITLES, ARCHETYPE_TITLES, CURSE_TITLES, PROTECTED_ITEMS, fillBeat, validateCatalog } from "./catalog.js";
export { ChaosLimiter, LIMITER } from "./limiter.js";
export { Vote } from "./votes.js";
export { ChaosDirector, CHAOS } from "./director.js";
export { StreamSimulator, SIM_COMMANDS } from "./sim.js";
export { parseDonationAlerts, parseDaTime, DA_API, DA_SOCKET } from "./adapters/donationalerts.js";
export { parseTwitch, TWITCH_SOCKET, TWITCH_HELIX, TWITCH_SUBSCRIPTIONS } from "./adapters/twitch.js";
export { parseYouTube, parseYouTubeItem, YOUTUBE_API } from "./adapters/youtube.js";
