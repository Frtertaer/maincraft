# Benchmark Run — run_20261117_223735_CONNECTION_LOST

## Summary
| field | value |
|---|---|
| start | 2026-11-17T22:37:35.731Z |
| end | 2026-11-17T22:44:40.556Z |
| duration | 425s (7.1 min) |
| wall_clock | 7.1 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **CONNECTION_LOST** |
| start_phase | diamond |
| final_phase | dead |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 0,-3,48 |
| hp | 20 |
| food | 20 |
| food_bank | 8 (cooked 8) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split3_iron_ready |

### Inventory (final)
- flint_and_steel x1
- stone_pickaxe x1
- leather x1
- bucket x1
- crafting_table x1
- iron_ingot x1
- cooked_beef x1
- granite x64
- granite x64
- raw_iron x7
- wooden_sword x1
- cobblestone x64
- cobblestone x64
- cobblestone x64
- diorite x34
- coal x6
- stone_axe x1
- granite x46
- furnace x1
- andesite x12
- cobbled_deepslate x21
- cobblestone x64
- cobblestone x17
- gravel x2
- stone_sword x1
- dirt x23
- cobblestone x64
- cobblestone x64
- cobblestone x64
- stone_sword x1
- iron_pickaxe x1
- cobblestone x64
- cobblestone x64
- shield x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:07 |
| stone_pickaxe | 00:00 |
| furnace | 00:00 |
| food_bank_16 | — |
| raw_iron | 00:00 |
| shield | 00:00 |
| bucket | 00:00 |
| iron_pickaxe | 00:00 |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:00 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:00 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:00 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseDiamond | 246.3 | 58.0% |
| loopPace | 177.8 | 41.9% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 1 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 0 |

## Last 21 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | -1,11,37 | maxMs=2700s splits=6/18/30/45m stall=4m deaths<=2 |
| 00:00 | milestone | -1,11,37 | stone_pickaxe |
| 00:00 | milestone | -1,11,37 | furnace |
| 00:00 | milestone | -1,11,37 | raw_iron |
| 00:00 | milestone | -1,11,37 | shield |
| 00:00 | milestone | -1,11,37 | bucket |
| 00:00 | milestone | -1,11,37 | iron_pickaxe |
| 00:00 | split | -1,11,37 | SPLIT_1 auto-passed (past stone era) |
| 00:00 | split | -1,11,37 | SPLIT_2 auto-passed (past surface prep) |
| 00:00 | split | -1,11,37 | SPLIT_3 passed 00:00 |
| 00:00 | checkpoint_skip | -1,11,37 | existing split3_iron_ready kept |
| 00:03 | log | -1,11,37 | MILESTONE FLINT_STEEL phase=diamond inv={"log":0,"cobblestone":562,"iron_ingot":1,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_an |
| 00:07 | milestone | -2,11,37 | crafting_table |
| 00:32 | log | -1,12,37 | MILESTONE DIAMOND_SHAFT phase=diamond inv={"log":0,"cobblestone":567,"iron_ingot":1,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_ |
| 03:39 | lag_spike | 0,-3,48 | tick drift 6342ms |
| 03:44 | log | 0,-3,48 | connection ended: socketClosed |
| 04:11 | reconnect | 0,-3,48 | connection lost — attempt 1/5 |
| 04:16 | reconnect | 0,-3,48 | connection lost — attempt 2/5 |
| 04:31 | reconnect | 0,-3,48 | connection lost — attempt 3/5 |
| 05:01 | reconnect | 0,-3,48 | connection lost — attempt 4/5 |
| 06:02 | reconnect | 0,-3,48 | connection lost — attempt 5/5 |

## SWE Root Cause Analysis
- Stop reason: **CONNECTION_LOST** (connection ended/kicked)
- Biggest time sinks: `phaseDiamond` 246s (58% wall), `loopPace` 178s (42% wall)
- SWE root cause (engineer notes): _to be filled in after review_
