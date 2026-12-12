/** Типы каталога воздействий для TypeScript (приложение). Реализация и смысл полей — catalog.js. */

export interface CatalogBeats {
  telegraph: string
  active: string
  counterplay: string
}

export interface CatalogEffect {
  title: string
  /** Базовая цена, рубли. */
  price: number
  /** Класс опасности 0–3. */
  danger: number
  /** Кулдаун, с. */
  cooldown: number
  /** Предупреждение до срабатывания, с. */
  telegraph: number
  /** Длительность временных, с. */
  duration: number
  options?: number
  beats: CatalogBeats
  [field: string]: unknown
}

export declare const DANGER_TITLES: readonly string[]
export declare const DANGER_TOKENS: readonly number[]
export declare const CATALOG: Readonly<Record<string, CatalogEffect>>
export declare const EFFECTS: readonly string[]
export declare const NEMESIS_KINDS: Readonly<Record<string, readonly string[]>>
export declare const TRAIT_TITLES: Readonly<Record<string, string>>
export declare const ARCHETYPE_TITLES: Readonly<Record<string, string>>
export declare const CURSE_TITLES: Readonly<Record<string, string>>
export declare const PROTECTED_ITEMS: readonly string[]
export declare function fillBeat(text: string, fields: Record<string, unknown>): string
export declare function validateCatalog(catalog: Record<string, CatalogEffect>): string[]
