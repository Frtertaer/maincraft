# Benchmark Run — run_20261120_044809_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-20T04:48:09.840Z |
| end | 2026-11-20T04:55:08.016Z |
| duration | 418s (7.0 min) |
| wall_clock | 7.0 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | diamond |
| final_phase | diamond |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 155,-59,114 |
| hp | 5.9 |
| food | 15 |
| food_bank | 118 (cooked 118) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split3_iron_ready |

### Inventory (final)
- gravel x8
- stone_axe x1
- leather x1
- flint_and_steel x1
- stick x5
- water_bucket x1
- birch_planks x1
- bone x1
- wheat_seeds x1
- flint x1
- bucket x1
- cobbled_deepslate x61
- stone_pickaxe x1
- raw_iron x1
- cobbled_deepslate x64
- stone_sword x1
- cobblestone x64
- iron_sword x1
- iron_ingot x1
- iron_pickaxe x1
- dirt x11
- birch_log x3
- crafting_table x2
- arrow x2
- cooked_porkchop x14
- cooked_mutton x1
- shield x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:00 |
| stone_pickaxe | 00:00 |
| furnace | 00:00 |
| food_bank_16 | 00:00 |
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
| phaseDiamond | 256.3 | 61.3% |
| loopPace | 99.6 | 23.8% |
| stripMine | 47.1 | 11.3% |
| eat | 15.0 | 3.6% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 0 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 0 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 04:27 | log | 155,-59,107 | [gov] night seal failed — shifting 3 dry blocks |
| 04:35 | log | 155,-59,109 | [gov] night seal failed — shifting 3 dry blocks |
| 04:43 | log | 155,-59,111 | [gov] night seal failed — shifting 3 dry blocks |
| 04:51 | log | 155,-59,113 | [gov] night seal failed — shifting 3 dry blocks |
| 04:59 | log | 155,-59,115 | [gov] night seal failed — shifting 3 dry blocks |
| 05:06 | log | 155,-59,117 | [gov] night seal failed — shifting 3 dry blocks |
| 05:15 | log | 155,-59,119 | [gov] night seal failed — shifting 3 dry blocks |
| 05:23 | log | 155,-59,121 | [gov] night seal failed — shifting 3 dry blocks |
| 05:31 | log | 155,-59,123 | [gov] night seal failed — shifting 3 dry blocks |
| 05:38 | log | 155,-59,125 | [gov] night seal failed — shifting 3 dry blocks |
| 05:46 | log | 155,-59,127 | [gov] night seal failed — shifting 3 dry blocks |
| 05:59 | log | 156,-59,105 | [gov] night seal failed — shifting 3 dry blocks |
| 06:04 | log | 155,-59,108 | [gov] night seal failed — shifting 3 dry blocks |
| 06:08 | log | 155,-59,110 | [gov] night seal failed — shifting 3 dry blocks |
| 06:13 | log | 155,-59,112 | [gov] night seal failed — shifting 3 dry blocks |
| 06:17 | log | 155,-59,114 | [gov] night seal failed — shifting 3 dry blocks |
| 06:22 | log | 155,-59,116 | [gov] night seal failed — shifting 3 dry blocks |
| 06:26 | log | 155,-59,118 | [gov] night seal failed — shifting 3 dry blocks |
| 06:31 | log | 155,-59,120 | [gov] night seal failed — shifting 3 dry blocks |
| 06:35 | log | 155,-59,122 | [gov] night seal failed — shifting 3 dry blocks |
| 06:40 | log | 155,-59,124 | [gov] night seal failed — shifting 3 dry blocks |
| 06:44 | log | 155,-59,126 | [gov] night seal failed — shifting 3 dry blocks |
| 06:49 | log | 155,-59,128 | [gov] night seal failed — shifting 3 dry blocks |
| 06:54 | stall | 155,-59,114 | active=260s maxD=17.2m dy=0.0m no key-item progress |
| 06:54 | stop | 155,-59,114 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseDiamond` 256s (61% wall), `loopPace` 100s (24% wall), `stripMine` 47s (11% wall)
- SWE root cause (engineer notes): _to be filled in after review_
