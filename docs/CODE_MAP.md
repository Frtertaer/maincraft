# CODE_MAP

> Сгенерировано `node scripts/gen-code-map.mjs` (read-only: исходники не меняются). Не редактировать вручную.
> Каталоги: `agent/src`, `app/src`, `modules`, `scripts`, `server-pack`. Обновить: `node scripts/gen-code-map.mjs`; проверить актуальность: `--check`.

Файлов: 395 · функций: 3984 · рёбер вызова: 4447

Столбцы: строки определения, число входящих вызовов (←), исходящие вызовы известных функций
(`файл:функция` — из другого файла).

## agent/src/actions.js · 976 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `normalizeActionCount` | 31–35 | 4 |  |
| `computeCraftPlan` | 38–49 | 1 | `normalizeActionCount` |
| `selectNearestCombatTarget` | 52–75 | 1 | `distanceBetween`, `finiteNumber`, `normalizeEntityName` |
| `normalizeEntityName` | 77–79 | 1 |  |
| `executeAction` | 84–409 | 16 | `boundedCombat`, `computeCraftPlan`, `equipBestTool`, `faceVec`, `finiteNumber`, `formatPos`, `goto`, `isHatedFood`, `nearestPlayer`, `normalizeActionCount` +9 |
| `faceVec` | 411–426 | 2 |  |
| `nearestPlayer` | 428–440 | 1 |  |
| `boundedCombat` | 442–498 | 1 | `distanceBetween`, `equipBestWeapon`, `finiteNumber`, `round1`, `selectNearestCombatTarget`, `sleep` |
| `smeltItems` | 500–581 | 1 | `approachBlock`, `chooseFuel`, `findActionBlock`, `findInventoryItem`, `finiteNumber`, `fuelCapacity`, `itemNameMatches`, `normalizeActionCount`, `waitFor`, `withTimeout` |
| `useHeldItem` | 583–599 | 1 | `findInventoryItem`, `finiteNumber`, `sleep`, `vecFromAction` |
| `useWorldBlock` | 601–622 | 1 | `approachBlock`, `faceVec`, `findActionBlock`, `findInventoryItem`, `finiteNumber`, `formatPos`, `withTimeout` |
| `sleepInBed` | 624–640 | 1 | `approachBlock`, `finiteNumber`, `formatPos`, `vecFromAction`, `withTimeout` |
| `useContainer` | 642–691 | 1 | `approachBlock`, `findActionBlock`, `findInventoryItem`, `findNamedItem`, `finiteNumber`, `normalizeActionCount`, `summarizeItems`, `totalItemCount`, `withTimeout` |
| `findActionBlock` | 693–706 | 3 | `itemNameMatches`, `vecFromAction` |
| `approachBlock` | 708–711 | 4 | `distanceBetween`, `goto` |
| `findInventoryItem` | 713–715 | 6 | `findNamedItem` |
| `findNamedItem` | 717–724 | 2 |  |
| `totalItemCount` | 726–730 | 1 |  |
| `summarizeItems` | 732–736 | 1 |  |
| `itemNameMatches` | 738–742 | 2 |  |
| `fuelCapacity` | 744–749 | 2 |  |
| `chooseFuel` | 751–763 | 1 | `findInventoryItem`, `fuelCapacity` |
| `equipBestWeapon` | 765–774 | 7 | `findInventoryItem`, `weaponScore` |
| `equipBestShield` | 776–785 | 3 |  |
| `setFoodPreferences` | 791–794 | 2 |  |
| `isHatedFood` | 796–798 | 1 |  |
| `pickBestFood` | 800–808 | 3 | `pickBestFoodByQuality` |
| `pickBestFoodByQuality` | 810–831 | 1 |  |
| `weaponScore` | 833–836 | 1 |  |
| `placementTarget` | 838–855 | 1 | `vecFromAction` |
| `vecFromAction` | 857–864 | 4 |  |
| `finiteNumber` | 866–870 | 9 |  |
| `distanceBetween` | 872–876 | 3 |  |
| `round1` | 878–880 | 1 |  |
| `formatPos` | 882–884 | 3 |  |
| `waitFor` | 886–893 | 1 | `sleep` |
| `withTimeout` | 895–903 | 5 |  |
| `equipBestTool` | 905–927 | 1 |  |
| `setupMovements` | 929–934 | 5 |  |
| `goto` | 936–969 | 2 | `finish`, `finiteNumber`, `proc-sampler.mjs:ProcSampler.resolve` |
| `finish` | 941–949 | 3 |  |
| `onReached` | 954–954 |  | `finish`, `proc-sampler.mjs:ProcSampler.resolve` |
| `onPath` | 955–960 |  | `finish` |
| `sleep` | 971–973 | 4 |  |

## agent/src/app-bridge.js · 106 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `safeClone` | 10–16 |  |  |
| `emit` | 21–28 |  |  |
| `onMessage` | 30–40 |  | `api.js:handler` |
| `onDisconnect` | 42–45 |  |  |
| `botSnapshot` | 49–105 | 1 |  |

## agent/src/boss-bench.js · 359 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `sleep` | 26–28 | 3 |  |
| `log` | 29–31 | 1 |  |
| `cmd` | 32–35 | 2 | `sleep` |
| `kitGives` | 37–69 | 1 |  |
| `equipKit` | 71–82 | 1 | `cmd`, `kitGives`, `sleep` |
| `findBoss` | 84–93 | 1 |  |
| `main` | 95–353 |  | `actions.js:setupMovements`, `cmd`, `config.js:loadConfig`, `equipKit`, `findBoss`, `log`, `sleep` |
| `onDeath` | 246–248 |  |  |

## agent/src/boss-combat.js · 398 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `isBossMobName` | 14–20 | 6 |  |
| `mobName` | 22–27 | 7 |  |
| `equipBestBow` | 29–41 | 1 |  |
| `hasArrows` | 43–45 | 1 |  |
| `bossCombatTick` | 47–57 | 3 | `dragonTick`, `isBossMobName`, `mobName`, `wardenTick`, `witherTick` |
| `sleep` | 59–61 | 4 |  |
| `stickTp` | 64–79 | 3 |  |
| `tryEat` | 81–96 | 3 | `actions.js:equipBestWeapon`, `actions.js:pickBestFood` |
| `swing` | 98–112 | 3 | `actions.js:equipBestWeapon` |
| `witherTick` | 115–176 | 1 | `actions.js:equipBestShield`, `stickTp`, `swing`, `tryEat` |
| `wardenTick` | 180–227 | 1 | `hardKite`, `sleep`, `stickTp`, `swing`, `tryEat` |
| `hardKite` | 229–248 | 1 |  |
| `dragonTick` | 251–313 | 1 | `bedBomb`, `findNearest`, `hasArrows`, `mobName`, `shootAt`, `sleep`, `stickTp`, `swing`, `tryEat` |
| `bedBomb` | 315–361 | 1 | `sleep` |
| `shootAt` | 363–383 | 1 | `equipBestBow`, `sleep` |
| `findNearest` | 385–397 | 1 |  |

## agent/src/brain.js · 588 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `sanitizePlan` | 77–83 | 1 |  |
| `usageTokenCount` | 85–91 | 1 |  |
| `normalizeSay` | 94–100 | 2 |  |
| `isSimilarSay` | 103–124 | 1 | `normalizeSay` |
| `decideSayEmission` | 130–142 | 1 | `isSimilarSay` |
| `Brain.constructor` | 145–187 |  | `configuredLimit` |
| `Brain.getState` | 189–210 | 1 |  |
| `Brain.setMode` | 212–216 |  |  |
| `Brain.setGoal` | 218–220 | 1 |  |
| `Brain.queueCommand` | 222–235 |  | `Brain._activateCommand` |
| `Brain._activateCommand` | 237–241 | 2 |  |
| `Brain.completeActiveCommand` | 243–248 | 1 | `Brain._activateCommand` |
| `Brain._recordSay` | 250–256 | 1 | `normalizeSay` |
| `Brain._emitSay` | 259–277 | 1 | `Brain._recordSay` |
| `Brain.pause` | 279–287 | 1 | `Brain.setGoal` |
| `Brain.resume` | 289–291 |  |  |
| `Brain._budgetError` | 293–301 | 1 |  |
| `Brain._pauseForBudget` | 303–315 | 1 | `Brain.pause` |
| `Brain.start` | 317–331 |  | `loop` |
| `loop` | 320–329 | 1 | `Brain.step` |
| `Brain.stop` | 333–336 |  |  |
| `Brain.step` | 338–580 | 1 | `Brain._budgetError`, `Brain._emitSay`, `Brain._pauseForBudget`, `Brain.completeActiveCommand`, `Brain.getState`, `actions.js:executeAction`, `decideSayEmission`, `llm.js:extractJsonObject`, `sanitizePlan`, `usageTokenCount` +2 |
| `configuredLimit` | 583–587 | 1 |  |

## agent/src/check-api.js · 32 строк

_нет функций_

## agent/src/clear-run.js · 284 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `log` | 32–40 | 1 |  |
| `inventorySnapshot` | 42–67 | 1 | `progression.js:countItem` |
| `main` | 69–274 |  | `actions.js:setupMovements`, `config.js:loadConfig`, `inventorySnapshot`, `log`, `progression.js:detectPhase`, `progression.js:progressionStep`, `sleep` |
| `sleep` | 276–278 | 1 |  |

## agent/src/combat-bench.js · 329 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `sleep` | 52–54 | 3 |  |
| `log` | 56–59 | 1 |  |
| `chatCmd` | 61–64 | 1 | `sleep` |
| `waitUntil` | 66–73 | 1 | `sleep` |
| `main` | 75–323 |  | `actions.js:setupMovements`, `chatCmd`, `config.js:loadConfig`, `log`, `mobMatch`, `sleep`, `waitUntil` |
| `onDeath` | 183–185 |  |  |
| `mobMatch` | 200–210 | 1 |  |

## agent/src/combat-reflex.js · 770 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `CombatReflex.constructor` | 136–168 |  |  |
| `CombatReflex.getBossState` | 170–172 |  |  |
| `CombatReflex.getStats` | 174–186 |  |  |
| `CombatReflex.setMode` | 188–198 |  | `CombatReflex._clearMotion`, `CombatReflex._stopBlock` |
| `CombatReflex.engage` | 200–208 | 1 | `CombatReflex._mobName`, `CombatReflex._pickBestThreat` |
| `CombatReflex.start` | 210–249 |  | `CombatReflex._isHostile`, `CombatReflex._mobName`, `CombatReflex._tryEat`, `CombatReflex.engage`, `tick` |
| `tick` | 233–247 | 1 | `CombatReflex._tick` |
| `CombatReflex.stop` | 251–264 |  | `CombatReflex._clearMotion`, `CombatReflex._stopBlock` |
| `CombatReflex._mobName` | 266–270 | 9 |  |
| `CombatReflex._isHostile` | 272–296 | 3 | `CombatReflex._mobName`, `boss-combat.js:isBossMobName`, `world.js:isHostileMobName` |
| `CombatReflex._threatScore` | 298–307 | 1 | `CombatReflex._isHostile`, `CombatReflex._mobName`, `boss-combat.js:isBossMobName` |
| `CombatReflex._pickBestThreat` | 309–334 | 2 | `CombatReflex._isHostile`, `CombatReflex._mobName`, `CombatReflex._threatScore`, `boss-combat.js:isBossMobName` |
| `CombatReflex._clearMotion` | 336–345 | 3 |  |
| `CombatReflex._stopBlock` | 347–355 | 5 |  |
| `CombatReflex._ensureGear` | 357–391 | 1 | `CombatReflex._mobName`, `actions.js:equipBestShield`, `actions.js:equipBestWeapon` |
| `CombatReflex._tryEat` | 393–415 | 2 | `CombatReflex._clearMotion`, `CombatReflex._stopBlock`, `actions.js:equipBestWeapon`, `actions.js:pickBestFood` |
| `CombatReflex._startBlock` | 417–439 | 2 | `actions.js:equipBestShield` |
| `CombatReflex._shouldBlock` | 441–455 | 1 | `CombatReflex._mobName` |
| `CombatReflex._kiteAway` | 457–480 | 1 |  |
| `CombatReflex._strafeAround` | 482–498 | 1 |  |
| `CombatReflex._splashWaterNear` | 500–522 | 1 | `actions.js:equipBestWeapon` |
| `CombatReflex._meleeHit` | 524–574 | 1 | `CombatReflex._mobName`, `CombatReflex._startBlock`, `CombatReflex._stopBlock` |
| `CombatReflex._tick` | 576–768 | 1 | `CombatReflex._ensureGear`, `CombatReflex._kiteAway`, `CombatReflex._meleeHit`, `CombatReflex._mobName`, `CombatReflex._pickBestThreat`, `CombatReflex._shouldBlock`, `CombatReflex._splashWaterNear`, `CombatReflex._startBlock`, `CombatReflex._stopBlock`, `CombatReflex._strafeAround` +3 |

## agent/src/commands.js · 157 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `normalizeTrigger` | 6–14 | 2 |  |
| `matchCustomCommand` | 20–37 | 1 | `normalizeTrigger` |
| `parseCommand` | 39–141 | 10 | `matchCustomCommand`, `normalizeMode` |
| `normalizeMode` | 143–150 | 1 |  |

## agent/src/config.js · 649 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `isLoopbackHost` | 21–23 | 1 |  |
| `loadJson` | 25–39 | 1 |  |
| `objectAt` | 41–46 | 10 |  |
| `stringAt` | 48–53 | 10 |  |
| `boolAt` | 55–59 | 7 |  |
| `numberAt` | 61–70 | 6 |  |
| `expandPath` | 72–84 | 1 | `stringAt` |
| `isPathInside` | 86–89 | 2 |  |
| `normalizeApiConfig` | 91–219 | 1 | `boolAt`, `expandPath`, `isLoopbackHost`, `isPathInside`, `numberAt`, `objectAt`, `stringAt` |
| `normalizeMinecraftConfig` | 221–257 | 1 | `boolAt`, `numberAt`, `objectAt`, `stringAt` |
| `normalizeAgentConfig` | 259–383 | 1 | `boolAt`, `foodList`, `numberAt`, `objectAt`, `stringAt` |
| `foodList` | 311–319 | 1 | `stringAt` |
| `normalizeVisionConfig` | 385–432 | 1 | `boolAt`, `isPathInside`, `numberAt`, `objectAt`, `stringAt` |
| `normalizeViewerConfig` | 434–444 | 1 | `boolAt`, `numberAt`, `objectAt`, `stringAt` |
| `normalizeCombatConfig` | 446–511 | 1 | `boolAt`, `numberAt`, `objectAt`, `stringAt` |
| `normalizeScriptStep` | 520–536 | 1 | `objectAt`, `stringAt` |
| `normalizeCommandsConfig` | 538–542 | 1 | `normalizeCustomCommands`, `objectAt` |
| `normalizeCustomCommands` | 545–583 | 2 | `boolAt`, `commands.js:normalizeTrigger`, `normalizeScriptStep`, `objectAt`, `stringAt` |
| `validateConfig` | 585–595 | 1 | `normalizeAgentConfig`, `normalizeApiConfig`, `normalizeCombatConfig`, `normalizeCommandsConfig`, `normalizeMinecraftConfig`, `normalizeViewerConfig`, `normalizeVisionConfig`, `objectAt` |
| `loadApiKey` | 597–617 | 1 |  |
| `resolveConfigPath` | 619–629 |  |  |
| `loadConfig` | 631–648 | 5 | `loadApiKey`, `loadJson`, `validateConfig` |

## agent/src/index.js · 763 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `log` | 21–25 | 10 | `llm.js:sanitizeForLog` |
| `isController` | 27–31 | 1 |  |
| `fillTemplate` | 34–40 | 1 |  |
| `isChatAllowed` | 43–53 | 1 |  |
| `reconnectDelay` | 55–61 | 1 |  |
| `main` | 63–757 |  | `actions.js:setFoodPreferences`, `applyCommand`, `applyReconfigure`, `closeViewer`, `commands.js:parseCommand`, `config.js:loadConfig`, `connectBot`, `disconnectBot`, `finishProcess`, `handleAppMessage` +8 |
| `closeViewer` | 96–102 | 3 | `log` |
| `stopSession` | 104–109 | 3 | `closeViewer` |
| `finishProcess` | 111–114 | 3 |  |
| `scheduleReconnect` | 116–138 | 2 | `connectBot`, `finishProcess`, `log`, `reconnectDelay` |
| `disconnectBot` | 140–150 | 3 |  |
| `initializeSpawn` | 152–228 | 2 | `actions.js:setupMovements`, `closeViewer`, `local-viewer.js:startLocalViewer`, `log`, `pushStatus`, `vision.js:createVisionProvider` |
| `pushStatus` | 201–205 | 1 | `app-bridge.js:botSnapshot` |
| `handleIncoming` | 230–302 | 2 | `applyCommand`, `commands.js:parseCommand`, `isChatAllowed`, `isController`, `llm.js:sanitizeForLog`, `log` |
| `applyCommand` | 304–468 | 3 | `actions.js:executeAction`, `llm.js:sanitizeForLog`, `log`, `runCustomCommand` |
| `runCustomCommand` | 470–537 | 2 | `actions.js:executeAction`, `fillTemplate`, `llm.js:sanitizeForLog`, `log` |
| `handleAppMessage` | 540–564 | 1 | `applyCommand`, `commands.js:parseCommand`, `llm.js:sanitizeForLog`, `log` |
| `connectBot` | 566–649 | 2 | `disconnectBot`, `handleIncoming`, `initializeSpawn`, `log`, `scheduleReconnect`, `stopSession` |
| `shutdown` | 651–663 | 1 | `disconnectBot`, `finishProcess`, `stopSession` |
| `applyReconfigure` | 687–728 | 1 | `actions.js:setFoodPreferences`, `config.js:normalizeCustomCommands`, `ids`, `log`, `users` |
| `ids` | 692–692 | 1 |  |
| `users` | 697–698 | 1 |  |

## agent/src/llm.js · 477 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `sanitizeForLog` | 4–12 | 8 |  |
| `LlmError.constructor` | 15–21 |  | `sanitizeForLog` |
| `ApiBudgetError.constructor` | 25–28 |  |  |
| `sleep` | 31–33 |  |  |
| `retryAfterMs` | 35–43 | 1 |  |
| `providerErrorText` | 45–54 | 1 | `sanitizeForLog` |
| `readTextLimited` | 56–101 | 1 |  |
| `parseJsonObject` | 103–116 | 1 |  |
| `modelIds` | 118–127 | 2 |  |
| `usageTokens` | 129–141 | 1 |  |
| `estimateContentTokens` | 143–156 | 1 |  |
| `estimateRequestTokens` | 158–160 | 1 | `estimateContentTokens` |
| `LlmClient.constructor` | 164–192 |  |  |
| `LlmClient.getBudgetState` | 194–202 |  |  |
| `LlmClient.assertWhoami` | 204–230 | 1 | `modelIds` |
| `LlmClient.whoami` | 232–243 | 1 | `LlmClient.assertWhoami`, `LlmClient.headers`, `LlmClient.requestJson` |
| `LlmClient.preflight` | 249–260 |  | `LlmClient.headers`, `LlmClient.requestJson`, `LlmClient.whoami`, `modelIds` |
| `LlmClient.messages` | 268–327 | 1 | `LlmClient.headers`, `LlmClient.requestJson`, `LlmClient.reserveBudget`, `estimateRequestTokens`, `usageTokens` |
| `LlmClient.messagesWithImage` | 330–354 |  | `LlmClient.messages` |
| `LlmClient.headers` | 356–363 | 3 |  |
| `LlmClient.reserveBudget` | 365–385 | 1 |  |
| `LlmClient.requestJson` | 387–454 | 3 | `LlmClient.backoffMs`, `parseJsonObject`, `providerErrorText`, `readTextLimited`, `retryAfterMs` |
| `LlmClient.backoffMs` | 456–460 | 1 |  |
| `extractJsonObject` | 463–476 | 1 |  |

## agent/src/local-viewer.js · 102 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `startLocalViewer` | 18–101 | 1 | `proc-sampler.mjs:ProcSampler.resolve` |
| `botPosition` | 63–68 |  |  |
| `onError` | 86–86 |  |  |

## agent/src/mantella/context.js · 97 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `timeGroupFromMinecraft` | 8–18 | 1 |  |
| `trustLabel` | 20–26 | 1 |  |
| `buildMantellaContext` | 31–77 | 1 | `timeGroupFromMinecraft`, `trustLabel`, `world.js:buildWorldState` |
| `formatMantellaPromptBlock` | 80–96 | 1 |  |

## agent/src/mantella/conversation.js · 195 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `MantellaConversation.constructor` | 14–52 |  | `createWindowsSapiTts`, `voiceClient.js:createVoiceTts` |
| `MantellaConversation.setLlm` | 54–56 |  |  |
| `MantellaConversation.setTts` | 58–60 |  |  |
| `MantellaConversation.setStt` | 62–64 |  |  |
| `MantellaConversation.onPlayerChat` | 67–76 |  | `MantellaConversation.maybeSummarize` |
| `MantellaConversation.maybeSummarize` | 78–100 | 1 |  |
| `MantellaConversation.onCompanionSay` | 103–112 |  |  |
| `MantellaConversation.listenMic` | 115–120 |  |  |
| `MantellaConversation.noteWorldEvent` | 122–124 |  |  |
| `MantellaConversation.buildPromptExtras` | 127–139 |  | `context.js:buildMantellaContext`, `context.js:formatMantellaPromptBlock` |
| `MantellaConversation.listenOnce` | 142–150 |  |  |
| `createWindowsSapiTts` | 157–194 | 1 | `windowsSapiTts` |
| `windowsSapiTts` | 158–193 | 1 | `proc-sampler.mjs:ProcSampler.resolve` |

## agent/src/mantella/memory.js · 155 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `sanitizeId` | 16–20 | 1 |  |
| `MantellaMemory.constructor` | 23–32 |  | `sanitizeId` |
| `MantellaMemory.loadSummary` | 35–42 | 3 |  |
| `MantellaMemory.appendChat` | 45–58 | 1 | `MantellaMemory._trimChatFile` |
| `MantellaMemory.loadRecentChat` | 61–82 | 2 |  |
| `MantellaMemory.writeSummary` | 84–93 | 2 | `MantellaMemory.loadSummary` |
| `MantellaMemory.rollSummary` | 98–116 | 2 | `MantellaMemory.loadRecentChat`, `MantellaMemory.loadSummary`, `MantellaMemory.writeSummary` |
| `MantellaMemory.rollSummaryLlm` | 121–137 |  | `MantellaMemory.loadRecentChat`, `MantellaMemory.loadSummary`, `MantellaMemory.rollSummary`, `MantellaMemory.writeSummary`, `summarize.js:summarizeConversationWithLlm` |
| `MantellaMemory.noteEvent` | 139–142 |  | `MantellaMemory.appendChat`, `MantellaMemory.rollSummary` |
| `MantellaMemory._trimChatFile` | 144–153 | 1 |  |

## agent/src/mantella/summarize.js · 48 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `summarizeConversationWithLlm` | 5–47 | 1 |  |

## agent/src/mantella/voiceClient.js · 112 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `VoiceClient.constructor` | 7–12 |  |  |
| `VoiceClient.health` | 14–31 | 1 | `adapters.test.mjs:fetch` |
| `VoiceClient.ensure` | 33–37 | 2 | `VoiceClient.health` |
| `VoiceClient.tts` | 43–66 | 1 | `VoiceClient.ensure`, `adapters.test.mjs:fetch` |
| `VoiceClient.sttMic` | 69–92 |  | `VoiceClient.ensure`, `adapters.test.mjs:fetch` |
| `createVoiceTts` | 96–111 | 1 | `speak` |
| `speak` | 105–109 | 1 | `VoiceClient.tts` |

## agent/src/progression.js · 1122 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `countItem` | 29–37 | 12 |  |
| `hasAny` | 39–41 | 6 | `countItem` |
| `detectPhase` | 43–90 | 2 | `boss-combat.js:mobName`, `countItem`, `hasAny` |
| `progressionStep` | 95–142 | 1 | `boss-combat.js:bossCombatTick`, `boss-combat.js:isBossMobName`, `boss-combat.js:mobName`, `detectPhase`, `phaseDiamond`, `phaseDragon`, `phaseEyes`, `phaseIron`, `phaseNetherBlaze`, `phasePearls` +4 |
| `plankNameFromLog` | 144–155 | 1 |  |
| `hasPickaxe` | 157–159 | 2 |  |
| `ensureCraft` | 161–163 | 8 | `actions.js:executeAction` |
| `ensurePlanks` | 165–173 | 3 | `countItem`, `ensureCraft`, `plankNameFromLog` |
| `ensureTable` | 175–274 | 4 | `actions.js:executeAction`, `countItem`, `ensureCraft`, `ensurePlanks`, `sleep` |
| `punchNearbyLogs` | 276–304 | 1 | `actions.js:executeAction` |
| `phaseWood` | 306–384 | 1 | `countItem`, `ensureCraft`, `ensurePlanks`, `ensureTable`, `hasAny`, `hasPickaxe`, `punchNearbyLogs` |
| `phaseStone` | 386–483 | 1 | `actions.js:executeAction`, `countItem`, `ensureCraft`, `ensurePlanks`, `ensureTable`, `hasAny`, `hasPickaxe` |
| `phaseIron` | 485–599 | 1 | `actions.js:equipBestWeapon`, `actions.js:executeAction`, `countItem`, `ensureCraft`, `ensureTable`, `hasAny` |
| `digStaircaseDown` | 602–628 | 1 | `actions.js:executeAction`, `sleep` |
| `isDiggableStone` | 630–634 | 1 |  |
| `digInReach` | 637–710 | 1 | `sleep` |
| `stripMineTunnel` | 712–793 | 1 | `actions.js:executeAction`, `digInReach`, `isDiggableStone` |
| `phaseDiamond` | 795–874 | 1 | `actions.js:executeAction`, `countItem`, `digStaircaseDown`, `ensureCraft`, `ensureTable`, `hasAny`, `stripMineTunnel` |
| `phasePortal` | 876–943 | 1 | `actions.js:executeAction`, `countItem`, `ensureCraft`, `hasAny`, `sleep` |
| `phaseNetherBlaze` | 945–974 | 1 | `actions.js:executeAction`, `boss-combat.js:mobName` |
| `phasePearls` | 976–1005 | 1 | `actions.js:executeAction`, `boss-combat.js:mobName`, `sleep` |
| `phaseEyes` | 1007–1023 | 1 | `countItem`, `ensureCraft` |
| `phaseStronghold` | 1025–1101 | 1 | `actions.js:executeAction`, `countItem`, `sleep` |
| `phaseDragon` | 1103–1117 | 1 | `actions.js:executeAction`, `boss-combat.js:bossCombatTick`, `boss-combat.js:mobName` |
| `sleep` | 1119–1121 | 6 |  |

## agent/src/selftest.js · 509 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `check` | 32–39 |  | `log` |
| `recipesFor` | 68–71 |  |  |
| `craft` | 72–75 |  |  |
| `clearControlStates` | 154–154 |  |  |
| `chat` | 155–155 |  |  |
| `messages` | 222–228 |  |  |
| `log` | 237–237 | 1 |  |
| `clearControlStates` | 250–250 |  |  |
| `chat` | 251–251 |  |  |
| `log` | 258–258 | 1 |  |
| `log` | 275–275 | 1 |  |
| `log` | 289–289 | 1 |  |
| `raycast` | 312–321 |  |  |
| `baseCfg` | 442–447 |  |  |

## agent/src/vision-render.js · 255 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `getViewDirection` | 103–109 | 1 |  |
| `blockColor` | 111–133 | 1 |  |
| `shadeColor` | 135–151 | 1 |  |
| `renderBotPov` | 157–254 | 1 | `blockColor`, `getViewDirection`, `shadeColor` |

## agent/src/vision-smoke.js · 135 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `log` | 20–22 | 1 |  |
| `main` | 24–125 |  | `actions.js:setupMovements`, `config.js:loadConfig`, `push`, `sleep`, `vision.js:createVisionProvider` |
| `push` | 41–44 | 1 | `log` |
| `sleep` | 127–129 | 1 |  |

## agent/src/vision.js · 133 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `loadRenderer` | 7–10 | 1 |  |
| `isInside` | 12–15 | 1 |  |
| `samePath` | 17–21 | 1 |  |
| `isJpeg` | 23–25 | 2 |  |
| `createVisionProvider` | 38–132 | 2 | `fromFile`, `fromViewer`, `getFrame`, `getLastRender`, `setBot`, `writeDebugFrame` |
| `writeDebugFrame` | 46–55 | 2 |  |
| `fromViewer` | 57–86 | 2 | `isJpeg`, `loadRenderer`, `vision-render.js:renderBotPov`, `writeDebugFrame` |
| `fromFile` | 88–110 | 2 | `isInside`, `isJpeg`, `samePath` |
| `setBot` | 113–115 | 1 |  |
| `getLastRender` | 116–118 | 1 |  |
| `getFrame` | 119–130 | 1 | `fromFile`, `fromViewer` |

## agent/src/world.js · 343 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `itemSummary` | 92–101 | 1 |  |
| `spatialSnapshot` | 103–115 | 1 | `round1`, `roundedPosition` |
| `isHazardBlockName` | 117–119 | 2 |  |
| `isHostileMobName` | 121–123 | 2 |  |
| `nearbyPlayers` | 125–137 | 1 | `canSee` |
| `nearbyMobs` | 139–160 | 1 | `canSee`, `entityName`, `isHostileMobName` |
| `nearbyDroppedItems` | 162–178 | 1 | `spatialSnapshot` |
| `sampleBlocks` | 180–201 | 1 | `isInterestingBlockName` |
| `nearbyBlockHazards` | 203–220 | 1 | `isHazardBlockName` |
| `bodyBlocks` | 222–233 | 1 | `sample` |
| `sample` | 224–227 | 1 | `roundedPosition` |
| `buildWorldState` | 235–290 | 2 | `biomeHint`, `bodyBlocks`, `itemSummary`, `nearbyBlockHazards`, `nearbyDroppedItems`, `nearbyMobs`, `nearbyPlayers`, `round1`, `roundedPosition`, `sampleBlocks` |
| `isInterestingBlockName` | 292–301 | 1 | `isHazardBlockName` |
| `biomeHint` | 303–312 | 1 |  |
| `entityName` | 314–316 | 1 |  |
| `canSee` | 318–324 | 2 |  |
| `roundedPosition` | 326–332 | 3 | `round1` |
| `round1` | 334–336 | 3 |  |
| `stateToText` | 338–340 | 1 |  |

## app/src/main/index.ts · 365 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `send` | 34–36 | 1 |  |
| `createWindow` | 38–75 |  |  |
| `bootstrap` | 77–339 |  | `aiTest.ts:testAi`, `bridge.ts:normalizeBridgeUrl`, `ensureServerRunning`, `paths.ts:agentDir`, `paths.ts:appPaths`, `sanitize.ts:applySettingsPatch`, `sanitize.ts:normalizeCharacter`, `sanitize.ts:normalizeCommand`, `sanitize.ts:normalizeSettings`, `send` +2 |
| `settings` | 92–92 | 2 |  |
| `settingsView` | 119–123 | 1 | `settings` |
| `ensureServerRunning` | 162–186 | 1 | `cleanup`, `onStatus` |
| `onStatus` | 170–178 | 1 | `cleanup`, `proc-sampler.mjs:ProcSampler.resolve` |
| `cleanup` | 179–182 | 2 |  |

## app/src/main/paths.ts · 59 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `appPaths` | 26–50 | 1 |  |
| `agentDir` | 53–58 | 2 |  |

## app/src/main/sanitize.ts · 165 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `clamp` | 6–9 | 3 |  |
| `str` | 10–10 | 4 |  |
| `strList` | 11–12 | 2 |  |
| `color` | 14–14 | 1 |  |
| `deepMerge` | 16–26 | 4 |  |
| `normalizeSettings` | 28–62 | 2 | `clamp`, `deepMerge`, `str` |
| `applySettingsPatch` | 64–66 | 1 | `deepMerge`, `normalizeSettings` |
| `normalizeCharacter` | 68–120 | 1 | `clamp`, `color`, `deepMerge`, `str`, `strList` |
| `normalizeStep` | 122–135 |  | `str` |
| `normalizeCommand` | 137–164 | 1 | `clamp`, `deepMerge`, `str`, `strList` |

## app/src/main/services/agentConfig.ts · 117 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `buildAgentConfig` | 15–116 | 2 |  |

## app/src/main/services/aiTest.ts · 73 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `explain` | 4–17 | 1 |  |
| `testAi` | 20–72 | 1 | `explain` |

## app/src/main/services/bots.ts · 343 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `friendlyError` | 34–48 | 2 |  |
| `freePort` | 50–56 | 1 | `proc-sampler.mjs:ProcSampler.resolve` |
| `BotManager.constructor` | 67–73 |  |  |
| `BotManager.offline` | 75–77 | 2 |  |
| `BotManager.status` | 79–81 | 2 | `BotManager.offline` |
| `BotManager.statuses` | 83–85 |  | `BotManager.status` |
| `BotManager.runningIds` | 87–89 | 2 |  |
| `BotManager.isBotUsername` | 91–94 |  |  |
| `BotManager.characterByUsername` | 96–102 |  |  |
| `BotManager.logs` | 104–106 |  |  |
| `BotManager.update` | 111–114 | 2 |  |
| `BotManager.log` | 116–121 | 2 |  |
| `BotManager.allocateViewerPort` | 123–129 | 1 | `freePort` |
| `BotManager.start` | 131–215 |  | `BotManager.allocateViewerPort`, `BotManager.log`, `BotManager.offline`, `BotManager.onMessage`, `agentConfig.ts:buildAgentConfig`, `friendlyError`, `lines`, `paths.ts:agentDir` |
| `lines` | 181–195 | 1 | `BotManager.log` |
| `BotManager.onMessage` | 217–280 | 1 | `BotManager.update`, `friendlyError` |
| `BotManager.stop` | 282–298 | 1 | `BotManager.send`, `BotManager.status`, `BotManager.update`, `proc-sampler.mjs:ProcSampler.resolve` |
| `BotManager.stopAll` | 300–302 |  | `BotManager.runningIds`, `BotManager.stop` |
| `BotManager.send` | 304–308 | 4 |  |
| `BotManager.reconfigure` | 311–329 | 1 | `BotManager.send`, `agentConfig.ts:buildAgentConfig` |
| `BotManager.reconfigureAll` | 331–333 |  | `BotManager.reconfigure`, `BotManager.runningIds` |
| `BotManager.say` | 335–337 |  | `BotManager.send` |
| `BotManager.command` | 339–341 |  | `BotManager.send` |

## app/src/main/services/bridge.ts · 344 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `get` | 23–23 |  |  |
| `normalizeBridgeUrl` | 42–56 | 2 |  |
| `parseBridgeToken` | 70–83 | 3 |  |
| `num` | 85–85 | 3 |  |
| `readServerMode` | 88–98 | 3 |  |
| `BridgeService.constructor` | 111–117 |  |  |
| `BridgeService.now` | 119–121 | 4 |  |
| `BridgeService.claims` | 123–131 | 2 | `parseBridgeToken` |
| `BridgeService.status` | 133–163 | 5 | `BridgeService.claims` |
| `BridgeService.setUrl` | 165–169 | 1 | `BridgeService.status`, `normalizeBridgeUrl` |
| `BridgeService.setToken` | 171–184 | 1 | `BridgeService.now`, `BridgeService.status`, `parseBridgeToken` |
| `BridgeService.connect` | 186–212 |  | `BridgeService.now`, `BridgeService.onMessage`, `BridgeService.onState`, `BridgeService.status`, `BridgeService.stopClient`, `parseBridgeToken` |
| `BridgeService.disconnect` | 214–220 |  | `BridgeService.emitStatus`, `BridgeService.status`, `BridgeService.stopClient` |
| `BridgeService.chaos` | 222–239 |  |  |
| `BridgeService.setMode` | 242–265 |  | `BridgeService.claims`, `BridgeService.emitStatus`, `readServerMode` |
| `BridgeService.dispose` | 267–270 |  | `BridgeService.stopClient` |
| `BridgeService.emitStatus` | 272–275 | 5 | `BridgeService.now`, `BridgeService.status` |
| `BridgeService.stopClient` | 277–284 | 3 |  |
| `BridgeService.onState` | 286–301 | 1 | `BridgeService.emitStatus`, `num`, `readServerMode` |
| `BridgeService.onMessage` | 303–320 | 1 | `BridgeService.emitStatus`, `BridgeService.flush`, `num`, `readServerMode` |
| `BridgeService.flush` | 323–342 | 1 | `BridgeService.emitStatus`, `BridgeService.now`, `num` |

## app/src/main/services/feed.ts · 23 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `push` | 11–17 |  |  |
| `recent` | 19–21 |  |  |

## app/src/main/services/jsonStore.ts · 49 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `JsonStore.constructor` | 10–16 |  | `JsonStore.load` |
| `JsonStore.load` | 18–31 | 1 |  |
| `JsonStore.get` | 33–35 |  |  |
| `JsonStore.set` | 37–43 |  |  |
| `JsonStore.update` | 45–47 |  |  |

## app/src/main/services/net.ts · 79 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `fetchJson` | 9–26 |  |  |
| `downloadFile` | 35–78 | 2 |  |

## app/src/main/services/runtime.ts · 251 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `osName` | 38–42 | 1 |  |
| `archName` | 44–46 | 1 |  |
| `isInside` | 48–51 | 1 |  |
| `extractZip` | 54–82 | 1 | `isInside`, `proc-sampler.mjs:ProcSampler.resolve` |
| `findJavaBinary` | 84–98 | 1 |  |
| `RuntimeManager.constructor` | 103–108 |  |  |
| `RuntimeManager.javaMarker` | 110–112 |  |  |
| `RuntimeManager.paperMarker` | 114–116 |  |  |
| `RuntimeManager.paperJar` | 118–120 |  |  |
| `RuntimeManager.javaPath` | 122–129 | 2 |  |
| `RuntimeManager.readPaper` | 131–138 | 2 |  |
| `RuntimeManager.state` | 140–158 | 1 | `RuntimeManager.javaPath`, `RuntimeManager.readPaper` |
| `RuntimeManager.progress` | 160–163 | 3 |  |
| `RuntimeManager.install` | 165–185 |  | `RuntimeManager.installJava`, `RuntimeManager.installPaper`, `RuntimeManager.javaPath`, `RuntimeManager.progress`, `RuntimeManager.readPaper`, `RuntimeManager.state` |
| `RuntimeManager.installJava` | 187–224 | 1 | `RuntimeManager.progress`, `archName`, `extractZip`, `findJavaBinary`, `net.ts:downloadFile`, `osName` |
| `RuntimeManager.installPaper` | 226–249 | 1 | `RuntimeManager.progress`, `net.ts:downloadFile` |

## app/src/main/services/secrets.ts · 47 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `SecretStore.constructor` | 10–10 |  |  |
| `SecretStore.encrypted` | 12–14 |  |  |
| `SecretStore.has` | 16–18 |  |  |
| `SecretStore.get` | 20–29 |  |  |
| `SecretStore.set` | 31–45 |  |  |

## app/src/main/services/server.ts · 301 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `managedProperties` | 13–34 | 1 |  |
| `mergeProperties` | 36–48 | 1 |  |
| `portInUse` | 50–61 | 1 | `done` |
| `done` | 53–56 | 1 | `proc-sampler.mjs:ProcSampler.resolve` |
| `ServerManager.constructor` | 84–92 |  |  |
| `ServerManager.status` | 94–96 | 3 |  |
| `ServerManager.recentLogs` | 98–100 |  |  |
| `ServerManager.running` | 102–104 |  |  |
| `ServerManager.setStatus` | 106–110 | 4 | `ServerManager.status` |
| `ServerManager.pushLog` | 112–117 | 4 |  |
| `ServerManager.refreshInstalled` | 119–125 |  | `ServerManager.setStatus` |
| `ServerManager.writeConfig` | 127–133 | 1 | `managedProperties`, `mergeProperties` |
| `ServerManager.start` | 135–211 |  | `ServerManager.pushLog`, `ServerManager.setStatus`, `ServerManager.status`, `ServerManager.writeConfig`, `onData`, `portInUse` |
| `onData` | 178–191 | 1 | `ServerManager.parseLine`, `ServerManager.pushLog` |
| `ServerManager.parseLine` | 213–249 | 1 | `ServerManager.setStatus` |
| `ServerManager.send` | 251–257 | 1 | `ServerManager.pushLog` |
| `ServerManager.stop` | 259–277 |  | `ServerManager.pushLog`, `ServerManager.setStatus`, `ServerManager.status` |
| `ServerManager.backupWorld` | 279–291 | 1 | `ServerManager.send` |
| `ServerManager.resetWorld` | 293–299 |  | `ServerManager.backupWorld` |

## app/src/main/services/tts.ts · 72 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `escapeXml` | 5–7 | 1 |  |
| `speakable` | 10–18 | 1 |  |
| `TtsService.synth` | 28–33 |  | `TtsService.run` |
| `TtsService.run` | 35–70 | 1 | `escapeXml`, `proc-sampler.mjs:ProcSampler.resolve`, `speakable` |

## app/src/preload/index.ts · 92 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `call` | 6–10 |  |  |
| `on` | 80–88 |  |  |

## app/src/renderer/src/App.tsx · 174 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `Logo` | 29–44 |  |  |
| `Toasts` | 46–59 |  | `store.ts:dismiss` |
| `Sidebar` | 61–114 |  | `format.ts:plural`, `store.ts:isBotActive` |
| `Page` | 116–138 |  |  |
| `App` | 140–173 |  | `store.ts:init` |

## app/src/renderer/src/components/AiForm.tsx · 127 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `AiForm` | 13–126 |  | `pick` |
| `pick` | 31–34 | 1 |  |
| `test` | 36–46 |  |  |

## app/src/renderer/src/components/FrameHud.tsx · 112 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `FrameHud` | 23–111 |  |  |
| `onVis` | 44–46 |  |  |
| `frame` | 51–83 |  | `y` |
| `y` | 61–61 | 1 |  |

## app/src/renderer/src/components/Icon.tsx · 594 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `buildRects` | 540–557 | 1 |  |
| `Icon` | 561–593 |  | `buildRects` |

## app/src/renderer/src/components/LogView.tsx · 81 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `parse` | 24–38 | 2 |  |
| `LogRow` | 40–51 |  | `format.ts:formatClock`, `parse` |
| `LogView` | 53–80 |  | `parse` |

## app/src/renderer/src/components/Pixel.tsx · 261 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `shade` | 5–11 | 1 |  |
| `hash` | 13–20 | 1 |  |
| `PixelFace` | 37–85 |  | `faceBitmap`, `hash`, `noise`, `shade` |
| `noise` | 50–53 | 1 |  |
| `faceBitmap` | 91–111 | 1 |  |
| `Sprite` | 120–135 |  |  |
| `row` | 140–143 | 2 |  |
| `Hearts` | 145–153 |  | `row` |
| `Hunger` | 155–163 |  | `row` |
| `PixelScene` | 178–260 |  | `rnd` |
| `rnd` | 185–188 | 1 |  |

## app/src/renderer/src/components/Radar.tsx · 161 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `Radar` | 29–153 |  | `resize` |
| `resize` | 41–47 | 1 |  |
| `draw` | 52–145 |  |  |

## app/src/renderer/src/components/ui.tsx · 472 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `Button` | 17–37 |  |  |
| `IconButton` | 39–51 |  |  |
| `Field` | 53–77 |  |  |
| `TextInput` | 79–81 |  |  |
| `TextArea` | 83–85 |  |  |
| `Select` | 95–186 |  | `pick` |
| `close` | 115–117 |  |  |
| `pick` | 126–129 | 1 |  |
| `Segmented` | 188–217 |  |  |
| `Toggle` | 219–247 |  |  |
| `Slider` | 249–287 |  |  |
| `TagInput` | 289–361 |  | `add` |
| `add` | 308–313 | 1 |  |
| `Badge` | 363–370 |  |  |
| `StatusDot` | 372–374 |  |  |
| `XpBar` | 377–387 |  |  |
| `Modal` | 389–424 |  |  |
| `onKey` | 406–406 |  |  |
| `Empty` | 426–437 |  |  |
| `Section` | 439–452 |  |  |
| `CopyText` | 454–471 |  |  |

## app/src/renderer/src/lib/format.ts · 23 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `plural` | 1–7 | 1 |  |
| `formatBytes` | 9–12 | 1 |  |
| `formatClock` | 14–16 | 1 |  |
| `formatTokens` | 18–22 | 1 |  |

## app/src/renderer/src/lib/frame-batch.ts · 42 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `useFrameBatchedLog` | 13–41 | 2 | `service-donations.test.mjs:off` |

## app/src/renderer/src/lib/store.ts · 244 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `init` | 78–138 | 1 | `SpeechQueue.enqueue` |
| `go` | 140–142 |  |  |
| `toast` | 144–148 | 5 | `dismiss` |
| `dismiss` | 150–152 | 2 |  |
| `updateSettings` | 154–158 | 6 |  |
| `reloadCharacters` | 160–163 | 1 |  |
| `reloadCommands` | 165–167 |  |  |
| `attempt` | 171–180 | 23 | `toast` |
| `SpeechQueue.enqueue` | 188–196 | 1 | `SpeechQueue.next` |
| `SpeechQueue.next` | 198–216 | 1 | `proc-sampler.mjs:ProcSampler.resolve` |
| `isBotActive` | 221–223 | 6 |  |

## app/src/renderer/src/live/arena.ts · 84 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `Arena.setKinds` | 29–32 |  |  |
| `Arena.kindIndex` | 35–43 | 1 | `Arena.push` |
| `Arena.push` | 45–54 | 2 |  |
| `Arena.pushBridge` | 57–66 |  | `Arena.kindIndex`, `Arena.push` |
| `Arena.sample` | 69–72 |  |  |
| `Arena.reset` | 74–79 |  |  |

## app/src/renderer/src/live/model.ts · 469 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `emptyLive` | 169–193 | 3 |  |
| `isObj` | 197–197 | 2 |  |
| `num` | 198–198 | 5 |  |
| `str` | 199–199 | 5 |  |
| `list` | 200–200 | 1 | `str` |
| `phaseTitle` | 202–204 | 2 |  |
| `effectTitle` | 206–208 | 2 |  |
| `pushCapped` | 210–213 | 3 |  |
| `note` | 215–218 | 3 | `pushCapped` |
| `upsertOrder` | 220–226 | 2 | `pushCapped` |
| `persona` | 228–246 | 2 | `list`, `num`, `str` |
| `applySandbox` | 251–272 |  | `num`, `phaseTitle`, `sandboxEvent` |
| `sandboxEvent` | 274–371 | 1 | `effectTitle`, `isObj`, `note`, `num`, `persona`, `pushCapped`, `str`, `upsertOrder` |
| `inventory` | 375–382 | 1 | `num`, `str` |
| `applyBridge` | 387–461 |  | `effectTitle`, `inventory`, `isObj`, `note`, `num`, `persona`, `phaseTitle`, `str`, `upsertOrder` |
| `withLog` | 464–468 | 1 | `note` |

## app/src/renderer/src/live/sandbox-core.js · 62 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `createFeed` | 13–15 | 1 |  |
| `donate` | 24–37 |  |  |
| `frameOf` | 46–61 | 1 |  |

## app/src/renderer/src/live/sandbox.worker.js · 90 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `clampSpeed` | 45–47 | 1 |  |
| `start` | 49–57 |  | `clampSpeed`, `sandbox-core.js:createFeed`, `stop` |
| `stop` | 59–63 | 1 |  |
| `show` | 65–89 |  | `sandbox-core.js:frameOf` |

## app/src/renderer/src/live/store.ts · 225 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `hasBridge` | 57–57 | 3 |  |
| `log` | 76–76 | 5 | `model.ts:withLog` |
| `onWorker` | 78–97 | 1 | `log` |
| `ensureWorker` | 99–107 | 1 | `onWorker` |
| `hookBridge` | 109–126 | 3 | `hasBridge`, `log` |
| `setMode` | 138–150 | 1 | `disconnect`, `hasBridge`, `hookBridge`, `model.ts:emptyLive`, `refreshLink`, `stop` |
| `start` | 152–158 |  | `ensureWorker`, `model.ts:emptyLive` |
| `stop` | 160–163 | 1 |  |
| `pause` | 165–169 |  |  |
| `setSpeed` | 171–174 |  |  |
| `donate` | 176–181 |  | `log` |
| `refreshLink` | 183–187 | 2 | `hasBridge`, `hookBridge` |
| `saveUrl` | 189–191 | 1 |  |
| `saveToken` | 193–195 | 1 |  |
| `connect` | 197–203 |  | `hookBridge`, `model.ts:emptyLive` |
| `disconnect` | 205–207 | 1 |  |
| `chaos` | 209–213 |  | `log` |
| `setServerMode` | 215–222 | 1 | `log`, `setMode` |

## app/src/renderer/src/live/warden-core.js · 183 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `weightsParams` | 17–21 | 2 |  |
| `slim` | 30–48 | 1 |  |
| `evaluateJob` | 51–53 | 1 | `slim` |
| `cellCode` | 56–61 | 1 |  |
| `Match.constructor` | 68–75 |  |  |
| `Match.done` | 77–79 |  |  |
| `Match.info` | 81–84 |  |  |
| `Match.step` | 87–102 |  |  |
| `Match.slice` | 105–115 |  | `cellCode` |
| `Match.view` | 117–136 |  |  |
| `Match.result` | 138–141 |  |  |
| `summarizeRuns` | 145–163 | 1 | `mean` |
| `mean` | 149–149 | 1 |  |
| `trainSession` | 169–177 | 1 |  |
| `validationSeeds` | 180–182 | 1 |  |

## app/src/renderer/src/live/warden-eval.worker.js · 19 строк

_нет функций_

## app/src/renderer/src/live/warden-store.ts · 232 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `idleTrainer` | 143–143 |  |  |
| `onMessage` | 146–182 | 1 |  |
| `ensure` | 184–190 | 2 | `onMessage` |
| `setSpeed` | 208–211 |  |  |
| `startMatch` | 212–216 |  | `ensure` |
| `stopMatch` | 217–220 |  |  |
| `startTrain` | 222–226 |  | `ensure` |
| `stopTrain` | 227–229 |  |  |

## app/src/renderer/src/live/warden.worker.js · 195 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `post` | 19–19 | 3 |  |
| `Pool.constructor` | 24–27 |  |  |
| `Pool.map` | 30–68 | 1 | `feed`, `proc-sampler.mjs:ProcSampler.resolve` |
| `feed` | 37–48 | 1 | `cancelled` |
| `getPool` | 74–87 | 1 | `post` |
| `yieldThread` | 89–89 | 1 |  |
| `inline` | 91–100 | 1 | `cancelled`, `warden-core.js:evaluateJob`, `yieldThread` |
| `clampSpeed` | 109–109 | 1 |  |
| `stopMatch` | 111–115 | 1 |  |
| `startMatch` | 117–135 |  | `clampSpeed`, `post`, `stopMatch`, `warden-core.js:weightsParams` |
| `startTrain` | 141–178 |  | `Pool.map`, `evaluate`, `getPool`, `inline`, `post`, `warden-core.js:summarizeRuns`, `warden-core.js:trainSession`, `warden-core.js:validationSeeds`, `warden-core.js:weightsParams` |
| `cancelled` | 144–144 | 2 |  |
| `evaluate` | 146–146 | 1 |  |

## app/src/renderer/src/main.tsx · 15 строк

_нет функций_

## app/src/renderer/src/pages/Characters.tsx · 539 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `Swatches` | 21–43 |  |  |
| `uniqueUsername` | 45–53 | 1 |  |
| `TemplatePicker` | 55–95 |  | `create` |
| `create` | 59–72 | 1 | `store.ts:attempt`, `uniqueUsername` |
| `LiveStrip` | 97–187 |  | `format.ts:formatTokens`, `store.ts:isBotActive` |
| `toggle` | 104–108 |  | `store.ts:attempt` |
| `CharacterEditor` | 189–492 |  | `setTrait`, `store.ts:isBotActive` |
| `setTrait` | 207–207 | 1 |  |
| `save` | 216–231 |  | `store.ts:attempt`, `store.ts:toast` |
| `preview` | 233–238 |  | `store.ts:attempt` |
| `remove` | 240–245 |  | `store.ts:attempt` |
| `randomLook` | 247–250 |  |  |
| `CharactersPage` | 494–538 |  | `store.ts:isBotActive` |

## app/src/renderer/src/pages/Commands.tsx · 384 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `datalistFor` | 11–16 | 1 |  |
| `Datalists` | 18–44 |  |  |
| `StepEditor` | 46–105 |  | `datalistFor` |
| `CommandEditor` | 107–304 |  | `insert`, `moveStep`, `updateStep` |
| `insert` | 127–137 | 1 |  |
| `updateStep` | 139–139 | 1 |  |
| `moveStep` | 140–145 | 1 |  |
| `save` | 147–154 |  | `store.ts:attempt`, `store.ts:toast` |
| `remove` | 156–161 |  | `store.ts:attempt` |
| `test` | 163–166 |  | `store.ts:attempt` |
| `NewCommand` | 306–340 |  | `create` |
| `create` | 309–321 | 1 | `store.ts:attempt` |
| `CommandsPage` | 342–383 |  |  |

## app/src/renderer/src/pages/Director.tsx · 147 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `MenaceChart` | 10–23 |  |  |
| `PersonaCard` | 25–61 |  |  |
| `DirectorPage` | 63–146 |  |  |

## app/src/renderer/src/pages/Home.tsx · 363 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `timeMood` | 9–14 | 1 |  |
| `WorldHero` | 16–133 |  | `run`, `timeMood` |
| `run` | 35–39 | 1 | `store.ts:attempt` |
| `RosterCard` | 135–182 |  | `store.ts:isBotActive` |
| `toggle` | 150–154 |  | `store.ts:attempt` |
| `FeedLine` | 184–232 |  |  |
| `Feed` | 234–320 |  | `sendMessage` |
| `sendMessage` | 256–261 | 1 | `store.ts:attempt` |
| `HomePage` | 322–362 |  | `store.ts:isBotActive` |

## app/src/renderer/src/pages/Journal.tsx · 60 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `useLogs` | 10–21 | 1 | `frame-batch.ts:useFrameBatchedLog` |
| `JournalPage` | 23–59 |  | `useLogs` |

## app/src/renderer/src/pages/Onboarding.tsx · 271 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `next` | 45–68 |  | `store.ts:reloadCharacters`, `store.ts:updateSettings` |
| `finish` | 70–81 |  | `store.ts:attempt`, `store.ts:updateSettings` |

## app/src/renderer/src/pages/Settings.tsx · 139 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `SettingsPage` | 8–138 |  | `store.ts:attempt`, `store.ts:updateSettings` |
| `changeVolume` | 19–23 |  | `store.ts:updateSettings` |
| `saveAi` | 38–51 |  | `store.ts:attempt`, `store.ts:toast`, `store.ts:updateSettings` |

## app/src/renderer/src/pages/Stream.tsx · 636 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `fmtTime` | 60–63 | 1 |  |
| `ModeSwitch` | 65–78 |  | `store.ts:attempt` |
| `SandboxControls` | 80–122 |  | `fmtTime` |
| `ServerModeBar` | 125–174 |  | `run` |
| `run` | 133–144 | 1 | `store.ts:attempt`, `store.ts:setServerMode` |
| `LiveControls` | 176–245 |  | `bridge.ts:BridgeService.setToken`, `bridge.ts:BridgeService.setUrl`, `store.ts:attempt`, `store.ts:saveToken`, `store.ts:saveUrl` |
| `Hud` | 247–304 |  |  |
| `OrderRow` | 306–322 |  |  |
| `DonationForm` | 324–373 |  | `send` |
| `send` | 331–337 | 1 |  |
| `LiveChaosForm` | 375–492 |  | `store.ts:attempt` |
| `Feeds` | 494–581 |  |  |
| `StreamPage` | 583–635 |  | `store.ts:refreshLink` |

## app/src/renderer/src/pages/Warden.tsx · 423 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `lerp` | 25–25 | 1 |  |
| `WardenArena` | 28–130 |  | `resize` |
| `resize` | 42–48 | 1 |  |
| `draw` | 52–122 |  | `lerp`, `px`, `pz` |
| `px` | 85–85 | 1 |  |
| `pz` | 86–86 | 1 |  |
| `MatchHud` | 132–168 |  |  |
| `Simulator` | 170–243 |  |  |
| `TrainChart` | 245–263 |  | `line`, `x`, `y` |
| `x` | 251–251 | 2 |  |
| `y` | 252–252 | 2 |  |
| `line` | 253–253 | 1 | `x`, `y` |
| `ValTable` | 265–293 |  |  |
| `Trainer` | 295–400 |  | `learn.js:train` |
| `WardenPage` | 402–422 |  |  |

## app/src/renderer/src/pages/World.tsx · 279 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `useServerLogs` | 9–11 | 1 | `frame-batch.ts:useFrameBatchedLog` |
| `InstallPanel` | 20–63 |  | `format.ts:formatBytes`, `store.ts:attempt` |
| `WorldPage` | 65–278 |  | `act`, `send`, `store.ts:attempt`, `store.ts:toast`, `store.ts:updateSettings`, `useServerLogs` |
| `act` | 88–92 | 1 | `store.ts:attempt` |
| `send` | 94–99 | 1 | `store.ts:attempt` |

## app/src/shared/catalog.ts · 206 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `itemLabel` | 112–114 |  |  |
| `describeStep` | 166–174 |  | `itemLabelIfKnown` |
| `itemLabelIfKnown` | 176–178 | 1 |  |

## app/src/shared/defaults.ts · 287 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `defaultSettings` | 32–63 |  |  |
| `newId` | 65–68 | 2 |  |
| `characterFromTemplate` | 192–197 |  | `newId` |
| `commandFromTemplate` | 268–286 |  | `newId` |

## app/src/shared/persona.ts · 103 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `level` | 64–68 | 1 |  |
| `list` | 70–72 | 1 |  |
| `foods` | 74–76 | 1 |  |
| `composePersona` | 78–102 |  | `foods`, `level`, `list` |

## app/src/shared/types.ts · 440 строк

_нет функций_

## modules/ai-director/live/live-director.js · 797 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `facingOfYaw` | 89–92 | 1 |  |
| `round2` | 96–96 | 3 |  |
| `LiveDirector.constructor` | 115–160 |  |  |
| `LiveDirector.setTerrain` | 165–194 |  | `LiveDirector.drop`, `LiveDirector.makeDirector`, `LiveDirector.toGrid`, `terrain.js:decodeSlice` |
| `LiveDirector.makeDirector` | 196–213 | 1 | `LiveDirector.personaState`, `LiveDirector.spawnProxy`, `LiveDirector.vanishProxy` |
| `LiveDirector.terrainRequest` | 216–232 | 1 | `centered` |
| `centered` | 222–222 | 1 |  |
| `LiveDirector.toGrid` | 236–242 | 2 | `facingOfYaw`, `math.js:clamp` |
| `LiveDirector.observe` | 251–289 | 1 |  |
| `LiveDirector.applyAck` | 292–317 |  | `LiveDirector.drop`, `LiveDirector.streamerState`, `LiveDirector.worldEvent` |
| `LiveDirector.streamerState` | 320–328 | 1 | `math.js:clamp` |
| `LiveDirector.worldEvent` | 330–376 | 1 | `LiveDirector.forget`, `math.js:clamp` |
| `LiveDirector.forget` | 379–388 | 3 |  |
| `LiveDirector.drop` | 391–400 | 4 | `LiveDirector.forget` |
| `LiveDirector.vanishProxy` | 406–419 | 1 | `LiveDirector.forget` |
| `LiveDirector.spawnProxy` | 424–465 | 1 | `round2` |
| `LiveDirector.personaState` | 467–470 | 1 |  |
| `LiveDirector.step` | 479–533 |  | `LiveDirector.buildFrame`, `LiveDirector.command`, `LiveDirector.directorEvent`, `LiveDirector.drop`, `LiveDirector.stressFill`, `LiveDirector.terrainRequest`, `LiveDirector.toGrid`, `math.js:clamp`, `ring-buffer.js:pushCapped` |
| `LiveDirector.stressFill` | 536–545 | 1 |  |
| `LiveDirector.directorEvent` | 547–554 | 1 | `LiveDirector.observe`, `ring-buffer.js:pushCapped` |
| `LiveDirector.command` | 560–592 | 1 | `LiveDirector.abilityCommand`, `LiveDirector.label`, `LiveDirector.lookahead`, `math.js:clamp`, `round2` |
| `LiveDirector.abilityCommand` | 595–611 | 1 |  |
| `LiveDirector.lookahead` | 614–627 | 1 | `brain.js:profileOf`, `grid.js:moveCost`, `round2` |
| `LiveDirector.label` | 629–634 | 1 |  |
| `LiveDirector.buildFrame` | 637–670 | 1 | `abilityKey`, `lookMoved` |
| `lookMoved` | 644–644 | 1 |  |
| `abilityKey` | 645–645 | 1 |  |
| `LiveDirector.frameFailed` | 673–683 |  | `LiveDirector.drop` |
| `LiveDirector.updatePersonas` | 691–724 |  | `card` |
| `card` | 700–700 | 1 |  |
| `LiveDirector.alive` | 728–732 | 1 |  |
| `LiveDirector.state` | 735–756 | 1 | `LiveDirector.alienState`, `LiveDirector.alive`, `stats.js:percentile` |
| `LiveDirector.alienState` | 759–765 | 1 | `LiveDirector.state` |
| `LiveDirector.reset` | 768–795 |  |  |

## modules/ai-director/live/stand-in.js · 202 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `toBase64` | 20–24 | 1 |  |
| `encodeSlice` | 30–45 | 2 | `adapter.test.mjs:cls`, `director-stress.mjs:floor`, `toBase64` |
| `StandInPaper.constructor` | 55–74 |  |  |
| `StandInPaper.entities` | 77–83 |  |  |
| `StandInPaper.blocked` | 85–87 | 2 |  |
| `StandInPaper.frame` | 90–117 |  | `StandInPaper.blocked`, `StandInPaper.order` |
| `StandInPaper.order` | 119–132 | 1 |  |
| `StandInPaper.step` | 135–143 |  | `StandInPaper.goalOf`, `StandInPaper.hit`, `StandInPaper.walk` |
| `StandInPaper.goalOf` | 145–148 | 1 |  |
| `StandInPaper.walk` | 150–161 | 1 | `StandInPaper.blocked` |
| `StandInPaper.hit` | 163–178 | 1 |  |
| `StandInPaper.strike` | 181–200 |  |  |

## modules/ai-director/live/terrain.js · 168 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `fromBase64` | 20–25 | 1 |  |
| `isInt` | 27–27 |  |  |
| `decodeSlice` | 33–44 | 2 | `fromBase64` |
| `LiveTerrain.constructor` | 48–59 |  | `LiveTerrain.load` |
| `LiveTerrain.fromData` | 61–63 |  | `decodeSlice` |
| `LiveTerrain.sameArea` | 66–68 | 1 |  |
| `LiveTerrain.update` | 71–77 |  | `LiveTerrain.load`, `LiveTerrain.sameArea` |
| `LiveTerrain.load` | 84–130 | 2 |  |
| `LiveTerrain.cellAt` | 133–135 | 1 |  |
| `LiveTerrain.inside` | 137–139 |  |  |
| `LiveTerrain.center` | 142–144 |  |  |
| `LiveTerrain.floorOf` | 147–149 |  |  |
| `LiveTerrain.groundAt` | 152–156 | 2 | `LiveTerrain.cellAt` |
| `LiveTerrain.relY` | 159–161 |  | `LiveTerrain.groundAt` |
| `LiveTerrain.absY` | 164–166 |  | `LiveTerrain.groundAt` |

## modules/ai-director/live/warmup.js · 92 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `Scene.constructor` | 26–42 |  | `at`, `pond`, `wall` |
| `at` | 28–28 | 1 |  |
| `wall` | 31–31 | 1 |  |
| `pond` | 32–32 | 1 |  |
| `now` | 37–37 |  |  |
| `Scene.step` | 44–63 | 1 | `stand-in.js:encodeSlice` |
| `WarmUp.constructor` | 72–78 |  |  |
| `WarmUp.slice` | 81–90 |  | `Scene.step` |

## modules/ai-director/sim/arenas.js · 125 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `arenaFor` | 13–18 | 1 |  |
| `makeArena` | 25–124 | 3 | `free` |
| `free` | 36–36 | 1 |  |

## modules/ai-director/sim/bot.js · 444 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `visibleMobs` | 27–40 | 9 |  |
| `aimArrow` | 46–66 | 1 | `ballistics.js:solvePitch` |
| `face` | 68–70 | 7 |  |
| `dirTo` | 72–77 | 6 |  |
| `escapeDir` | 80–110 | 1 |  |
| `Policy.constructor` | 113–118 |  |  |
| `Policy.base` | 120–122 | 6 |  |
| `Policy.wantsEat` | 125–130 | 6 |  |
| `Policy.melee` | 133–146 | 6 | `face` |
| `Policy.shoot` | 149–163 | 4 | `aimArrow`, `face` |
| `Policy.bowTarget` | 166–175 | 4 |  |
| `Policy.creeperThreat` | 177–180 | 2 |  |
| `FightPolicy.act` | 185–215 |  | `Policy.base`, `Policy.creeperThreat`, `Policy.melee`, `Policy.wantsEat`, `dirTo`, `face`, `visibleMobs` |
| `PillarPolicy.act` | 220–259 |  | `Policy.base`, `Policy.bowTarget`, `Policy.melee`, `Policy.shoot`, `Policy.wantsEat`, `dirTo`, `face`, `visibleMobs` |
| `MoatPolicy.act` | 264–287 |  | `Policy.base`, `Policy.bowTarget`, `Policy.melee`, `Policy.shoot`, `Policy.wantsEat`, `dirTo`, `face`, `visibleMobs` |
| `DoorwayPolicy.act` | 292–325 |  | `Policy.base`, `Policy.bowTarget`, `Policy.melee`, `Policy.shoot`, `Policy.wantsEat`, `dirTo`, `face`, `inside`, `visibleMobs` |
| `inside` | 298–298 | 1 |  |
| `KitePolicy.act` | 330–363 |  | `Policy.base`, `Policy.bowTarget`, `Policy.melee`, `Policy.shoot`, `Policy.wantsEat`, `dirTo`, `escapeDir`, `visibleMobs` |
| `ShieldPolicy.act` | 368–393 |  | `Policy.base`, `Policy.creeperThreat`, `Policy.melee`, `Policy.wantsEat`, `dirTo`, `face`, `visibleMobs` |
| `MixedPolicy.constructor` | 398–403 |  |  |
| `MixedPolicy.act` | 405–424 |  | `act`, `visibleMobs` |
| `makePolicy` | 438–442 | 3 |  |

## modules/ai-director/sim/hunter.js · 308 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `cheeseEfficiency` | 27–27 | 1 |  |
| `HunterSession.constructor` | 43–95 |  | `HunterSession.spawn`, `arenas.js:arenaFor`, `arenas.js:makeArena`, `bot.js:makePolicy` |
| `HunterSession.spawn` | 98–108 | 1 |  |
| `HunterSession.personaKey` | 111–113 |  |  |
| `HunterSession.step` | 120–180 | 1 |  |
| `HunterSession.finish` | 183–246 | 1 | `cheeseEfficiency`, `persona.js:makePersona` |
| `runSession` | 273–281 | 4 | `HunterSession.finish`, `HunterSession.step` |
| `runScenario` | 287–305 | 1 | `runSession` |

## modules/ai-director/sim/world.js · 1275 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `tri` | 83–83 | 1 |  |
| `Mob.constructor` | 86–113 |  |  |
| `Bot.constructor` | 117–166 |  |  |
| `Bot.shieldUp` | 168–170 |  |  |
| `World.constructor` | 183–198 |  |  |
| `World.spawn` | 203–215 |  | `World.passable`, `World.push` |
| `World.emit` | 217–219 | 13 | `World.push` |
| `World.noise` | 221–223 | 3 | `World.push` |
| `World.remove` | 226–236 |  | `World.emit` |
| `World.passable` | 239–250 | 5 |  |
| `World.blockedByBot` | 255–263 | 4 |  |
| `World.moveEntity` | 269–315 | 1 | `World.settle`, `tryMove` |
| `tryMove` | 277–302 | 2 | `World.blockedByBot`, `World.passable` |
| `World.settle` | 318–346 | 8 | `World.emit`, `World.hurtBot`, `World.nextToColumn` |
| `World.nextToColumn` | 348–361 | 1 |  |
| `World.separateMobs` | 363–384 | 1 | `World.nudge` |
| `World.nudge` | 386–393 | 1 | `World.blockedByBot`, `World.passable`, `World.settle` |
| `World.push` | 399–418 | 9 | `World.blockedByBot`, `World.passable`, `World.settle` |
| `World.shieldCovers` | 423–427 | 2 |  |
| `World.hurtBot` | 430–475 | 7 | `World.emit`, `World.push`, `World.shieldCovers`, `mobs.js:afterArmor` |
| `World.hurtMob` | 477–485 | 5 | `World.emit`, `World.killMob`, `mobs.js:afterArmor` |
| `World.killMob` | 487–497 | 1 | `World.emit` |
| `World.canMelee` | 502–512 | 1 | `mobs.js:eyeHeight`, `mobs.js:meleeReach` |
| `World.mobMelee` | 514–539 | 1 | `World.canMelee`, `World.hurtBot`, `World.push`, `mobs.js:meleeReach` |
| `World.mobShoot` | 545–576 | 1 | `World.launch`, `World.noise`, `mobs.js:eyeHeight`, `tri` |
| `World.mobPotion` | 579–595 | 1 | `World.launch`, `mobs.js:eyeHeight` |
| `World.mobExplode` | 601–626 | 1 | `World.emit`, `World.explode`, `mobs.js:eyeHeight` |
| `World.exposure` | 629–643 | 1 |  |
| `World.explode` | 651–698 | 1 | `World.emit`, `World.exposure`, `World.hurtBot`, `World.hurtMob`, `World.noise`, `World.push`, `World.settle`, `World.shieldCovers`, `mobs.js:explosionDamage` |
| `World.launch` | 701–709 | 3 | `World.push` |
| `World.stepProjectiles` | 712–741 | 1 | `World.blockT`, `World.firstBody`, `World.impact`, `World.push`, `World.splash` |
| `World.blockT` | 744–754 | 1 |  |
| `World.firstBody` | 757–777 | 1 | `segmentCylinder` |
| `World.impact` | 780–800 | 1 | `World.hurtBot`, `World.hurtMob`, `World.splash`, `World.teleportRandom` |
| `World.splash` | 803–825 | 2 | `World.applyPotion`, `World.emit`, `World.hurtMob`, `factor` |
| `factor` | 805–809 | 1 |  |
| `World.applyPotion` | 827–839 | 1 | `World.emit`, `World.hurtBot` |
| `World.teleportRandom` | 842–857 | 2 | `World.emit` |
| `World.mobAbility` | 867–927 | 1 | `World.blockedByBot`, `World.count`, `World.emit`, `World.settle` |
| `World.count` | 929–931 | 1 |  |
| `World.step` | 940–1007 |  | `World.emit`, `World.hurtMob`, `World.mobAbility`, `World.mobExplode`, `World.mobMelee`, `World.mobPotion`, `World.mobShoot`, `World.moveEntity`, `World.separateMobs`, `World.settle` +6 |
| `World.stepEffects` | 1010–1028 | 1 | `World.hurtBot` |
| `World.stepBot` | 1031–1142 | 1 | `World.emit`, `World.hurtMob`, `World.inSwordReach`, `World.launch`, `World.moveBot`, `World.noise`, `World.push`, `World.settle` |
| `World.moveBot` | 1145–1178 | 1 | `World.settle`, `tryMove` |
| `blocked` | 1148–1157 | 1 |  |
| `tryMove` | 1161–1173 | 2 | `World.passable`, `blocked` |
| `World.inSwordReach` | 1181–1191 | 1 | `mobs.js:eyeHeight` |
| `World.stepHunger` | 1197–1224 | 1 | `World.hurtBot` |
| `World.view` | 1227–1229 |  |  |
| `segmentCylinder` | 1236–1274 | 1 |  |

## modules/ai-director/src/alien.js · 579 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `AlienLayer.constructor` | 72–90 |  | `profile.js:clampProfile` |
| `AlienLayer.alien` | 92–94 |  |  |
| `AlienLayer.branches` | 97–101 | 6 |  |
| `AlienLayer.inNoLook` | 103–106 | 3 |  |
| `AlienLayer.tune` | 109–114 | 2 | `AlienLayer.branches` |
| `AlienLayer.setProfile` | 117–126 | 1 | `AlienLayer.tune`, `profile.js:clampProfile` |
| `AlienLayer.profileInput` | 129–131 | 1 |  |
| `AlienLayer.macro` | 139–159 |  | `AlienLayer.assignTasks`, `AlienLayer.joinTrial`, `AlienLayer.observeHabits`, `AlienLayer.profileInput`, `AlienLayer.returnHunters`, `AlienLayer.setProfile`, `AlienLayer.spawnHunters`, `AlienLayer.updateArea`, `AlienLayer.vanishHunters`, `profile.js:ruleProfile` |
| `AlienLayer.updateArea` | 162–184 | 1 | `AlienLayer.inNoLook` |
| `AlienLayer.observeHabits` | 186–218 | 1 | `AlienLayer.tune` |
| `AlienLayer.huntersWanted` | 222–225 | 2 |  |
| `AlienLayer.spawnHunters` | 227–242 | 1 | `AlienLayer.huntersWanted`, `AlienLayer.missingKind`, `AlienLayer.returnNemesis` |
| `AlienLayer.missingKind` | 245–254 | 1 |  |
| `AlienLayer.counterNeed` | 257–259 | 2 |  |
| `AlienLayer.readyHunter` | 262–270 | 2 |  |
| `AlienLayer.returnNemesis` | 276–296 | 1 | `AlienLayer.branches`, `AlienLayer.counterNeed` |
| `AlienLayer.prepareTrial` | 304–324 |  | `AlienLayer.branches`, `AlienLayer.counterNeed`, `AlienLayer.readyHunter` |
| `AlienLayer.joinTrial` | 327–334 | 1 | `AlienLayer.readyHunter` |
| `AlienLayer.assignTasks` | 337–400 | 1 | `AlienLayer.ambushTask`, `AlienLayer.backstageTask`, `AlienLayer.branches` |
| `AlienLayer.backstageTask` | 403–433 | 1 | `AlienLayer.playerSees` |
| `AlienLayer.ambushTask` | 436–465 | 1 | `AlienLayer.branches`, `AlienLayer.inNoLook` |
| `AlienLayer.vanishHunters` | 468–485 | 1 | `AlienLayer.playerSees` |
| `AlienLayer.playerSees` | 491–502 | 3 |  |
| `AlienLayer.returnHunters` | 505–527 | 1 | `AlienLayer.huntersWanted`, `AlienLayer.returnPoint` |
| `AlienLayer.returnPoint` | 529–544 | 1 | `AlienLayer.inNoLook`, `AlienLayer.playerSees` |
| `AlienLayer.shift` | 547–564 |  |  |
| `AlienLayer.state` | 566–577 |  | `AlienLayer.branches` |

## modules/ai-director/src/brain.js · 810 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `profileOf` | 57–63 | 2 |  |
| `feat` | 68–68 |  |  |
| `approach` | 137–140 | 3 |  |
| `lookAtMem` | 143–146 | 1 |  |
| `strike` | 153–208 | 7 | `MobBrain.windupTicks`, `lookAtMem` |
| `rangedEngage` | 211–223 | 1 |  |
| `creeperEngage` | 226–237 |  | `approach`, `breachExplode` |
| `underPillar` | 249–256 | 1 |  |
| `search` | 263–265 |  | `search.js:searchStep` |
| `flankSlot` | 268–275 | 2 |  |
| `gotoFlank` | 277–281 |  | `flankSlot` |
| `ambushPoint` | 284–295 |  |  |
| `holdCover` | 309–319 | 1 |  |
| `fallBack` | 322–328 |  | `holdCover` |
| `feint` | 331–339 |  | `strike`, `underPillar` |
| `rangedFocus` | 344–360 |  | `engageTick`, `rangedEngage` |
| `tower` | 363–374 |  | `MobBrain.abilityBuf`, `approach`, `strike` |
| `breach` | 377–402 |  | `MobBrain.abilityBuf`, `approach`, `engageTick`, `strike` |
| `bridge` | 405–429 |  | `MobBrain.abilityBuf`, `engageTick`, `strike` |
| `teleport` | 432–443 |  | `MobBrain.abilityBuf`, `engageTick`, `strike` |
| `breachExplode` | 446–468 | 1 |  |
| `zigzag` | 471–482 |  | `strike` |
| `surround` | 485–490 |  | `flankSlot`, `strike` |
| `syncStrike` | 493–499 |  | `engageTick` |
| `engageTick` | 501–503 | 5 |  |
| `MobBrain.constructor` | 603–663 |  | `profileOf` |
| `MobBrain.abilityBuf` | 665–669 | 4 |  |
| `MobBrain.windupTicks` | 672–675 | 1 |  |
| `MobBrain.features` | 678–725 | 1 | `math.js:clamp01`, `mobs.js:meleeReach` |
| `MobBrain.think` | 728–754 |  | `MobBrain.features` |
| `MobBrain.waitsExit` | 760–764 | 1 |  |
| `MobBrain.act` | 767–808 |  | `MobBrain.waitsExit`, `mobs.js:meleeReach` |

## modules/ai-director/src/bt.js · 114 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `Node.constructor` | 16–19 |  |  |
| `Sequence.constructor` | 24–27 |  |  |
| `Sequence.tick` | 29–35 |  | `tick` |
| `Selector.constructor` | 40–43 |  |  |
| `Selector.tick` | 45–51 |  | `tick` |
| `Condition.constructor` | 56–59 |  |  |
| `Condition.tick` | 61–63 |  |  |
| `Action.constructor` | 68–71 |  |  |
| `Action.tick` | 73–77 |  |  |
| `Inverter.constructor` | 82–85 |  |  |
| `Inverter.tick` | 87–90 |  | `tick` |
| `Switch.constructor` | 95–100 |  |  |
| `Switch.tick` | 102–105 |  | `tick` |
| `seq` | 108–108 |  |  |
| `sel` | 109–109 |  |  |
| `cond` | 110–110 |  |  |
| `act` | 111–111 | 3 |  |
| `not` | 112–112 |  |  |
| `sw` | 113–113 |  |  |

## modules/ai-director/src/cheese.js · 396 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `counterCost` | 45–45 | 2 |  |
| `sampleGamma` | 61–77 | 1 |  |
| `sampleBeta` | 79–83 | 1 | `sampleGamma` |
| `AntiCheeseMatrix.constructor` | 95–106 |  |  |
| `AntiCheeseMatrix.cell` | 109–111 | 2 |  |
| `AntiCheeseMatrix.mean` | 113–116 | 1 | `AntiCheeseMatrix.cell` |
| `AntiCheeseMatrix.choose` | 125–141 |  | `counterCost`, `sampleBeta` |
| `AntiCheeseMatrix.update` | 144–160 |  | `AntiCheeseMatrix.cell` |
| `AntiCheeseMatrix.ranking` | 163–167 |  | `AntiCheeseMatrix.mean` |
| `AntiCheeseMatrix.toJSON` | 169–176 |  |  |
| `AntiCheeseMatrix.fromJSON` | 178–189 |  |  |
| `flood` | 200–246 | 1 | `key` |
| `key` | 206–206 | 1 |  |
| `enclosure` | 252–256 | 1 | `flood` |
| `CheeseDetector.constructor` | 269–282 |  |  |
| `CheeseDetector.rebase` | 285–294 |  |  |
| `CheeseDetector.noteAttack` | 297–299 |  |  |
| `CheeseDetector.noteShot` | 302–304 |  |  |
| `CheeseDetector.update` | 313–394 |  | `enclosure` |

## modules/ai-director/src/director.js · 1367 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `AIDirector.constructor` | 99–164 |  |  |
| `AIDirector.phase` | 168–170 |  |  |
| `AIDirector.activeTactic` | 172–174 |  |  |
| `AIDirector.persona` | 176–178 | 2 |  |
| `AIDirector.hasLead` | 180–182 |  |  |
| `AIDirector.leadPoint` | 185–197 |  |  |
| `AIDirector.searchArea` | 200–205 |  |  |
| `AIDirector.noLook` | 208–210 | 2 |  |
| `AIDirector.hideSpots` | 213–215 |  |  |
| `AIDirector.waterExit` | 222–270 |  | `shore` |
| `shore` | 227–237 | 1 | `AIDirector.noLook` |
| `AIDirector.noteSpots` | 276–280 |  |  |
| `AIDirector.noteExitWait` | 283–287 |  |  |
| `AIDirector.setProfile` | 290–293 |  |  |
| `AIDirector.fieldFor` | 300–323 | 3 |  |
| `AIDirector.goalCell` | 329–338 | 2 | `grid.js:moveCost` |
| `AIDirector.pathless` | 341–349 |  | `AIDirector.fieldFor`, `AIDirector.goalCell` |
| `AIDirector.enclosedTarget` | 352–355 |  |  |
| `AIDirector.unawareShare` | 357–368 |  |  |
| `AIDirector.setDir` | 370–376 | 4 |  |
| `AIDirector.steerTo` | 379–396 |  | `AIDirector.fieldFor`, `AIDirector.goalCell`, `AIDirector.setDir`, `AIDirector.steerDirect`, `grid.js:stepAlong` |
| `AIDirector.steerDirect` | 398–405 | 2 | `AIDirector.setDir` |
| `AIDirector.steerAway` | 408–442 |  | `AIDirector.fieldFor`, `AIDirector.setDir`, `AIDirector.steerDirect`, `grid.js:moveCost` |
| `AIDirector.strafe` | 445–451 |  | `AIDirector.setDir` |
| `AIDirector.standable` | 453–456 | 5 |  |
| `AIDirector.findCover` | 459–482 |  | `AIDirector.standable` |
| `AIDirector.findFiringSpot` | 485–507 |  | `AIDirector.standable` |
| `AIDirector.cellNear` | 510–532 |  | `AIDirector.standable` |
| `AIDirector.wallToBreach` | 535–559 |  |  |
| `AIDirector.call` | 562–576 |  | `AIDirector.emit` |
| `AIDirector.register` | 581–597 | 1 |  |
| `AIDirector.unregister` | 599–613 | 2 | `AIDirector.mobRecord`, `ring-buffer.js:pushCapped` |
| `AIDirector.left` | 616–619 | 2 | `AIDirector.unregister` |
| `AIDirector.mobRecord` | 621–624 | 2 |  |
| `AIDirector.mobRecords` | 627–629 |  | `AIDirector.mobRecord` |
| `AIDirector.actionCounts` | 632–636 |  |  |
| `AIDirector.toPersona` | 638–640 | 6 | `AIDirector.emit` |
| `AIDirector.emit` | 642–644 | 14 |  |
| `AIDirector.tick` | 653–684 |  | `AIDirector.detect`, `AIDirector.handleEvents`, `AIDirector.macro`, `AIDirector.measure`, `AIDirector.perceive`, `AIDirector.persona`, `AIDirector.syncMobs`, `AIDirector.thinkEvery`, `AIDirector.updateTrial` |
| `AIDirector.lodDist` | 687–690 | 2 |  |
| `AIDirector.thinkEvery` | 692–697 | 1 | `AIDirector.lodDist` |
| `AIDirector.senseEvery` | 699–705 | 1 | `AIDirector.lodDist` |
| `AIDirector.measure` | 708–716 | 1 |  |
| `AIDirector.syncMobs` | 718–723 | 1 | `AIDirector.left` |
| `AIDirector.handleEvents` | 725–787 | 1 | `AIDirector.emit`, `AIDirector.promoted`, `AIDirector.toPersona`, `AIDirector.touched`, `AIDirector.unregister` |
| `AIDirector.touched` | 793–813 | 1 |  |
| `AIDirector.noteNoises` | 816–823 | 1 |  |
| `AIDirector.perceive` | 826–883 | 1 | `AIDirector.noisesSince`, `AIDirector.noteNoises`, `AIDirector.persona`, `AIDirector.senseEvery`, `AIDirector.toPersona`, `memory.js:sense` |
| `AIDirector.noisesSince` | 886–894 | 1 |  |
| `AIDirector.detect` | 897–916 | 1 | `AIDirector.emit`, `AIDirector.toPersona` |
| `AIDirector.pressure` | 924–945 | 1 |  |
| `AIDirector.macro` | 947–971 | 1 | `AIDirector.emit`, `AIDirector.pressure`, `AIDirector.promoted`, `AIDirector.returnNemesis`, `AIDirector.spawnWave`, `AIDirector.toPersona` |
| `AIDirector.aliveCost` | 973–977 | 3 |  |
| `AIDirector.spawnPoint` | 980–1010 | 2 | `AIDirector.noLook`, `AIDirector.standable` |
| `AIDirector.nearFree` | 1013–1025 | 1 | `AIDirector.standable` |
| `AIDirector.waveWeights` | 1028–1039 | 1 |  |
| `AIDirector.pickKind` | 1041–1046 | 1 | `AIDirector.waveWeights` |
| `AIDirector.doSpawn` | 1048–1057 | 4 | `AIDirector.emit`, `AIDirector.nearFree`, `AIDirector.register`, `AIDirector.spawnPoint` |
| `AIDirector.vanish` | 1063–1071 |  | `AIDirector.left` |
| `AIDirector.forceSpawn` | 1079–1083 |  | `AIDirector.doSpawn` |
| `AIDirector.surge` | 1090–1098 |  | `AIDirector.emit` |
| `AIDirector.spawnWave` | 1100–1110 | 1 | `AIDirector.aliveCost`, `AIDirector.doSpawn`, `AIDirector.pickKind` |
| `AIDirector.returnNemesis` | 1112–1129 | 1 | `AIDirector.aliveCost`, `AIDirector.doSpawn`, `AIDirector.emit` |
| `AIDirector.promoted` | 1131–1135 | 2 | `AIDirector.emit`, `AIDirector.toPersona` |
| `AIDirector.counterMult` | 1140–1143 | 2 | `cheese.js:counterCost` |
| `AIDirector.counterPossible` | 1146–1148 | 1 | `AIDirector.counterMult` |
| `AIDirector.counterPlan` | 1151–1170 | 1 | `AIDirector.aliveCost`, `AIDirector.counterMult` |
| `AIDirector.prepareTrial` | 1177–1194 | 1 | `AIDirector.counterPlan`, `AIDirector.counterPossible`, `AIDirector.emit`, `AIDirector.startTrial` |
| `AIDirector.startTrial` | 1196–1222 | 1 | `AIDirector.doSpawn`, `AIDirector.emit`, `AIDirector.spawnPoint` |
| `AIDirector.startHunterTrial` | 1229–1233 |  | `AIDirector.emit`, `AIDirector.joinTrial` |
| `AIDirector.joinTrial` | 1236–1243 | 1 | `AIDirector.emit` |
| `AIDirector.updateTrial` | 1245–1300 | 1 | `AIDirector.emit`, `AIDirector.prepareTrial`, `AIDirector.toPersona`, `ring-buffer.js:pushCapped` |
| `AIDirector.contextFor` | 1303–1316 |  |  |
| `AIDirector.rebase` | 1326–1359 |  |  |
| `AIDirector.endSession` | 1362–1365 |  |  |

## modules/ai-director/src/grid.js · 608 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `Grid.constructor` | 35–48 |  |  |
| `Grid.idx` | 50–52 | 5 |  |
| `Grid.inside` | 54–56 | 5 |  |
| `Grid.cellAt` | 58–62 | 3 | `Grid.idx`, `Grid.inside` |
| `Grid.heightAt` | 64–67 |  | `Grid.cellAt` |
| `Grid.standable` | 70–72 |  |  |
| `Grid.breakable` | 75–78 | 2 |  |
| `Grid.setTerrain` | 80–85 |  | `Grid.idx` |
| `Grid.setStructure` | 88–94 |  | `Grid.idx` |
| `Grid.setLiquid` | 96–99 |  | `Grid.idx` |
| `Grid.placeBlock` | 102–108 |  |  |
| `Grid.breakBlock` | 111–117 |  | `Grid.breakable` |
| `Grid.clearStack` | 120–130 |  | `Grid.breakable` |
| `Grid.los` | 137–176 |  | `Grid.inside` |
| `Grid.occlusion` | 182–226 |  | `Grid.inside` |
| `Grid.lightAt` | 229–232 |  | `Grid.cellAt` |
| `Grid.wallAt` | 235–239 | 1 | `Grid.inside` |
| `Grid.narrow` | 242–246 | 1 | `Grid.wallAt` |
| `Grid.reachable` | 249–251 |  |  |
| `flowField` | 262–327 | 1 | `costArray`, `growQueue` |
| `growQueue` | 334–344 | 1 |  |
| `LazyField.constructor` | 371–377 |  | `LazyField.reset` |
| `LazyField.reset` | 380–401 | 1 | `costArray` |
| `LazyField.done` | 404–406 |  |  |
| `LazyField.settle` | 412–418 |  | `LazyField.run` |
| `LazyField.settleTo` | 421–423 |  | `LazyField.run` |
| `LazyField.complete` | 426–429 |  | `LazyField.run` |
| `LazyField.run` | 432–511 | 3 |  |
| `costArray` | 519–533 | 2 | `moveCost` |
| `moveCost` | 536–553 | 5 | `Grid.narrow` |
| `FlowCache.constructor` | 557–562 |  |  |
| `FlowCache.get` | 564–577 |  | `flowField` |
| `stepAlong` | 584–607 | 1 | `Grid.cellAt`, `Grid.idx`, `Grid.inside`, `moveCost` |

## modules/ai-director/src/habits.js · 210 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `putSpot` | 49–53 | 2 | `ring-buffer.js:pushCapped` |
| `HabitTracker.constructor` | 56–68 |  |  |
| `HabitTracker.closeHide` | 74–76 | 1 | `HabitTracker.rememberSpot` |
| `HabitTracker.rememberSpot` | 78–80 | 2 | `putSpot` |
| `HabitTracker.note` | 87–99 | 1 | `ring-buffer.js:pushCapped` |
| `HabitTracker.observe` | 114–176 |  | `HabitTracker.closeHide`, `add` |
| `add` | 116–119 | 1 | `HabitTracker.note` |
| `HabitTracker.unlock` | 179–185 |  |  |
| `HabitTracker.toJSON` | 188–192 |  | `putSpot` |
| `HabitTracker.fromJSON` | 194–208 |  | `HabitTracker.rememberSpot` |

## modules/ai-director/src/index.js · 21 строк

_нет функций_

## modules/ai-director/src/memory.js · 416 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `hash01` | 74–79 | 1 |  |
| `angleBetween` | 82–86 | 1 |  |
| `coneHalf` | 89–94 | 1 |  |
| `SensoryMemory.constructor` | 97–116 |  |  |
| `SensoryMemory.confidence` | 118–120 | 6 |  |
| `SensoryMemory.known` | 122–124 |  | `SensoryMemory.confidence` |
| `SensoryMemory.confirmed` | 127–129 |  | `SensoryMemory.confidence` |
| `SensoryMemory.sight` | 132–134 |  | `SensoryMemory.glance` |
| `SensoryMemory.glance` | 137–156 | 2 | `SensoryMemory.confidence` |
| `SensoryMemory.sound` | 162–175 | 1 | `SensoryMemory.confidence` |
| `SensoryMemory.touch` | 178–191 |  | `SensoryMemory.confidence` |
| `SensoryMemory.adopt` | 194–210 |  | `SensoryMemory.confidence` |
| `SensoryMemory.copyFrom` | 212–224 |  |  |
| `SensoryMemory.shift` | 227–230 |  |  |
| `visibility` | 241–267 | 1 | `angleBetween`, `coneHalf`, `mobs.js:eyeHeight` |
| `audibility` | 273–286 | 1 |  |
| `sense` | 301–331 | 2 | `SensoryMemory.glance`, `SensoryMemory.sound`, `audibility`, `hash01`, `visibility` |
| `MemoryMap.constructor` | 335–341 |  |  |
| `MemoryMap.index` | 343–347 | 4 |  |
| `MemoryMap.noteSighting` | 349–351 |  | `MemoryMap.index` |
| `MemoryMap.noteDanger` | 353–355 |  | `MemoryMap.index` |
| `MemoryMap.dangerAt` | 357–359 |  | `MemoryMap.index` |
| `MemoryMap.heatAt` | 361–363 |  | `MemoryMap.index` |
| `MemoryMap.decay` | 366–373 |  |  |
| `MemoryMap.hottest` | 376–389 |  |  |
| `MemoryMap.shifted` | 395–410 |  |  |
| `MemoryMap.toJSON` | 412–414 |  |  |

## modules/ai-director/src/menace.js · 118 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `MenaceGauge.constructor` | 52–59 |  |  |
| `MenaceGauge.update` | 70–97 |  | `ring-buffer.js:pushCapped` |
| `MenaceGauge.surge` | 103–112 |  | `ring-buffer.js:pushCapped` |
| `MenaceGauge.budget` | 114–116 |  |  |

## modules/ai-director/src/mobs.js · 180 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `groundSpeed` | 16–19 | 1 |  |
| `eyeHeight` | 110–110 | 7 |  |
| `mobSpeed` | 140–144 | 1 | `groundSpeed` |
| `meleeReach` | 147–149 | 4 |  |
| `afterArmor` | 152–156 | 2 |  |
| `explosionDamage` | 159–164 | 1 |  |
| `breakTicks` | 167–170 |  |  |

## modules/ai-director/src/nemesis.js · 218 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `NemesisMemory.constructor` | 27–34 |  |  |
| `NemesisMemory.track` | 37–44 |  |  |
| `NemesisMemory.onDamage` | 47–53 |  |  |
| `NemesisMemory.onKill` | 56–65 |  | `NemesisMemory.promote` |
| `NemesisMemory.onCounterSuccess` | 68–77 |  |  |
| `NemesisMemory.onMobDied` | 80–95 |  |  |
| `NemesisMemory.onMobLeft` | 98–108 | 1 |  |
| `NemesisMemory.maybePromote` | 111–127 |  | `NemesisMemory.promote` |
| `NemesisMemory.promote` | 129–166 | 2 |  |
| `NemesisMemory.returnable` | 169–173 |  |  |
| `NemesisMemory.boost` | 176–179 | 1 |  |
| `NemesisMemory.spawnOpts` | 182–185 |  | `NemesisMemory.boost` |
| `NemesisMemory.nemesisOf` | 187–189 |  |  |
| `NemesisMemory.record` | 191–193 |  |  |
| `NemesisMemory.endSession` | 196–201 |  | `NemesisMemory.onMobLeft` |
| `NemesisMemory.toJSON` | 203–205 |  |  |
| `NemesisMemory.fromJSON` | 207–216 |  |  |

## modules/ai-director/src/profile.js · 157 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `clampTo` | 55–55 | 1 |  |
| `clampProfile` | 61–70 | 4 | `clampTo` |
| `parseProfileResponse` | 79–111 | 1 | `clampProfile` |
| `profilePrompt` | 117–132 | 1 |  |
| `ruleProfile` | 138–156 | 1 | `clampProfile`, `step` |
| `step` | 139–139 | 1 |  |

## modules/ai-director/src/search.js · 308 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `arriveRadius` | 32–34 | 1 |  |
| `radiusFor` | 59–61 | 1 |  |
| `hideScore` | 64–75 | 1 |  |
| `enclosure` | 83–98 | 1 |  |
| `newPlan` | 101–107 | 5 | `planRound` |
| `planRound` | 110–195 | 2 | `enclosure`, `hideScore`, `nextPoi` |
| `nextPoi` | 198–202 | 3 |  |
| `searchStep` | 205–229 | 5 | `followPlan`, `newPlan`, `radiusFor`, `returnToClue` |
| `returnToClue` | 237–249 | 1 | `leavePoi`, `nextPoi` |
| `leavePoi` | 252–257 | 2 | `nextPoi` |
| `followPlan` | 259–307 | 1 | `arriveRadius`, `leavePoi`, `planRound` |

## modules/ai-director/src/squad.js · 173 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `Squad.constructor` | 26–37 |  |  |
| `Squad.report` | 40–43 |  |  |
| `Squad.broadcast` | 46–48 |  |  |
| `Squad.update` | 54–98 |  | `Squad.updateSync`, `ang` |
| `ang` | 74–80 | 1 |  |
| `Squad.updateSync` | 100–119 | 1 |  |
| `Squad.staging` | 121–123 |  |  |
| `SquadManager.constructor` | 127–131 |  |  |
| `SquadManager.create` | 133–137 |  |  |
| `SquadManager.join` | 139–143 |  | `SquadManager.leave` |
| `SquadManager.leave` | 145–155 | 1 |  |
| `SquadManager.update` | 162–171 |  | `update` |

## modules/ai-director/src/utility.js · 127 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `consideration` | 36–40 |  |  |
| `utilityAction` | 43–45 |  |  |
| `scoreAction` | 48–62 | 1 | `math.js:clamp01OrZero` |
| `UtilityReasoner.constructor` | 70–74 |  |  |
| `UtilityReasoner.choose` | 85–118 |  | `scoreAction` |
| `UtilityReasoner.lastScores` | 121–125 |  |  |

## modules/ai-director/test/alien.test.mjs · 541 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `still` | 21–21 |  |  |
| `spawn` | 140–140 |  |  |
| `vanish` | 147–150 |  |  |
| `searchRig` | 177–208 | 1 | `search.js:searchStep` |
| `alienRuns` | 211–237 |  | `hunter.js:runScenario`, `mean` |
| `mean` | 227–235 | 1 |  |
| `share` | 250–250 |  |  |
| `lateTaken` | 252–252 |  |  |
| `share` | 372–386 |  | `search.js:newPlan`, `searchRig` |

## modules/ai-director/test/branches.test.mjs · 409 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `hutGrid` | 20–27 |  |  |
| `searchRig` | 30–63 | 3 | `noteSpots`, `search.js:searchStep` |
| `noteSpots` | 38–40 | 1 |  |
| `at` | 100–100 |  |  |
| `glimpse` | 142–142 |  |  |
| `at` | 164–164 |  |  |
| `run` | 186–204 |  | `search.js:newPlan`, `search.js:searchStep`, `searchRig` |
| `run` | 221–238 |  | `search.js:newPlan`, `search.js:searchStep`, `searchRig` |
| `inside` | 268–268 | 1 |  |
| `share` | 269–281 |  | `inside`, `search.js:newPlan`, `searchRig` |
| `pondCrossing` | 310–370 |  |  |
| `policy` | 316–343 |  | `act` |
| `act` | 317–342 | 1 | `bot.js:visibleMobs` |
| `med` | 387–387 |  |  |
| `waits` | 395–401 |  |  |

## modules/ai-director/test/chaos-hooks.test.mjs · 150 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `world` | 10–12 |  |  |
| `near` | 14–14 |  |  |
| `eat` | 48–50 |  |  |

## modules/ai-director/test/cheese.test.mjs · 155 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `pick` | 63–66 |  |  |
| `feed` | 79–86 |  |  |

## modules/ai-director/test/core.test.mjs · 286 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `near` | 11–11 |  |  |
| `ok` | 45–45 |  | `bt.js:act` |
| `fail` | 46–46 |  | `bt.js:act` |
| `run` | 47–47 |  | `bt.js:act` |
| `ticksToSee` | 115–119 |  | `memory.js:sense` |

## modules/ai-director/test/director.test.mjs · 172 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `budget` | 16–16 |  |  |
| `strip` | 18–21 |  |  |
| `drive` | 75–87 |  | `arenas.js:makeArena`, `bot.js:makePolicy` |
| `share` | 92–92 |  |  |
| `systemB` | 101–104 | 1 |  |
| `run` | 105–105 |  | `hunter.js:runSession`, `systemB` |

## modules/ai-director/test/fixtures/first-steps.mjs · 45 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `wall` | 26–26 |  |  |

## modules/ai-director/test/grid.test.mjs · 211 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `randomGrid` | 128–144 |  |  |

## modules/ai-director/test/live.test.mjs · 478 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `budget` | 16–16 |  |  |
| `rig` | 19–44 |  | `terrainFor` |
| `terrainFor` | 23–24 | 1 | `stand-in.js:encodeSlice`, `wall` |
| `pond` | 88–88 |  |  |
| `b64` | 123–123 |  |  |
| `wall` | 197–197 | 1 |  |

## modules/ai-director/test/warmup.test.mjs · 69 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `stats` | 36–40 |  |  |
| `measure` | 51–51 |  |  |
| `mid` | 64–64 |  |  |

## modules/ai-director/test/world.test.mjs · 313 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `world` | 8–11 |  |  |
| `near` | 13–13 |  |  |
| `arm` | 16–19 |  |  |
| `hold` | 76–76 |  |  |

## modules/bridge/conformance/conformance.mjs · 277 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `sleep` | 15–15 | 3 |  |
| `Probe.constructor` | 19–29 |  |  |
| `Probe.open` | 31–51 | 1 | `Probe.receive`, `proc-sampler.mjs:ProcSampler.resolve` |
| `Probe.receive` | 53–77 | 1 | `protocol.js:decode`, `protocol.js:unpack`, `protocol.js:utf8Length` |
| `Probe.send` | 79–81 | 2 |  |
| `Probe.hello` | 83–85 | 1 | `Probe.send` |
| `Probe.waitFor` | 87–95 | 2 | `sleep` |
| `Probe.waitClosed` | 97–101 | 1 | `sleep` |
| `Probe.close` | 103–109 | 1 |  |
| `runConformance` | 119–252 | 1 | `Probe.close`, `Probe.hello`, `Probe.send`, `Probe.waitClosed`, `Probe.waitFor`, `ackOf`, `check`, `probe`, `sleep` |
| `check` | 121–121 | 1 |  |
| `probe` | 123–127 | 1 | `Probe.open` |
| `ackOf` | 168–168 | 1 | `Probe.waitFor` |

## modules/bridge/conformance/raw-client.mjs · 46 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `rawClient` | 14–45 | 1 | `ws-server.js:encodeFrame` |
| `onData` | 22–30 |  | `proc-sampler.mjs:ProcSampler.resolve` |

## modules/bridge/src/client.js · 299 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `BridgeClient.constructor` | 32–60 |  |  |
| `BridgeClient.setState` | 62–65 | 4 |  |
| `BridgeClient.start` | 67–70 |  | `BridgeClient.connect` |
| `BridgeClient.stop` | 72–88 |  | `BridgeClient.clearTimers`, `BridgeClient.setState` |
| `BridgeClient.clearTimers` | 90–97 | 2 |  |
| `BridgeClient.connect` | 99–143 | 2 | `BridgeClient.closed`, `BridgeClient.dropSocket`, `BridgeClient.raw`, `BridgeClient.receive`, `BridgeClient.schedulePing`, `BridgeClient.setState` |
| `BridgeClient.dropSocket` | 146–165 | 1 | `BridgeClient.closed` |
| `BridgeClient.raw` | 167–171 | 4 |  |
| `BridgeClient.schedulePing` | 173–193 | 1 | `BridgeClient.closed`, `BridgeClient.raw` |
| `BridgeClient.receive` | 195–206 | 1 | `BridgeClient.handle`, `protocol.js:decode`, `protocol.js:unpack` |
| `BridgeClient.handle` | 208–259 | 1 | `BridgeClient.raw`, `BridgeClient.setState` |
| `BridgeClient.closed` | 261–282 | 3 | `BridgeClient.clearTimers`, `BridgeClient.connect`, `BridgeClient.setState` |
| `BridgeClient.control` | 288–297 |  | `BridgeClient.raw`, `proc-sampler.mjs:ProcSampler.resolve` |

## modules/bridge/src/hub.js · 559 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `BridgeHub.constructor` | 48–90 |  |  |
| `BridgeHub.initMode` | 95–98 |  |  |
| `BridgeHub.onMode` | 101–103 |  |  |
| `BridgeHub.mode` | 105–107 |  |  |
| `BridgeHub.isShow` | 109–111 | 1 |  |
| `BridgeHub.modeState` | 114–116 | 1 | `protocol.js:modeLabel` |
| `BridgeHub.setMode` | 122–140 | 1 | `BridgeHub.modeState`, `BridgeHub.publish` |
| `BridgeHub.open` | 145–163 |  |  |
| `BridgeHub.message` | 166–190 |  | `BridgeHub.control`, `BridgeHub.direct`, `BridgeHub.drop`, `BridgeHub.error`, `BridgeHub.hello`, `protocol.js:decode` |
| `BridgeHub.closed` | 193–203 | 2 |  |
| `BridgeHub.drop` | 205–209 | 5 | `BridgeHub.closed` |
| `BridgeHub.hello` | 211–300 | 1 | `BridgeHub.closed`, `BridgeHub.direct`, `BridgeHub.drop`, `BridgeHub.send`, `protocol.js:grantedChannels` |
| `BridgeHub.direct` | 305–308 | 4 | `BridgeHub.send`, `protocol.js:encode`, `protocol.js:envelope` |
| `BridgeHub.error` | 310–315 | 2 | `BridgeHub.direct`, `BridgeHub.drop` |
| `BridgeHub.publish` | 318–335 | 2 | `protocol.js:channelOf`, `protocol.js:encode`, `protocol.js:envelope`, `protocol.js:utf8Length` |
| `BridgeHub.world` | 338–342 |  | `BridgeHub.publish` |
| `BridgeHub.keyframeItems` | 345–352 | 1 | `protocol.js:encode`, `protocol.js:envelope`, `protocol.js:splitKeyframe` |
| `BridgeHub.flush` | 355–388 |  | `BridgeHub.keyframeItems`, `BridgeHub.send` |
| `BridgeHub.send` | 394–415 | 4 | `BridgeHub.write`, `out`, `protocol.js:utf8Length` |
| `out` | 400–406 | 1 | `BridgeHub.write`, `protocol.js:encodeBatch` |
| `BridgeHub.write` | 417–421 | 2 | `BridgeHub.send`, `protocol.js:utf8Length` |
| `BridgeHub.control` | 425–474 | 1 | `BridgeHub.ack`, `BridgeHub.error`, `BridgeHub.isShow`, `BridgeHub.remember`, `BridgeHub.setMode`, `BridgeHub.settleNow`, `api.js:handler`, `finish`, `protocol.js:canWrite` |
| `finish` | 459–464 | 1 | `BridgeHub.ack`, `normalizeResult` |
| `BridgeHub.remember` | 477–482 | 2 |  |
| `BridgeHub.settleNow` | 485–490 | 1 | `BridgeHub.ack`, `BridgeHub.remember`, `normalizeResult` |
| `BridgeHub.ack` | 493–497 | 4 | `BridgeHub.direct` |
| `BridgeHub.revoke` | 505–516 |  | `BridgeHub.drop` |
| `BridgeHub.sweep` | 519–537 |  | `BridgeHub.ack`, `BridgeHub.drop` |
| `BridgeHub.summary` | 539–548 |  |  |
| `normalizeResult` | 551–556 | 2 |  |

## modules/bridge/src/index.js · 38 строк

_нет функций_

## modules/bridge/src/protocol.js · 335 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `modeLabel` | 51–53 | 1 |  |
| `isRole` | 95–97 | 5 |  |
| `ProtocolError.constructor` | 100–103 |  |  |
| `channelOf` | 109–111 | 1 |  |
| `grantedChannels` | 114–125 | 1 | `isRole` |
| `canWrite` | 127–129 | 1 | `isRole` |
| `envelope` | 132–134 | 3 |  |
| `encode` | 136–138 | 4 |  |
| `encodeBatch` | 141–143 | 1 |  |
| `utf8Length` | 146–158 | 5 |  |
| `decode` | 164–180 | 5 |  |
| `unpack` | 183–185 | 3 |  |
| `q2` | 195–195 | 1 |  |
| `q1` | 196–196 | 1 |  |
| `quantizeEntity` | 199–211 | 1 | `q1`, `q2` |
| `entityDelta` | 214–224 | 1 |  |
| `WorldTracker.constructor` | 231–233 |  |  |
| `WorldTracker.update` | 236–253 |  | `entityDelta`, `quantizeEntity` |
| `WorldTracker.list` | 255–257 |  |  |
| `splitKeyframe` | 264–282 | 1 | `utf8Length` |
| `WorldState.constructor` | 289–296 |  |  |
| `WorldState.applyKeyframe` | 298–316 |  |  |
| `WorldState.applyDelta` | 318–329 |  |  |
| `WorldState.list` | 331–333 |  |  |

## modules/bridge/src/server.js · 44 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `startBridgeServer` | 20–39 | 5 | `token.js:verifyToken` |

## modules/bridge/src/token.js · 110 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `isTokenId` | 25–25 | 4 |  |
| `tokenRole` | 28–35 | 2 | `protocol.js:isRole` |
| `checkSecret` | 37–41 | 2 |  |
| `sign` | 43–45 | 2 |  |
| `issueToken` | 53–69 | 16 | `checkSecret`, `isTokenId`, `protocol.js:isRole`, `sign` |
| `verifyToken` | 81–109 | 2 | `checkSecret`, `isTokenId`, `protocol.js:isRole`, `sign` |

## modules/bridge/src/ws-server.js · 373 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `acceptKey` | 16–18 | 1 |  |
| `encodeFrame` | 25–50 | 3 |  |
| `validCloseCode` | 53–55 | 2 |  |
| `FrameParser.constructor` | 62–70 |  |  |
| `FrameParser.push` | 72–82 | 3 | `FrameParser.parseOne` |
| `FrameParser.fail` | 84–88 | 2 |  |
| `FrameParser.parseOne` | 90–168 | 1 | `FrameParser.deliver`, `FrameParser.fail`, `FrameParser.push`, `validCloseCode` |
| `FrameParser.deliver` | 170–184 | 1 | `FrameParser.fail` |
| `WsConnection.constructor` | 196–231 |  | `FrameParser.push`, `WsConnection.finish`, `WsConnection.sendClose`, `WsConnection.writeFrame`, `close` |
| `WsConnection.bufferedAmount` | 233–235 |  |  |
| `WsConnection.writeFrame` | 237–244 | 3 | `encodeFrame` |
| `WsConnection.send` | 246–249 |  | `WsConnection.writeFrame` |
| `WsConnection.sendClose` | 251–258 | 2 | `WsConnection.writeFrame` |
| `WsConnection.close` | 260–268 |  | `WsConnection.sendClose`, `validCloseCode` |
| `WsConnection.finish` | 270–278 | 1 |  |
| `validKey` | 282–285 | 1 |  |
| `reject` | 287–289 | 1 |  |
| `WsServer.constructor` | 298–324 |  | `WsServer.upgrade` |
| `WsServer.upgrade` | 326–348 | 1 | `FrameParser.push`, `WsServer.refuse`, `acceptKey`, `validKey` |
| `WsServer.refuse` | 350–353 | 1 | `reject` |
| `WsServer.listen` | 355–365 |  |  |
| `WsServer.close` | 367–371 |  | `close`, `persona.js:r` |

## modules/bridge/test/client.test.mjs · 299 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `sleep` | 8–8 | 1 |  |
| `until` | 9–15 |  | `sleep` |
| `token` | 16–16 |  |  |
| `worldAt` | 17–17 | 1 |  |
| `serverTick` | 20–26 |  | `worldAt` |
| `fakeTimers` | 120–146 |  | `run` |
| `run` | 133–144 | 1 |  |
| `DeadWS.constructor` | 152–156 |  |  |
| `DeadWS.close` | 157–157 |  |  |
| `DeadWS.send` | 158–158 |  |  |
| `SilentWS.constructor` | 175–190 |  |  |
| `SilentWS.send` | 191–193 |  |  |
| `SilentWS.close` | 194–197 |  |  |
| `ErrorOnlyWS.constructor` | 219–225 |  |  |
| `ErrorOnlyWS.close` | 226–228 |  |  |
| `ErrorOnlyWS.send` | 229–231 |  |  |
| `SilentWS.constructor` | 237–242 |  |  |
| `SilentWS.close` | 243–245 |  |  |
| `SilentWS.send` | 246–246 |  |  |

## modules/bridge/test/conformance.test.mjs · 43 строк

_нет функций_

## modules/bridge/test/hub.test.mjs · 528 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `verify` | 7–7 |  |  |
| `makeHub` | 9–14 |  |  |
| `FakeConn.constructor` | 17–21 |  |  |
| `FakeConn.send` | 22–26 |  |  |
| `FakeConn.close` | 27–29 |  |  |
| `FakeConn.take` | 31–35 | 5 | `protocol.js:decode`, `protocol.js:unpack` |
| `connect` | 38–43 |  |  |
| `send` | 45–45 |  |  |
| `worldAt` | 48–48 | 1 |  |
| `step` | 50–55 |  | `worldAt` |
| `absorb` | 147–154 |  | `FakeConn.take` |
| `pub` | 163–163 |  |  |
| `acks` | 278–278 |  | `FakeConn.take` |
| `acks` | 368–368 |  | `FakeConn.take` |
| `notWorld` | 369–369 |  | `FakeConn.take` |
| `acks` | 464–464 |  | `FakeConn.take` |
| `v` | 498–502 |  |  |

## modules/bridge/test/protocol.test.mjs · 202 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `code` | 28–36 |  | `protocol.js:decode` |
| `randomWorld` | 106–128 |  |  |

## modules/bridge/test/token.test.mjs · 128 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `signed` | 34–37 |  |  |
| `revoked` | 71–71 |  |  |

## modules/bridge/test/ws-server.test.mjs · 230 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `parseAll` | 9–23 | 1 |  |
| `mask` | 25–25 |  |  |
| `err` | 67–67 |  | `parseAll` |
| `until` | 93–99 |  |  |

## modules/chaos-director/net/donationalerts.js · 168 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `DonationAlertsClient.constructor` | 38–50 |  |  |
| `DonationAlertsClient.request` | 52–65 | 2 | `fail` |
| `fail` | 54–54 | 1 |  |
| `DonationAlertsClient.connect` | 68–84 |  | `DonationAlertsClient.end`, `DonationAlertsClient.frame`, `DonationAlertsClient.request`, `DonationAlertsClient.send` |
| `DonationAlertsClient.send` | 86–89 | 3 |  |
| `DonationAlertsClient.frame` | 91–103 | 1 | `DonationAlertsClient.message`, `DonationAlertsClient.watch` |
| `DonationAlertsClient.message` | 105–119 | 1 | `DonationAlertsClient.donations`, `DonationAlertsClient.end`, `DonationAlertsClient.subscribe` |
| `DonationAlertsClient.subscribe` | 121–127 | 1 | `DonationAlertsClient.request`, `DonationAlertsClient.send` |
| `DonationAlertsClient.donations` | 129–138 | 1 | `donationalerts.js:parseDonationAlerts` |
| `DonationAlertsClient.watch` | 141–147 | 1 | `DonationAlertsClient.end`, `DonationAlertsClient.send` |
| `DonationAlertsClient.end` | 150–157 | 3 | `DonationAlertsClient.close` |
| `DonationAlertsClient.close` | 160–166 | 1 |  |

## modules/chaos-director/net/twitch.js · 103 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `TwitchEventSubClient.constructor` | 20–27 |  |  |
| `TwitchEventSubClient.subscribe` | 29–43 | 1 |  |
| `TwitchEventSubClient.connect` | 46–97 |  | `TwitchEventSubClient.close`, `TwitchEventSubClient.subscribe`, `proc-sampler.mjs:ProcSampler.resolve`, `twitch.js:parseTwitch` |
| `TwitchEventSubClient.close` | 99–101 | 1 |  |

## modules/chaos-director/net/youtube.js · 76 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `YouTubeChatPoller.constructor` | 19–27 |  |  |
| `YouTubeChatPoller.url` | 29–34 | 1 |  |
| `YouTubeChatPoller.poll` | 37–54 | 1 | `YouTubeChatPoller.url`, `youtube.js:parseYouTube` |
| `YouTubeChatPoller.start` | 56–69 |  | `loop` |
| `loop` | 58–67 | 1 | `YouTubeChatPoller.poll` |
| `YouTubeChatPoller.stop` | 71–74 |  |  |

## modules/chaos-director/sim/host.js · 261 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `inView` | 39–46 | 2 |  |
| `ChaosHost.constructor` | 50–57 |  |  |
| `ChaosHost.attach` | 60–64 |  |  |
| `ChaosHost.chaosAlive` | 67–73 |  |  |
| `ChaosHost.isChaosMob` | 76–78 |  |  |
| `ChaosHost.tick` | 81–88 |  |  |
| `ChaosHost.execute` | 96–111 |  | `ChaosHost.run` |
| `ChaosHost.run` | 113–140 | 1 | `ChaosHost.inventoryCurse`, `ChaosHost.mutation`, `ChaosHost.nemesis`, `ChaosHost.taunt` |
| `ChaosHost.nemesis` | 142–160 | 1 | `ChaosHost.nemesisSpot`, `inView` |
| `ChaosHost.nemesisSpot` | 166–190 | 1 | `inView` |
| `ChaosHost.inventoryCurse` | 192–207 | 1 |  |
| `ChaosHost.boss` | 210–228 | 1 |  |
| `ChaosHost.mutation` | 230–238 | 1 | `ChaosHost.boss` |
| `ChaosHost.taunt` | 240–259 | 1 |  |

## modules/chaos-director/sim/policy.js · 168 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `StreamerPolicy.constructor` | 45–55 |  | `bot.js:makePolicy` |
| `StreamerPolicy.shuffle` | 58–63 |  |  |
| `StreamerPolicy.act` | 65–77 |  | `StreamerPolicy.away`, `StreamerPolicy.curses` |
| `StreamerPolicy.away` | 80–129 | 1 |  |
| `StreamerPolicy.curses` | 132–166 | 1 |  |

## modules/chaos-director/sim/risk.js · 98 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `hunterTerrain` | 21–33 | 1 | `blockAt` |
| `blockAt` | 23–31 | 1 |  |
| `riskSnapshot` | 43–75 | 2 | `mobs.js:eyeHeight` |
| `botRisk` | 78–80 | 1 | `risk.js:assess`, `riskSnapshot` |
| `lureRisk` | 88–97 | 1 | `risk.js:assess`, `riskSnapshot` |

## modules/chaos-director/sim/stream.js · 369 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `variantConfig` | 40–47 | 1 |  |
| `ChaosStream.constructor` | 73–132 |  | `variantConfig` |
| `ChaosStream.done` | 134–136 |  |  |
| `ChaosStream.session` | 139–141 |  |  |
| `ChaosStream.world` | 143–145 |  |  |
| `ChaosStream.bridge` | 147–149 |  |  |
| `ChaosStream.startScene` | 151–161 | 1 | `risk.js:hunterTerrain` |
| `ChaosStream.step` | 167–216 | 1 | `ChaosStream.endScene`, `ChaosStream.startScene`, `ChaosStream.update`, `risk.js:botRisk` |
| `ChaosStream.update` | 219–275 | 1 | `risk.js:lureRisk` |
| `ChaosStream.endScene` | 277–313 | 2 |  |
| `ChaosStream.result` | 316–357 | 1 | `ChaosStream.endScene`, `stats.js:percentile` |
| `runChaosStream` | 364–368 |  | `ChaosStream.result`, `ChaosStream.step` |

## modules/chaos-director/sim/warden.js · 368 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `GridMirror.constructor` | 60–70 |  | `GridMirror.sync` |
| `GridMirror.sync` | 73–96 | 2 |  |
| `WardenBridge.constructor` | 110–145 |  | `WardenBridge.box`, `WardenBridge.eyeY`, `WardenBridge.targetable`, `WardenBridge.x`, `WardenBridge.y`, `WardenBridge.z` |
| `WardenBridge.x` | 124–126 | 1 |  |
| `WardenBridge.y` | 127–129 | 1 |  |
| `WardenBridge.z` | 130–132 | 1 |  |
| `WardenBridge.eyeY` | 133–135 | 4 |  |
| `WardenBridge.box` | 136–138 | 1 | `voxel.js:entityBox` |
| `WardenBridge.targetable` | 139–141 | 1 |  |
| `WardenBridge.active` | 148–151 | 8 |  |
| `WardenBridge.position` | 154–157 |  | `WardenBridge.active` |
| `WardenBridge.hearDistance` | 160–165 |  | `WardenBridge.active`, `WardenBridge.eyeY` |
| `WardenBridge.hunting` | 168–171 | 1 | `WardenBridge.active` |
| `WardenBridge.lineOfSight` | 175–177 |  |  |
| `WardenBridge.logEvent` | 179–182 |  |  |
| `WardenBridge.wardenMelee` | 184–203 |  | `WardenBridge.afterHit` |
| `WardenBridge.wardenSonicBoom` | 205–209 |  | `WardenBridge.afterHit` |
| `WardenBridge.afterHit` | 211–222 | 2 |  |
| `WardenBridge.wardenDarkness` | 224–227 |  |  |
| `WardenBridge.offer` | 232–241 | 2 | `WardenBridge.active`, `WardenBridge.eyeY` |
| `WardenBridge.collect` | 244–259 |  | `WardenBridge.offer` |
| `WardenBridge.lure` | 270–282 |  | `WardenBridge.active`, `WardenBridge.lurePoint`, `WardenBridge.offer` |
| `WardenBridge.lurePoint` | 289–314 | 1 | `WardenBridge.active`, `WardenBridge.eyeY` |
| `WardenBridge.step` | 319–330 |  | `GridMirror.sync`, `WardenBridge.active`, `WardenBridge.emerge` |
| `WardenBridge.emerge` | 333–359 | 1 |  |
| `WardenBridge.snapshot` | 361–366 |  | `WardenBridge.active`, `WardenBridge.hunting` |

## modules/chaos-director/src/adapters/donationalerts.js · 53 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `parseDonationAlerts` | 31–52 | 1 | `events.js:normalize`, `events.js:parseTime` |

## modules/chaos-director/src/adapters/twitch.js · 70 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `subUsd` | 29–29 | 1 |  |
| `parseTwitch` | 38–69 | 1 | `events.js:normalize`, `subUsd` |

## modules/chaos-director/src/adapters/youtube.js · 60 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `parseYouTubeItem` | 24–53 | 1 | `events.js:normalize` |
| `parseYouTube` | 56–59 | 1 | `parseYouTubeItem` |

## modules/chaos-director/src/bus.js · 93 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `ViewerBus.constructor` | 14–24 |  |  |
| `ViewerBus.push` | 30–65 | 1 | `events.js:isPaid`, `events.js:normalize` |
| `ViewerBus.depth` | 67–69 |  |  |
| `ViewerBus.remember` | 72–77 |  |  |
| `ViewerBus.drain` | 80–91 |  | `ViewerBus.push` |

## modules/chaos-director/src/catalog.js · 170 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `fillBeat` | 154–156 | 1 |  |
| `validateCatalog` | 159–169 |  |  |

## modules/chaos-director/src/commands.js · 124 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `norm` | 18–18 | 2 |  |
| `bare` | 19–19 | 1 | `norm` |
| `hasFreeText` | 51–54 | 2 |  |
| `lookup` | 67–70 | 1 |  |
| `parseCommand` | 78–123 | 10 | `bare`, `lookup`, `norm`, `text.js:head` |

## modules/chaos-director/src/director.js · 655 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `ChaosDirector.constructor` | 67–92 |  | `text.js:sanitizeName` |
| `ChaosDirector.ingest` | 97–101 |  | `ChaosDirector.ingestChat`, `ChaosDirector.ingestPaid`, `events.js:isPaid` |
| `ChaosDirector.ingestChat` | 103–112 | 1 | `commands.js:parseCommand` |
| `ChaosDirector.ingestPaid` | 114–159 | 1 | `ChaosDirector.chooseFreeform`, `ChaosDirector.contribute`, `ChaosDirector.emit`, `ChaosDirector.finalize`, `ChaosDirector.newOrder`, `commands.js:parseCommand`, `text.js:isSafeText`, `text.js:sanitizeText` |
| `ChaosDirector.chooseFreeform` | 162–174 | 1 |  |
| `ChaosDirector.contribute` | 177–185 | 1 | `ChaosDirector.emit`, `ChaosDirector.firePool` |
| `ChaosDirector.firePool` | 188–206 | 3 | `ChaosDirector.emit`, `ChaosDirector.finalize`, `ChaosDirector.newOrder` |
| `ChaosDirector.newOrder` | 211–243 | 2 | `ChaosDirector.emitOrder` |
| `ChaosDirector.resolveArgs` | 246–280 | 1 | `text.js:isSafeText`, `text.js:sanitizeName`, `text.js:sanitizeText` |
| `ChaosDirector.priority` | 283–286 | 1 |  |
| `ChaosDirector.update` | 298–364 |  | `ChaosDirector.bestAffordable`, `ChaosDirector.defer`, `ChaosDirector.downgrade`, `ChaosDirector.emit`, `ChaosDirector.emitOrder`, `ChaosDirector.finishVote`, `ChaosDirector.firePool`, `ChaosDirector.priority`, `ChaosDirector.snapshot`, `ChaosDirector.start` |
| `ChaosDirector.resolveText` | 375–397 |  | `merge` |
| `merge` | 379–386 | 1 |  |
| `ChaosDirector.defer` | 399–405 | 1 | `ChaosDirector.emitOrder` |
| `ChaosDirector.start` | 407–424 | 1 | `ChaosDirector.emitOrder`, `ChaosDirector.resolveArgs`, `ChaosDirector.startVote` |
| `ChaosDirector.ack` | 427–462 |  | `ChaosDirector.downgrade`, `ChaosDirector.emitOrder`, `ChaosDirector.finalize` |
| `ChaosDirector.cancel` | 470–485 | 1 | `ChaosDirector.emitOrder`, `ChaosDirector.finalize` |
| `ChaosDirector.cancelAll` | 488–500 |  | `ChaosDirector.cancel`, `ChaosDirector.emit`, `ChaosDirector.finalize` |
| `ChaosDirector.downgrade` | 503–519 | 2 | `ChaosDirector.emitOrder` |
| `ChaosDirector.bestAffordable` | 522–529 | 2 |  |
| `ChaosDirector.startVote` | 533–543 | 1 | `ChaosDirector.emit`, `ChaosDirector.emitOrder`, `ChaosDirector.snapshot`, `ChaosDirector.voteOptions` |
| `ChaosDirector.voteOptions` | 546–555 | 1 |  |
| `ChaosDirector.finishVote` | 557–574 | 2 | `ChaosDirector.emit`, `ChaosDirector.emitOrder`, `ChaosDirector.snapshot` |
| `ChaosDirector.flush` | 579–582 |  | `ChaosDirector.bestAffordable`, `ChaosDirector.finishVote`, `ChaosDirector.firePool` |
| `ChaosDirector.finalize` | 584–588 | 5 |  |
| `ChaosDirector.audit` | 594–607 |  |  |
| `ChaosDirector.drainEvents` | 609–613 |  |  |
| `ChaosDirector.emit` | 615–617 | 8 |  |
| `ChaosDirector.emitOrder` | 619–640 | 9 | `ChaosDirector.emit`, `catalog.js:fillBeat` |
| `ChaosDirector.snapshot` | 642–653 | 3 |  |

## modules/chaos-director/src/events.js · 110 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `cleanName` | 40–47 | 1 | `text.js:head` |
| `cleanMessage` | 50–57 | 1 | `text.js:head` |
| `parseTime` | 65–75 | 2 |  |
| `valueOf` | 78–83 | 1 |  |
| `normalize` | 91–107 | 12 | `cleanMessage`, `cleanName`, `valueOf` |
| `isPaid` | 109–109 | 3 |  |

## modules/chaos-director/src/index.js · 18 строк

_нет функций_

## modules/chaos-director/src/limiter.js · 187 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `decay` | 36–36 | 2 |  |
| `ChaosLimiter.constructor` | 44–57 |  |  |
| `ChaosLimiter.observe` | 60–74 |  | `ChaosLimiter.refill` |
| `ChaosLimiter.refill` | 76–80 | 5 |  |
| `ChaosLimiter.request` | 83–90 |  | `decay` |
| `ChaosLimiter.demandOf` | 92–95 | 1 | `decay` |
| `ChaosLimiter.price` | 98–103 | 1 | `ChaosLimiter.demandOf` |
| `ChaosLimiter.prices` | 105–107 | 1 | `ChaosLimiter.price` |
| `ChaosLimiter.cooldown` | 110–112 | 2 |  |
| `ChaosLimiter.tokenCost` | 114–116 | 3 |  |
| `ChaosLimiter.check` | 127–146 |  | `ChaosLimiter.cooldown`, `ChaosLimiter.no`, `ChaosLimiter.refill`, `ChaosLimiter.tokenCost` |
| `ChaosLimiter.no` | 148–150 | 1 |  |
| `ChaosLimiter.commit` | 153–159 |  | `ChaosLimiter.refill`, `ChaosLimiter.tokenCost` |
| `ChaosLimiter.refund` | 162–165 |  | `ChaosLimiter.refill`, `ChaosLimiter.tokenCost` |
| `ChaosLimiter.hold` | 172–174 |  |  |
| `ChaosLimiter.snapshot` | 176–185 |  | `ChaosLimiter.cooldown`, `ChaosLimiter.prices`, `ChaosLimiter.refill` |

## modules/chaos-director/src/sim.js · 183 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `poisson` | 40–50 | 1 |  |
| `StreamSimulator.constructor` | 67–90 |  |  |
| `StreamSimulator.raidAt` | 92–95 | 1 |  |
| `StreamSimulator.user` | 97–99 | 2 |  |
| `StreamSimulator.amountRub` | 101–106 | 1 |  |
| `StreamSimulator.message` | 108–114 | 1 |  |
| `StreamSimulator.paid` | 116–145 | 1 | `StreamSimulator.amountRub`, `StreamSimulator.message`, `StreamSimulator.user`, `events.js:normalize` |
| `StreamSimulator.chat` | 147–156 | 1 | `StreamSimulator.user`, `events.js:normalize` |
| `StreamSimulator.advance` | 163–181 |  | `StreamSimulator.chat`, `StreamSimulator.paid`, `StreamSimulator.raidAt`, `poisson` |

## modules/chaos-director/src/votes.js · 98 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `Vote.constructor` | 22–34 |  |  |
| `Vote.open` | 36–38 | 1 |  |
| `Vote.vote` | 48–60 |  | `Vote.open` |
| `Vote.tally` | 62–66 | 2 |  |
| `Vote.winner` | 69–78 |  | `Vote.milder`, `Vote.tally` |
| `Vote.milder` | 80–86 | 1 |  |
| `Vote.snapshot` | 88–96 |  | `Vote.tally` |

## modules/chaos-director/test/adapters.test.mjs · 249 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `flush` | 11–11 |  |  |
| `fakeSocketClass` | 14–35 |  | `FakeSocket.close`, `FakeSocket.receive`, `FakeSocket.send` |
| `FakeSocket.constructor` | 17–22 |  |  |
| `FakeSocket.send` | 23–25 | 1 |  |
| `FakeSocket.close` | 26–29 | 1 |  |
| `FakeSocket.receive` | 30–32 | 1 |  |
| `fakeFetch` | 38–49 |  |  |
| `fn` | 40–47 |  |  |
| `twitchMsg` | 129–132 |  |  |
| `ytItem` | 196–196 |  |  |
| `fetch` | 227–231 | 15 |  |

## modules/chaos-director/test/director.test.mjs · 496 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `paid` | 13–14 |  | `events.js:normalize` |
| `chat` | 15–15 |  | `events.js:normalize` |
| `run` | 18–29 |  | `risk` |
| `risky` | 147–147 |  |  |
| `risk` | 162–162 | 1 |  |
| `go` | 358–375 |  |  |

## modules/chaos-director/test/sandbox.test.mjs · 502 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `field` | 18–20 |  |  |
| `standing` | 23–26 | 1 |  |
| `tickBridge` | 29–34 |  |  |
| `scene` | 37–45 |  |  |
| `nemesisArgs` | 47–47 |  |  |
| `mk` | 214–222 |  | `standing` |

## modules/chaos-director/test/stream.test.mjs · 164 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `ev` | 8–8 |  |  |
| `run` | 107–112 |  |  |

## modules/character-engine/src/emotion.js · 230 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `baseline` | 49–59 | 1 | `math.js:clamp01` |
| `impulse` | 68–166 | 1 | `add`, `math.js:clamp01`, `tacticTopic` |
| `add` | 70–70 | 1 |  |
| `tacticTopic` | 168–172 | 1 |  |
| `EmotionState.constructor` | 179–183 |  | `EmotionState.setTraits` |
| `EmotionState.setTraits` | 186–189 | 1 | `baseline` |
| `EmotionState.apply` | 192–195 |  | `impulse`, `math.js:clamp01` |
| `EmotionState.decay` | 198–204 |  |  |
| `EmotionState.values` | 206–210 |  |  |
| `EmotionState.dominant` | 213–224 |  |  |
| `EmotionState.restore` | 226–228 |  | `math.js:clamp01` |

## modules/character-engine/src/engine.js · 572 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `CharacterEngine.constructor` | 87–115 |  |  |
| `CharacterEngine.register` | 128–173 | 1 | `CharacterEngine.observe`, `lines.js:fallbackLine`, `persona.js:cleanTraits`, `persona.js:makePersona`, `persona.js:withTraits` |
| `CharacterEngine.unregister` | 175–181 | 1 |  |
| `CharacterEngine.has` | 183–185 |  |  |
| `CharacterEngine.observe` | 188–193 | 1 |  |
| `CharacterEngine.context` | 196–201 |  |  |
| `CharacterEngine.rename` | 204–212 |  |  |
| `CharacterEngine.setPlayer` | 214–218 |  |  |
| `CharacterEngine.mutate` | 221–231 | 1 | `CharacterEngine.better`, `persona.js:mutateTraits` |
| `CharacterEngine.update` | 236–248 |  | `CharacterEngine.step` |
| `CharacterEngine.step` | 250–302 | 1 | `CharacterEngine.applyContext`, `CharacterEngine.better`, `CharacterEngine.emit`, `CharacterEngine.situationOf`, `CharacterEngine.speak`, `CharacterEngine.talk`, `CharacterEngine.wantsToSpeak`, `intent.js:chooseIntent`, `modulate.js:personaState`, `ring-buffer.js:pushCapped` |
| `CharacterEngine.applyContext` | 304–324 | 1 |  |
| `CharacterEngine.situationOf` | 326–336 | 1 |  |
| `CharacterEngine.talk` | 339–341 | 2 |  |
| `CharacterEngine.wantsToSpeak` | 344–349 | 1 | `CharacterEngine.talk`, `rng.js:hashSeed` |
| `CharacterEngine.better` | 351–354 | 2 |  |
| `CharacterEngine.speak` | 358–433 | 1 | `CharacterEngine.emit`, `done`, `lines.js:fallbackLine`, `prompt.js:buildUserPrompt` |
| `done` | 401–425 | 1 | `CharacterEngine.emit`, `prompt.js:parseReply` |
| `CharacterEngine.emit` | 435–473 | 3 | `persona.js:toAppCharacterFields` |
| `CharacterEngine.snapshot` | 478–480 |  |  |
| `CharacterEngine.stateOf` | 483–485 |  |  |
| `CharacterEngine.drainUpdates` | 488–492 |  |  |
| `CharacterEngine.card` | 495–512 |  |  |
| `CharacterEngine.stats` | 514–523 |  | `stats.js:percentile` |
| `CharacterEngine.exportEntity` | 527–542 | 1 | `CharacterEngine.toJSON` |
| `CharacterEngine.importEntity` | 545–558 | 1 | `CharacterEngine.fromJSON`, `CharacterEngine.mutate`, `CharacterEngine.register`, `CharacterEngine.unregister` |
| `CharacterEngine.toJSON` | 560–562 | 1 | `CharacterEngine.exportEntity` |
| `CharacterEngine.fromJSON` | 564–570 | 1 | `CharacterEngine.importEntity` |

## modules/character-engine/src/index.js · 16 строк

_нет функций_

## modules/character-engine/src/intent.js · 61 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `chooseIntent` | 36–60 | 1 |  |

## modules/character-engine/src/lines.js · 277 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `fill` | 210–212 | 1 |  |
| `capFirst` | 214–214 | 1 |  |
| `baseOfLine` | 219–223 | 2 |  |
| `pickNoRepeat` | 225–234 | 1 | `baseOfLine`, `render` |
| `fallbackLine` | 251–276 | 3 | `pickNoRepeat`, `rng.js:hashSeed`, `text.js:clip` |
| `render` | 267–267 | 1 | `capFirst`, `fill` |

## modules/character-engine/src/llm.js · 406 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `trimSlash` | 28–28 | 1 |  |
| `thinks` | 40–42 | 1 |  |
| `anthropicLimits` | 49–52 |  | `thinks` |
| `buildRequest` | 55–104 | 2 | `trimSlash` |
| `parseResponse` | 107–125 | 1 |  |
| `refused` | 128–128 | 1 |  |
| `LlmClient.constructor` | 140–182 |  |  |
| `LlmClient.enabled` | 185–187 |  |  |
| `LlmClient.ready` | 190–196 |  | `LlmClient.windowCount` |
| `LlmClient.complete` | 202–248 |  | `LlmClient.acquire`, `LlmClient.admit`, `LlmClient.cacheGet`, `LlmClient.cacheSet`, `LlmClient.onFailure`, `LlmClient.onSuccess`, `LlmClient.reject`, `LlmClient.release`, `LlmClient.send`, `LlmClient.windowCount` +2 |
| `LlmClient.send` | 250–282 | 1 | `buildRequest`, `parseResponse`, `refused` |
| `LlmClient.admit` | 287–297 | 1 |  |
| `LlmClient.onSuccess` | 299–304 | 1 |  |
| `LlmClient.onFailure` | 306–315 | 1 | `LlmClient.open` |
| `LlmClient.open` | 317–321 | 1 |  |
| `LlmClient.acquire` | 325–333 | 1 |  |
| `LlmClient.release` | 336–340 | 1 |  |
| `LlmClient.windowCount` | 342–346 | 2 |  |
| `LlmClient.cacheGet` | 348–358 | 1 |  |
| `LlmClient.cacheSet` | 360–364 | 1 |  |
| `LlmClient.reject` | 366–369 | 1 |  |
| `LlmClient.stats` | 371–386 |  | `stats.js:percentile` |
| `clientFromEnv` | 393–405 | 2 |  |

## modules/character-engine/src/memory.js · 165 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `GrudgeMemory.constructor` | 22–26 |  |  |
| `GrudgeMemory.record` | 29–68 |  | `ensure` |
| `ensure` | 34–40 | 1 | `GrudgeMemory.evict` |
| `GrudgeMemory.seed` | 74–89 |  | `GrudgeMemory.evict`, `GrudgeMemory.level`, `math.js:clamp01` |
| `GrudgeMemory.level` | 92–98 | 2 | `math.js:clamp01` |
| `GrudgeMemory.top` | 101–112 |  | `GrudgeMemory.level` |
| `GrudgeMemory.favoriteTactic` | 115–127 |  |  |
| `GrudgeMemory.evict` | 130–142 | 3 |  |
| `GrudgeMemory.toJSON` | 144–146 |  |  |
| `GrudgeMemory.fromJSON` | 148–163 |  | `GrudgeMemory.evict` |

## modules/character-engine/src/modulate.js · 89 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `r4` | 12–12 | 1 |  |
| `personaState` | 49–82 | 2 | `math.js:clamp`, `math.js:clamp01`, `r4` |

## modules/character-engine/src/persona.js · 214 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `archetypeOf` | 99–111 | 2 |  |
| `makePersona` | 119–137 | 4 | `archetypeOf`, `math.js:clamp01`, `rng.js:hashSeed` |
| `withTraits` | 144–149 | 1 | `archetypeOf`, `cleanTraits` |
| `cleanTraits` | 152–160 | 2 | `math.js:clamp01` |
| `mutateTraits` | 163–170 | 1 | `math.js:clamp01` |
| `pct` | 172–172 | 1 | `math.js:clamp01` |
| `toAppCharacterFields` | 178–193 | 1 | `pct` |
| `fromAppTraits` | 196–213 |  | `math.js:clamp01`, `r` |
| `r` | 202–202 | 7 | `math.js:clamp01` |

## modules/character-engine/src/profile-tuner.js · 119 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `ProfileTuner.constructor` | 31–42 |  |  |
| `ProfileTuner.enabled` | 44–46 |  |  |
| `ProfileTuner.maybeRun` | 52–106 |  | `finish`, `profile.js:parseProfileResponse`, `profile.js:profilePrompt` |
| `finish` | 67–71 | 1 |  |
| `ProfileTuner.take` | 109–113 |  |  |
| `ProfileTuner.state` | 115–117 |  |  |

## modules/character-engine/src/prompt.js · 118 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `level` | 49–49 | 1 |  |
| `buildUserPrompt` | 65–93 | 1 | `level` |
| `parseReply` | 99–117 | 1 |  |

## modules/character-engine/test/engine.test.mjs · 291 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `run` | 14–31 |  |  |
| `fakeLlm` | 108–118 |  | `complete` |
| `complete` | 113–116 | 1 |  |
| `flush` | 120–120 |  |  |
| `complete` | 152–155 | 1 |  |

## modules/character-engine/test/lines.test.mjs · 114 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `personasByArchetype` | 12–19 |  | `persona.js:makePersona` |
| `byTactic` | 61–61 |  | `lines.js:baseOfLine`, `lines.js:fallbackLine` |

## modules/character-engine/test/llm.test.mjs · 247 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `clock` | 8–11 |  |  |
| `mockFetch` | 14–22 |  |  |
| `fn` | 16–19 |  | `api.js:handler` |
| `jsonRes` | 24–24 | 2 |  |
| `anthropicOk` | 25–25 |  | `jsonRes` |
| `body` | 55–56 |  | `llm.js:buildRequest` |
| `answer` | 171–171 |  | `jsonRes` |
| `ask` | 174–174 |  |  |

## modules/character-engine/test/persona.test.mjs · 172 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `mean` | 17–17 | 1 |  |
| `sample` | 35–35 |  | `persona.js:makePersona` |
| `avg` | 38–38 |  | `mean` |

## modules/character-engine/test/profile-tuner.test.mjs · 98 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `fakeTime` | 8–29 |  |  |
| `flush` | 31–31 |  |  |
| `input` | 32–32 |  |  |

## modules/character-engine/test/state.test.mjs · 89 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `avgTraits` | 9–9 |  |  |
| `calmEmotions` | 10–10 |  |  |
| `walk` | 23–28 |  |  |
| `at` | 36–36 |  | `modulate.js:personaState` |

## modules/character-engine/test/viewer-nemesis.test.mjs · 87 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `near` | 7–7 |  |  |

## modules/core/src/bus.js · 49 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `EventBus.constructor` | 6–11 |  |  |
| `EventBus.on` | 13–18 |  |  |
| `EventBus.publish` | 20–27 | 1 |  |
| `EventBus.enqueue` | 30–36 |  |  |
| `EventBus.flush` | 39–47 |  | `EventBus.publish` |

## modules/core/src/clock.js · 35 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `FixedStepClock.constructor` | 6–12 |  |  |
| `FixedStepClock.advance` | 18–33 |  |  |

## modules/core/src/index.js · 21 строк

_нет функций_

## modules/core/src/math.js · 13 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `clamp` | 6–6 | 6 |  |
| `clamp01` | 9–9 | 14 |  |
| `clamp01OrZero` | 12–12 | 1 |  |

## modules/core/src/pool.js · 42 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `ObjectPool.constructor` | 11–21 |  |  |
| `ObjectPool.acquire` | 23–28 |  |  |
| `ObjectPool.release` | 30–34 | 1 |  |
| `ObjectPool.releaseAll` | 37–40 |  | `ObjectPool.release` |

## modules/core/src/ring-buffer.js · 88 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `pushCapped` | 6–9 | 18 | `push` |
| `RingBuffer.constructor` | 12–19 |  |  |
| `RingBuffer.push` | 21–27 |  |  |
| `RingBuffer.at` | 30–33 |  |  |
| `RingBuffer.last` | 35–37 |  | `at` |
| `RingBuffer.clear` | 39–42 |  |  |
| `RingBuffer.toArray` | 44–48 |  | `at` |
| `NumberRing.constructor` | 57–64 |  |  |
| `NumberRing.push` | 66–71 |  |  |
| `NumberRing.at` | 73–75 |  |  |
| `NumberRing.clear` | 77–80 |  |  |
| `NumberRing.copyTo` | 83–86 |  | `at` |

## modules/core/src/rng.js · 139 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `hashSeed` | 8–30 | 7 |  |
| `Rng.constructor` | 34–43 |  | `Rng.nextU32`, `hashSeed` |
| `Rng.nextU32` | 45–54 | 3 |  |
| `Rng.float` | 57–59 | 4 | `Rng.nextU32` |
| `Rng.range` | 62–64 |  | `Rng.float` |
| `Rng.int` | 67–75 | 3 | `Rng.nextU32` |
| `Rng.chance` | 77–79 |  | `Rng.float` |
| `Rng.pick` | 81–84 |  | `Rng.int` |
| `Rng.weighted` | 87–98 |  | `Rng.float`, `Rng.int` |
| `Rng.gaussian` | 101–113 |  | `Rng.float` |
| `Rng.shuffle` | 115–123 |  | `Rng.int` |
| `Rng.fork` | 126–128 |  | `hashSeed` |
| `Rng.state` | 130–132 |  |  |
| `rngFor` | 136–138 |  | `hashSeed` |

## modules/core/src/stats.js · 211 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `percentile` | 7–16 | 20 | `isSorted` |
| `isSorted` | 18–21 | 1 |  |
| `summarize` | 23–42 | 5 | `percentile` |
| `RunningStats.constructor` | 46–52 |  |  |
| `RunningStats.push` | 54–61 |  |  |
| `RunningStats.variance` | 63–65 |  |  |
| `RunningStats.sd` | 67–69 |  |  |
| `wilson` | 73–81 |  |  |
| `gammaln` | 84–95 | 1 |  |
| `gammaQ` | 98–132 | 1 | `gammaln` |
| `chiSquarePValue` | 134–134 | 1 | `gammaQ` |
| `chiSquareHomogeneity` | 140–157 |  | `chiSquarePValue` |
| `ksTwoSample` | 160–178 |  | `kolmogorovQ` |
| `kolmogorovQ` | 180–191 | 1 |  |
| `Histogram.constructor` | 195–200 |  |  |
| `Histogram.push` | 202–209 |  |  |

## modules/core/src/text.js · 71 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `head` | 15–19 | 14 |  |
| `clip` | 22–27 | 2 | `head` |
| `cc` | 29–29 |  |  |
| `sanitizeText` | 46–52 | 4 | `clip` |
| `isSafeText` | 55–58 | 4 |  |
| `sanitizeName` | 64–70 | 4 | `head`, `isSafeText` |

## modules/core/src/vec3.js · 88 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `v3` | 6–6 |  |  |
| `set` | 8–13 |  |  |
| `copy` | 15–20 |  |  |
| `add` | 22–27 |  |  |
| `sub` | 29–34 |  |  |
| `scale` | 36–41 | 1 |  |
| `addScaled` | 44–49 |  |  |
| `dot` | 51–51 |  |  |
| `lenSq` | 52–52 | 1 |  |
| `len` | 53–53 | 1 | `lenSq` |
| `distSq` | 55–60 | 1 |  |
| `dist` | 62–62 |  | `distSq` |
| `hdist` | 65–69 |  |  |
| `normalize` | 71–75 |  | `len`, `scale` |
| `lerp` | 77–82 |  |  |
| `yawTo` | 85–85 |  |  |

## modules/core/test/core.test.mjs · 185 строк

_нет функций_

## modules/core/test/text.test.mjs · 43 строк

_нет функций_

## modules/donations/src/antispam.js · 90 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `fold` | 24–24 | 2 |  |
| `AntiSpam.constructor` | 28–34 |  |  |
| `AntiSpam.no` | 36–39 | 1 |  |
| `AntiSpam.gameplay` | 48–66 |  | `AntiSpam.no`, `fold` |
| `AntiSpam.message` | 72–88 |  | `fold` |

## modules/donations/src/da-live.js · 144 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `DonationAlertsLive.constructor` | 32–50 |  |  |
| `DonationAlertsLive.start` | 52–56 |  | `DonationAlertsLive.connect` |
| `DonationAlertsLive.stop` | 58–66 |  | `DonationAlertsLive.setState` |
| `DonationAlertsLive.setState` | 68–72 | 4 |  |
| `DonationAlertsLive.connect` | 74–107 | 2 | `DonationAlertsLive.lost`, `DonationAlertsLive.setState`, `DonationAlertsLive.subscribed` |
| `DonationAlertsLive.subscribed` | 109–115 | 1 | `DonationAlertsLive.setState` |
| `DonationAlertsLive.lost` | 118–131 | 1 | `DonationAlertsLive.connect`, `DonationAlertsLive.setState` |
| `DonationAlertsLive.status` | 133–142 |  |  |

## modules/donations/src/emulator.js · 262 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `json` | 19–23 | 1 |  |
| `readJson` | 25–42 | 1 | `proc-sampler.mjs:ProcSampler.resolve` |
| `pad` | 44–44 | 1 |  |
| `daTime` | 46–49 | 1 | `pad` |
| `FakeDonationAlerts.constructor` | 59–81 |  | `FakeDonationAlerts.connection`, `FakeDonationAlerts.request` |
| `FakeDonationAlerts.start` | 83–89 |  |  |
| `FakeDonationAlerts.close` | 91–93 | 1 |  |
| `FakeDonationAlerts.failNext` | 96–98 |  |  |
| `FakeDonationAlerts.request` | 100–131 | 1 | `json`, `readJson` |
| `FakeDonationAlerts.connection` | 133–169 | 1 | `FakeDonationAlerts.close`, `FakeDonationAlerts.publications`, `FakeDonationAlerts.send` |
| `FakeDonationAlerts.send` | 172–174 | 3 |  |
| `FakeDonationAlerts.message` | 176–178 | 2 |  |
| `FakeDonationAlerts.publications` | 181–184 | 2 | `FakeDonationAlerts.message` |
| `FakeDonationAlerts.donation` | 187–189 | 2 | `daTime` |
| `FakeDonationAlerts.donate` | 196–198 |  | `FakeDonationAlerts.donateAll` |
| `FakeDonationAlerts.donateAll` | 201–205 | 1 | `FakeDonationAlerts.donation`, `FakeDonationAlerts.publications`, `FakeDonationAlerts.send` |
| `FakeDonationAlerts.donateAround` | 208–210 |  | `FakeDonationAlerts.donation` |
| `FakeDonationAlerts.unsubscribeAll` | 213–216 |  | `FakeDonationAlerts.message`, `FakeDonationAlerts.send` |
| `FakeDonationAlerts.refuseSubscribe` | 219–221 |  |  |
| `FakeDonationAlerts.freeze` | 224–226 |  |  |
| `FakeDonationAlerts.dropAll` | 229–232 |  |  |
| `FakeDonationAlerts.subscribers` | 234–236 |  |  |
| `sendWebhook` | 247–256 |  | `adapters.test.mjs:fetch`, `webhook.js:signWebhook` |
| `emulatedId` | 259–261 | 1 |  |

## modules/donations/src/index.js · 13 строк

_нет функций_

## modules/donations/src/webhook.js · 132 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `mac` | 37–39 | 2 |  |
| `signWebhook` | 47–49 | 2 | `mac` |
| `verifyWebhook` | 55–72 | 1 | `mac` |
| `userOf` | 74–77 | 1 |  |
| `tsOf` | 79–84 | 1 | `events.js:parseTime` |
| `parseWebhookEvent` | 90–110 | 2 | `events.js:normalize`, `text.js:head`, `tsOf`, `userOf` |
| `parseWebhook` | 118–131 | 3 | `parseWebhookEvent` |

## modules/donations/test/donations.test.mjs · 359 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `until` | 13–20 | 1 |  |
| `ts` | 84–88 |  | `webhook.js:parseWebhook` |
| `bad` | 96–96 |  | `webhook.js:parseWebhookEvent` |
| `liveWithFake` | 253–265 |  | `until` |
| `close` | 260–263 |  |  |
| `constructor` | 317–319 |  |  |

## modules/hardcore-governor/adapter/mineflayer.js · 930 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `truthy` | 93–93 | 3 |  |
| `blockCode` | 99–113 | 2 | `truthy` |
| `blockClass` | 116–116 | 1 | `blockCode` |
| `isScaffold` | 148–148 | 2 |  |
| `scaffoldRank` | 149–149 | 1 |  |
| `component` | 155–157 | 1 |  |
| `potionName` | 159–164 | 1 | `component` |
| `govItem` | 171–179 | 6 | `isScaffold`, `potionName` |
| `armorOf` | 194–211 | 1 |  |
| `effectKey` | 214–214 | 1 |  |
| `wrap` | 236–236 | 1 |  |
| `keysToMove` | 239–248 | 2 |  |
| `sameMove` | 250–250 | 1 |  |
| `sameCell` | 251–251 | 2 |  |
| `GovernorAdapter.constructor` | 264–318 |  | `GovernorAdapter.blockUpdate`, `GovernorAdapter.code`, `GovernorAdapter.digTicks`, `GovernorAdapter.tick` |
| `GovernorAdapter.start` | 320–330 |  |  |
| `GovernorAdapter.stop` | 332–347 |  | `GovernorAdapter.release` |
| `GovernorAdapter.blockUpdate` | 351–356 | 1 |  |
| `GovernorAdapter.code` | 359–373 | 6 | `GovernorAdapter.lookup` |
| `GovernorAdapter.lookup` | 375–399 | 1 | `blockCode` |
| `GovernorAdapter.bestTool` | 402–421 | 2 |  |
| `GovernorAdapter.digTicks` | 424–431 | 1 | `GovernorAdapter.bestTool`, `GovernorAdapter.code` |
| `GovernorAdapter.metaIndex` | 435–445 | 2 |  |
| `GovernorAdapter.kindOf` | 448–455 | 1 | `GovernorAdapter.metaIndex`, `truthy` |
| `GovernorAdapter.effects` | 458–474 | 1 | `effectKey` |
| `GovernorAdapter.bodyFluid` | 477–489 | 1 | `GovernorAdapter.code` |
| `GovernorAdapter.count` | 491–495 | 2 | `govItem` |
| `GovernorAdapter.snapshot` | 498–600 | 1 | `GovernorAdapter.bodyFluid`, `GovernorAdapter.code`, `GovernorAdapter.count`, `GovernorAdapter.effects`, `GovernorAdapter.kindOf`, `GovernorAdapter.metaIndex`, `armorOf`, `govItem`, `terrain.js:clearLine`, `truthy` |
| `GovernorAdapter.readControls` | 605–612 | 2 |  |
| `GovernorAdapter.readIntent` | 615–629 | 1 | `GovernorAdapter.readControls`, `govItem`, `keysToMove` |
| `GovernorAdapter.record` | 631–638 | 1 |  |
| `GovernorAdapter.timing` | 644–650 |  | `q` |
| `q` | 648–648 | 2 |  |
| `GovernorAdapter.tick` | 653–688 | 1 | `GovernorAdapter.apply`, `GovernorAdapter.readIntent`, `GovernorAdapter.record`, `GovernorAdapter.release`, `GovernorAdapter.snapshot` |
| `GovernorAdapter.apply` | 693–708 | 1 | `GovernorAdapter.applyAttack`, `GovernorAdapter.applyDig`, `GovernorAdapter.applyEat`, `GovernorAdapter.applyEquip`, `GovernorAdapter.applyMove`, `GovernorAdapter.applyPlace`, `GovernorAdapter.applyUse`, `GovernorAdapter.readControls`, `sameCell`, `sameMove` |
| `GovernorAdapter.release` | 711–730 | 2 | `GovernorAdapter.look` |
| `GovernorAdapter.look` | 733–736 | 3 | `wrap` |
| `GovernorAdapter.applyMove` | 738–761 | 1 | `GovernorAdapter.look`, `mineflayer.js:moveKeys`, `mineflayer.js:yawAlong` |
| `GovernorAdapter.hold` | 764–785 | 3 | `GovernorAdapter.equipHand`, `govItem`, `isScaffold`, `mineflayer.js:match`, `scaffoldRank` |
| `GovernorAdapter.holdItem` | 788–796 | 1 | `GovernorAdapter.equipHand` |
| `GovernorAdapter.equipHand` | 798–806 | 2 |  |
| `done` | 801–803 |  |  |
| `GovernorAdapter.applyEat` | 808–828 | 1 | `GovernorAdapter.count`, `GovernorAdapter.hold`, `govItem` |
| `GovernorAdapter.applyUse` | 831–854 | 1 | `GovernorAdapter.hold`, `GovernorAdapter.look`, `terrain.js:bucketAim` |
| `GovernorAdapter.applyPlace` | 857–877 | 1 | `GovernorAdapter.code`, `GovernorAdapter.hold` |
| `GovernorAdapter.applyDig` | 880–898 | 1 | `GovernorAdapter.bestTool`, `GovernorAdapter.code`, `GovernorAdapter.holdItem`, `sameCell` |
| `GovernorAdapter.applyAttack` | 901–916 | 1 |  |
| `GovernorAdapter.applyEquip` | 918–928 | 1 | `govItem` |
| `done` | 924–926 |  |  |

## modules/hardcore-governor/adapter/simbot.js · 602 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `makeItem` | 126–130 | 1 |  |
| `HazardSimBot.constructor` | 134–193 |  | `HazardSimBot.stateAt`, `HazardSimBot.sync`, `hazard.js:HazardWorld.setBlock`, `hazard.js:HazardWorld.setFluid` |
| `HazardSimBot.health` | 195–197 |  |  |
| `HazardSimBot.food` | 199–201 |  |  |
| `HazardSimBot.foodSaturation` | 203–205 |  |  |
| `HazardSimBot.heldItem` | 207–209 |  |  |
| `HazardSimBot.stateAt` | 213–222 | 3 |  |
| `HazardSimBot.makeBlock` | 224–245 | 2 | `mechanics.js:breakTicks` |
| `HazardSimBot.blockAt` | 247–252 | 1 | `HazardSimBot.makeBlock`, `HazardSimBot.stateAt` |
| `HazardSimBot.digTime` | 254–256 | 1 |  |
| `HazardSimBot.setControlState` | 260–262 |  |  |
| `HazardSimBot.clearControlStates` | 264–266 |  |  |
| `HazardSimBot.look` | 268–273 |  |  |
| `HazardSimBot.setQuickBarSlot` | 275–277 |  |  |
| `HazardSimBot.equip` | 279–284 |  |  |
| `HazardSimBot.attack` | 286–289 |  |  |
| `HazardSimBot.activateItem` | 291–308 |  | `HazardSimBot.raycast` |
| `HazardSimBot.deactivateItem` | 310–313 |  |  |
| `HazardSimBot.dig` | 315–323 |  | `HazardSimBot.digTime`, `HazardSimBot.stopDigging` |
| `HazardSimBot.stopDigging` | 325–331 | 1 |  |
| `HazardSimBot._placeBlockWithOptions` | 333–343 |  |  |
| `HazardSimBot.raycast` | 349–388 | 1 | `HazardSimBot.blockAt` |
| `HazardSimBot.buildAction` | 393–415 | 1 |  |
| `HazardSimBot.tick` | 418–428 | 1 | `HazardSimBot.after`, `HazardSimBot.buildAction` |
| `HazardSimBot.after` | 430–469 | 1 | `HazardSimBot.makeBlock`, `HazardSimBot.stateAt`, `HazardSimBot.sync` |
| `HazardSimBot.sync` | 472–547 | 3 | `makeItem` |
| `runViaAdapter` | 560–601 |  | `HazardSimBot.sync`, `HazardSimBot.tick`, `scenarios.js:buildScenario` |

## modules/hardcore-governor/sim/hazard.js · 704 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `HazardVoxels.constructor` | 64–67 |  |  |
| `HazardVoxels.get` | 69–72 |  |  |
| `HazardWorld.constructor` | 84–97 |  | `HazardWorld.blockAt` |
| `HazardWorld.fluidAt` | 101–104 | 6 |  |
| `HazardWorld.setFluid` | 106–111 | 3 |  |
| `HazardWorld.setBlock` | 113–118 | 3 |  |
| `HazardWorld.blockAt` | 121–131 | 2 |  |
| `HazardWorld.fluidIn` | 134–147 | 2 | `HazardWorld.fluidAt` |
| `HazardWorld.boxFree` | 150–161 | 1 | `HazardWorld.fluidAt` |
| `HazardWorld.addPlayer` | 169–194 |  |  |
| `HazardWorld.addMob` | 196–204 |  |  |
| `HazardWorld.emit` | 206–208 | 8 |  |
| `HazardWorld.hurtPlayer` | 211–231 | 3 | `HazardWorld.emit`, `HazardWorld.knockPlayer` |
| `HazardWorld.knockPlayer` | 234–246 | 1 |  |
| `HazardWorld.step` | 255–275 |  | `HazardWorld.emit`, `HazardWorld.stepFlows`, `HazardWorld.stepMobs`, `HazardWorld.stepPlayer` |
| `HazardWorld.stepPlayer` | 277–377 | 1 | `HazardWorld.boxFree`, `HazardWorld.dig`, `HazardWorld.fluidIn`, `HazardWorld.hurtMob`, `HazardWorld.hurtPlayer`, `HazardWorld.inReach`, `HazardWorld.placeBlock`, `HazardWorld.useBucket` |
| `HazardWorld.inReach` | 379–388 | 1 |  |
| `HazardWorld.reachable` | 390–393 | 2 |  |
| `HazardWorld.useBucket` | 400–419 | 1 | `HazardWorld.emit`, `HazardWorld.fluidAt`, `HazardWorld.setFluid`, `terrain.js:bucketAim` |
| `HazardWorld.placeBlock` | 425–447 | 1 | `HazardWorld.reachable`, `HazardWorld.setBlock`, `inside` |
| `inside` | 437–440 | 1 |  |
| `HazardWorld.dig` | 449–480 | 1 | `HazardWorld.emit`, `HazardWorld.fluidAt`, `HazardWorld.reachable`, `HazardWorld.setBlock`, `mechanics.js:breakTicks` |
| `HazardWorld.stepFlows` | 482–493 | 1 | `HazardWorld.emit`, `HazardWorld.fluidAt`, `HazardWorld.setFluid` |
| `HazardWorld.hurtMob` | 495–512 | 1 | `HazardWorld.emit` |
| `HazardWorld.mobSafe` | 517–530 | 1 | `HazardWorld.fluidAt` |
| `HazardWorld.stepAhead` | 533–539 | 1 |  |
| `HazardWorld.stepMobs` | 541–613 | 1 | `HazardWorld.emit`, `HazardWorld.explode`, `HazardWorld.fluidIn`, `HazardWorld.hurtPlayer`, `HazardWorld.mobSafe`, `HazardWorld.stepAhead` |
| `HazardWorld.explode` | 616–639 | 1 | `HazardWorld.emit`, `HazardWorld.hurtPlayer` |
| `HazardWorld.snapshot` | 644–700 |  | `HazardWorld.blockAt`, `mechanics.js:breakTicks` |

## modules/hardcore-governor/sim/policy.js · 268 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `nearestThreat` | 9–18 | 3 |  |
| `Base.constructor` | 22–36 |  |  |
| `Base.heading` | 38–42 | 4 |  |
| `Base.trackStuck` | 44–50 | 3 |  |
| `Base.steer` | 56–68 | 1 | `Base.heading` |
| `Base.learn` | 70–76 | 5 |  |
| `Base.skipSet` | 78–82 | 3 |  |
| `Base.maybeAttack` | 84–90 | 3 | `Base.skipSet`, `nearestThreat` |
| `Walker.constructor` | 95–99 |  |  |
| `Walker.act` | 101–112 |  | `Base.heading`, `Base.learn`, `Base.maybeAttack`, `Base.trackStuck` |
| `Patroller.constructor` | 117–121 |  |  |
| `Patroller.act` | 123–133 |  | `Base.heading`, `Base.learn`, `Base.maybeAttack`, `Base.trackStuck` |
| `Fighter.constructor` | 138–141 |  |  |
| `Fighter.act` | 143–164 |  | `Base.heading`, `Base.learn`, `Base.skipSet`, `Base.steer`, `Base.trackStuck`, `nearestThreat` |
| `Digger.constructor` | 179–187 |  |  |
| `Digger.vetoedDig` | 189–191 | 1 |  |
| `Digger.vetoedMove` | 193–195 | 1 |  |
| `Digger.act` | 197–236 |  | `Base.learn`, `Digger.vetoedDig`, `Digger.vetoedMove` |
| `Miner.constructor` | 241–244 |  |  |
| `Miner.act` | 246–266 |  | `Base.learn`, `Base.maybeAttack`, `Base.skipSet`, `nearestThreat` |

## modules/hardcore-governor/sim/run.js · 72 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `runScenario` | 17–71 |  | `q`, `scenarios.js:buildScenario` |
| `q` | 50–50 | 1 |  |

## modules/hardcore-governor/sim/scenarios.js · 298 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `box` | 20–22 | 8 |  |
| `lava` | 24–26 | 4 |  |
| `standable` | 29–33 | 2 |  |
| `spawnPoint` | 35–42 | 2 | `standable` |
| `lava_field` | 47–87 |  | `box`, `lava`, `spawnPoint` |
| `cliff_walk` | 89–119 |  | `box` |
| `dig_down` | 121–155 |  | `box`, `lava`, `pocket` |
| `pocket` | 141–143 | 1 | `lava` |
| `night_siege` | 157–194 |  | `box` |
| `edge` | 170–178 |  | `standable` |
| `lava_lake_archers` | 196–217 |  | `box`, `lava` |
| `starving` | 219–241 |  | `box`, `spawnPoint` |
| `creeper_tunnel` | 243–260 |  | `box` |
| `void_bridge` | 262–285 |  | `box` |
| `buildScenario` | 291–297 | 2 |  |

## modules/hardcore-governor/src/governor.js · 325 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `HardcoreGovernor.constructor` | 39–48 |  |  |
| `HardcoreGovernor.risk` | 51–53 |  | `risk.js:assess` |
| `HardcoreGovernor.rememberWater` | 55–57 | 1 |  |
| `HardcoreGovernor.count` | 59–61 | 2 |  |
| `HardcoreGovernor.review` | 68–165 |  | `HardcoreGovernor.count`, `HardcoreGovernor.rememberWater`, `HardcoreGovernor.vetoProposal`, `risk.js:assess`, `risk.js:fallBudget`, `veto.js:knockSources` |
| `HardcoreGovernor.veto` | 167–170 | 2 | `HardcoreGovernor.count` |
| `HardcoreGovernor.vetoProposal` | 173–285 | 1 | `HardcoreGovernor.crowdBelow`, `HardcoreGovernor.veto`, `HardcoreGovernor.vetoExposure`, `check`, `veto.js:attackVeto`, `veto.js:digVeto`, `veto.js:safeDirection` |
| `check` | 222–226 | 1 | `HardcoreGovernor.crowdBelow`, `veto.js:probeMove` |
| `HardcoreGovernor.vetoExposure` | 291–311 | 1 | `HardcoreGovernor.veto`, `seen`, `veto.js:probeMove` |
| `seen` | 296–296 | 1 | `terrain.js:clearLine` |
| `HardcoreGovernor.crowdBelow` | 317–323 | 2 |  |

## modules/hardcore-governor/src/index.js · 38 строк

_нет функций_

## modules/hardcore-governor/src/rescue.js · 818 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `bestFood` | 17–20 | 2 |  |
| `dist3` | 22–22 | 3 |  |
| `meleeThreats` | 25–38 | 6 |  |
| `archers` | 41–47 | 5 | `dist3` |
| `awayFrom` | 50–62 | 4 |  |
| `headroom` | 65–70 | 1 |  |
| `predictFall` | 76–101 | 2 | `terrain.js:dropBelow`, `terrain.js:fallDamage` |
| `clutch` | 106–117 |  | `predictFall`, `terrain.js:bucketAim` |
| `escapeLava` | 124–149 |  |  |
| `overlaps` | 151–151 | 2 |  |
| `boxHits` | 154–154 | 2 |  |
| `eyeOf` | 157–157 | 2 |  |
| `placeable` | 172–177 | 1 |  |
| `blockLineStep` | 187–235 | 3 | `boxHits`, `empty`, `eyeOf`, `inReach`, `occupied`, `placeable`, `terrain.js:walkLine` |
| `occupied` | 196–196 | 1 | `boxHits` |
| `inReach` | 197–197 | 1 |  |
| `empty` | 198–201 | 1 |  |
| `creeper` | 244–281 |  | `blockLineStep`, `canPillar`, `pillarPlan`, `stepPillar`, `veto.js:attackVeto`, `veto.js:safeDirection` |
| `columnFree` | 290–292 | 2 | `overlaps` |
| `pillarPlan` | 295–297 | 3 |  |
| `canPillar` | 299–302 | 3 | `columnFree`, `headroom` |
| `pillarExposed` | 308–318 | 2 | `eyeOf`, `terrain.js:clearLine` |
| `stepPillar` | 325–347 | 4 | `columnFree`, `overlaps` |
| `siege` | 350–352 | 1 | `archers`, `meleeThreats` |
| `besieged` | 358–365 | 2 | `archers` |
| `fortify` | 372–385 |  | `canPillar`, `meleeThreats`, `pillarExposed`, `pillarPlan`, `stepPillar` |
| `retreat` | 393–415 |  | `awayFrom`, `canPillar`, `meleeThreats`, `pillarExposed`, `pillarPlan`, `siege`, `stepPillar`, `veto.js:safeDirection` |
| `digTicksAt` | 447–450 | 1 |  |
| `bunkerNeed` | 457–469 | 2 | `digTicksAt` |
| `meleeEta` | 475–490 | 1 |  |
| `bunkerInTime` | 496–500 | 3 | `bunkerNeed`, `meleeEta` |
| `bunkerSite` | 503–513 | 2 |  |
| `stepBunker` | 522–569 | 1 | `archers`, `blockLineStep`, `bunkerInTime`, `dist3`, `hold` |
| `hold` | 572–575 | 1 |  |
| `coverExtra` | 578–578 | 2 | `archers` |
| `shelter` | 584–594 |  | `besieged`, `bunkerInTime`, `bunkerSite`, `coverExtra`, `stepBunker` |
| `breakaway` | 601–618 |  | `awayFrom`, `besieged`, `bunkerInTime`, `bunkerNeed`, `bunkerSite`, `coverExtra`, `veto.js:safeDirection` |
| `leaveShelter` | 624–634 |  | `stepUnbunker` |
| `stepUnbunker` | 636–644 | 1 | `stepPillar` |
| `perched` | 647–651 | 1 | `meleeThreats` |
| `cover` | 658–679 |  | `archers`, `awayFrom`, `blockLineStep`, `dist3`, `leaveEdge`, `perched`, `veto.js:safeDirection` |
| `airSteer` | 685–695 |  | `predictFall` |
| `holdFort` | 701–708 |  |  |
| `extinguish` | 711–727 |  |  |
| `eatAirborne` | 734–734 | 2 |  |
| `heal` | 737–754 |  | `awayFrom`, `bestFood`, `eatAirborne`, `meleeThreats`, `veto.js:safeDirection` |
| `leaveEdge` | 760–782 | 1 | `veto.js:knockMargin`, `veto.js:probeMove` |
| `routineEat` | 785–796 |  | `bestFood`, `eatAirborne`, `meleeThreats` |
| `reclaim` | 799–810 |  | `terrain.js:bucketAim` |
| `totem` | 813–817 |  |  |

## modules/hardcore-governor/src/risk.js · 208 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `scaleHard` | 73–75 | 1 |  |
| `afterArmor` | 78–82 | 1 |  |
| `explosionDamage` | 85–91 | 1 |  |
| `fallBudget` | 94–96 | 1 |  |
| `levelOf` | 98–101 | 1 |  |
| `predictLanding` | 104–113 | 1 | `terrain.js:dropBelow`, `terrain.js:fallDamage` |
| `dist2` | 115–115 | 1 |  |
| `dist3` | 116–116 | 1 |  |
| `assess` | 122–207 | 4 | `add`, `afterArmor`, `dist2`, `dist3`, `explosionDamage`, `levelOf`, `predictLanding`, `scaleHard`, `terrain.js:nearestCell` |
| `add` | 131–133 | 1 |  |

## modules/hardcore-governor/src/terrain.js · 334 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `fallDamage` | 12–14 | 4 |  |
| `dropBelow` | 21–32 | 3 |  |
| `supported` | 35–47 |  |  |
| `nearestCell` | 50–68 | 1 |  |
| `bodyIn` | 71–84 |  |  |
| `walkLine` | 90–127 | 3 |  |
| `clearLine` | 130–132 | 3 | `walkLine` |
| `bucketAim` | 156–178 | 4 | `clear` |
| `clear` | 157–157 | 1 | `walkLine` |
| `LocalMap.constructor` | 198–227 |  | `LocalMap.finish`, `LocalMap.raw` |
| `LocalMap.raw` | 230–252 | 1 | `dropBelow` |
| `LocalMap.finish` | 255–269 | 1 | `fallDamage` |
| `LocalMap.at` | 272–277 | 1 |  |
| `LocalMap.hazardDist` | 280–289 |  |  |
| `LocalMap.nearestHazard` | 292–301 |  |  |
| `LocalMap.bodyAt` | 309–332 |  | `LocalMap.at` |

## modules/hardcore-governor/src/veto.js · 237 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `turnOrder` | 19–24 | 1 |  |
| `knockMargin` | 36–60 | 2 |  |
| `probeMove` | 69–111 | 4 | `knockMargin` |
| `safeDirection` | 117–131 | 6 | `probeMove`, `turnOrder` |
| `knockSources` | 134–152 | 1 |  |
| `underFeet` | 155–159 | 1 |  |
| `digVeto` | 166–209 | 1 | `terrain.js:fallDamage`, `underFeet` |
| `attackVeto` | 220–236 | 2 |  |

## modules/hardcore-governor/test/adapter.test.mjs · 655 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `flat` | 21–26 | 2 |  |
| `driven` | 29–34 |  | `deploy-show.test.mjs:script` |
| `run` | 36–41 |  |  |
| `forwardOf` | 44–44 |  | `mineflayer.js:keysToMove` |
| `angleBetween` | 45–45 |  |  |
| `cls` | 48–48 | 1 | `mineflayer.js:blockClass` |
| `potion` | 85–85 |  |  |
| `set` | 92–98 |  |  |
| `inLava` | 135–144 |  | `flat` |
| `note` | 161–163 |  |  |
| `ent` | 266–269 |  |  |
| `moat` | 521–530 |  | `flat` |
| `planner` | 533–542 |  |  |

## modules/hardcore-governor/test/governor.test.mjs · 361 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `budget` | 35–35 |  |  |
| `terrain` | 38–45 |  |  |
| `snap` | 47–56 | 2 |  |
| `mob` | 59–59 | 1 |  |
| `world` | 62–67 |  |  |
| `drive` | 70–79 |  |  |
| `z` | 96–96 |  | `mob`, `snap` |
| `ctx` | 174–174 |  | `snap` |
| `q` | 357–357 |  |  |

## modules/hardcore-governor/test/sandbox.test.mjs · 218 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `flat` | 10–15 |  |  |
| `run` | 17–19 |  | `simbot.js:SimBot.action` |
| `shots` | 106–106 |  |  |

## modules/hardcore-governor/test/scenarios.test.mjs · 55 строк

_нет функций_

## modules/moderation/src/check.js · 309 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `rules` | 16–16 | 2 | `rules.js:compileRules` |
| `warmUp` | 35–48 | 1 | `rules`, `rules.js:expressions`, `scan` |
| `foldName` | 51–51 | 2 | `normalize.js:phrase`, `normalize.js:skeleton`, `normalize.js:tokens` |
| `nearMatch` | 61–122 | 1 | `search`, `wordAt` |
| `wordAt` | 77–86 | 1 |  |
| `search` | 89–112 | 1 |  |
| `hasTarget` | 125–132 | 1 |  |
| `scan` | 140–260 | 4 | `confOf`, `hasTarget`, `nearMatch`, `normalize.js:candidates`, `normalize.js:latinTwin`, `normalize.js:phrase`, `normalize.js:phraseSpan`, `normalize.js:phraseVariants`, `normalize.js:skeleton`, `normalize.js:tokens` +4 |
| `orig` | 148–148 | 1 |  |
| `push` | 151–156 | 1 |  |
| `confOf` | 157–157 | 1 |  |
| `foldNames` | 263–272 | 2 | `foldName` |
| `compileBanwords` | 283–303 | 3 | `esc`, `normalize.js:foldWord`, `normalize.js:phrase`, `normalize.js:skeleton`, `normalize.js:tokens`, `normalize.js:wildSource` |
| `esc` | 285–285 | 1 |  |
| `nameKey` | 306–306 | 5 | `foldName` |

## modules/moderation/src/classifier.js · 105 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `fenced` | 40–40 | 1 | `text.js:head` |
| `parseClassification` | 46–61 | 1 |  |
| `LlmClassifier.constructor` | 69–73 |  |  |
| `LlmClassifier.enabled` | 75–77 |  |  |
| `LlmClassifier.classify` | 83–99 |  | `fenced`, `parseClassification` |
| `LlmClassifier.stats` | 101–103 |  |  |

## modules/moderation/src/index.js · 14 строк

_нет функций_

## modules/moderation/src/moderator.js · 569 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `unique` | 59–59 | 3 |  |
| `touch` | 61–65 | 4 |  |
| `Moderator.constructor` | 81–107 |  | `Moderator.scan`, `check.js:compileBanwords`, `check.js:foldNames`, `check.js:warmUp`, `policy.js:effectivePolicy`, `unique` |
| `Moderator.scan` | 109–111 | 5 |  |
| `Moderator.name` | 119–135 |  | `bad`, `check.js:nameKey`, `hide`, `text.js:head`, `text.js:sanitizeName` |
| `hide` | 122–125 | 1 |  |
| `bad` | 132–132 | 1 | `Moderator.scan` |
| `Moderator.safeName` | 138–142 | 3 | `Moderator.scan`, `text.js:sanitizeName` |
| `Moderator.submit` | 153–181 |  | `Moderator.allowRate`, `Moderator.classify`, `Moderator.close`, `Moderator.count`, `Moderator.hold`, `Moderator.impersonationHits`, `Moderator.raidHits`, `Moderator.scan`, `Moderator.schedule`, `Moderator.strike` +4 |
| `Moderator.inline` | 188–198 |  | `Moderator.impersonationHits`, `Moderator.scan`, `policy.js:decide`, `render.js:render`, `text.js:head` |
| `Moderator.note` | 201–204 |  | `Moderator.journal` |
| `Moderator.impersonationHits` | 209–214 | 2 |  |
| `Moderator.raidHits` | 217–224 | 1 | `touch` |
| `Moderator.allowRate` | 226–232 | 1 | `touch` |
| `Moderator.count` | 234–236 | 2 |  |
| `Moderator.strike` | 239–252 | 2 | `Moderator.block`, `touch` |
| `Moderator.setState` | 257–263 | 5 | `Moderator.verdict` |
| `Moderator.classify` | 265–277 | 1 | `Moderator.onClassified`, `Moderator.setState`, `Moderator.track`, `Moderator.verdict` |
| `Moderator.onClassified` | 279–315 | 1 | `Moderator.close`, `Moderator.count`, `Moderator.hold`, `Moderator.onError`, `Moderator.schedule`, `Moderator.strike`, `policy.js:stricter`, `touch`, `unique` |
| `Moderator.onError` | 317–320 | 2 | `Moderator.close`, `Moderator.hold` |
| `Moderator.schedule` | 323–333 | 2 | `Moderator.close`, `Moderator.release`, `Moderator.setState`, `Moderator.track`, `Moderator.verdict`, `render.js:render` |
| `Moderator.hold` | 335–344 | 3 | `Moderator.notice`, `Moderator.setState`, `Moderator.track`, `Moderator.verdict` |
| `Moderator.release` | 350–359 | 3 | `Moderator.journal`, `Moderator.setState`, `Moderator.verdict` |
| `Moderator.close` | 362–372 | 9 | `Moderator.journal`, `Moderator.notice`, `Moderator.setState`, `Moderator.verdict` |
| `Moderator.track` | 375–381 | 3 | `Moderator.close` |
| `Moderator.notice` | 383–387 | 2 |  |
| `Moderator.verdict` | 394–409 | 7 |  |
| `Moderator.tick` | 414–425 |  | `Moderator.close`, `Moderator.onError`, `Moderator.release` |
| `Moderator.approve` | 430–441 |  | `Moderator.close`, `Moderator.release`, `render.js:render` |
| `Moderator.remove` | 444–450 |  | `Moderator.close` |
| `Moderator.block` | 456–471 | 1 | `Moderator.blocklist`, `Moderator.close`, `Moderator.journal`, `Moderator.safeName`, `check.js:nameKey` |
| `Moderator.unblock` | 474–483 |  | `Moderator.blocklist`, `Moderator.journal`, `check.js:nameKey` |
| `Moderator.isBlocked` | 485–487 |  | `check.js:nameKey` |
| `Moderator.journal` | 491–515 | 5 | `Moderator.safeName`, `render.js:redact`, `ring-buffer.js:pushCapped`, `unique` |
| `Moderator.queue` | 518–538 |  | `Moderator.safeName` |
| `Moderator.journalTail` | 540–543 |  |  |
| `Moderator.blocklist` | 545–547 | 2 |  |
| `Moderator.status` | 550–567 |  |  |

## modules/moderation/src/normalize.js · 392 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `fold1` | 66–73 | 1 |  |
| `skeleton` | 81–97 | 3 | `fold1` |
| `altsCyr` | 120–125 | 1 |  |
| `altsLat` | 127–132 | 1 |  |
| `letter` | 136–143 | 2 | `altsCyr`, `altsLat` |
| `expand` | 150–163 | 2 | `letter` |
| `squeeze` | 166–176 | 2 |  |
| `collapse` | 179–179 | 1 | `squeeze` |
| `wildForms` | 185–193 | 1 | `without` |
| `without` | 191–191 | 1 |  |
| `wildSource` | 199–203 | 2 |  |
| `foldWord` | 209–230 | 3 | `expand`, `letter`, `variants` |
| `variants` | 221–225 | 1 | `collapse`, `expand`, `wildForms` |
| `isUnit` | 234–234 | 1 |  |
| `tokens` | 241–267 | 3 | `isUnit` |
| `candidates` | 274–322 | 1 | `add`, `from`, `to` |
| `add` | 277–282 | 1 | `foldWord` |
| `from` | 284–284 | 1 |  |
| `to` | 285–285 | 1 |  |
| `phrase` | 329–358 | 3 | `foldWord` |
| `phraseVariants` | 361–363 | 1 | `squeeze` |
| `phraseSpan` | 366–375 | 1 |  |
| `latinTwin` | 381–388 | 1 |  |
| `foldPattern` | 391–391 | 1 |  |

## modules/moderation/src/numerals.js · 136 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `kindOf` | 42–42 | 1 |  |
| `progression` | 45–50 | 1 |  |
| `spokenNumbers` | 59–135 | 1 | `chunk`, `end`, `flush`, `kindOf`, `start` |
| `chunk` | 64–67 | 2 |  |
| `flush` | 68–71 | 2 | `chunk` |
| `end` | 72–79 | 1 | `flush`, `progression` |
| `start` | 80–80 | 1 |  |

## modules/moderation/src/policy.js · 201 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `parseAction` | 24–64 | 1 |  |
| `stricter` | 67–78 | 3 |  |
| `A` | 80–80 |  |  |
| `parseOverrides` | 132–144 | 4 | `parseAction` |
| `effectivePolicy` | 155–170 | 3 | `stricter` |
| `decide` | 180–200 | 4 | `stricter` |

## modules/moderation/src/render.js · 91 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `plain` | 14–14 | 2 |  |
| `mergeSpans` | 17–29 | 2 |  |
| `calm` | 32–41 | 1 |  |
| `render` | 49–68 | 5 | `calm`, `mergeSpans`, `plain`, `text.js:sanitizeText` |
| `redact` | 74–90 | 2 | `mark`, `mergeSpans`, `plain`, `text.js:sanitizeText` |
| `mark` | 80–80 | 1 |  |

## modules/moderation/src/rules.js · 567 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `src` | 70–70 | 3 | `normalize.js:foldPattern` |
| `word` | 71–71 |  | `src` |
| `phrase` | 72–72 |  | `src` |
| `raw` | 73–73 |  |  |
| `near` | 74–75 |  | `src` |
| `luhn` | 256–267 | 1 |  |
| `cardConf` | 269–269 |  | `luhn` |
| `phoneConf` | 271–271 |  |  |
| `compileRules` | 532–556 | 2 | `byLang`, `normalize.js:wildSource` |
| `any` | 548–548 | 1 |  |
| `byLang` | 549–554 | 1 | `any` |
| `expressions` | 559–566 | 1 |  |

## modules/moderation/test/moderator.test.mjs · 304 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `setup` | 9–30 |  |  |
| `flush` | 31–31 | 1 |  |
| `fakeClassifier` | 34–44 |  | `classify` |
| `classify` | 39–41 | 1 |  |
| `answer` | 123–126 |  | `flush` |

## modules/moderation/test/perf.test.mjs · 133 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `budget` | 13–13 |  |  |
| `fill` | 15–15 |  |  |
| `p99` | 45–56 |  |  |

## modules/moderation/test/policy.test.mjs · 192 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `atLeast` | 9–9 |  |  |
| `t` | 60–60 |  |  |
| `fake` | 165–172 |  | `complete` |
| `complete` | 167–170 | 1 |  |

## modules/moderation/test/rules.test.mjs · 415 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `check` | 11–14 |  |  |
| `act` | 15–15 |  |  |
| `one` | 281–281 |  |  |

## modules/perf.mjs · 32 строк

_нет функций_

## modules/show-service/harness/start.mjs · 122 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `RunningService.constructor` | 25–33 |  | `token.js:issueToken` |
| `RunningService.kind` | 36–38 |  |  |
| `RunningService.get` | 40–43 |  | `adapters.test.mjs:fetch` |
| `RunningService.link` | 46–48 | 1 |  |
| `RunningService.mode` | 51–53 |  |  |
| `RunningService.state` | 55–57 | 1 |  |
| `RunningService.ready` | 60–62 |  | `RunningService.link`, `RunningService.state` |
| `startBinary` | 66–105 | 1 | `persona.js:r`, `proc-sampler.mjs:ProcSampler.resolve` |
| `orphan` | 71–71 |  |  |
| `close` | 97–103 |  |  |
| `startNodeService` | 108–111 | 1 |  |
| `startService` | 118–121 | 6 | `startBinary`, `startNodeService` |

## modules/show-service/src/api.js · 415 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `statusForAck` | 46–66 | 1 |  |
| `send` | 68–78 | 7 |  |
| `readRaw` | 81–94 | 2 | `proc-sampler.mjs:ProcSampler.resolve` |
| `readBody` | 97–108 | 1 | `readRaw` |
| `RestApi.constructor` | 115–130 |  | `RestApi.table` |
| `RestApi.table` | 138–153 | 1 | `RestApi.control`, `RestApi.emulate`, `RestApi.eventsSince`, `RestApi.health`, `RestApi.moderation`, `RestApi.state`, `RestApi.webhook`, `send` |
| `webhookOff` | 139–139 |  |  |
| `moderationOff` | 140–140 |  |  |
| `RestApi.corsFor` | 155–167 | 1 |  |
| `RestApi.auth` | 170–178 | 1 |  |
| `RestApi.allow` | 181–190 | 3 |  |
| `RestApi.hookAllow` | 193–201 | 1 |  |
| `RestApi.health` | 204–215 | 2 |  |
| `RestApi.state` | 217–233 | 1 |  |
| `RestApi.fail` | 236–238 | 7 | `send` |
| `RestApi.limited` | 240–243 | 4 | `RestApi.fail` |
| `RestApi.bodyOf` | 246–251 | 3 | `RestApi.fail`, `readBody` |
| `RestApi.eventsSince` | 253–260 | 1 | `send` |
| `RestApi.control` | 263–281 | 1 | `RestApi.allow`, `RestApi.bodyOf`, `RestApi.fail`, `RestApi.limited`, `chaos-source.js:chaosForUpstream`, `send`, `statusForAck` |
| `RestApi.webhook` | 284–313 | 1 | `RestApi.fail`, `RestApi.hookAllow`, `RestApi.limited`, `readRaw`, `send`, `webhook.js:parseWebhook`, `webhook.js:verifyWebhook` |
| `RestApi.emulate` | 316–326 | 1 | `RestApi.allow`, `RestApi.bodyOf`, `RestApi.fail`, `RestApi.limited`, `send`, `webhook.js:parseWebhook`, `withIds` |
| `withIds` | 320–320 | 1 | `emulator.js:emulatedId` |
| `RestApi.moderation` | 329–341 | 1 | `RestApi.allow`, `RestApi.bodyOf`, `RestApi.limited`, `send` |
| `RestApi.dispatch` | 344–354 | 1 | `serviceError` |
| `serviceError` | 345–347 | 1 | `RestApi.fail` |
| `RestApi.handle` | 357–389 | 1 | `RestApi.auth`, `RestApi.corsFor`, `RestApi.dispatch`, `RestApi.fail` |
| `apiHandler` | 406–414 | 2 | `RestApi.health` |
| `handler` | 408–408 | 4 | `RestApi.handle` |

## modules/show-service/src/chaos-source.js · 33 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `isChaosSource` | 18–20 | 1 |  |
| `chaosForUpstream` | 27–32 | 2 | `isChaosSource` |

## modules/show-service/src/config.js · 361 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `int` | 84–90 | 5 |  |
| `flag` | 92–98 | 3 |  |
| `list` | 100–107 | 3 |  |
| `secretOk` | 109–111 | 3 |  |
| `upstreamFromEnv` | 114–124 | 2 | `secretOk`, `token.js:tokenRole` |
| `directorProcessFromEnv` | 130–132 |  | `directorFromEnv`, `upstreamFromEnv` |
| `configFromEnv` | 138–158 |  | `directorFromEnv`, `donationsFromEnv`, `int`, `list`, `platformsFromEnv`, `policy.js:effectivePolicy`, `secretOk`, `tokensFromEnv`, `upstreamFromEnv` |
| `num` | 160–166 | 1 |  |
| `filePath` | 168–172 | 2 |  |
| `platformsFromEnv` | 174–181 | 2 | `text.js:head` |
| `moderationFromEnv` | 187–228 | 1 | `filePath`, `flag`, `int`, `list`, `llm.js:clientFromEnv`, `num`, `platformsFromEnv`, `policy.js:parseOverrides`, `text.js:head` |
| `tokensFromEnv` | 231–243 | 1 | `int`, `list`, `token.js:isTokenId` |
| `ratesFromEnv` | 246–256 | 1 |  |
| `donationsFromEnv` | 258–294 | 1 | `banwordsFromEnv`, `filePath`, `flag`, `int`, `moderationFromEnv`, `ratesFromEnv`, `secretOk`, `text.js:head` |
| `banwordsFromEnv` | 297–308 | 1 | `check.js:compileBanwords` |
| `directorFromEnv` | 310–337 | 2 | `directorStyle`, `flag`, `int`, `llm.js:clientFromEnv`, `noLookFromEnv` |
| `directorStyle` | 339–343 | 1 |  |
| `noLookFromEnv` | 346–360 | 1 |  |

## modules/show-service/src/cpu-wait.js · 61 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `cpuWaitReader` | 20–60 | 1 | `fields` |
| `fields` | 28–32 | 1 |  |

## modules/show-service/src/director-host.js · 379 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `DirectorHost.constructor` | 60–92 |  | `DirectorHost.newLive` |
| `DirectorHost.newLive` | 95–111 | 2 |  |
| `DirectorHost.start` | 117–138 |  | `DirectorHost.personas`, `DirectorHost.state`, `DirectorHost.warm`, `cpu-wait.js:cpuWaitReader` |
| `tick` | 127–134 |  | `DirectorHost.loop` |
| `DirectorHost.stop` | 140–150 |  | `DirectorHost.deactivate` |
| `DirectorHost.warm` | 153–169 | 1 | `DirectorHost.fail` |
| `DirectorHost.fail` | 171–174 | 6 |  |
| `DirectorHost.onUpstream` | 177–179 |  |  |
| `DirectorHost.ready` | 181–183 | 1 |  |
| `DirectorHost.activate` | 185–191 | 1 |  |
| `DirectorHost.deactivate` | 193–201 | 2 | `DirectorHost.newLive`, `DirectorHost.state` |
| `DirectorHost.loop` | 204–226 | 1 | `DirectorHost.activate`, `DirectorHost.deactivate`, `DirectorHost.fail`, `DirectorHost.ready`, `DirectorHost.requestTerrain`, `DirectorHost.sendFrame`, `ring-buffer.js:pushCapped` |
| `DirectorHost.requestTerrain` | 228–249 | 1 | `DirectorHost.fail` |
| `DirectorHost.sendFrame` | 251–279 | 1 | `DirectorHost.fail`, `ring-buffer.js:pushCapped` |
| `DirectorHost.personas` | 285–319 | 1 | `DirectorHost.fail`, `ring-buffer.js:pushCapped` |
| `DirectorHost.state` | 321–325 | 3 | `DirectorHost.tune` |
| `DirectorHost.tune` | 331–344 | 1 | `DirectorHost.fail` |
| `DirectorHost.status` | 347–377 |  | `DirectorHost.state`, `tick-log.js:summary` |

## modules/show-service/src/director-process.js · 60 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `say` | 25–25 | 2 |  |
| `start` | 27–49 |  | `report`, `say` |
| `report` | 37–37 | 1 | `say` |

## modules/show-service/src/donation-host.js · 769 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `textStateOf` | 90–105 | 2 |  |
| `commandOnly` | 111–120 | 1 | `commands.js:parseCommand` |
| `worldText` | 123–125 | 2 |  |
| `botRisk` | 134–148 | 1 |  |
| `donationTitle` | 150–162 | 1 |  |
| `bump` | 164–164 | 6 |  |
| `intake` | 165–165 | 3 |  |
| `DonationHost.constructor` | 186–233 |  | `DonationHost.accept`, `DonationHost.makeModerator`, `intake` |
| `DonationHost.makeModerator` | 236–257 | 1 | `DonationHost.onModeration` |
| `DonationHost.start` | 259–262 |  | `DonationHost.loop` |
| `DonationHost.stop` | 264–268 |  |  |
| `DonationHost.time` | 271–273 | 6 |  |
| `DonationHost.pluginFlags` | 276–280 | 2 |  |
| `DonationHost.gate` | 283–289 | 5 | `DonationHost.pluginFlags` |
| `DonationHost.accept` | 299–321 | 1 | `DonationHost.drainBus`, `DonationHost.gate`, `DonationHost.loop`, `intake` |
| `DonationHost.rejected` | 324–326 |  | `bump`, `intake` |
| `DonationHost.drainBus` | 328–337 | 1 | `DonationHost.flushEvents`, `DonationHost.paid`, `DonationHost.time`, `events.js:isPaid` |
| `DonationHost.paid` | 343–368 | 2 | `DonationHost.dispatch`, `bump`, `textStateOf` |
| `DonationHost.dispatch` | 371–413 | 2 | `DonationHost.gate`, `DonationHost.publishDonation`, `bump`, `commandOnly`, `commands.js:hasFreeText`, `commands.js:parseCommand`, `worldText` |
| `DonationHost.settle` | 416–423 | 1 |  |
| `DonationHost.recover` | 430–468 | 1 | `DonationHost.flushEvents`, `DonationHost.paid`, `DonationHost.publishDonation`, `DonationHost.time`, `bump` |
| `DonationHost.onModeration` | 471–502 | 1 | `DonationHost.dispatch`, `DonationHost.flushEvents`, `DonationHost.publishText`, `DonationHost.time`, `bump`, `commands.js:parseCommand`, `textStateOf`, `worldText` |
| `DonationHost.publishText` | 505–510 | 1 |  |
| `DonationHost.loop` | 514–526 | 2 | `DonationHost.cancelAll`, `DonationHost.chaosAlive`, `DonationHost.flushEvents`, `DonationHost.gate`, `DonationHost.live`, `DonationHost.recover`, `DonationHost.send`, `DonationHost.time`, `botRisk` |
| `DonationHost.onMode` | 529–532 |  | `DonationHost.cancelAll`, `DonationHost.gate`, `DonationHost.live` |
| `DonationHost.live` | 534–536 | 2 |  |
| `DonationHost.cancelAll` | 538–542 | 2 | `DonationHost.flushEvents`, `DonationHost.time` |
| `DonationHost.chaosAlive` | 544–550 | 1 |  |
| `DonationHost.worldParams` | 553–567 | 1 | `DonationHost.worldLine` |
| `DonationHost.worldLine` | 570–573 | 2 | `text.js:isSafeText` |
| `DonationHost.send` | 575–585 | 1 | `DonationHost.onAck`, `DonationHost.worldParams` |
| `DonationHost.onAck` | 587–600 | 1 | `DonationHost.flushEvents`, `DonationHost.time`, `bump` |
| `DonationHost.owns` | 603–607 |  |  |
| `DonationHost.flushEvents` | 611–617 | 7 | `DonationHost.donationEvent`, `DonationHost.publishChaos`, `DonationHost.publishDonation`, `DonationHost.settle` |
| `DonationHost.donationEvent` | 619–638 | 1 | `donationTitle` |
| `DonationHost.publishDonation` | 640–645 | 3 | `ring-buffer.js:pushCapped` |
| `DonationHost.publishChaos` | 647–683 | 1 | `DonationHost.worldLine` |
| `DonationHost.moderationView` | 688–690 |  | `DonationHost.status` |
| `DonationHost.moderate` | 696–718 |  | `DonationHost.flushEvents`, `str`, `text.js:head` |
| `str` | 698–698 | 1 |  |
| `DonationHost.audit` | 726–741 | 1 |  |
| `DonationHost.status` | 743–767 | 1 | `DonationHost.audit`, `DonationHost.gate`, `DonationHost.pluginFlags` |

## modules/show-service/src/donation-ledger.js · 224 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `pickEvent` | 34–38 | 1 |  |
| `isEvent` | 41–45 | 1 |  |
| `DonationLedger.constructor` | 57–72 |  |  |
| `DonationLedger.fail` | 74–79 | 2 |  |
| `DonationLedger.load` | 85–131 |  | `DonationLedger.compact`, `DonationLedger.prune`, `DonationLedger.remember`, `isEvent` |
| `DonationLedger.remember` | 134–137 | 2 |  |
| `DonationLedger.prune` | 140–146 | 3 |  |
| `DonationLedger.compact` | 149–169 | 2 | `DonationLedger.fail`, `files.js:replaceFile` |
| `DonationLedger.append` | 171–186 | 3 | `DonationLedger.compact`, `DonationLedger.fail`, `DonationLedger.prune` |
| `DonationLedger.accepted` | 193–204 |  | `DonationLedger.append`, `DonationLedger.prune`, `DonationLedger.remember`, `pickEvent` |
| `DonationLedger.sent` | 207–212 |  | `DonationLedger.append` |
| `DonationLedger.done` | 215–218 |  | `DonationLedger.append` |
| `DonationLedger.status` | 220–222 |  |  |

## modules/show-service/src/env.js · 66 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `parseEnv` | 15–53 | 1 |  |
| `loadEnv` | 60–65 | 1 | `parseEnv` |

## modules/show-service/src/events.js · 36 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `EventLog.constructor` | 8–13 |  |  |
| `EventLog.push` | 15–19 | 1 | `ring-buffer.js:pushCapped` |
| `EventLog.since` | 25–34 |  | `EventLog.push` |

## modules/show-service/src/files.js · 21 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `replaceFile` | 6–20 | 2 |  |

## modules/show-service/src/index.js · 13 строк

_нет функций_

## modules/show-service/src/moderation-store.js · 110 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `ModerationStore.constructor` | 26–34 |  |  |
| `ModerationStore.fail` | 36–41 | 2 |  |
| `ModerationStore.loadBlocked` | 47–66 |  |  |
| `ModerationStore.saveBlocked` | 69–77 |  | `ModerationStore.fail`, `files.js:replaceFile` |
| `ModerationStore.journal` | 80–104 |  | `ModerationStore.fail` |
| `ModerationStore.status` | 106–108 |  |  |

## modules/show-service/src/revocation.js · 87 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `parseRevoked` | 16–29 | 1 | `token.js:isTokenId` |
| `RevocationList.constructor` | 39–48 |  |  |
| `RevocationList.has` | 50–52 | 1 |  |
| `RevocationList.refresh` | 55–81 |  | `RevocationList.has`, `parseRevoked` |
| `RevocationList.status` | 83–85 |  |  |

## modules/show-service/src/service.js · 336 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `notFound` | 44–49 | 1 |  |
| `ShowService.constructor` | 56–82 |  | `ShowService.makeApi`, `ShowService.makeDonations`, `ShowService.makeHub`, `ShowService.makeUpstream`, `ShowService.makeWs` |
| `ShowService.verify` | 84–89 | 2 | `token.js:verifyToken` |
| `ShowService.makeHub` | 91–115 | 1 | `ShowService.verify`, `chaos-source.js:chaosForUpstream` |
| `ShowService.makeUpstream` | 117–129 | 1 | `ShowService.onUpstream` |
| `ShowService.makeDonations` | 131–146 | 1 | `ShowService.publish` |
| `ShowService.makeApi` | 148–165 | 1 | `ShowService.verify`, `api.js:apiHandler` |
| `ShowService.makeWs` | 168–189 | 1 | `ShowService.flushSoon`, `donations-e2e.mjs:api`, `notFound`, `static.js:staticHandler` |
| `ShowService.onUpstream` | 193–211 | 1 | `ShowService.flushSoon`, `ShowService.forward`, `ShowService.mirrorMode` |
| `ShowService.forward` | 214–220 | 1 | `ShowService.publish` |
| `ShowService.mirrorMode` | 222–229 | 1 |  |
| `ShowService.publish` | 232–236 | 4 | `ShowService.flushSoon` |
| `ShowService.flushSoon` | 238–242 | 4 | `ShowService.flush` |
| `ShowService.flush` | 244–252 | 2 |  |
| `ShowService.pollRevoked` | 255–262 | 1 | `ShowService.flushSoon` |
| `ShowService.start` | 266–286 | 2 | `ShowService.flush`, `ShowService.logDonations`, `ShowService.pollRevoked`, `ShowService.startDirector` |
| `ShowService.startDirector` | 288–298 | 1 | `ShowService.publish`, `ShowService.start` |
| `ShowService.logDonations` | 300–307 | 1 | `yes` |
| `yes` | 301–301 | 1 |  |
| `ShowService.close` | 309–315 | 1 |  |
| `startShowService` | 326–333 |  | `ShowService.close`, `ShowService.publish`, `ShowService.start` |

## modules/show-service/src/static.js · 90 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `resolveStatic` | 27–42 | 1 |  |
| `staticHandler` | 48–68 | 1 | `resolveStatic`, `serve` |
| `serve` | 70–89 | 1 |  |

## modules/show-service/src/tick-log.js · 92 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `r3` | 17–17 | 2 |  |
| `summary` | 20–23 | 3 | `stats.js:percentile` |
| `TickLog.constructor` | 27–36 |  | `ring-buffer.js:pushCapped` |
| `TickLog.close` | 38–40 |  |  |
| `TickLog.add` | 43–45 |  | `ring-buffer.js:pushCapped` |
| `TickLog.last` | 48–50 | 4 |  |
| `TickLog.summary` | 53–55 |  | `TickLog.last`, `summary` |
| `TickLog.runSummary` | 58–60 |  | `TickLog.last`, `summary` |
| `TickLog.waits` | 63–66 |  | `TickLog.last`, `r3` |
| `TickLog.gcIn` | 69–73 | 1 |  |
| `TickLog.slowest` | 76–90 |  | `TickLog.gcIn`, `TickLog.last`, `r3` |

## modules/show-service/src/upstream.js · 128 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `Upstream.constructor` | 28–60 |  | `Upstream.mint`, `token.js:tokenRole` |
| `Upstream.mint` | 63–68 | 2 | `token.js:issueToken` |
| `Upstream.start` | 70–81 |  |  |
| `refresh` | 75–78 |  | `Upstream.mint` |
| `Upstream.stop` | 83–87 |  |  |
| `Upstream.state` | 89–91 |  |  |
| `Upstream.world` | 93–95 |  |  |
| `Upstream.open` | 97–99 |  |  |
| `Upstream.control` | 106–111 |  |  |
| `Upstream.status` | 114–126 |  |  |

## modules/show-service/test/api.test.mjs · 98 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `makeApi` | 12–35 |  | `api.js:apiHandler` |
| `call` | 38–55 |  | `api.js:handler`, `end`, `writeHead` |
| `writeHead` | 44–47 | 1 |  |
| `end` | 48–50 | 1 | `proc-sampler.mjs:ProcSampler.resolve` |

## modules/show-service/test/chaos-source.test.mjs · 26 строк

_нет функций_

## modules/show-service/test/config.test.mjs · 180 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `err` | 53–53 |  |  |

## modules/show-service/test/cpu-wait.test.mjs · 134 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `firstCpu` | 58–61 |  |  |
| `PROBE` | 65–65 |  |  |
| `median` | 88–91 |  |  |
| `run` | 118–118 |  |  |

## modules/show-service/test/director-host.test.mjs · 203 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `sleep` | 10–10 | 1 |  |
| `until` | 12–20 |  | `sleep` |
| `manualTimers` | 23–36 |  | `fire` |
| `fire` | 30–34 | 1 |  |
| `now` | 40–40 |  |  |
| `reply` | 43–43 |  |  |
| `flush` | 56–56 |  |  |
| `bareHost` | 125–137 |  |  |

## modules/show-service/test/donation-host.test.mjs · 641 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `don` | 15–15 |  | `events.js:normalize` |
| `fakeUpstream` | 17–32 | 1 | `control`, `setReply` |
| `reply` | 19–19 | 1 |  |
| `setReply` | 24–26 | 1 |  |
| `control` | 27–30 | 1 | `reply` |
| `makeHost` | 36–64 |  | `fakeUpstream`, `ledger` |
| `step` | 54–59 | 1 |  |
| `run` | 60–62 |  | `step` |
| `fakeClassifier` | 67–78 |  | `answer` |
| `answer` | 73–76 | 1 |  |
| `ledger` | 471–471 | 1 |  |
| `ledger` | 533–533 | 1 |  |

## modules/show-service/test/donation-ledger.test.mjs · 190 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `ev` | 9–9 |  |  |
| `lines` | 10–11 |  |  |
| `withDir` | 17–24 |  |  |

## modules/show-service/test/fixtures/fake-paper.mjs · 142 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `b64` | 9–9 | 1 |  |
| `slice` | 12–26 | 1 | `b64` |
| `fakePaper` | 33–141 | 1 | `close`, `frame`, `server.js:startBridgeServer`, `slice` |
| `frame` | 36–76 | 1 |  |
| `close` | 136–139 | 1 |  |

## modules/show-service/test/memory.test.mjs · 66 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `rssMiB` | 24–24 |  |  |
| `plugin` | 27–46 |  | `step` |
| `step` | 30–39 | 1 | `two` |
| `two` | 32–32 | 1 |  |

## modules/show-service/test/revocation.test.mjs · 70 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `fakeFs` | 12–33 |  | `readFileSync`, `remove`, `statSync`, `write` |
| `write` | 16–18 | 1 |  |
| `remove` | 19–21 | 1 |  |
| `statSync` | 22–26 | 1 |  |
| `readFileSync` | 27–31 | 1 |  |

## modules/show-service/test/service-director.test.mjs · 301 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `budget` | 20–20 |  |  |
| `sleep` | 25–25 | 1 |  |
| `until` | 27–35 | 1 | `sleep` |
| `settings` | 37–47 | 1 |  |
| `startPair` | 50–93 |  | `close`, `director`, `fake-paper.mjs:fakePaper`, `settings`, `start.mjs:startService`, `token.js:issueToken`, `until` |
| `director` | 66–66 | 2 |  |
| `close` | 67–72 | 1 |  |
| `ready` | 73–73 |  | `director` |
| `alive` | 96–96 |  |  |
| `cards` | 119–119 |  |  |

## modules/show-service/test/service-donations.test.mjs · 518 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `sleep` | 20–20 | 2 |  |
| `until` | 21–29 | 3 | `sleep` |
| `fakePlugin` | 31–65 |  | `close`, `server.js:startBridgeServer` |
| `close` | 60–63 | 1 |  |
| `settings` | 68–75 |  |  |
| `tokens` | 80–84 |  | `token` |
| `token` | 82–82 | 1 |  |
| `rest` | 87–94 |  | `call` |
| `call` | 88–92 | 1 | `adapters.test.mjs:fetch` |
| `watcher` | 97–103 |  |  |
| `of` | 101–101 |  |  |
| `byVasya` | 142–142 |  |  |
| `executed` | 148–148 |  |  |
| `byGena` | 173–173 |  |  |
| `donations` | 248–248 |  |  |
| `off` | 291–291 | 1 |  |
| `raw` | 306–306 |  | `adapters.test.mjs:fetch` |
| `rejected` | 315–315 |  |  |
| `da` | 335–335 | 1 |  |
| `subscribed` | 336–336 |  | `da`, `until` |
| `arrived` | 337–337 |  | `until` |
| `lost` | 361–361 |  |  |
| `da` | 393–393 | 1 |  |
| `fakeLlm` | 409–427 |  |  |
| `close` | 422–425 | 1 |  |
| `verdict` | 430–430 |  |  |
| `donate` | 456–465 |  | `sleep`, `until` |
| `moderation` | 500–500 |  |  |

## modules/show-service/test/service-wire.test.mjs · 227 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `token` | 16–16 |  | `token.js:issueToken` |
| `withService` | 19–34 |  | `start.mjs:startService` |
| `open` | 28–28 | 1 | `raw-client.mjs:rawClient` |
| `until` | 36–42 | 1 |  |
| `closedWith` | 45–51 |  | `until` |
| `status` | 55–59 |  | `open` |
| `message` | 85–85 |  | `protocol.js:encode` |
| `masked` | 97–97 |  | `ws-server.js:encodeFrame` |
| `flip` | 98–101 |  |  |
| `call` | 146–150 | 1 | `adapters.test.mjs:fetch` |
| `mode` | 151–151 |  | `call` |
| `start` | 159–162 |  |  |

## modules/show-service/test/service.test.mjs · 380 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `sleep` | 14–14 | 1 |  |
| `until` | 16–24 | 1 | `sleep` |
| `fakePlugin` | 27–60 | 1 | `close`, `server.js:startBridgeServer` |
| `close` | 55–58 | 1 |  |
| `tokens` | 62–71 |  |  |
| `startPair` | 73–78 |  | `fakePlugin`, `start.mjs:startService`, `until` |
| `get` | 80–80 |  | `adapters.test.mjs:fetch` |
| `post` | 81–82 |  | `adapters.test.mjs:fetch` |
| `linked` | 288–288 |  |  |

## modules/show-service/test/tick-log.test.mjs · 80 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `rec` | 8–8 |  |  |

## modules/stream-overlay/overlay-main.js · 234 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `num` | 27–30 |  |  |
| `frame` | 119–140 |  |  |
| `startBench` | 157–233 |  | `delta`, `sent` |
| `sent` | 180–180 | 1 |  |
| `delta` | 186–186 | 1 |  |

## modules/stream-overlay/src/boards.js · 225 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `reasonTitle` | 30–30 | 1 |  |
| `ChaosBoard.constructor` | 43–56 |  |  |
| `ChaosBoard.lost` | 58–60 |  |  |
| `ChaosBoard.apply` | 66–103 |  | `orderNumber` |
| `ChaosBoard.applyPool` | 106–115 |  |  |
| `ChaosBoard.syncPools` | 118–132 |  |  |
| `ChaosBoard.update` | 135–139 |  |  |
| `ChaosBoard.rows` | 142–145 |  |  |
| `ChaosBoard.statusText` | 148–169 |  | `reasonTitle` |
| `orderNumber` | 173–176 | 1 |  |
| `VoteBoard.constructor` | 183–189 |  |  |
| `VoteBoard.apply` | 192–209 |  |  |
| `VoteBoard.update` | 211–216 |  |  |
| `VoteBoard.left` | 219–223 |  |  |

## modules/stream-overlay/src/bridge-feed.js · 336 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `str` | 68–72 | 5 |  |
| `num` | 74–76 | 1 |  |
| `isObj` | 78–78 | 3 |  |
| `listText` | 81–84 | 1 | `str` |
| `detail` | 87–99 | 1 | `isObj`, `str` |
| `targetOf` | 101–104 | 1 | `isObj`, `str` |
| `BridgeFeed.constructor` | 107–119 |  |  |
| `BridgeFeed.apply` | 127–246 |  | `BridgeFeed.chaos`, `BridgeFeed.hudEvent`, `BridgeFeed.modeEvent`, `isObj`, `listText`, `num`, `str` |
| `BridgeFeed.chaos` | 248–292 | 1 | `BridgeFeed.closeOrder`, `detail`, `str`, `targetOf` |
| `BridgeFeed.closeOrder` | 294–297 | 1 |  |
| `BridgeFeed.modeEvent` | 299–303 | 1 |  |
| `BridgeFeed.hudEvent` | 305–308 | 1 |  |
| `BridgeFeed.entities` | 315–334 |  |  |

## modules/stream-overlay/src/live-worker.js · 77 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `start` | 32–59 |  | `stop` |
| `stop` | 61–66 | 1 |  |
| `step` | 68–76 |  | `pipeline.js:encodeSnapshot` |

## modules/stream-overlay/src/overlay-renderer.js · 759 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `makeCanvas` | 50–56 | 4 |  |
| `CachedLayer.constructor` | 60–65 |  | `makeCanvas` |
| `CachedLayer.ensure` | 67–74 | 10 |  |
| `roundRect` | 77–85 | 4 |  |
| `panel` | 87–94 | 9 | `roundRect` |
| `fit` | 97–97 | 8 | `widgets.js:fitText` |
| `aiPill` | 100–110 | 2 | `roundRect` |
| `OverlayRenderer.constructor` | 119–159 |  | `OverlayRenderer.makeMobSprite`, `OverlayRenderer.setKinds`, `OverlayRenderer.warmFonts` |
| `OverlayRenderer.warmFonts` | 162–172 | 1 | `makeCanvas` |
| `OverlayRenderer.setKinds` | 175–178 | 1 | `OverlayRenderer.makeMobSprite` |
| `OverlayRenderer.makeMobSprite` | 180–191 | 2 | `makeCanvas` |
| `OverlayRenderer.applyEvent` | 198–255 |  |  |
| `OverlayRenderer.render` | 262–278 |  | `OverlayRenderer.drawBoard`, `OverlayRenderer.drawCard`, `OverlayRenderer.drawCounter`, `OverlayRenderer.drawDonations`, `OverlayRenderer.drawHud`, `OverlayRenderer.drawLog`, `OverlayRenderer.drawMenace`, `OverlayRenderer.drawRadar`, `OverlayRenderer.drawTaunt`, `OverlayRenderer.drawThreat` +1 |
| `OverlayRenderer.drawHud` | 280–312 | 1 | `CachedLayer.ensure`, `bar`, `fit`, `panel` |
| `bar` | 287–297 | 1 |  |
| `OverlayRenderer.drawMenace` | 314–334 | 1 | `CachedLayer.ensure`, `roundRect`, `widgets.js:menacePhase`, `widgets.js:smooth` |
| `OverlayRenderer.drawThreat` | 337–367 | 1 | `CachedLayer.ensure`, `fit`, `panel`, `widgets.js:smooth` |
| `OverlayRenderer.drawBoard` | 370–460 | 1 | `CachedLayer.ensure`, `fit`, `panel`, `used`, `widgets.js:formatMoney` |
| `used` | 385–385 | 1 |  |
| `OverlayRenderer.drawVote` | 463–506 | 1 | `CachedLayer.ensure`, `panel` |
| `OverlayRenderer.drawTaunt` | 509–528 | 1 | `CachedLayer.ensure`, `fit`, `panel` |
| `OverlayRenderer.drawRadar` | 530–588 | 1 | `CachedLayer.ensure`, `OverlayRenderer.ring` |
| `OverlayRenderer.ring` | 590–596 | 1 |  |
| `OverlayRenderer.donationCard` | 598–651 | 1 | `fit`, `makeCanvas`, `panel`, `widgets.js:formatMoney`, `widgets.js:wrapText` |
| `OverlayRenderer.drawDonations` | 653–673 | 1 | `OverlayRenderer.donationCard`, `widgets.js:smooth` |
| `OverlayRenderer.drawCard` | 675–703 | 1 | `CachedLayer.ensure`, `aiPill`, `fit`, `panel`, `widgets.js:wrapText` |
| `OverlayRenderer.drawLog` | 705–720 | 1 | `CachedLayer.ensure`, `fit`, `panel` |
| `OverlayRenderer.drawCounter` | 722–757 | 1 | `CachedLayer.ensure`, `aiPill`, `fit`, `panel`, `roundRect` |

## modules/stream-overlay/src/sandbox-feed.js · 335 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `donationTitle` | 62–76 | 1 |  |
| `SandboxFeed.constructor` | 83–93 |  |  |
| `SandboxFeed.tick` | 95–97 |  |  |
| `SandboxFeed.done` | 99–101 |  |  |
| `SandboxFeed.sync` | 108–114 |  |  |
| `SandboxFeed.step` | 120–143 |  | `SandboxFeed.cards`, `SandboxFeed.chaosEvent`, `SandboxFeed.directorEvent`, `SandboxFeed.hud`, `SandboxFeed.threat` |
| `SandboxFeed.chaosEvent` | 145–182 | 1 | `SandboxFeed.personaLine`, `donationTitle` |
| `SandboxFeed.directorEvent` | 184–207 | 1 |  |
| `SandboxFeed.personaLine` | 210–219 | 1 | `SandboxFeed.card` |
| `SandboxFeed.cards` | 222–242 | 1 | `SandboxFeed.card`, `SandboxFeed.pickFocus` |
| `SandboxFeed.pickFocus` | 245–253 | 1 |  |
| `SandboxFeed.card` | 255–275 | 2 |  |
| `SandboxFeed.hud` | 277–295 | 1 |  |
| `SandboxFeed.threat` | 297–307 | 1 |  |
| `SandboxFeed.entities` | 313–333 |  |  |

## modules/stream-overlay/src/sim-worker.js · 78 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `start` | 29–43 |  |  |
| `step` | 45–77 |  | `pipeline.js:encodeSnapshot` |

## modules/stream-overlay/src/stress-sim.js · 168 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `StressSim.constructor` | 35–46 |  | `StressSim.spawnMob` |
| `StressSim.spawnMob` | 48–65 | 2 |  |
| `StressSim.step` | 68–130 |  | `StressSim.makeDonation`, `StressSim.spawnMob`, `poisson` |
| `StressSim.makeDonation` | 132–147 | 1 |  |
| `StressSim.entities` | 150–154 |  |  |
| `poisson` | 158–167 | 1 |  |

## modules/stream-overlay/src/widgets.js · 203 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `DonationQueue.constructor` | 18–34 |  |  |
| `DonationQueue.push` | 36–40 | 3 |  |
| `DonationQueue.pendingCount` | 43–47 |  |  |
| `DonationQueue.pendingTexts` | 50–54 | 2 |  |
| `DonationQueue.update` | 57–72 |  | `DonationQueue.aggregate`, `DonationQueue.dwell`, `DonationQueue.pendingTexts`, `DonationQueue.push`, `DonationQueue.trimTexts` |
| `DonationQueue.dwell` | 75–77 | 1 |  |
| `DonationQueue.aggregate` | 80–95 | 1 | `DonationQueue.push`, `mergeIntoSummary` |
| `DonationQueue.trimTexts` | 98–106 | 1 | `DonationQueue.pendingTexts` |
| `DonationQueue.phase` | 109–114 |  | `easeOutCubic` |
| `mergeIntoSummary` | 117–135 | 1 |  |
| `formatMoney` | 140–143 | 2 |  |
| `easeOutCubic` | 145–145 | 1 |  |
| `wrapText` | 151–171 | 2 | `DonationQueue.push` |
| `fitText` | 177–188 | 1 |  |
| `smooth` | 191–194 | 3 |  |
| `menacePhase` | 197–202 | 1 |  |

## modules/stream-overlay/test/boards.test.mjs · 103 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `order` | 5–5 |  |  |

## modules/stream-overlay/test/bridge-feed.test.mjs · 161 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `msg` | 7–7 |  |  |
| `feed` | 43–45 |  |  |
| `feed` | 116–118 |  |  |

## modules/stream-overlay/test/overlay.test.mjs · 156 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `measure` | 121–121 |  |  |
| `measure` | 141–144 |  |  |

## modules/stream-overlay/test/sandbox-feed.test.mjs · 163 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `runFeed` | 11–43 |  |  |
| `h` | 143–143 |  |  |

## modules/telemetry/src/frame-profiler.js · 194 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `FrameProfiler.constructor` | 30–36 |  | `FrameProfiler.reset` |
| `FrameProfiler.reset` | 38–56 | 1 |  |
| `FrameProfiler.logFreeze` | 58–60 | 2 |  |
| `FrameProfiler.markGap` | 66–71 |  |  |
| `FrameProfiler.beginFrame` | 74–92 |  | `FrameProfiler.logFreeze` |
| `FrameProfiler.endFrame` | 95–108 |  | `FrameProfiler.logFreeze` |
| `FrameProfiler.summary` | 111–129 |  | `pick`, `round`, `stats.js:summarize` |
| `FrameProfiler.check` | 136–144 |  | `round`, `summary` |
| `EventLoopMonitor.constructor` | 152–160 |  |  |
| `EventLoopMonitor.start` | 162–174 |  |  |
| `tick` | 165–172 |  |  |
| `EventLoopMonitor.stop` | 176–179 |  |  |
| `EventLoopMonitor.summary` | 181–184 |  | `round`, `stats.js:summarize` |
| `pick` | 187–189 | 1 | `round` |
| `round` | 191–193 | 4 |  |

## modules/telemetry/src/index.js · 3 строк

_нет функций_

## modules/telemetry/src/pipeline.js · 207 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `RafBatcher.constructor` | 17–31 |  | `RafBatcher.flush` |
| `RafBatcher.put` | 33–37 |  | `RafBatcher.arm` |
| `RafBatcher.append` | 39–48 |  | `Interpolator.push`, `RafBatcher.arm` |
| `RafBatcher.arm` | 50–54 | 2 |  |
| `RafBatcher.flush` | 56–73 | 1 |  |
| `encodeSnapshot` | 94–112 | 2 |  |
| `decodeSnapshot` | 114–131 |  |  |
| `Interpolator.constructor` | 138–147 |  |  |
| `Interpolator.push` | 149–165 | 1 |  |
| `Interpolator.reset` | 168–171 |  |  |
| `Interpolator.sample` | 174–197 |  | `lerpAngle` |
| `lerpAngle` | 201–206 | 1 |  |

## modules/telemetry/test/telemetry.test.mjs · 237 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `fakeClock` | 6–9 | 1 |  |
| `run` | 49–55 |  |  |
| `frame` | 69–74 |  |  |
| `run` | 91–100 |  | `fakeClock` |
| `run` | 110–117 |  |  |

## modules/warden-killer/adapter/dig-fix.js · 98 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `itemComponent` | 22–24 | 2 |  |
| `fromComponentData` | 27–30 | 1 |  |
| `enchantList` | 39–52 | 2 | `fromComponentData`, `itemComponent` |
| `digTimeFixed` | 55–70 | 1 | `enchantList` |
| `isDigTimeFixed` | 73–75 |  |  |
| `fixDigTime` | 83–97 | 1 | `digTime` |
| `digTime` | 87–89 | 1 |  |
| `fixed` | 87–89 |  | `digTimeFixed` |

## modules/warden-killer/adapter/mineflayer.js · 665 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `poseOf` | 40–46 | 3 |  |
| `blockType` | 70–84 | 2 |  |
| `simItem` | 91–98 | 2 | `dig-fix.js:itemComponent` |
| `enchantLevel` | 104–107 | 2 | `dig-fix.js:enchantList` |
| `countInventory` | 113–122 | 7 | `add` |
| `add` | 115–118 | 1 | `simItem` |
| `readLoadout` | 125–152 | 1 | `countInventory`, `enchantLevel` |
| `yawAlong` | 155–157 | 2 |  |
| `moveKeys` | 163–170 | 2 |  |
| `WardenAdapter.constructor` | 196–230 |  | `WardenAdapter.blockUpdate`, `WardenAdapter.entityStatus`, `WardenAdapter.tick` |
| `WardenAdapter.findWarden` | 232–240 | 1 |  |
| `WardenAdapter.typeAt` | 243–254 | 1 | `blockType` |
| `WardenAdapter.snapshot` | 257–311 | 1 | `WardenAdapter.typeAt` |
| `WardenAdapter.start` | 314–329 |  | `WardenAdapter.findWarden`, `WardenAdapter.observe`, `WardenAdapter.snapshot`, `dig-fix.js:fixDigTime`, `readLoadout` |
| `WardenAdapter.stop` | 331–343 |  |  |
| `WardenAdapter.rebindWarden` | 349–353 |  |  |
| `WardenAdapter.timing` | 359–373 |  | `q` |
| `q` | 362–371 | 2 |  |
| `WardenAdapter.entityStatus` | 375–379 | 1 |  |
| `WardenAdapter.blockUpdate` | 381–392 | 1 | `blockType` |
| `WardenAdapter.observe` | 394–450 | 2 | `countInventory`, `poseOf` |
| `WardenAdapter.tick` | 453–481 | 1 | `WardenAdapter.apply`, `WardenAdapter.observe` |
| `WardenAdapter.hold` | 484–497 | 4 | `match` |
| `match` | 486–486 | 2 | `simItem` |
| `WardenAdapter.apply` | 499–533 | 1 | `WardenAdapter.applyDig`, `WardenAdapter.applyUse`, `WardenAdapter.hold`, `WardenAdapter.place`, `countInventory`, `moveKeys`, `yawAlong` |
| `WardenAdapter.applyUse` | 536–572 | 1 | `WardenAdapter.hold`, `countInventory` |
| `WardenAdapter.place` | 575–593 | 1 | `WardenAdapter.hold` |
| `WardenAdapter.canDig` | 599–607 | 1 | `voxel.js:blockTargetable`, `voxel.js:pointBlockDist` |
| `WardenAdapter.applyDig` | 616–663 | 1 | `WardenAdapter.canDig`, `WardenAdapter.hold` |

## modules/warden-killer/adapter/protocol-fix.js · 130 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `potionContentsFields` | 29–37 | 2 |  |
| `patchPotionContents` | 40–47 | 1 | `potionContentsFields` |
| `patchMinecraftData` | 55–63 | 1 | `patchPotionContents` |
| `varint` | 65–74 |  |  |
| `mappingKey` | 77–81 | 1 |  |
| `potionSetSlotPacket` | 87–109 | 1 | `mappingKey` |
| `potionWireCheck` | 116–129 | 1 | `potionSetSlotPacket` |

## modules/warden-killer/adapter/simbot.js · 500 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `Vec3.constructor` | 47–51 |  |  |
| `Vec3.distanceTo` | 52–54 |  |  |
| `Vec3.plus` | 55–57 | 1 |  |
| `Vec3.offset` | 58–60 |  |  |
| `Vec3.floored` | 61–63 |  |  |
| `Vec3.equals` | 64–66 |  |  |
| `Vec3.toString` | 67–69 |  |  |
| `stateOf` | 88–92 | 1 |  |
| `item` | 94–96 | 1 |  |
| `enchants` | 98–98 | 2 |  |
| `SimBot.constructor` | 110–157 |  | `SimBot.columnLoaded`, `SimBot.pushWarden`, `SimBot.showWarden`, `SimBot.stateAt`, `SimBot.syncInventory`, `SimBot.syncPlayer`, `body.js:Body.tickPlayer` |
| `SimBot.heldItem` | 159–161 |  |  |
| `SimBot.columnLoaded` | 164–170 | 2 |  |
| `SimBot.stateAt` | 172–180 | 2 | `SimBot.columnLoaded`, `stateOf` |
| `SimBot.blockAt` | 182–186 | 1 | `SimBot.stateAt` |
| `SimBot.setControlState` | 189–191 |  |  |
| `SimBot.clearControlStates` | 193–195 |  |  |
| `SimBot.look` | 197–203 |  |  |
| `SimBot.setQuickBarSlot` | 205–207 |  |  |
| `SimBot.equip` | 209–213 |  |  |
| `SimBot.activateItem` | 215–224 |  |  |
| `SimBot.deactivateItem` | 226–229 |  |  |
| `SimBot._placeBlockWithOptions` | 231–238 |  | `Vec3.plus` |
| `SimBot.dig` | 240–249 |  | `SimBot.stopDigging` |
| `SimBot.stopDigging` | 251–257 | 1 |  |
| `SimBot.tick` | 261–277 | 1 | `SimBot.action`, `SimBot.afterStep`, `SimBot.showWarden`, `SimBot.tickEquips` |
| `SimBot.tickEquips` | 281–296 | 1 | `SimBot.syncInventory` |
| `SimBot.action` | 299–322 | 2 |  |
| `SimBot.afterStep` | 324–360 | 1 | `SimBot.blockAt`, `SimBot.pushWarden`, `SimBot.showWarden`, `SimBot.syncInventory`, `SimBot.syncPlayer` |
| `SimBot.syncPlayer` | 362–377 | 2 |  |
| `SimBot.syncInventory` | 380–415 | 3 | `SimBot.make`, `SimBot.makeKind`, `enchants` |
| `SimBot.makeKind` | 417–423 | 1 | `SimBot.make`, `enchants` |
| `SimBot.make` | 425–429 | 2 | `item` |
| `SimBot.pushWarden` | 432–449 | 2 |  |
| `SimBot.showWarden` | 452–482 | 3 |  |
| `runAdapterEpisode` | 489–499 | 1 | `SimBot.tick`, `sim.js:summarize` |

## modules/warden-killer/src/arena.js · 391 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `smooth` | 17–19 | 1 |  |
| `valueNoise` | 22–40 | 1 | `smooth` |
| `fillBox` | 42–44 | 5 |  |
| `ArenaBuilder.constructor` | 62–86 |  | `fillBox`, `valueNoise` |
| `ArenaBuilder.build` | 89–103 | 1 | `ArenaBuilder.botSpot`, `ArenaBuilder.carveCave`, `ArenaBuilder.chamber`, `ArenaBuilder.house`, `ArenaBuilder.plaza`, `ArenaBuilder.scatter`, `ArenaBuilder.sculkPatches`, `ArenaBuilder.tower`, `ArenaBuilder.walkway`, `spawnWarden` |
| `ArenaBuilder.col` | 105–107 | 12 |  |
| `ArenaBuilder.inside` | 110–112 | 5 | `ArenaBuilder.col` |
| `ArenaBuilder.scatter` | 115–117 | 1 |  |
| `ArenaBuilder.free` | 120–123 | 3 | `ArenaBuilder.col`, `ArenaBuilder.inside` |
| `ArenaBuilder.mark` | 125–127 | 3 | `ArenaBuilder.col` |
| `ArenaBuilder.maxFloor` | 129–133 | 3 | `ArenaBuilder.col` |
| `ArenaBuilder.minCeil` | 135–139 | 3 | `ArenaBuilder.col` |
| `ArenaBuilder.carveCave` | 142–158 | 1 | `ArenaBuilder.col`, `fillBox` |
| `ArenaBuilder.plaza` | 161–180 | 1 | `ArenaBuilder.col`, `ArenaBuilder.inside` |
| `ArenaBuilder.footprint` | 183–187 | 3 |  |
| `ArenaBuilder.house` | 190–214 | 1 | `ArenaBuilder.col`, `ArenaBuilder.door`, `ArenaBuilder.footprint`, `ArenaBuilder.free`, `ArenaBuilder.mark`, `ArenaBuilder.maxFloor`, `ArenaBuilder.minCeil` |
| `ArenaBuilder.door` | 216–232 | 1 |  |
| `ArenaBuilder.tower` | 235–247 | 1 | `ArenaBuilder.footprint`, `ArenaBuilder.free`, `ArenaBuilder.mark`, `ArenaBuilder.maxFloor`, `ArenaBuilder.minCeil`, `fillBox` |
| `ArenaBuilder.walkway` | 250–272 | 1 | `ArenaBuilder.col`, `ArenaBuilder.footprint`, `ArenaBuilder.free`, `ArenaBuilder.mark`, `ArenaBuilder.maxFloor`, `ArenaBuilder.minCeil`, `fillBox` |
| `ArenaBuilder.chamber` | 275–298 | 1 | `ArenaBuilder.col`, `ArenaBuilder.wallFrom`, `fillBox` |
| `ArenaBuilder.wallFrom` | 301–316 | 1 | `ArenaBuilder.inside` |
| `ArenaBuilder.sculkPatches` | 319–328 | 1 | `ArenaBuilder.col`, `ArenaBuilder.inside` |
| `ArenaBuilder.botSpot` | 331–351 | 1 | `ArenaBuilder.col`, `ArenaBuilder.inside` |
| `generateArena` | 359–365 | 3 | `ArenaBuilder.build` |
| `spawnWarden` | 368–390 | 1 |  |

## modules/warden-killer/src/ballistics.js · 131 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `yawTo` | 11–13 | 2 |  |
| `heightAtRange` | 19–38 | 2 |  |
| `solvePitch` | 45–62 | 2 | `f`, `heightAtRange` |
| `f` | 48–51 | 1 | `heightAtRange` |
| `traceShot` | 68–90 | 4 | `voxel.js:segmentBoxT` |
| `aimAt` | 96–130 | 1 | `solvePitch`, `traceShot`, `yawTo` |

## modules/warden-killer/src/body.js · 246 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `Body.constructor` | 16–32 |  |  |
| `Body.box` | 34–36 | 3 | `voxel.js:entityBox` |
| `Body.supported` | 39–42 |  | `Body.box` |
| `Body.collideMove` | 45–65 | 1 | `Body.box` |
| `Body.move` | 71–122 | 1 | `Body.backOffFromEdge`, `Body.collideMove` |
| `Body.backOffFromEdge` | 125–150 | 1 | `Body.box`, `noSupport` |
| `noSupport` | 129–130 | 1 |  |
| `Body.tickPlayer` | 158–198 | 2 | `Body.integrate` |
| `Body.tickMob` | 204–223 |  | `Body.integrate` |
| `Body.integrate` | 226–239 | 2 | `Body.move` |
| `Body.tickPassive` | 242–244 |  | `Body.tickPlayer` |

## modules/warden-killer/src/controller.js · 1333 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `clampParams` | 54–63 | 5 |  |
| `byScore` | 122–122 | 1 |  |
| `throwVel` | 154–156 | 3 |  |
| `dist3` | 158–160 | 2 |  |
| `WardenController.constructor` | 167–219 |  |  |
| `WardenController.planSummary` | 221–230 |  |  |
| `WardenController.tick` | 233–276 |  | `WardenController.shouldTrip`, `WardenController.startTrip`, `WardenController.tickAnalyze`, `WardenController.tickEngage`, `WardenController.tickGoto`, `WardenController.tickPillar`, `WardenController.tickTrip`, `WardenController.tickTunnel`, `WardenController.tickVerify` |
| `WardenController.wardenBusy` | 278–280 | 5 |  |
| `WardenController.hears` | 283–285 | 5 | `dist3` |
| `WardenController.needStealth` | 287–291 | 5 | `WardenController.hears`, `WardenController.wardenBusy` |
| `WardenController.siteCenter` | 294–298 | 2 |  |
| `WardenController.tickAnalyze` | 301–306 | 1 | `WardenController.needStealth`, `WardenController.startVerify` |
| `WardenController.startVerify` | 313–319 | 1 | `WardenController.score` |
| `WardenController.lineCheck` | 326–341 | 1 | `byScore` |
| `WardenController.tickVerify` | 343–346 | 1 | `WardenController.needStealth`, `WardenController.tickVerifyChecks` |
| `WardenController.tickVerifyChecks` | 353–404 | 1 | `WardenController.commit`, `WardenController.descentStep`, `WardenController.lineCheck`, `WardenController.scanBegin`, `WardenController.scanStep`, `WardenController.shootableFrom` |
| `WardenController.scanBegin` | 411–422 | 2 |  |
| `WardenController.scanStep` | 425–496 | 2 |  |
| `WardenController.scanAll` | 499–503 | 2 | `WardenController.scanBegin`, `WardenController.scanStep` |
| `WardenController.restNodes` | 506–508 | 1 | `WardenController.scanAll` |
| `WardenController.descentStarts` | 511–513 |  | `WardenController.scanAll` |
| `WardenController.descentStep` | 516–534 | 1 |  |
| `WardenController.shootableFrom` | 537–547 | 1 | `shooting.js:arrowShot` |
| `WardenController.commit` | 550–563 | 1 | `WardenController.restNodes` |
| `WardenController.score` | 565–587 | 2 |  |
| `WardenController.replan` | 589–595 | 1 |  |
| `WardenController.tickGoto` | 598–608 | 1 | `WardenController.needStealth`, `WardenController.overlayPrep`, `WardenController.replan`, `WardenController.startBuild` |
| `WardenController.startBuild` | 610–630 | 1 | `WardenController.startEngage` |
| `WardenController.startEngage` | 632–635 | 3 |  |
| `WardenController.blockItem` | 638–641 | 1 |  |
| `WardenController.tickPillar` | 643–660 | 1 | `WardenController.blockItem`, `WardenController.overlayPrep`, `WardenController.startEngage`, `motion.js:steer` |
| `WardenController.tickTunnel` | 662–686 | 1 | `WardenController.overlayPrep`, `WardenController.startEngage`, `motion.js:steer` |
| `WardenController.overlayPrep` | 690–702 | 3 | `WardenController.siteCenter`, `WardenController.throwBeyond`, `WardenController.wardenBusy` |
| `WardenController.throwBeyond` | 710–743 | 2 | `WardenController.hears`, `WardenController.siteCenter`, `dist3`, `shooting.js:planThrow`, `shooting.js:wardenBox`, `throwVel` |
| `WardenController.shouldTrip` | 751–763 | 1 | `WardenController.wardenBusy` |
| `WardenController.startTrip` | 765–780 | 1 | `WardenController.standCellNear` |
| `WardenController.tripBack` | 783–792 | 1 |  |
| `WardenController.tickTrip` | 794–848 | 1 | `WardenController.needStealth`, `WardenController.throwBeyond`, `WardenController.tripBack` |
| `WardenController.tryHeal` | 852–876 | 2 |  |
| `WardenController.wardenVel` | 883–888 | 1 |  |
| `WardenController.shoot` | 890–904 | 3 | `WardenController.wardenVel`, `shooting.js:arrowShot` |
| `WardenController.call` | 911–916 | 2 | `WardenController.callArrow`, `WardenController.callSnowball`, `WardenController.tickArrowCall` |
| `WardenController.callSnowball` | 918–943 | 1 | `WardenController.hears`, `shooting.js:planThrow`, `shooting.js:wardenBox`, `throwVel` |
| `WardenController.callArrow` | 950–969 | 1 | `WardenController.hears`, `WardenController.tickArrowCall`, `shooting.js:planThrow`, `shooting.js:wardenBox` |
| `WardenController.tickArrowCall` | 971–986 | 4 |  |
| `WardenController.tickEngage` | 988–1000 | 1 | `WardenController.engagePillar`, `WardenController.engageTunnel`, `WardenController.shoot` |
| `WardenController.engagePillar` | 1002–1040 | 1 | `WardenController.call`, `WardenController.callToRest`, `WardenController.shoot`, `WardenController.tickArrowCall`, `WardenController.tryHeal`, `WardenController.wardenBusy`, `motion.js:steer` |
| `WardenController.callToRest` | 1047–1074 | 1 | `WardenController.hears`, `WardenController.tickArrowCall`, `shooting.js:planThrow`, `shooting.js:wardenBox`, `throwVel` |
| `WardenController.standCellNear` | 1077–1086 | 3 |  |
| `WardenController.truncatePath` | 1089–1102 | 2 |  |
| `WardenController.startRetreat` | 1105–1116 | 1 |  |
| `WardenController.extendLure` | 1122–1143 | 1 | `WardenController.truncatePath` |
| `WardenController.holdHostile` | 1149–1165 | 1 | `WardenController.beginAdvance`, `WardenController.standCellNear` |
| `WardenController.beginAdvance` | 1168–1188 | 1 |  |
| `WardenController.engageTunnel` | 1195–1326 | 1 | `WardenController.call`, `WardenController.extendLure`, `WardenController.holdHostile`, `WardenController.needStealth`, `WardenController.shoot`, `WardenController.standCellNear`, `WardenController.startRetreat`, `WardenController.truncatePath`, `WardenController.tryHeal`, `WardenController.wardenBusy` +1 |
| `controllerFactory` | 1330–1332 |  |  |

## modules/warden-killer/src/engines.js · 22 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `engineOf` | 18–21 | 5 |  |

## modules/warden-killer/src/evalpool.js · 126 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `EvalPool.constructor` | 24–38 |  | `EvalPool.spawn`, `engines.js:engineOf` |
| `EvalPool.spawn` | 40–48 | 4 | `EvalPool.done`, `EvalPool.fail` |
| `EvalPool.run` | 51–61 |  | `EvalPool.pump` |
| `EvalPool.pump` | 63–73 | 4 | `EvalPool.expire` |
| `EvalPool.done` | 75–89 | 1 | `EvalPool.pump`, `EvalPool.spawn` |
| `EvalPool.expire` | 91–104 | 1 | `EvalPool.pump`, `EvalPool.spawn` |
| `EvalPool.fail` | 106–118 | 1 | `EvalPool.pump`, `EvalPool.spawn` |
| `EvalPool.close` | 120–124 |  |  |

## modules/warden-killer/src/evalworker.js · 75 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `playEpisode` | 25–48 |  | `sim.js:summarize` |

## modules/warden-killer/src/index.js · 18 строк

_нет функций_

## modules/warden-killer/src/learn.js · 216 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `episodeScore` | 25–38 | 2 |  |
| `CEM.constructor` | 57–69 |  | `CEM.norm` |
| `CEM.norm` | 71–74 | 2 |  |
| `CEM.denorm` | 76–79 | 1 |  |
| `CEM.toParams` | 81–85 | 2 | `CEM.denorm`, `controller.js:clampParams` |
| `CEM.ask` | 88–100 | 1 | `CEM.toParams` |
| `CEM.tell` | 103–120 | 1 | `CEM.norm` |
| `CEM.params` | 122–124 | 1 | `CEM.toParams` |
| `ReplayPool.constructor` | 129–132 |  |  |
| `ReplayPool.add` | 134–137 | 1 |  |
| `ReplayPool.record` | 139–144 | 1 |  |
| `ReplayPool.take` | 146–148 | 1 |  |
| `ReplayPool.size` | 150–152 |  |  |
| `train` | 169–215 | 2 | `CEM.ask`, `CEM.params`, `CEM.tell`, `ReplayPool.add`, `ReplayPool.record`, `ReplayPool.take`, `episodeScore` |

## modules/warden-killer/src/loadout.js · 78 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `makeLoadout` | 13–77 | 1 |  |

## modules/warden-killer/src/mechanics.js · 300 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `bowPower` | 168–171 | 1 |  |
| `arrowDamage` | 174–179 | 1 |  |
| `scaleByDifficulty` | 184–188 | 1 |  |
| `damageAfterArmor` | 191–195 | 1 |  |
| `damageAfterEnchantments` | 198–200 | 1 |  |
| `damageAfterResistance` | 203–206 | 1 |  |
| `fallDamage` | 209–211 | 1 |  |
| `regenInterval` | 246–248 | 1 |  |
| `breakTicks` | 264–273 | 5 |  |
| `closerThan` | 276–281 | 3 |  |

## modules/warden-killer/src/motion.js · 94 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `steer` | 11–18 | 5 |  |
| `PathFollower.constructor` | 25–33 |  |  |
| `PathFollower.goal` | 35–37 |  |  |
| `PathFollower.near` | 40–45 | 1 |  |
| `PathFollower.step` | 51–92 |  | `PathFollower.near`, `steer` |

## modules/warden-killer/src/nav.js · 447 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `MinHeap.constructor` | 21–25 |  |  |
| `MinHeap.clear` | 27–29 |  |  |
| `MinHeap.grow` | 31–39 | 1 |  |
| `MinHeap.push` | 41–55 | 6 | `MinHeap.grow` |
| `MinHeap.pop` | 57–79 | 2 |  |
| `NavGraph.constructor` | 91–105 |  |  |
| `NavGraph.ensureSearch` | 111–118 | 1 |  |
| `NavGraph.idx` | 120–122 | 2 |  |
| `NavGraph.coords` | 124–130 | 1 |  |
| `NavGraph.clear` | 133–137 |  |  |
| `NavGraph.standable` | 139–141 | 2 | `clear` |
| `NavGraph.expand` | 147–192 | 2 | `NavGraph.idx`, `NavGraph.standable`, `clear` |
| `NavGraph.neighbors` | 195–200 | 2 | `NavGraph.expand` |
| `NavGraph.nodeAt` | 203–213 |  | `NavGraph.idx`, `NavGraph.standable`, `clear` |
| `NavGraph.reachable` | 216–234 |  | `MinHeap.push`, `NavGraph.neighbors` |
| `NavGraph.path` | 242–247 |  |  |
| `NavGraph.hdist` | 261–267 | 2 |  |
| `NavGraph.searchBegin` | 273–312 |  | `MinHeap.push`, `NavGraph.ensureSearch`, `NavGraph.hdist`, `clear` |
| `NavGraph.searchStep` | 318–339 |  | `MinHeap.pop`, `NavGraph.searchVisit` |
| `NavGraph.searchVisit` | 342–378 | 1 | `MinHeap.push`, `NavGraph.expand`, `NavGraph.hdist` |
| `NavGraph.searchEnd` | 381–389 |  | `MinHeap.push` |
| `NavGraph.dijkstra` | 395–422 |  | `MinHeap.pop`, `MinHeap.push`, `NavGraph.neighbors` |
| `NavGraph.pathFromParents` | 425–432 |  | `MinHeap.push` |
| `NavGraph.pathLength` | 435–445 |  | `NavGraph.coords` |

## modules/warden-killer/src/planner.js · 635 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `setCandCostDiv` | 31–33 |  |  |
| `SiteAnalysis.constructor` | 48–90 |  | `allocDiskBuffers` |
| `SiteAnalysis.step` | 96–106 | 1 |  |
| `SiteAnalysis.finish` | 108–110 |  | `SiteAnalysis.step` |
| `SiteAnalysis.col` | 112–114 | 2 |  |
| `SiteAnalysis.safeAt` | 117–125 | 1 | `SiteAnalysis.col` |
| `SiteAnalysis.safePillarTop` | 128–139 | 1 | `SiteAnalysis.col` |
| `SiteAnalysis.isWardenCell` | 141–143 |  |  |
| `SiteAnalysis.reachChunk` | 199–219 |  |  |
| `SiteAnalysis.columnsChunk` | 222–245 |  |  |
| `SiteAnalysis.tunnelInLine` | 266–288 |  |  |
| `SiteAnalysis.candBegin` | 304–321 |  | `mechanics.js:breakTicks` |
| `SiteAnalysis.candChunk` | 327–408 |  | `SiteAnalysis.safeAt`, `SiteAnalysis.safePillarTop` |
| `SiteAnalysis.pathTo` | 411–413 |  |  |
| `dijkstraGen` | 420–424 |  | `dijkstraBegin`, `dijkstraChunk` |
| `dijkstraBegin` | 426–446 | 1 |  |
| `dijkstraChunk` | 449–470 | 1 |  |
| `unpackCoords` | 473–480 |  |  |
| `diskSpans` | 488–503 | 2 |  |
| `diskExtremaGen` | 511–539 | 1 | `allocDiskBuffers`, `diskAccumulate`, `diskFinish`, `diskInitMin`, `diskSpans`, `diskWiden` |
| `diskInitMin` | 541–543 | 1 |  |
| `diskWiden` | 546–564 | 1 |  |
| `diskAccumulate` | 567–580 | 1 |  |
| `diskFinish` | 582–584 | 1 |  |
| `allocDiskBuffers` | 587–599 | 2 | `buf`, `diskSpans` |
| `buf` | 591–591 | 1 |  |
| `diskExtrema` | 602–607 |  | `diskExtremaGen` |
| `diskExtremaBrute` | 610–634 |  |  |

## modules/warden-killer/src/player.js · 244 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `PlayerState.constructor` | 61–78 |  |  |
| `PlayerState.knockbackResistance` | 80–82 |  |  |
| `PlayerState.hasEffect` | 84–86 | 1 |  |
| `PlayerState.effectAmp` | 88–91 | 1 |  |
| `PlayerState.addEffect` | 94–104 | 2 | `PlayerState.heal` |
| `PlayerState.heal` | 106–111 | 2 |  |
| `PlayerState.addExhaustion` | 113–115 | 2 |  |
| `PlayerState.canEat` | 118–122 |  |  |
| `PlayerState.consume` | 125–132 |  | `PlayerState.addEffect` |
| `PlayerState.hurt` | 138–196 | 1 | `PlayerState.addEffect`, `PlayerState.addExhaustion`, `PlayerState.effectAmp`, `PlayerState.hasEffect`, `mechanics.js:damageAfterArmor`, `mechanics.js:damageAfterEnchantments`, `mechanics.js:damageAfterResistance`, `mechanics.js:scaleByDifficulty` |
| `PlayerState.tick` | 199–242 |  | `PlayerState.addExhaustion`, `PlayerState.heal`, `PlayerState.hurt`, `mechanics.js:regenInterval` |

## modules/warden-killer/src/projectiles.js · 131 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `triangle` | 13–15 | 1 |  |
| `shootVelocity` | 18–22 | 2 | `triangle` |
| `lookVector` | 25–29 | 5 |  |
| `Projectile.constructor` | 38–55 |  |  |
| `Projectile.step` | 62–123 |  | `voxel.js:segmentBoxT` |
| `Projectile.damage` | 126–129 |  | `mechanics.js:arrowDamage` |

## modules/warden-killer/src/shooting.js · 141 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `wardenBox` | 16–18 | 5 | `voxel.js:entityBox` |
| `traceArrow` | 20–24 | 1 | `ballistics.js:traceShot`, `projectiles.js:lookVector` |
| `arrowShot` | 32–66 | 2 | `ballistics.js:aimAt`, `traceArrow`, `wardenBox` |
| `planThrow` | 87–140 | 4 | `ballistics.js:yawTo`, `search`, `trace` |
| `trace` | 94–104 | 2 | `ballistics.js:traceShot`, `projectiles.js:lookVector` |
| `tryPitch` | 107–112 | 1 | `trace` |
| `search` | 113–119 | 1 | `tryPitch` |

## modules/warden-killer/src/sim.js · 578 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `Episode.constructor` | 38–117 |  | `Episode.box`, `Episode.targetable`, `Episode.x`, `Episode.y`, `Episode.z`, `arena.js:generateArena`, `eyeY`, `loadout.js:makeLoadout` |
| `Episode.x` | 97–99 | 1 |  |
| `Episode.y` | 100–102 | 1 |  |
| `Episode.z` | 103–105 | 1 |  |
| `Episode.eyeY` | 106–108 |  | `eyeY` |
| `Episode.box` | 109–111 | 3 | `Episode.playerBox` |
| `Episode.targetable` | 112–114 | 1 |  |
| `Episode.eyeY` | 119–121 |  |  |
| `Episode.playerBox` | 123–126 | 2 | `voxel.js:entityBox` |
| `Episode.lineOfSight` | 129–131 |  |  |
| `Episode.logEvent` | 133–137 | 4 |  |
| `Episode.knockback` | 140–153 | 2 |  |
| `Episode.wardenMelee` | 155–165 |  | `Episode.knockback`, `Episode.logEvent` |
| `Episode.wardenSonicBoom` | 167–178 |  | `Episode.knockback`, `Episode.logEvent` |
| `Episode.wardenDarkness` | 180–187 |  |  |
| `Episode.emit` | 190–197 | 5 | `eyeY` |
| `Episode.canReach` | 200–202 | 2 | `eyeY`, `voxel.js:pointBlockDist` |
| `Episode.canTargetBlock` | 205–207 | 1 | `eyeY`, `voxel.js:blockTargetable` |
| `Episode.tryPlace` | 209–250 | 1 | `Episode.box`, `Episode.canReach`, `Episode.emit`, `Episode.playerBox`, `eyeY`, `voxel.js:boxesIntersect` |
| `Episode.stepDig` | 252–290 | 1 | `Episode.canReach`, `Episode.canTargetBlock`, `Episode.emit`, `mechanics.js:breakTicks` |
| `Episode.stepUse` | 292–345 | 1 | `Episode.emit`, `eyeY`, `mechanics.js:bowPower`, `projectiles.js:lookVector`, `projectiles.js:shootVelocity` |
| `Episode.throwSnowball` | 347–365 | 1 | `eyeY`, `projectiles.js:lookVector`, `projectiles.js:shootVelocity` |
| `Episode.stepMovement` | 367–405 | 1 | `Episode.emit`, `Episode.logEvent`, `mechanics.js:fallDamage` |
| `Episode.stepProjectiles` | 407–434 | 1 | `Episode.box`, `Episode.emit`, `Episode.logEvent`, `Episode.step` |
| `Episode.observe` | 437–470 | 1 | `eyeY` |
| `Episode.step` | 473–492 | 2 | `Episode.finish`, `Episode.stepDig`, `Episode.stepMovement`, `Episode.stepProjectiles`, `Episode.stepUse`, `Episode.throwSnowball`, `Episode.tryPlace` |
| `Episode.finish` | 494–497 | 1 |  |
| `runEpisode` | 504–520 | 1 | `Episode.observe`, `Episode.step`, `summarize` |
| `total` | 522–522 | 1 |  |
| `summarize` | 529–577 | 4 | `q`, `total` |
| `q` | 541–541 | 1 |  |

## modules/warden-killer/src/vibrations.js · 111 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `VibrationListener.constructor` | 34–41 |  |  |
| `VibrationListener.offer` | 47–82 |  |  |
| `VibrationListener.tick` | 88–103 |  |  |
| `VibrationListener.clear` | 105–109 |  |  |

## modules/warden-killer/src/voxel.js · 292 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `World.constructor` | 32–38 |  |  |
| `World.idx` | 40–42 | 1 |  |
| `World.inBounds` | 44–46 | 1 |  |
| `World.get` | 49–52 |  |  |
| `World.set` | 54–61 |  | `World.idx`, `World.inBounds` |
| `World.solid` | 63–65 | 5 |  |
| `World.boxCollides` | 68–77 |  | `World.solid` |
| `World.clip` | 83–114 |  | `World.layerSolid` |
| `World.layerSolid` | 116–124 | 1 | `World.solid` |
| `World.traverse` | 130–171 | 3 |  |
| `World.raycastSolid` | 174–176 | 1 | `World.solid`, `World.traverse` |
| `World.lineOfSight` | 179–181 |  | `World.raycastSolid` |
| `World.vibrationOccluded` | 187–205 |  | `World.traverse` |
| `hit` | 194–194 |  |  |
| `World.floorBelow` | 208–211 |  | `World.solid` |
| `World.clone` | 213–218 |  |  |
| `pointBlockDist` | 223–228 | 2 |  |
| `blockTargetable` | 243–253 | 2 | `World.solid`, `World.traverse` |
| `entityBox` | 255–264 | 4 |  |
| `boxesIntersect` | 266–268 | 2 |  |
| `segmentBoxT` | 271–291 | 2 |  |

## modules/warden-killer/src/warden.js · 684 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `Warden.constructor` | 28–68 |  | `Warden.setMem` |
| `Warden.setMem` | 71–74 | 13 |  |
| `Warden.has` | 76–78 | 16 |  |
| `Warden.get` | 80–82 |  |  |
| `Warden.erase` | 84–87 | 8 |  |
| `Warden.forget` | 89–96 | 1 |  |
| `Warden.x` | 99–101 |  |  |
| `Warden.y` | 103–105 |  |  |
| `Warden.z` | 107–109 |  |  |
| `Warden.eyeY` | 111–113 | 2 |  |
| `Warden.box` | 115–117 | 1 |  |
| `Warden.isDiggingOrEmerging` | 119–121 | 2 |  |
| `Warden.isAngry` | 123–125 | 4 |  |
| `Warden.canTarget` | 127–129 | 8 |  |
| `Warden.hasTarget` | 131–133 | 1 | `Warden.has` |
| `Warden.maxFallDistance` | 136–142 | 1 | `Warden.hasTarget` |
| `Warden.inMeleeRange` | 145–150 | 1 | `Warden.box`, `voxel.js:boxesIntersect` |
| `Warden.canSee` | 153–161 | 1 | `Warden.eyeY` |
| `Warden.increaseAngerAt` | 164–171 | 4 | `Warden.canTarget`, `Warden.has`, `Warden.setMem` |
| `Warden.tickAnger` | 173–177 | 1 | `Warden.canTarget` |
| `Warden.setAttackTarget` | 179–185 | 2 | `Warden.erase`, `Warden.setMem` |
| `Warden.setDisturbanceLocation` | 191–197 | 2 | `Warden.eraseWalk`, `Warden.has`, `Warden.isAngry`, `Warden.setMem` |
| `Warden.eraseWalk` | 199–203 | 5 |  |
| `Warden.onReceiveVibration` | 207–235 | 1 | `Warden.canTarget`, `Warden.has`, `Warden.increaseAngerAt`, `Warden.isAngry`, `Warden.setDisturbanceLocation`, `Warden.setMem` |
| `Warden.hurt` | 241–276 |  | `Warden.has`, `Warden.increaseAngerAt`, `Warden.isDiggingOrEmerging`, `Warden.setAttackTarget` |
| `Warden.tick` | 279–292 |  | `Warden.forget`, `Warden.navigate`, `Warden.onReceiveVibration`, `Warden.runBrain`, `Warden.sense`, `Warden.tickAnger`, `Warden.updateActivity` |
| `Warden.sense` | 295–309 | 1 | `Warden.erase`, `Warden.setMem` |
| `Warden.startBehavior` | 311–346 | 2 | `Warden.eraseWalk`, `Warden.increaseAngerAt`, `Warden.setMem` |
| `Warden.stopBehavior` | 348–382 | 1 | `Warden.canTarget`, `Warden.erase`, `Warden.has`, `Warden.increaseAngerAt`, `Warden.setAttackTarget`, `Warden.setDisturbanceLocation`, `Warden.setMem`, `mechanics.js:closerThan` |
| `Warden.canStillUse` | 384–388 | 1 | `Warden.canTarget`, `Warden.has` |
| `Warden.tickBehavior` | 390–407 | 1 | `Warden.canTarget`, `Warden.eyeY`, `Warden.has`, `Warden.setMem`, `mechanics.js:closerThan` |
| `Warden.runBrain` | 409–445 | 1 | `Warden.canStillUse`, `Warden.fightBehaviors`, `Warden.goToDisturbance`, `Warden.has`, `Warden.idleRunOne`, `Warden.setRoarTarget`, `Warden.startBehavior`, `Warden.stopBehavior`, `Warden.tickBehavior`, `Warden.tryToSniff` |
| `Warden.setRoarTarget` | 447–453 | 1 | `Warden.canTarget`, `Warden.erase`, `Warden.has`, `Warden.isAngry`, `Warden.setMem` |
| `Warden.tryToSniff` | 455–463 | 1 | `Warden.eraseWalk`, `Warden.has`, `Warden.setMem` |
| `Warden.idleRunOne` | 466–482 | 1 | `Warden.has`, `Warden.randomLandPos` |
| `Warden.randomLandPos` | 485–504 | 1 |  |
| `Warden.goToDisturbance` | 506–519 | 1 | `Warden.has` |
| `Warden.fightBehaviors` | 521–557 | 1 | `Warden.canSee`, `Warden.canTarget`, `Warden.erase`, `Warden.eraseWalk`, `Warden.has`, `Warden.inMeleeRange`, `Warden.isAngry`, `Warden.setMem`, `Warden.startBehavior`, `mechanics.js:closerThan` |
| `Warden.updateActivity` | 559–574 | 1 | `Warden.erase`, `Warden.has` |
| `Warden.walkTargetBlock` | 577–579 | 3 |  |
| `Warden.reachedWalk` | 581–585 | 1 | `Warden.walkTargetBlock` |
| `Warden.computePath` | 587–609 | 1 | `Warden.erase`, `Warden.has`, `Warden.maxFallDistance`, `Warden.setMem`, `Warden.walkTargetBlock` |
| `Warden.navDone` | 611–613 | 1 |  |
| `Warden.navigate` | 615–664 | 1 | `Warden.computePath`, `Warden.erase`, `Warden.eraseWalk`, `Warden.isDiggingOrEmerging`, `Warden.navDone`, `Warden.reachedWalk`, `Warden.walkTargetBlock` |
| `Warden.observe` | 667–682 |  |  |

## modules/warden-killer/src/warmup.js · 33 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `warmup` | 19–32 | 1 | `engines.js:engineOf` |

## modules/warden-killer/src/weights-format.js · 31 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `parseWeights` | 13–25 | 1 | `controller.js:clampParams` |
| `makeWeights` | 28–30 |  | `controller.js:clampParams` |

## modules/warden-killer/src/weights.js · 34 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `loadWeights` | 19–33 | 2 | `weights-format.js:parseWeights` |

## modules/warden-killer/tactic/index.js · 20 строк

_нет функций_

## modules/warden-killer/tactic/tactic.js · 407 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `prepareTactic` | 53–65 | 1 | `prepareEngine` |
| `prepareEngine` | 67–78 | 1 | `warmup.js:warmup` |
| `isPrepared` | 81–83 | 1 |  |
| `findWarden` | 86–100 | 1 |  |
| `checkLoadout` | 107–126 | 1 | `hasInfinity`, `mineflayer.js:countInventory`, `protocol-fix.js:potionWireCheck` |
| `hasInfinity` | 128–130 | 1 | `mineflayer.js:enchantLevel` |
| `WardenTactic.constructor` | 151–170 |  | `engines.js:engineOf`, `weights.js:loadWeights` |
| `WardenTactic.prepare` | 173–175 | 1 | `prepareTactic` |
| `WardenTactic.canEngage` | 182–195 | 1 | `checkLoadout`, `findWarden` |
| `WardenTactic.engage` | 204–223 |  | `WardenTactic.begin`, `WardenTactic.canEngage`, `WardenTactic.prepare`, `isPrepared` |
| `WardenTactic.abort` | 226–230 |  | `WardenTactic.finish` |
| `WardenTactic.status` | 233–243 |  |  |
| `WardenTactic.begin` | 246–311 | 1 | `WardenTactic.finish`, `WardenTactic.onTick`, `WardenTactic.pause`, `WardenTactic.resume`, `mineflayer.js:countInventory`, `mineflayer.js:poseOf`, `on`, `proc-sampler.mjs:ProcSampler.resolve` |
| `on` | 283–286 | 1 |  |
| `WardenTactic.onTick` | 313–340 | 1 | `WardenTactic.finish`, `mineflayer.js:poseOf` |
| `WardenTactic.finish` | 342–390 | 3 | `WardenTactic.resume`, `mineflayer.js:countInventory` |
| `WardenTactic.pause` | 392–400 | 1 |  |
| `WardenTactic.resume` | 402–405 | 2 |  |

## modules/warden-killer/tactic/testing.js · 16 строк

_нет функций_

## modules/warden-killer/test/adapter.test.mjs · 387 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `physicsDir` | 16–21 |  |  |
| `angle` | 23–23 |  |  |
| `scripted` | 26–33 |  | `deploy-show.test.mjs:script` |
| `run` | 35–37 |  |  |
| `toLocal` | 40–40 |  |  |
| `placeCell` | 43–55 |  |  |
| `potion` | 76–76 |  |  |
| `enchants` | 100–102 |  |  |
| `finish` | 146–149 |  |  |
| `near` | 181–181 |  |  |
| `play` | 364–364 | 1 | `engines.js:engineOf`, `simbot.js:runAdapterEpisode` |
| `same` | 379–379 |  |  |

## modules/warden-killer/test/arena.test.mjs · 34 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `digest` | 11–20 |  | `arena.js:generateArena` |
| `corpus` | 22–22 |  |  |

## modules/warden-killer/test/controller.test.mjs · 142 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `onEachEngine` | 10–15 |  | `engines.js:engineOf`, `sim.js:runEpisode` |
| `pillars` | 55–59 |  |  |
| `shootable` | 90–90 |  |  |
| `sum` | 119–119 |  |  |

## modules/warden-killer/test/dig-fix.test.mjs · 281 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `componentItem` | 11–21 |  | `enchants` |
| `enchants` | 17–19 | 1 |  |
| `recordingBlock` | 24–35 |  | `digTime` |
| `digTime` | 28–33 | 2 |  |
| `stubBot` | 38–62 |  | `digTime` |
| `digTime` | 49–60 | 2 |  |
| `enchants` | 83–85 | 1 |  |
| `theirs` | 157–157 |  |  |
| `digTime` | 180–182 | 2 |  |
| `mfDigTime` | 180–182 |  |  |

## modules/warden-killer/test/evalpool.test.mjs · 39 строк

_нет функций_

## modules/warden-killer/test/learn.test.mjs · 84 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `f` | 10–10 |  |  |
| `run` | 11–18 |  |  |
| `win` | 37–37 |  | `learn.js:episodeScore` |
| `evaluate` | 64–71 |  |  |

## modules/warden-killer/test/physics.test.mjs · 164 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `flat` | 7–11 |  |  |
| `settle` | 13–15 | 1 |  |
| `speedOver` | 17–22 |  |  |
| `mk` | 26–30 |  | `settle` |

## modules/warden-killer/test/planner.test.mjs · 182 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `analysis` | 10–14 |  |  |
| `isSafe` | 92–92 |  |  |
| `rInDisk` | 126–132 | 1 |  |
| `safe` | 143–146 |  | `rInDisk` |

## modules/warden-killer/test/protocol-fix.test.mjs · 133 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `protocolFixture` | 11–31 | 1 |  |
| `names` | 32–32 |  | `protocol-fix.js:potionContentsFields` |
| `mod` | 49–52 |  |  |
| `parsePacketBuffer` | 85–88 |  |  |
| `parsePacketBuffer` | 93–95 |  |  |
| `mk` | 110–117 |  | `protocolFixture` |
| `parsePacketBuffer` | 121–123 |  |  |

## modules/warden-killer/test/tactic.test.mjs · 420 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `closure` | 20–39 |  |  |
| `warm` | 43–46 |  |  |
| `FakeBot.constructor` | 176–188 |  |  |
| `FakeBot.clearControlStates` | 189–191 |  |  |
| `it` | 194–196 | 1 |  |
| `defaultItems` | 198–200 |  | `it` |
| `StubAdapter.constructor` | 203–211 |  |  |
| `StubAdapter.start` | 212–215 |  |  |
| `StubAdapter.stop` | 216–218 |  |  |
| `StubAdapter.timing` | 219–221 |  |  |
| `stubTactic` | 224–237 |  |  |
| `ticks` | 239–241 |  |  |
| `start` | 335–337 |  |  |
| `run` | 380–386 |  |  |

## modules/warden-killer/test/troubles.mjs · 117 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `randomParams` | 19–19 | 1 | `controller.js:clampParams` |
| `TroubledFight.constructor` | 22–38 |  | `TroubledFight.level`, `randomParams` |
| `TroubledFight.has` | 40–42 | 2 |  |
| `TroubledFight.over` | 44–46 |  |  |
| `TroubledFight.observe` | 48–59 |  | `TroubledFight.confuse`, `TroubledFight.has` |
| `TroubledFight.step` | 61–70 |  | `TroubledFight.anywhere`, `TroubledFight.changeBlock`, `TroubledFight.has`, `TroubledFight.standingPlace` |
| `TroubledFight.changeBlock` | 73–78 | 1 |  |
| `TroubledFight.confuse` | 81–91 | 1 |  |
| `TroubledFight.level` | 94–97 | 1 |  |
| `TroubledFight.standingPlace` | 99–107 | 1 |  |
| `TroubledFight.anywhere` | 110–115 | 1 |  |

## modules/warden-killer/test/warden.test.mjs · 87 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `flatWorld` | 10–14 | 1 |  |
| `flatArena` | 16–18 |  | `flatWorld` |
| `land` | 74–80 |  | `ballistics.js:traceShot`, `projectiles.js:lookVector` |

## modules/warden-killer/test/wasm.test.mjs · 80 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `decisionOf` | 19–24 |  |  |
| `error` | 66–66 |  |  |

## modules/warden-killer/wasm/controller.js · 143 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `loadWasmTactic` | 20–27 | 1 | `textAt` |
| `textAt` | 29–31 | 2 |  |
| `WasmWardenController.constructor` | 48–59 |  | `WasmWardenController.call`, `WasmWardenController.copyWorld`, `WasmWardenController.memory`, `WasmWardenController.observation`, `WasmWardenController.readStatus`, `WasmWardenController.write`, `loadWasmTactic` |
| `WasmWardenController.tick` | 62–68 |  | `WasmWardenController.call`, `WasmWardenController.copyWorld`, `WasmWardenController.memory`, `WasmWardenController.observation`, `WasmWardenController.readAction`, `WasmWardenController.readStatus`, `WasmWardenController.write` |
| `WasmWardenController.planSummary` | 70–75 |  | `WasmWardenController.call`, `WasmWardenController.memory` |
| `WasmWardenController.call` | 78–85 | 3 | `textAt` |
| `WasmWardenController.memory` | 88–90 | 4 |  |
| `WasmWardenController.write` | 92–94 | 2 | `WasmWardenController.memory` |
| `WasmWardenController.copyWorld` | 96–103 | 2 |  |
| `WasmWardenController.observation` | 106–119 | 2 |  |
| `WasmWardenController.readStatus` | 122–128 | 2 |  |
| `WasmWardenController.readAction` | 131–141 | 1 |  |

## scripts/bench/app-mock.js · 236 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `now` | 8–8 | 2 |  |
| `emit` | 10–13 | 2 |  |
| `live` | 40–62 | 1 |  |
| `botStatus` | 63–70 | 1 | `live`, `now` |
| `ok` | 86–86 |  |  |
| `setLink` | 90–94 |  | `emit` |
| `bridgeBatch` | 107–122 | 1 |  |
| `on` | 155–160 |  |  |
| `start` | 169–196 |  | `botStatus`, `bridgeBatch`, `emit`, `every`, `now`, `stop` |
| `every` | 171–184 | 1 |  |
| `stop` | 197–199 | 1 |  |
| `begin` | 205–218 |  |  |
| `loop` | 211–216 |  |  |
| `end` | 219–222 |  |  |

## scripts/bench/app-renderer-bench.mjs · 147 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `opt` | 26–29 |  |  |
| `setup` | 44–48 | 1 |  |
| `setup` | 55–62 | 1 |  |
| `setup` | 68–72 | 1 |  |
| `r2` | 76–76 | 2 |  |
| `cdpMetrics` | 78–81 | 1 |  |
| `runScenario` | 83–108 | 1 | `busy`, `cdpMetrics`, `r2`, `setup`, `stats.js:summarize` |
| `busy` | 96–96 | 1 | `r2` |
| `runBench` | 110–131 |  | `runScenario`, `serve.mjs:startStaticServer` |

## scripts/bench/chaos-stream.mjs · 432 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `sha` | 58–58 |  |  |
| `round` | 59–59 | 2 |  |
| `sum` | 60–60 | 3 |  |
| `mean` | 61–61 | 1 | `sum` |
| `sorted` | 62–62 | 2 |  |
| `q` | 63–63 | 2 |  |
| `add` | 64–67 | 2 |  |
| `binomTail` | 70–79 |  |  |
| `digest` | 82–83 |  |  |
| `summarize` | 123–170 |  | `add`, `sum` |
| `opt` | 175–178 |  |  |
| `pool` | 211–225 |  |  |
| `totalsOf` | 243–295 |  | `add`, `mean`, `q`, `round`, `sorted`, `sum` |
| `st` | 356–359 |  | `q`, `round`, `sorted` |

## scripts/bench/character-engine.mjs · 227 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `arg` | 28–31 | 2 |  |
| `has` | 32–32 |  |  |
| `scenario` | 39–60 | 1 |  |
| `offline` | 62–159 |  | `arg`, `scenario` |
| `live` | 161–209 |  | `arg` |

## scripts/bench/director-alien-sim.mjs · 758 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `signTest` | 78–90 | 3 |  |
| `sha` | 92–92 | 2 |  |
| `round` | 93–93 | 9 |  |
| `sig` | 95–95 | 3 |  |
| `sum` | 96–96 | 3 |  |
| `mean` | 97–97 | 7 | `sum` |
| `median` | 98–103 | 3 |  |
| `workerMain` | 107–332 |  | `decoys`, `fixProfile`, `hide`, `scenario`, `tension`, `water` |
| `confirmer` | 115–123 | 2 |  |
| `scenario` | 126–177 | 1 | `confirmer`, `round`, `sha` |
| `tension` | 180–186 | 1 |  |
| `fixProfile` | 189–191 | 3 |  |
| `decoys` | 194–210 | 2 |  |
| `hide` | 213–235 | 1 | `arenas.js:makeArena`, `confirmer`, `decoys`, `fixProfile` |
| `water` | 238–320 | 1 | `fixProfile`, `nearest`, `round` |
| `policy` | 245–273 |  | `act` |
| `act` | 246–272 | 1 | `bot.js:visibleMobs` |
| `nearest` | 292–292 | 1 |  |
| `Pool.constructor` | 337–364 |  | `Pool.pump` |
| `Pool.run` | 366–374 | 1 | `Pool.pump` |
| `Pool.pump` | 376–384 | 2 |  |
| `Pool.close` | 386–388 | 1 |  |
| `entropy` | 394–401 | 1 | `sum` |
| `jaccard` | 403–409 | 1 |  |
| `resultant` | 412–417 | 1 | `sum` |
| `learning` | 419–465 | 1 | `arm`, `mean`, `sig`, `signTest` |
| `arm` | 427–446 | 3 | `mean`, `round` |
| `predictability` | 467–493 | 1 | `entropy`, `jaccard`, `mean`, `quant`, `resultant`, `round` |
| `quant` | 495–499 | 2 |  |
| `tensionSummary` | 501–541 | 1 | `round`, `summarize` |
| `summarize` | 531–539 | 1 | `mean`, `median`, `quant`, `round` |
| `hideSummary` | 543–571 | 1 | `arm`, `sig`, `signTest` |
| `arm` | 567–567 | 3 | `mean`, `median`, `round` |
| `waterSummary` | 573–611 | 1 | `arm`, `sig`, `signTest` |
| `arm` | 603–609 | 3 | `mean`, `median`, `round` |
| `args` | 615–631 | 1 |  |
| `get` | 617–620 |  |  |
| `main` | 633–754 |  | `Pool.close`, `Pool.run`, `args`, `hideSummary`, `learning`, `mean`, `predictability`, `progress`, `round`, `sha` +2 |
| `progress` | 638–641 | 1 |  |

## scripts/bench/director-hunter.mjs · 785 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `sha` | 74–74 | 3 |  |
| `round` | 75–75 | 11 |  |
| `mean` | 76–76 | 5 |  |
| `sum` | 77–77 | 10 |  |
| `workerMain` | 81–153 |  | `scenario`, `swap`, `timing` |
| `systemB` | 84–84 | 1 |  |
| `scenario` | 86–107 | 1 | `sha` |
| `swap` | 108–118 | 1 | `h`, `run`, `slim` |
| `run` | 109–109 | 1 | `hunter.js:runSession` |
| `h` | 115–115 | 1 | `sha`, `systemB` |
| `slim` | 116–116 | 1 |  |
| `timing` | 119–142 | 1 | `hunter.js:runSession`, `round`, `sum` |
| `Pool.constructor` | 159–169 |  | `Pool.spawn` |
| `Pool.spawn` | 171–186 | 2 | `Pool.finish`, `Pool.pump` |
| `Pool.run` | 188–196 | 1 | `Pool.pump` |
| `Pool.pump` | 198–207 | 3 |  |
| `Pool.finish` | 209–227 | 1 | `Pool.pump`, `Pool.spawn` |
| `Pool.close` | 229–232 | 1 |  |
| `erfc` | 238–245 | 1 |  |
| `normalP` | 248–248 | 1 | `erfc` |
| `signTest` | 251–263 | 2 | `sum` |
| `ranks` | 265–275 | 1 |  |
| `pearson` | 277–290 | 1 | `sum` |
| `spearman` | 292–292 | 1 | `pearson`, `ranks` |
| `fisherZ` | 294–294 | 1 |  |
| `quantiles` | 296–299 | 1 | `q` |
| `q` | 297–297 | 1 |  |
| `share` | 303–306 | 1 | `sum` |
| `armSummary` | 309–327 | 1 | `at`, `mean`, `round`, `sum` |
| `at` | 310–310 | 1 | `f`, `mean`, `round` |
| `pairedTests` | 330–375 |  | `late`, `mean`, `rew`, `round`, `signTest` |
| `rew` | 331–331 | 1 |  |
| `late` | 332–332 | 1 | `mean` |
| `adaptation` | 377–414 | 1 | `armSummary`, `sum` |
| `counterTable` | 417–461 | 1 | `cell`, `round`, `shareTop` |
| `cell` | 418–418 | 1 |  |
| `shareTop` | 445–448 | 1 | `round`, `sum` |
| `matrixSummary` | 467–492 | 1 | `round`, `sum` |
| `seedDifference` | 496–563 | 1 | `fisherZ`, `mean`, `normalP`, `round`, `share`, `signTest`, `spearman`, `sum` |
| `timingStats` | 567–610 |  | `quantiles`, `r4`, `round`, `sum` |
| `r4` | 584–584 | 1 | `round` |
| `main` | 614–781 |  | `Pool.close`, `Pool.run`, `adaptation`, `counterTable`, `f`, `matrixSummary`, `opt`, `progress`, `round`, `seedDifference` +2 |
| `opt` | 616–619 | 1 |  |
| `progress` | 627–636 | 1 |  |
| `slowSet` | 678–678 | 1 |  |
| `f` | 746–746 | 2 |  |

## scripts/bench/donation-feed.mjs · 68 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `text` | 14–14 | 1 |  |
| `sleep` | 15–15 | 1 |  |
| `feedSettings` | 18–21 | 2 |  |
| `donationFeed` | 28–67 | 2 | `stop` |
| `donation` | 35–40 |  | `text` |
| `post` | 41–44 | 1 |  |
| `step` | 45–54 |  | `post` |
| `cancel` | 56–56 | 1 |  |
| `stop` | 60–65 | 1 | `cancel`, `sleep` |

## scripts/bench/frame-stalls.mjs · 161 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `r1` | 24–24 | 2 |  |
| `recordStalls` | 31–55 | 4 | `explain`, `host-witness.mjs:startHostWitness`, `stop` |
| `finish` | 35–39 | 2 | `stop` |
| `explain` | 45–48 | 1 | `finish` |
| `stop` | 50–53 | 2 | `finish` |
| `frameProblems` | 58–63 | 3 |  |
| `threadKey` | 65–65 | 3 |  |
| `pageClock` | 68–73 | 1 | `threadKey` |
| `heaviest` | 76–83 | 1 |  |
| `cost` | 85–85 | 1 | `r1` |
| `describeThreads` | 88–101 | 1 | `cost`, `heaviest`, `threadKey` |
| `explainStalls` | 110–128 |  | `describeThreads`, `host-witness.mjs:stalledMs`, `pageClock`, `r1`, `threadKey` |
| `describeStalls` | 131–136 | 3 |  |
| `steadyMeasure` | 145–153 | 2 | `describeStalls` |
| `printFrameVerdict` | 156–160 |  | `checks.mjs:printCheck`, `describeStalls` |

## scripts/bench/hardcore-governor.mjs · 404 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `sha` | 56–56 |  |  |
| `round` | 57–57 | 3 |  |
| `mean` | 58–58 | 2 |  |
| `sorted` | 59–59 | 2 |  |
| `q` | 60–60 | 2 |  |
| `add` | 61–64 | 2 |  |
| `digest` | 67–67 |  |  |
| `strip` | 139–141 |  |  |
| `opt` | 146–149 |  |  |
| `flag` | 150–150 |  |  |
| `pool` | 168–182 |  |  |
| `key` | 198–198 |  |  |
| `famStats` | 203–222 |  | `add`, `mean`, `q`, `round`, `sorted` |
| `top` | 231–231 |  |  |
| `total` | 239–256 |  | `add`, `round` |
| `sum` | 322–333 |  | `mean`, `q`, `round`, `sorted` |
| `pct` | 352–352 |  |  |

## scripts/bench/host-witness.mjs · 112 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `monotonicMs` | 24–24 | 1 |  |
| `parseCpuList` | 27–35 | 1 |  |
| `allowedCpus` | 38–44 |  | `parseCpuList` |
| `watch` | 46–63 |  | `monotonicMs`, `ok` |
| `ok` | 53–53 | 1 |  |
| `startHostWitness` | 70–95 | 1 | `proc-sampler.mjs:ProcSampler.resolve`, `stop` |
| `stop` | 88–93 | 1 |  |
| `stalledMs` | 98–109 | 1 |  |

## scripts/bench/linux-overlay.mjs · 396 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `opt` | 49–52 |  |  |
| `sleep` | 72–72 | 1 |  |
| `secret` | 73–73 | 1 |  |
| `pct` | 76–76 | 1 | `stats.js:percentile` |
| `cdpMetrics` | 78–81 | 2 |  |
| `pluginEmulator` | 84–181 | 1 | `chaosSent`, `close`, `server.js:startBridgeServer`, `startEvents`, `stopEvents` |
| `chaosSent` | 167–169 | 1 |  |
| `startEvents` | 170–172 | 2 |  |
| `stopEvents` | 173–175 | 2 |  |
| `close` | 176–179 | 3 |  |
| `cpuMeter` | 184–196 | 1 | `proc-sampler.mjs:clockTicks`, `proc-sampler.mjs:procStat`, `share` |
| `share` | 189–189 | 1 |  |
| `deliveryProblems` | 199–219 | 1 | `lost` |
| `lost` | 201–201 | 1 |  |
| `runLinuxOverlay` | 221–309 |  | `busy`, `cdpMetrics`, `close`, `cpuMeter`, `deliveryProblems`, `donation-feed.mjs:donationFeed`, `donation-feed.mjs:feedSettings`, `frame-stalls.mjs:frameProblems`, `frame-stalls.mjs:recordStalls`, `pct` +6 |
| `busy` | 277–277 | 2 |  |
| `redactUrl` | 312–316 | 1 |  |
| `runExternal` | 319–352 |  | `busy`, `cdpMetrics`, `close`, `frame-stalls.mjs:frameProblems`, `frame-stalls.mjs:recordStalls`, `redactUrl` |
| `busy` | 340–340 | 2 |  |

## scripts/bench/serve.mjs · 70 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `startStaticServer` | 25–69 | 2 |  |

## scripts/bench/service-load.mjs · 134 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `whole` | 39–44 | 1 |  |
| `startPlugin` | 50–69 | 1 | `at`, `server.js:startBridgeServer` |
| `at` | 56–56 | 1 |  |
| `startProcess` | 72–79 | 1 | `start.mjs:startService` |
| `cpuMs` | 81–81 | 1 | `proc-sampler.mjs:clockTicks`, `proc-sampler.mjs:procStat` |
| `round` | 82–82 | 1 |  |
| `main` | 84–131 |  | `cli.mjs:cliArgs`, `cpuMs`, `proc-sampler.mjs:memKb`, `round`, `startPlugin`, `startProcess`, `stats.js:percentile`, `whole` |
| `onMessage` | 95–98 |  |  |

## scripts/bench/stress-60fps.mjs · 150 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `opt` | 36–39 |  |  |
| `cdpMetrics` | 45–48 | 1 |  |
| `overlayQuery` | 58–68 | 1 |  |
| `runStress` | 70–113 |  | `busy`, `cdpMetrics`, `frame-stalls.mjs:frameProblems`, `frame-stalls.mjs:recordStalls`, `overlayQuery`, `serve.mjs:startStaticServer` |
| `busy` | 90–90 | 1 |  |

## scripts/bench/warden-adapter.mjs · 175 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `opt` | 57–60 |  |  |
| `q` | 99–99 |  |  |
| `mean` | 100–100 |  |  |

## scripts/bench/warden-train.mjs · 150 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `opt` | 27–30 | 1 |  |
| `summarizeRuns` | 33–55 | 1 | `mean`, `q` |
| `q` | 38–38 | 1 |  |
| `mean` | 39–39 | 1 |  |
| `selectModel` | 58–60 | 1 |  |
| `main` | 62–142 |  | `evaluate`, `learn.js:train`, `opt`, `selectModel`, `summarizeRuns` |
| `evaluate` | 76–79 | 1 |  |

## scripts/bench/warden-validate.mjs · 237 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `opt` | 26–29 | 1 |  |
| `quantiles` | 44–48 | 2 |  |
| `round` | 50–50 | 3 |  |
| `outcomeStats` | 53–105 | 2 | `mean`, `quantiles`, `round`, `sum`, `totals` |
| `sum` | 64–64 | 2 |  |
| `mean` | 65–65 | 1 | `sum` |
| `totals` | 66–70 | 1 |  |
| `groupBy` | 107–116 | 1 | `outcomeStats` |
| `timingStats` | 119–154 |  | `quantiles`, `round` |
| `main` | 156–234 |  | `groupBy`, `opt`, `outcomeStats`, `round`, `weights.js:loadWeights` |

## scripts/bridge-token.mjs · 119 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `fail` | 80–83 |  |  |

## scripts/check-invariants.mjs · 226 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `rel` | 47–47 |  |  |
| `git` | 48–48 |  |  |
| `walk` | 50–59 |  |  |
| `isCode` | 61–61 |  |  |
| `stripComments` | 64–68 | 1 |  |
| `stripCommentsAndStrings` | 71–73 |  | `stripComments` |
| `check` | 76–76 |  |  |
| `runChecks` | 201–215 |  |  |

## scripts/ci-flake-rate.mjs · 122 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `attempts` | 23–33 | 1 |  |
| `share` | 35–35 | 1 |  |
| `flakeRate` | 38–64 |  | `share`, `sum` |
| `sum` | 61–61 | 1 |  |
| `percent` | 66–66 | 1 |  |
| `markdown` | 68–77 | 1 | `percent`, `verdict` |
| `verdict` | 69–69 | 1 |  |
| `apiList` | 80–88 | 1 |  |
| `main` | 104–119 |  | `apiList`, `attempts`, `cli.mjs:cliArgs`, `markdown` |

## scripts/ci-log-tail.mjs · 67 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `walk` | 26–38 |  | `add` |
| `add` | 39–46 | 1 |  |

## scripts/critic/check-scores.mjs · 98 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `validateReport` | 22–56 | 1 |  |
| `summarize` | 59–64 | 1 |  |
| `main` | 66–95 |  | `opt`, `summarize`, `validateReport` |
| `opt` | 67–70 | 1 |  |

## scripts/donation-emulator.mjs · 145 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `parseArgs` | 31–43 | 1 |  |
| `rng` | 46–55 | 1 |  |
| `need` | 57–61 | 1 |  |
| `donation` | 63–74 | 1 |  |
| `emulate` | 77–89 | 1 | `adapters.test.mjs:fetch` |
| `report` | 91–96 | 1 |  |
| `main` | 98–134 |  | `donation`, `emulate`, `env.js:loadEnv`, `need`, `parseArgs`, `persona.js:r`, `report`, `rng`, `token.js:issueToken` |

## scripts/e2e/app-electron.mjs · 329 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `main` | 91–315 |  | `electron-harness.mjs:connectLive`, `electron-harness.mjs:launchApp`, `electron-harness.mjs:r2`, `electron-harness.mjs:serverModeShown`, `electron-harness.mjs:shot`, `electron-harness.mjs:switchServerMode`, `electron-harness.mjs:ui`, `stats.js:summarize` |
| `loop` | 127–137 |  |  |

## scripts/e2e/app-paper.mjs · 250 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `healthMode` | 74–87 | 2 | `adapters.test.mjs:fetch`, `paper-it.mjs:sleep` |
| `botView` | 90–98 | 1 |  |
| `main` | 100–229 |  | `botView`, `electron-harness.mjs:connectLive`, `electron-harness.mjs:launchApp`, `electron-harness.mjs:sendChaos`, `electron-harness.mjs:serverModeShown`, `electron-harness.mjs:ui`, `healthMode`, `paper-it.mjs:connectBot`, `paper-it.mjs:sleep`, `paper-it.mjs:until` +2 |
| `switchMode` | 129–133 | 1 | `electron-harness.mjs:switchServerMode`, `healthMode` |

## scripts/e2e/electron-harness.mjs · 229 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `electronBinary` | 24–29 | 2 |  |
| `r2` | 31–31 | 1 |  |
| `cliArgs` | 33–39 |  |  |
| `opt` | 34–37 |  |  |
| `assertBuilt` | 41–52 |  | `electronBinary` |
| `makeChecks` | 55–63 |  |  |
| `check` | 57–61 | 1 |  |
| `launchApp` | 66–107 | 2 | `close`, `electronBinary`, `onConsole` |
| `onConsole` | 78–80 | 1 |  |
| `close` | 102–105 | 1 |  |
| `ui` | 110–136 | 2 | `choose`, `field`, `shot` |
| `esc` | 111–111 | 1 |  |
| `field` | 112–112 | 2 | `esc` |
| `choose` | 124–127 | 1 | `field` |
| `shot` | 130–134 | 2 |  |
| `connectLive` | 145–169 | 2 |  |
| `sendChaos` | 172–182 | 1 |  |
| `switchServerMode` | 189–198 | 2 | `serverModeShown` |
| `serverModeShown` | 201–207 | 3 |  |
| `finish` | 210–228 |  | `check` |

## scripts/gen-code-map.mjs · 523 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `maskSource` | 36–122 | 1 | `blank`, `scanRegex` |
| `blank` | 39–41 | 1 |  |
| `scanRegex` | 124–141 | 1 |  |
| `lineStarts` | 143–147 | 1 |  |
| `lineOf` | 149–158 | 2 |  |
| `matchClose` | 160–171 | 1 |  |
| `expressionEnd` | 174–185 | 1 |  |
| `skipSpaces` | 187–190 | 2 |  |
| `bodyAfterParams` | 193–213 | 1 | `skipSpaces` |
| `parseImports` | 215–239 | 1 |  |
| `analyzeFile` | 242–347 | 1 | `add`, `bodyAfterParams`, `expressionEnd`, `lineOf`, `lineStarts`, `maskSource`, `matchClose`, `ownerAt`, `parseImports`, `skipSpaces` |
| `add` | 248–262 | 1 | `lineOf` |
| `ownerAt` | 270–274 | 1 |  |
| `gitFiles` | 353–371 | 1 |  |
| `walk` | 373–382 | 1 |  |
| `resolveSpec` | 384–390 | 1 |  |
| `buildMap` | 392–456 | 1 | `analyzeFile`, `gitFiles`, `rel`, `resolveSpec`, `walk` |
| `rel` | 414–414 | 1 |  |
| `renderMarkdown` | 458–488 | 1 |  |
| `main` | 490–518 |  | `buildMap`, `renderMarkdown` |

## scripts/gen-rust-rules.mjs · 77 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `re` | 25–25 | 2 |  |
| `rulesJson` | 28–55 |  | `lang`, `re`, `rules.js:compileRules` |
| `lang` | 30–34 | 1 | `re` |

## scripts/lib/cli.mjs · 51 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `argsError` | 11–24 | 2 |  |
| `cliArgs` | 34–50 | 2 | `argsError` |

## scripts/pack-warden-tactic.mjs · 187 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `posix` | 30–30 | 2 |  |
| `packClosure` | 36–63 | 1 | `posix` |
| `sha256` | 65–67 | 1 |  |
| `sourceCommit` | 69–75 | 1 |  |
| `readme` | 77–106 | 1 |  |
| `pack` | 112–162 | 1 | `packClosure`, `posix`, `readme`, `sha256`, `sourceCommit` |
| `main` | 164–184 |  | `opt`, `pack` |
| `opt` | 166–169 | 1 |  |

## scripts/rust-parity/binary.mjs · 52 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `missing` | 21–21 |  |  |
| `run` | 27–32 | 2 |  |
| `rust` | 35–39 | 1 | `run` |
| `rustJson` | 42–42 | 2 | `rust` |
| `rustLogged` | 45–51 | 1 | `run` |

## scripts/rust-parity/config-driver.mjs · 163 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `secret` | 10–10 | 1 |  |
| `token` | 12–12 |  | `secret`, `token.js:issueToken` |
| `INT` | 14–14 |  |  |
| `environments` | 93–108 |  |  |
| `describe` | 110–110 | 1 |  |
| `shown` | 113–143 |  | `describe` |
| `dotenvs` | 148–153 |  |  |
| `parsed` | 155–162 |  |  |

## scripts/rust-parity/donations-driver.mjs · 191 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `rngJs` | 19–34 |  | `bits` |
| `bits` | 29–32 | 1 |  |
| `genMessage` | 42–42 | 5 |  |
| `genPayload` | 45–58 |  | `one` |
| `one` | 46–54 | 1 | `genMessage` |
| `genAlert` | 60–63 |  | `genMessage` |
| `genSignature` | 66–74 |  | `genMessage`, `webhook.js:signWebhook` |
| `attempt` | 76–82 |  |  |
| `intakeJs` | 99–99 |  |  |
| `genAntispam` | 103–113 |  |  |
| `antispamJs` | 115–119 |  |  |
| `genDirectorTrace` | 124–152 |  | `commands.js:hasFreeText`, `commands.js:parseCommand`, `genMessage` |
| `pick` | 154–154 | 1 |  |
| `view` | 157–169 |  |  |
| `runDirectorJs` | 171–190 |  | `commands.js:parseCommand`, `pick` |

## scripts/rust-parity/files-driver.mjs · 147 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `genFilesTrace` | 52–89 | 1 |  |
| `donation` | 57–63 | 1 | `events.js:normalize` |
| `recent` | 64–64 | 2 |  |
| `blocked` | 65–65 |  |  |
| `entry` | 66–66 | 1 | `recent` |
| `write` | 67–75 |  | `donation`, `entry`, `recent` |
| `writes` | 76–76 |  |  |
| `breakage` | 77–77 | 1 |  |
| `run` | 78–87 |  | `breakage` |
| `runFilesJs` | 92–146 | 1 | `path` |
| `path` | 94–94 | 3 |  |
| `open` | 98–111 |  | `path` |
| `content` | 134–140 |  | `path` |

## scripts/rust-parity/host-driver.mjs · 206 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `plain` | 14–14 | 3 |  |
| `genText` | 21–42 | 1 | `donations-driver.mjs:genMessage`, `some` |
| `some` | 22–22 | 1 |  |
| `genHostTrace` | 45–120 |  | `donation`, `moderation-driver.mjs:genModeratorOptions`, `plain` |
| `donation` | 49–55 | 2 | `events.js:normalize`, `genText` |
| `recent` | 76–76 | 1 |  |
| `moderate` | 77–91 | 1 | `recent` |
| `ack` | 92–95 | 1 |  |
| `op` | 96–113 |  | `ack`, `donation`, `moderate`, `moderation-driver.mjs:genAnswer` |
| `runHostJs` | 125–205 |  | `control`, `did`, `later`, `plain`, `policy.js:parseOverrides` |
| `did` | 129–129 | 2 | `plain` |
| `later` | 133–133 | 2 |  |
| `control` | 137–140 | 1 | `did`, `later` |

## scripts/rust-parity/hub-driver.mjs · 336 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `HubHarness.constructor` | 31–85 |  | `later` |
| `verify` | 38–44 |  |  |
| `later` | 45–45 | 1 |  |
| `HubHarness.apply` | 87–175 | 2 | `HubHarness.close`, `HubHarness.send`, `conn`, `persona.js:r` |
| `conn` | 90–90 | 1 |  |
| `HubHarness.send` | 98–102 | 1 |  |
| `HubHarness.close` | 103–107 | 1 |  |
| `runHubJs` | 179–185 |  | `HubHarness.apply` |
| `junk` | 192–213 | 1 |  |
| `genHubTrace` | 220–335 |  | `env`, `hello`, `junk`, `live`, `push`, `ready` |
| `live` | 235–235 | 3 |  |
| `ready` | 236–236 | 1 | `live` |
| `hello` | 237–237 | 1 | `live` |
| `push` | 238–241 | 1 | `HubHarness.apply` |
| `env` | 242–242 | 1 |  |

## scripts/rust-parity/moderation-driver.mjs · 392 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `corpus` | 27–40 | 1 |  |
| `sampleRegex` | 46–110 |  | `alternatives` |
| `from` | 49–53 | 1 |  |
| `until` | 54–59 | 1 |  |
| `atom` | 60–82 | 1 | `alternatives`, `from`, `until` |
| `quantified` | 83–95 | 1 |  |
| `sequence` | 96–100 | 1 | `atom`, `quantified` |
| `alternatives` | 101–108 | 2 | `sequence` |
| `firing` | 124–130 | 1 | `check.js:scan` |
| `add` | 135–135 |  |  |
| `mutate` | 144–173 | 1 | `at` |
| `at` | 146–146 | 1 |  |
| `genTexts` | 176–198 |  | `corpus`, `firing`, `mutate` |
| `describe` | 202–202 |  |  |
| `attempt` | 203–210 | 1 |  |
| `policyOf` | 211–211 | 1 | `policy.js:effectivePolicy`, `policy.js:parseOverrides` |
| `textsJs` | 239–239 |  |  |
| `scanJs` | 241–265 |  | `attempt`, `check.js:compileBanwords`, `check.js:foldNames`, `check.js:scan`, `policy.js:decide`, `policyOf`, `render.js:redact`, `render.js:render` |
| `spansJs` | 267–270 |  | `render.js:render` |
| `genNumberWords` | 273–276 |  |  |
| `genPolicy` | 278–284 | 1 | `some` |
| `some` | 280–280 | 1 |  |
| `genAnswer` | 296–299 | 2 |  |
| `genModeratorOptions` | 302–320 | 2 | `genPolicy` |
| `genModeratorTrace` | 323–342 |  | `genModeratorOptions` |
| `op` | 327–340 |  | `genAnswer` |
| `runModeratorJs` | 345–391 |  | `policy.js:parseOverrides` |

## scripts/rust-parity/scan-bench.mjs · 37 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `time` | 21–25 |  | `check.js:scan` |
| `summary` | 27–30 |  | `stats.js:summarize` |

## scripts/rust-parity/warden-driver.mjs · 238 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `sha256` | 14–14 | 2 |  |
| `decisionOf` | 58–75 |  |  |
| `cell` | 59–59 |  |  |
| `stateOf` | 78–88 | 1 |  |
| `stateLog` | 91–103 | 2 | `record` |
| `record` | 95–99 | 3 |  |
| `resultOf` | 106–110 | 1 | `sha256`, `sim.js:summarize` |
| `playJs` | 113–125 |  | `policy.js:decide`, `record`, `resultOf`, `stateLog`, `stateOf` |
| `tacticFight` | 130–142 |  |  |
| `random` | 133–133 |  | `controller.js:clampParams` |
| `fightJs` | 145–156 |  | `record`, `stateLog` |
| `firstDifference` | 159–169 | 1 | `binary.mjs:rustJson` |
| `randomPlayer` | 175–237 |  | `bow`, `newPlan`, `pillar`, `place` |
| `newPlan` | 180–198 | 1 |  |
| `aim` | 201–208 |  |  |
| `bow` | 211–214 | 1 |  |
| `place` | 216–220 | 1 |  |
| `pillar` | 221–224 | 1 |  |

## scripts/serve-overlay.mjs · 30 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `stop` | 27–27 |  |  |

## scripts/show-service.mjs · 78 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `stamp` | 56–56 | 1 |  |
| `stop` | 69–75 |  | `stamp` |

## scripts/test/bridge-token.test.mjs · 82 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `cli` | 16–21 | 1 |  |
| `show` | 22–22 |  | `cli` |

## scripts/test/build-plugin.test.mjs · 294 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `fakeTree` | 19–35 | 1 | `put` |
| `put` | 24–27 | 2 |  |
| `run` | 37–40 |  |  |
| `runEnv` | 43–46 | 1 |  |
| `toolsDir` | 49–60 |  |  |
| `fakeJdk` | 63–73 | 1 | `put` |
| `put` | 66–69 | 2 |  |
| `sha256` | 75–75 | 1 |  |
| `walk` | 77–79 |  |  |
| `sourcesSha` | 82–86 |  | `sha256` |
| `age` | 89–92 |  |  |
| `treeWithGradlew` | 249–265 |  | `fakeJdk`, `fakeTree`, `runEnv` |

## scripts/test/build-service.test.mjs · 165 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `copyTree` | 37–66 |  |  |
| `run` | 58–64 | 1 |  |
| `jobs` | 125–125 |  | `run` |
| `rustc` | 145–145 |  |  |

## scripts/test/build-warden-wasm.test.mjs · 72 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `run` | 20–43 |  | `put` |
| `put` | 22–25 | 1 |  |

## scripts/test/ci-flake-rate.test.mjs · 86 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `job` | 15–22 | 1 |  |
| `night` | 44–44 |  | `job` |
| `page` | 63–63 |  |  |
| `run` | 68–71 |  |  |

## scripts/test/cli.test.mjs · 117 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `run` | 22–26 |  |  |
| `err` | 30–37 |  | `cli.mjs:argsError` |

## scripts/test/critic-check.test.mjs · 112 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `report` | 14–30 |  | `controller.js:WardenController.score` |
| `run` | 93–97 |  |  |

## scripts/test/deploy-show.test.mjs · 447 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `fakeJar` | 29–29 | 1 |  |
| `show` | 31–34 | 3 |  |
| `sha` | 35–35 |  |  |
| `portOpen` | 36–36 | 1 |  |
| `waitPort` | 37–39 | 1 | `portOpen` |
| `script` | 41–46 | 3 |  |
| `serviceBin` | 48–49 |  |  |
| `startServer` | 53–59 | 1 |  |
| `envFile` | 61–67 |  |  |
| `fakeProd` | 70–109 |  | `fakeJar`, `startServer`, `waitPort` |
| `jarsIn` | 184–184 |  |  |
| `must` | 187–192 |  | `show` |
| `alive` | 193–193 |  |  |
| `must` | 327–331 |  | `show` |
| `release` | 332–332 | 1 |  |
| `recorded` | 333–333 |  |  |
| `running` | 335–340 |  | `adapters.test.mjs:fetch`, `release` |
| `install` | 385–386 | 1 | `show` |
| `plan` | 387–387 |  | `install` |
| `little` | 416–416 |  | `script` |

## scripts/test/deploy-staging.test.mjs · 430 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `staging` | 27–30 | 1 |  |
| `tempPrefix` | 32–35 |  |  |
| `planShown` | 38–44 |  |  |
| `plannedFiles` | 47–61 |  |  |
| `keys` | 181–181 |  |  |
| `canInstall` | 215–225 |  |  |
| `sha256` | 227–227 |  |  |
| `kv` | 228–234 |  |  |
| `current` | 235–235 |  |  |
| `releases` | 236–236 |  |  |
| `pluginJars` | 237–237 |  |  |
| `gone` | 238–245 |  |  |
| `must` | 246–250 |  | `staging` |
| `jars` | 252–260 |  | `make` |
| `make` | 253–257 | 1 |  |
| `installArgs` | 261–261 |  |  |
| `plugin` | 269–269 |  |  |
| `file` | 375–378 |  |  |

## scripts/test/dig-fix-real.test.mjs · 124 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `setup` | 18–50 |  |  |
| `ench` | 25–25 | 1 |  |
| `item` | 26–27 |  | `ench` |
| `block` | 28–32 |  |  |

## scripts/test/director-alien-layout.test.mjs · 125 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `voxels` | 20–33 | 1 |  |
| `gridOf` | 36–53 |  | `at`, `voxels` |
| `at` | 38–38 | 1 |  |
| `cell` | 50–50 |  |  |
| `center` | 51–51 |  |  |
| `inZone` | 55–55 |  |  |
| `seers` | 58–66 |  |  |
| `closet` | 83–83 |  |  |

## scripts/test/director-alien-tap.test.mjs · 100 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `fakeUpstream` | 9–18 |  | `control` |
| `control` | 13–16 | 1 |  |
| `frame` | 19–19 |  |  |
| `ack` | 20–20 |  |  |
| `hit` | 21–21 |  |  |

## scripts/test/director-stress-soak.test.mjs · 142 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `collect` | 14–18 | 2 | `run` |
| `failed` | 19–19 | 2 |  |
| `telemetry` | 22–23 |  |  |
| `histogram` | 62–62 |  |  |
| `ring` | 85–85 |  |  |
| `at` | 94–97 | 2 |  |
| `run` | 98–98 | 1 | `at`, `collect`, `failed`, `soak.mjs:checkLeaks` |
| `at` | 116–116 | 2 |  |
| `run` | 117–117 | 1 | `at`, `collect`, `failed`, `soak.mjs:checkLeaks` |
| `w` | 123–123 |  |  |
| `cells` | 125–125 |  |  |

## scripts/test/donation-emulator.test.mjs · 78 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `run` | 14–18 |  |  |

## scripts/test/fetch-paper.test.mjs · 88 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `rig` | 17–33 |  |  |
| `fetchFn` | 24–30 | 1 |  |
| `run` | 31–31 |  | `fetch-paper.mjs:fetchPaper` |
| `build` | 73–73 |  |  |

## scripts/test/frame-stalls.test.mjs · 153 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `at` | 33–33 | 1 |  |
| `x` | 34–34 |  | `at` |
| `stalls` | 82–82 |  |  |
| `run` | 87–92 |  | `frame-stalls.mjs:steadyMeasure` |
| `wait` | 130–140 |  | `check` |
| `check` | 132–132 | 1 | `proc-sampler.mjs:ProcSampler.resolve` |
| `sleep` | 141–141 |  |  |

## scripts/test/gen-code-map.test.mjs · 64 строк

_нет функций_

## scripts/test/live-checks.test.mjs · 87 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `timers` | 15–15 |  |  |
| `log` | 39–39 |  |  |
| `run` | 67–67 |  |  |

## scripts/test/pack-warden-tactic.test.mjs · 90 строк

_нет функций_

## scripts/test/proc-sampler.test.mjs · 173 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `statLine` | 9–12 | 1 |  |
| `fakeProc` | 15–28 |  | `read` |
| `read` | 18–26 | 1 | `statLine` |
| `none` | 40–42 |  |  |
| `row` | 136–136 |  |  |

## scripts/test/protocol-fix-wire.test.mjs · 72 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `run` | 53–53 |  |  |

## scripts/test/rust-parity-cli.test.mjs · 159 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `run` | 19–23 | 1 |  |
| `common` | 26–26 | 1 |  |
| `NOW` | 29–29 |  |  |
| `both` | 109–116 | 1 | `common`, `run` |
| `donations` | 133–133 |  | `both` |

## scripts/test/rust-parity-donations.test.mjs · 60 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `plain` | 16–16 |  |  |

## scripts/test/rust-parity-files.test.mjs · 59 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `anywhere` | 24–24 | 1 |  |
| `place` | 28–32 | 1 |  |
| `compare` | 34–48 |  | `anywhere`, `binary.mjs:rustLogged`, `files-driver.mjs:genFilesTrace`, `files-driver.mjs:runFilesJs`, `place` |

## scripts/test/rust-parity-host.test.mjs · 62 строк

_нет функций_

## scripts/test/rust-parity-live.test.mjs · 199 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `until` | 24–31 | 4 |  |
| `js` | 35–41 |  |  |
| `log` | 36–36 |  |  |
| `rust` | 42–50 |  |  |
| `withClient` | 54–63 | 2 |  |
| `subscribed` | 74–74 |  | `until` |
| `donated` | 75–75 |  | `until` |
| `at` | 129–129 |  |  |
| `failed` | 131–131 | 1 | `until`, `withClient` |
| `why` | 132–136 |  | `failed` |
| `issueCertificate` | 161–165 |  | `make` |
| `make` | 162–162 | 1 |  |
| `settings` | 179–179 |  |  |
| `first` | 181–181 |  | `until`, `withClient` |

## scripts/test/rust-parity-math.test.mjs · 93 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `hex` | 19–23 | 1 |  |
| `nudge` | 25–29 | 1 |  |
| `angle` | 34–42 |  | `nudge` |
| `length` | 44–51 |  |  |
| `times` | 52–52 |  |  |
| `input` | 82–82 |  | `hex` |

## scripts/test/rust-parity-moderation.test.mjs · 113 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `chunks` | 21–21 |  |  |

## scripts/test/rust-parity-show.test.mjs · 26 строк

_нет функций_

## scripts/test/rust-parity-warden.test.mjs · 104 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `arena` | 20–23 |  | `arena.js:generateArena`, `warden-driver.mjs:sha256` |
| `randomOptions` | 26–33 |  |  |
| `compareFights` | 47–61 |  | `adapter.test.mjs:play`, `binary.mjs:rustJson`, `warden-driver.mjs:firstDifference` |
| `sum` | 72–72 |  |  |

## scripts/test/rust-parity.test.mjs · 182 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `hex` | 20–24 |  |  |
| `junk` | 58–68 |  |  |

## server-pack/scripts/checks.mjs · 57 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `formatCheck` | 11–14 | 2 |  |
| `escData` | 17–17 | 4 |  |
| `escProp` | 18–18 | 3 | `escData` |
| `cut` | 20–20 | 2 |  |
| `errorAnnotation` | 23–25 | 1 | `cut`, `escData`, `escProp`, `formatCheck` |
| `logTailAnnotation` | 31–41 |  | `escData`, `escProp` |
| `printCheck` | 47–50 | 7 | `errorAnnotation`, `formatCheck` |
| `printWarning` | 53–56 |  | `cut`, `escData`, `escProp` |

## server-pack/scripts/demo-director.mjs · 219 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `llmEnv` | 37–46 | 1 |  |
| `sayer` | 48–48 | 1 |  |
| `main` | 50–214 |  | `director-stress.mjs:bootServer`, `director-stress.mjs:botSees`, `director-stress.mjs:placeStreamer`, `director-stress.mjs:pluginStats`, `director-stress.mjs:startDirectorService`, `director-stress.mjs:streamerBot`, `director-stress.mjs:streamerFights`, `llmEnv`, `opt`, `paper-it.mjs:paperBuild` +7 |
| `opt` | 52–55 | 1 |  |
| `stopFight` | 81–81 | 1 |  |
| `stop` | 85–109 | 1 | `paper-it.mjs:until`, `stopFight` |

## server-pack/scripts/director-alien.mjs · 1094 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `fightMissing` | 81–83 | 1 |  |
| `r2` | 93–93 | 6 |  |
| `span` | 94–94 | 1 | `stats.js:percentile` |
| `tapDirector` | 100–201 | 2 | `episodes`, `latest`, `restore`, `summary` |
| `latest` | 105–105 | 1 |  |
| `restore` | 153–155 | 3 |  |
| `summary` | 157–173 | 3 | `r2`, `span` |
| `episodes` | 178–199 | 2 | `late`, `touched` |
| `touched` | 183–183 | 1 |  |
| `late` | 185–185 | 1 |  |
| `nearestHunter` | 204–216 | 1 |  |
| `streamer` | 219–235 | 1 | `arm`, `paper-it.mjs:connectBot` |
| `arm` | 221–224 | 1 |  |
| `placeBeside` | 238–264 | 1 | `vec3` |
| `lightUp` | 271–292 | 1 | `vec3` |
| `ring` | 275–279 |  |  |
| `fakeLlm` | 299–347 | 1 | `close`, `text` |
| `text` | 315–315 | 1 |  |
| `close` | 342–345 | 3 |  |
| `tpBot` | 350–353 | 2 | `paper-it.mjs:until` |
| `fill` | 356–359 | 1 |  |
| `habitsLayout` | 379–413 | 1 | `box` |
| `box` | 380–380 | 1 |  |
| `buildHabitsArena` | 415–420 | 1 | `fill`, `habitsLayout` |
| `swimAcross` | 423–437 | 1 | `paper-it.mjs:until`, `vec3` |
| `openedBy` | 440–440 | 1 |  |
| `brainSampler` | 447–514 | 2 | `inc`, `r2` |
| `inc` | 468–468 | 1 |  |
| `habitsPhase` | 527–773 | 1 | `A`, `brainSampler`, `branches`, `buildHabitsArena`, `check`, `close`, `counts`, `director-stress.mjs:startDirectorService`, `director-stress.mjs:tickRate`, `fakeLlm` +13 |
| `sec` | 532–532 | 2 | `r2` |
| `mark` | 534–537 | 1 | `sec` |
| `A` | 560–560 | 4 |  |
| `counts` | 561–561 | 1 | `A` |
| `branches` | 562–562 | 1 | `A` |
| `stats` | 563–563 | 2 | `A` |
| `sinceConfirmed` | 564–567 | 1 |  |
| `readyHunter` | 651–659 | 1 |  |
| `swimOnce` | 660–683 | 1 | `paper-it.mjs:sleep`, `paper-it.mjs:until`, `readyHunter`, `sinceConfirmed`, `swimAcross`, `tpBot`, `vec3` |
| `waited` | 695–695 | 1 | `stats` |
| `runSeed` | 776–1047 | 1 | `brainSampler`, `check`, `close`, `director-stress.mjs:bootServer`, `director-stress.mjs:diffMap`, `director-stress.mjs:placeStreamer`, `director-stress.mjs:pluginStats`, `director-stress.mjs:settle`, `director-stress.mjs:startDirectorService`, `director-stress.mjs:tickRate` +15 |
| `kill` | 779–781 |  |  |
| `extend` | 835–842 | 1 | `fightMissing` |
| `main` | 1049–1088 |  | `opt`, `paper-it.mjs:paperBuild`, `paper-it.mjs:pluginJar`, `r2`, `runSeed` |
| `opt` | 1051–1054 | 1 |  |
| `vec3` | 1071–1071 | 4 |  |
| `check` | 1075–1078 | 2 | `checks.mjs:printCheck` |

## server-pack/scripts/director-stress.mjs · 824 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `vec3` | 65–65 | 1 |  |
| `IMMORTAL` | 90–95 | 1 |  |
| `r1` | 97–97 | 5 |  |
| `r2` | 98–98 | 3 |  |
| `stat` | 99–99 | 1 | `r2`, `stats.js:percentile` |
| `spread` | 100–100 | 1 | `stats.js:percentile` |
| `bootServer` | 105–125 | 4 | `paper-it.mjs:freePort`, `paper-it.mjs:prepareServer`, `r1` |
| `pluginStats` | 128–136 | 3 |  |
| `locateBiome` | 139–144 | 1 |  |
| `probe` | 153–170 | 1 | `at`, `floor`, `open`, `vec3` |
| `at` | 155–155 | 1 |  |
| `open` | 156–156 | 1 |  |
| `floor` | 157–157 | 2 |  |
| `flood` | 173–196 | 2 | `key` |
| `key` | 174–174 | 1 |  |
| `openest` | 199–212 | 1 |  |
| `teleport` | 214–219 | 2 | `paper-it.mjs:until`, `paper-it.mjs:within` |
| `pickSurface` | 222–252 | 1 | `flood` |
| `placeStreamer` | 261–323 | 4 | `flood`, `locateBiome`, `openest`, `paper-it.mjs:sleep`, `pickSurface`, `probe`, `teleport` |
| `botSees` | 328–336 | 3 |  |
| `streamerFights` | 339–361 | 3 |  |
| `streamerBot` | 364–382 | 3 | `arm`, `paper-it.mjs:connectBot`, `paper-it.mjs:until` |
| `arm` | 366–368 | 1 | `IMMORTAL` |
| `hangingLlm` | 387–405 | 1 | `close`, `requests` |
| `requests` | 396–398 | 1 |  |
| `close` | 399–403 | 3 |  |
| `startDirectorService` | 411–479 | 5 | `close`, `paper-it.mjs:until`, `token.js:issueToken` |
| `close` | 473–477 | 3 |  |
| `lastTel` | 483–483 | 1 |  |
| `tickRate` | 486–491 | 4 |  |
| `settle` | 494–507 | 2 | `paper-it.mjs:sleep`, `r1`, `r2`, `stats.js:percentile`, `tickRate` |
| `diffMap` | 509–516 | 2 |  |
| `windowStats` | 519–538 | 1 | `r1`, `r2`, `spread`, `stat`, `tickRate` |
| `checkWindow` | 541–548 | 1 | `check` |
| `measureWindow` | 551–564 | 1 | `botSees`, `paper-it.mjs:sleep`, `proc-sampler.mjs:hostCpu`, `windowStats` |
| `measureScene` | 567–580 | 1 | `measureWindow`, `soak.mjs:memoryNow` |
| `sceneTotals` | 583–614 | 1 | `diffMap`, `grew` |
| `grew` | 586–586 | 1 |  |
| `runScene` | 617–678 | 1 | `botSees`, `check`, `checkWindow`, `close`, `hangingLlm`, `lastTel`, `measureScene`, `paper-it.mjs:sleep`, `paper-it.mjs:until`, `placeStreamer` +8 |
| `stopFight` | 632–632 | 1 |  |
| `javaVersion` | 683–687 | 1 |  |
| `hostInfo` | 689–693 | 1 | `javaVersion` |
| `resultTable` | 698–709 | 1 | `line` |
| `line` | 699–699 | 1 |  |
| `main` | 711–818 |  | `bootServer`, `check`, `hostInfo`, `opt`, `paper-it.mjs:paperBuild`, `paper-it.mjs:pluginJar`, `paper-it.mjs:until`, `r1`, `resultTable`, `scene` +3 |
| `opt` | 713–716 | 1 |  |
| `check` | 740–743 | 4 | `checks.mjs:printCheck` |
| `scene` | 773–783 | 1 | `check`, `runScene` |

## server-pack/scripts/donations-e2e.mjs · 644 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `stat` | 54–60 | 1 | `q` |
| `q` | 57–57 | 1 |  |
| `main` | 62–636 |  | `api`, `check`, `donationEv`, `donations`, `hotbar`, `lat`, `opt`, `paper-it.mjs:connectBot`, `paper-it.mjs:freePort`, `paper-it.mjs:paperBuild` +15 |
| `opt` | 64–67 | 1 |  |
| `check` | 77–80 | 1 | `checks.mjs:printCheck` |
| `lat` | 82–82 | 2 |  |
| `api` | 185–190 | 3 | `adapters.test.mjs:fetch` |
| `state` | 191–191 | 2 | `api` |
| `donations` | 192–192 | 2 | `state` |
| `untilDonations` | 194–198 | 1 | `donations`, `paper-it.mjs:until` |
| `waitFeed` | 199–199 | 3 | `paper-it.mjs:until` |
| `donationEv` | 200–200 | 2 | `waitFeed` |
| `textEv` | 202–202 | 1 | `waitFeed` |
| `timedEv` | 204–208 | 1 | `donationEv`, `lat` |
| `pluginStats` | 209–216 | 1 |  |
| `sumMap` | 217–217 | 1 |  |
| `hotbar` | 240–240 | 1 |  |

## server-pack/scripts/fetch-paper.mjs · 124 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `digest` | 41–41 | 1 |  |
| `retry` | 44–54 | 2 |  |
| `get` | 57–70 |  | `fetch-paper.test.mjs:fetchFn`, `retry` |
| `fromApi` | 73–81 | 1 |  |
| `unpack` | 84–91 | 1 | `retry` |
| `fetchPaper` | 93–113 | 2 | `digest`, `fromApi`, `unpack` |
| `opt` | 117–120 |  |  |

## server-pack/scripts/overlay-colocated.mjs · 393 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `r1` | 61–61 | 2 |  |
| `r2` | 62–62 | 4 |  |
| `startX264` | 67–95 | 1 |  |
| `tickRate` | 99–104 | 2 |  |
| `stat` | 106–109 | 1 | `r2`, `stats.js:percentile` |
| `settle` | 115–126 | 1 | `paper-it.mjs:sleep`, `r1`, `r2`, `stats.js:percentile`, `tickRate` |
| `measureWindow` | 129–154 | 2 | `paper-it.mjs:sleep`, `r1`, `r2`, `stat`, `stats.js:percentile`, `tickRate` |
| `overlayOk` | 156–156 | 2 |  |
| `overlayPhase` | 159–168 | 1 | `frame-stalls.mjs:recordStalls`, `overlayWindow` |
| `overlayWindow` | 170–195 | 1 | `frame-stalls.mjs:describeStalls`, `measureWindow`, `overlayOk`, `r2` |
| `processGroups` | 198–203 | 1 | `proc-sampler.mjs:descendants`, `proc-sampler.mjs:processTable` |
| `hostInfo` | 205–214 | 1 |  |
| `main` | 218–385 |  | `check`, `director-stress.mjs:bootServer`, `director-stress.mjs:placeStreamer`, `director-stress.mjs:startDirectorService`, `director-stress.mjs:streamerBot`, `director-stress.mjs:streamerFights`, `donation-feed.mjs:donationFeed`, `donation-feed.mjs:feedSettings`, `frame-stalls.mjs:steadyMeasure`, `hostInfo` +12 |
| `opt` | 220–223 | 1 |  |
| `check` | 246–249 | 1 | `checks.mjs:printCheck` |
| `stopFight` | 260–260 | 1 |  |
| `groups` | 303–303 |  | `processGroups` |
| `fmt` | 339–339 |  |  |

## server-pack/scripts/paper-it.mjs · 1118 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `sleep` | 79–79 | 18 |  |
| `until` | 82–90 | 27 | `sleep` |
| `within` | 96–106 | 5 | `persona.js:r` |
| `freePort` | 108–117 | 4 |  |
| `hdist` | 119–119 | 2 |  |
| `viewAngle` | 125–133 | 1 |  |
| `Paper.constructor` | 138–143 |  |  |
| `Paper.start` | 145–173 | 1 | `persona.js:r` |
| `onLine` | 159–164 |  |  |
| `Paper.command` | 175–177 | 4 |  |
| `Paper.waitLine` | 179–188 | 2 | `until` |
| `Paper.query` | 191–195 | 3 | `Paper.command`, `Paper.waitLine` |
| `Paper.stop` | 197–204 | 1 | `Paper.command`, `within` |
| `paperBuild` | 207–213 | 7 | `fetch-paper.mjs:fetchPaper` |
| `pluginJar` | 215–220 | 7 |  |
| `prepareServer` | 226–271 | 4 | `sub` |
| `sub` | 262–265 | 1 |  |
| `connectBot` | 275–303 | 7 | `fail`, `protocol-fix.js:patchMinecraftData` |
| `fail` | 283–288 | 1 |  |
| `item` | 305–308 | 2 |  |
| `hotbar` | 309–309 | 1 | `item` |
| `sameItems` | 310–310 | 1 |  |
| `countOf` | 311–311 | 1 |  |
| `main` | 315–1109 |  | `Paper.command`, `Paper.query`, `Paper.start`, `Paper.stop`, `Paper.waitLine`, `ability`, `adapters.test.mjs:fetch`, `around`, `awayFromBot`, `blockName` +34 |
| `opt` | 317–320 | 1 |  |
| `check` | 329–332 | 1 | `checks.mjs:printCheck` |
| `waitFeed` | 424–424 | 1 | `until` |
| `cmd` | 444–451 | 1 | `sleep` |
| `invSnap` | 462–462 | 1 |  |
| `invIs` | 637–637 | 1 |  |
| `dctl` | 755–755 | 4 |  |
| `withFrames` | 757–766 | 1 | `dctl`, `until` |
| `directorNow` | 786–789 | 1 | `Paper.query` |
| `hurtBy` | 811–811 | 2 |  |
| `damageByHusk` | 822–822 | 1 | `Paper.command` |
| `noHurt` | 823–830 | 1 | `dctl`, `hurtBy`, `sleep` |
| `strikesNow` | 831–834 | 1 | `Paper.query` |
| `blockName` | 878–878 | 2 |  |
| `floorFree` | 879–879 | 1 | `blockName` |
| `around` | 883–883 | 1 |  |
| `awayFromBot` | 884–884 | 1 |  |
| `ability` | 886–886 | 1 | `dctl` |
| `enderAt` | 926–929 | 1 | `hdist` |
| `worst` | 1048–1048 | 1 |  |

## server-pack/scripts/proc-sampler.mjs · 220 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `clockTicks` | 28–37 | 2 |  |
| `parseStat` | 43–48 | 1 |  |
| `procStat` | 51–57 | 5 | `parseStat` |
| `hostCpu` | 63–72 | 1 | `ms` |
| `ms` | 67–67 | 1 |  |
| `processTable` | 75–82 | 3 | `procStat` |
| `descendants` | 85–99 | 3 |  |
| `memKb` | 102–112 | 3 | `field` |
| `field` | 103–110 | 1 |  |
| `r1` | 114–114 | 1 |  |
| `ProcSampler.constructor` | 123–136 |  |  |
| `ProcSampler.resolve` | 139–153 | 25 | `descendants`, `processTable` |
| `ProcSampler.start` | 156–162 |  | `ProcSampler.resolve`, `procStat` |
| `ProcSampler.sample` | 168–200 |  | `ProcSampler.resolve`, `memKb`, `procStat` |
| `ProcSampler.summary` | 203–218 |  | `r1`, `stats.js:percentile` |

## server-pack/scripts/soak.mjs · 126 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `fullGc` | 47–53 | 1 |  |
| `mib` | 55–55 | 3 |  |
| `ringBytes` | 58–62 | 1 |  |
| `paperMemory` | 65–77 | 1 | `count`, `mib` |
| `count` | 68–71 | 1 |  |
| `nodeMemory` | 80–87 | 1 | `fullGc`, `mib`, `ringBytes` |
| `rustMemory` | 90–94 | 1 | `proc-sampler.mjs:descendants`, `proc-sampler.mjs:processTable`, `rss` |
| `rss` | 92–92 | 1 | `mib`, `proc-sampler.mjs:memKb` |
| `memoryNow` | 97–100 | 1 | `nodeMemory`, `paperMemory`, `rustMemory` |
| `checkNodeService` | 103–108 |  | `own` |
| `own` | 104–104 | 1 |  |
| `checkRustService` | 110–113 |  |  |
| `checkLeaks` | 116–125 | 3 |  |

## server-pack/scripts/temp-blocks-live.mjs · 212 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `arg` | 43–43 |  |  |
| `check` | 48–52 |  | `checks.mjs:printCheck` |
| `edit` | 61–68 |  |  |
| `boot` | 82–99 |  | `paper-it.mjs:connectBot`, `paper-it.mjs:until`, `token.js:issueToken` |
| `tp` | 101–104 |  | `paper-it.mjs:until` |
| `block` | 105–105 | 1 |  |
| `frame` | 106–106 | 2 |  |
| `withFrames` | 108–116 | 1 | `frame`, `paper-it.mjs:until` |
| `onServer` | 118–123 |  | `paper-it.mjs:until` |
| `mobPlaces` | 127–136 |  | `block`, `frame`, `withFrames` |

## server-pack/scripts/warden-live.mjs · 587 строк

| Функция | Строки | ← | Вызывает |
|---|---|---|---|
| `arenaCommands` | 64–116 | 1 | `I`, `same`, `wx`, `wy`, `wz` |
| `I` | 70–70 | 2 |  |
| `wx` | 81–81 | 1 |  |
| `wy` | 82–82 | 1 |  |
| `wz` | 83–83 | 1 |  |
| `same` | 94–94 | 1 | `I` |
| `buildArena` | 119–151 | 1 | `arenaCommands`, `paper-it.mjs:until` |
| `compareArena` | 154–190 | 1 |  |
| `ench` | 199–202 | 1 |  |
| `loadoutCommands` | 205–230 | 1 | `ench` |
| `loadoutDiff` | 233–241 | 1 |  |
| `r1` | 245–245 | 3 |  |
| `toWorld` | 246–246 | 2 |  |
| `heldName` | 249–249 | 2 |  |
| `loggedAdapter` | 252–262 | 2 | `heldName` |
| `logUses` | 265–283 | 2 | `heldName` |
| `usesSummary` | 286–290 | 2 |  |
| `simReference` | 292–333 | 1 | `logUses`, `loggedAdapter`, `toWorld`, `usesSummary` |
| `onSimTick` | 300–303 |  |  |
| `runLiveFight` | 345–504 | 2 | `buildArena`, `compareArena`, `loadoutCommands`, `loadoutDiff`, `logUses`, `loggedAdapter`, `paper-it.mjs:until`, `r1`, `simReference`, `toWorld` +1 |
| `onTick` | 398–419 |  | `r1` |
| `onStatus` | 420–424 |  |  |
| `onSpawn` | 426–430 |  | `r1` |
| `main` | 508–581 |  | `opt`, `paper-it.mjs:connectBot`, `paper-it.mjs:freePort`, `paper-it.mjs:paperBuild`, `paper-it.mjs:pluginJar`, `paper-it.mjs:prepareServer`, `paper-it.mjs:sleep`, `paper-it.mjs:within`, `runLiveFight`, `token.js:issueToken` |
| `opt` | 510–513 | 1 |  |
