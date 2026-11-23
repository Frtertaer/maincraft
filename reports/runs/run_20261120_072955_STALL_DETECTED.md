# Benchmark Run — run_20261120_072955_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-20T07:29:55.962Z |
| end | 2026-11-20T07:53:50.479Z |
| duration | 1435s (23.9 min) |
| wall_clock | 23.9 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | diamond |
| final_phase | diamond |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 152,-59,125 |
| hp | 20 |
| food | 20 |
| food_bank | 134 (cooked 134) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split3_iron_ready |

### Inventory (final)
- leather x1
- cooked_porkchop x16
- cobbled_deepslate x64
- flint_and_steel x1
- stone_axe x1
- bucket x1
- cooked_mutton x1
- crafting_table x2
- wheat_seeds x1
- amethyst_block x2
- iron_ingot x1
- cobbled_deepslate x53
- water_bucket x1
- cobblestone x12
- coal x4
- stick x3
- flint x1
- stone_sword x1
- gravel x8
- calcite x7
- cobblestone x64
- stone_pickaxe x1
- iron_sword x1
- oak_log x1
- birch_log x6
- cobbled_deepslate x64
- smooth_basalt x7
- shield x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:06 |
| stone_pickaxe | 00:06 |
| furnace | — |
| food_bank_16 | 00:06 |
| raw_iron | — |
| shield | 00:06 |
| bucket | 00:06 |
| iron_pickaxe | 00:06 |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:06 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:06 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:06 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseDiamond | 1026.5 | 71.6% |
| stripMine | 273.4 | 19.1% |
| lag_parked | 85.9 | 6.0% |
| loopPace | 38.3 | 2.7% |
| combat | 9.9 | 0.7% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 1 |
| jev_calls | 0 |
| server_lag_spikes | 3 |
| step_budget_aborts | 2 |
| relocations | 0 |
| phase_changes | 0 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:06 | milestone | 138,61,101 | crafting_table |
| 00:06 | milestone | 138,61,101 | stone_pickaxe |
| 00:06 | milestone | 138,61,101 | food_bank_16 |
| 00:06 | milestone | 138,61,101 | shield |
| 00:06 | milestone | 138,61,101 | bucket |
| 00:06 | milestone | 138,61,101 | iron_pickaxe |
| 00:06 | split | 138,61,101 | SPLIT_1 auto-passed (past stone era) |
| 00:06 | split | 138,61,101 | SPLIT_2 auto-passed (past surface prep) |
| 00:06 | split | 138,61,101 | SPLIT_3 passed 00:06 |
| 00:07 | checkpoint_skip | 138,61,101 | existing split3_iron_ready kept |
| 00:07 | checkpoint_skip | 138,61,101 | existing split3_iron_ready kept |
| 00:07 | checkpoint_skip | 138,61,101 | existing split3_surface_ready kept |
| 00:36 | checkpoint_skip | 139,56,101 | existing split3_iron_ready kept |
| 01:30 | log | 138,47,101 | MILESTONE DIAMOND_SHAFT phase=diamond inv={"log":8,"cobblestone":190,"iron_ingot":1,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_ |
| 11:10 | log | 137,-28,116 | STEP_CRASH crash: step budget 100s |
| 11:10 | step_fail | 137,-28,116 | crash: step budget 100s |
| 16:21 | zero_hit_abort | 143,-46,124 | [2026-11-20T07:46:17.151Z] [combat] 0 hits in 10s — ignore 797 zombie |
| 19:00 | log | 148,-59,127 | MILESTONE DIAMOND_STRIP phase=diamond inv={"log":7,"cobblestone":76,"iron_ingot":1,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_a |
| 21:48 | step_fail | 160,-59,129 | need iron pick for diamonds |
| 22:28 | stall | 152,-59,125 | active=240s maxD=8.7m dy=0.0m no key-item progress |
| 22:28 | stop | 152,-59,125 | STALL_DETECTED |
| 23:53 | lag_spike | 152,-59,125 | keepalive gap 99661ms |
| 23:53 | disconnect | 152,-59,125 | socket lost — stall watchdog parked |
| 23:53 | log | 152,-59,125 | connection ended: socketClosed |
| 23:53 | lag_spike | 152,-59,125 | tick drift 85386ms |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseDiamond` 1027s (72% wall), `stripMine` 273s (19% wall), `lag_parked` 86s (6% wall)
- SWE root cause (engineer notes): _to be filled in after review_
