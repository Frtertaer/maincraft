/**
 * Character Engine — Система A: личности мобов и боссов (seed + entityId), эмоции, память обид, ролевые намерения,
 * реплики; асинхронный провайдер-агностичный LLM-клиент с кешем, предохранителем и детерминированным фолбэком.
 * Система B читает только числовой PersonaState (modulate.js) из CharacterEngine.snapshot().
 */
export * from "./persona.js";
export * from "./emotion.js";
export * from "./memory.js";
export * from "./intent.js";
export * from "./modulate.js";
export * from "./lines.js";
export * from "./prompt.js";
export * from "./llm.js";
export * from "./engine.js";
export * from "./profile-tuner.js";
