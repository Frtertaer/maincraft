# Benchmark Run — run_20261118_173943_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-18T17:39:43.174Z |
| end | 2026-11-18T18:13:44.111Z |
| duration | 2041s (34.0 min) |
| wall_clock | 34.0 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | diamond |
| final_phase | diamond |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 22,66,7 |
| hp | 1 |
| food | 0 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split3_iron_ready |

### Inventory (final)
- leather x1
- raw_iron x4
- bucket x1
- iron_ingot x4
- iron_pickaxe x1
- stone_pickaxe x1
- coal x7
- flint x1
- gravel x2
- furnace x1
- flint_and_steel x1
- crafting_table x1
- string x1
- spider_eye x1
- stone_axe x1
- sand x3
- stone_sword x1
- cobblestone x63
- cobblestone x64
- shield x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:42 |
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
| nightSealWait | 727.2 | 35.6% |
| progressionStep | 404.3 | 19.8% |
| stairwayUp | 395.5 | 19.4% |
| phaseDiamond | 158.7 | 7.8% |
| ensureFed | 94.5 | 4.6% |
| sealNightHole | 62.7 | 3.1% |
| loopPace | 56.9 | 2.8% |
| burrowSmelt | 55.3 | 2.7% |
| combat | 41.9 | 2.1% |
| smelt | 40.7 | 2.0% |
| eat | 1.5 | 0.1% |
| lag_parked | 0.8 | 0.0% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 5 |
| combat_zero_hit_aborts | 2 |
| jev_calls | 14 (errors: short_optlist=14) |
| server_lag_spikes | 4 |
| step_budget_aborts | 2 |
| relocations | 0 |
| phase_changes | 0 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 23:34 | jev | 25,69,29 | pick=none status=short_optlist |
| 24:06 | jev | 28,68,24 | pick=none status=short_optlist |
| 24:41 | jev | 28,68,24 | pick=none status=short_optlist |
| 25:14 | step_fail | 28,68,24 | scratch shift stuck y=68 |
| 25:16 | jev | 28,68,24 | pick=none status=short_optlist |
| 25:51 | jev | 35,68,17 | pick=none status=short_optlist |
| 26:26 | jev | 38,67,23 | pick=none status=short_optlist |
| 27:01 | jev | 39,68,28 | pick=none status=short_optlist |
| 27:24 | step_fail | 35,67,17 | scratch shift stuck y=67 |
| 27:26 | jev | 35,67,17 | pick=none status=short_optlist |
| 27:48 | step_fail | 31,66,11 | scratch shift stuck y=66 |
| 27:50 | jev | 31,66,11 | pick=none status=short_optlist |
| 28:11 | step_fail | 32,66,11 | scratch shift stuck y=66 |
| 28:14 | jev | 31,66,11 | pick=none status=short_optlist |
| 28:29 | step_fail | 32,66,11 | scratch shift stuck y=66 |
| 28:50 | jev | 24,65,3 | pick=none status=short_optlist |
| 28:53 | lag_spike | 24,65,3 | tick drift 5636ms |
| 29:12 | lag_spike | 22,70,7 | tick drift 5507ms |
| 29:28 | jev | 23,67,4 | pick=none status=short_optlist |
| 29:32 | lag_spike | 23,68,4 | tick drift 5551ms |
| 29:46 | log | 22,68,4 | [burrow] night seal failed — not pillaring |
| 29:46 | log | 22,68,4 | [gov] night seal failed — shifting 3 dry blocks |
| 33:49 | stall | 22,66,7 | active=678s maxD=3.0m dy=2.0m no key-item progress |
| 33:49 | stop | 22,66,7 | STALL_DETECTED |
| 33:56 | log | 22,66,7 | [burrow] night seal failed — not pillaring |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `nightSealWait` 727s (36% wall), `progressionStep` 404s (20% wall), `stairwayUp` 396s (19% wall)
- SWE root cause (engineer notes): _to be filled in after review_
