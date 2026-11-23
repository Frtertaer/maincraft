# Benchmark Run — run_20261120_103620_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-20T10:36:20.060Z |
| end | 2026-11-20T10:59:39.489Z |
| duration | 1399s (23.3 min) |
| wall_clock | 23.3 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | diamond |
| final_phase | diamond |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 133,-55,115 |
| hp | 16 |
| food | 16 |
| food_bank | 142 (cooked 142) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split3_iron_ready |

### Inventory (final)
- tuff x2
- stone_pickaxe x1
- leather x1
- flint_and_steel x1
- stone_axe x1
- oak_log x1
- dirt x10
- cobblestone x64
- wheat_seeds x1
- iron_ingot x1
- stone_pickaxe x1
- cobbled_deepslate x51
- stick x3
- birch_log x6
- crafting_table x2
- coal x11
- flint x1
- stone_sword x1
- bucket x1
- cooked_mutton x1
- gravel x8
- iron_pickaxe x1
- cobbled_deepslate x64
- iron_sword x1
- white_wool x1
- bucket x1
- cooked_porkchop x17
- shield x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:04 |
| stone_pickaxe | 00:04 |
| furnace | — |
| food_bank_16 | 00:04 |
| raw_iron | — |
| shield | 00:04 |
| bucket | 00:04 |
| iron_pickaxe | 00:04 |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:04 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:04 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:04 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseDiamond | 1125.9 | 80.5% |
| eat | 201.7 | 14.4% |
| loopPace | 70.8 | 5.1% |
| lavaEscape | 0.5 | 0.0% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 0 |
| step_budget_aborts | 2 |
| relocations | 0 |
| phase_changes | 0 |

## Last 20 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | 138,61,101 | maxMs=7200s splits=6/18/30/45m stall=4m deaths<=2 |
| 00:04 | milestone | 138,61,101 | crafting_table |
| 00:04 | milestone | 138,61,101 | stone_pickaxe |
| 00:04 | milestone | 138,61,101 | food_bank_16 |
| 00:04 | milestone | 138,61,101 | shield |
| 00:04 | milestone | 138,61,101 | bucket |
| 00:04 | milestone | 138,61,101 | iron_pickaxe |
| 00:04 | split | 138,61,101 | SPLIT_1 auto-passed (past stone era) |
| 00:04 | split | 138,61,101 | SPLIT_2 auto-passed (past surface prep) |
| 00:04 | split | 138,61,101 | SPLIT_3 passed 00:04 |
| 00:04 | checkpoint_skip | 138,61,101 | existing split3_iron_ready kept |
| 00:04 | checkpoint_skip | 138,61,101 | existing split3_iron_ready kept |
| 00:04 | checkpoint_skip | 138,61,101 | existing split3_surface_ready kept |
| 00:34 | checkpoint_skip | 139,56,101 | existing split3_iron_ready kept |
| 01:33 | log | 139,46,101 | MILESTONE DIAMOND_SHAFT phase=diamond inv={"log":8,"cobblestone":194,"iron_ingot":1,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_ |
| 11:01 | log | 133,-11,106 | STEP_CRASH crash: step budget 100s |
| 11:01 | step_fail | 133,-11,106 | crash: step budget 100s |
| 19:17 | hurt | 133,-55,115 | hp=20 food=16 |
| 23:18 | stall | 133,-55,115 | active=240s maxD=0.0m dy=0.0m no key-item progress |
| 23:18 | stop | 133,-55,115 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseDiamond` 1126s (80% wall), `eat` 202s (14% wall), `loopPace` 71s (5% wall)
- SWE root cause (engineer notes): _to be filled in after review_
