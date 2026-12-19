/**
 * Донаты для show-сервиса (M11): вебхук с подписью HMAC и пресет Boosty, DonationAlerts вживую с
 * переподключением, эмулятор (двойник DonationAlerts и отправитель вебхуков), антиспам. Фильтр текстов и имён
 * зрителей — modules/moderation (M15: ядро + профили площадок, очередь модератора).
 * Очередь и решения «что сделать за донат» — ChaosDirector (modules/chaos-director, Система B); склейка с мостом
 * плагина, режимом и флагами donations.triggerGameplay / donations.showTextInWorld — DonationHost в show-сервисе.
 * Только Node: подпись — node:crypto, эмулятор — node:http.
 */
export { signWebhook, verifyWebhook, parseWebhook, parseWebhookEvent, SIGNATURE_HEADER, WEBHOOK_TOLERANCE_SEC, MAX_BATCH, MAX_AMOUNT, PRESETS } from "./webhook.js";
export { AntiSpam, ANTISPAM } from "./antispam.js";
export { DonationAlertsLive, DA_LIVE } from "./da-live.js";
export { FakeDonationAlerts, sendWebhook, emulatedId, daTime } from "./emulator.js";
