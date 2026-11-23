# Benchmark Run — run_20261119_231843_KILLED

## Summary
| field | value |
|---|---|
| start | 2026-11-19T23:18:43.775Z |
| end | 2026-11-19T23:44:01.288Z |
| duration | 1518s (25.3 min) |
| wall_clock | 25.3 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **KILLED** |
| start_phase | wood |
| final_phase | ? |
| clear | false |
| deaths | 1 (limit 2) |
| final_pos | -14,66,-32 |
| hp | 20 |
| food | 20 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split3_iron_ready |

### Inventory (final)
- oak_sapling x1
- oak_log x7
- birch_log x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:03 |
| stone_pickaxe | 00:03 |
| furnace | — |
| food_bank_16 | 00:03 |
| raw_iron | 05:10 |
| shield | 00:03 |
| bucket | 00:03 |
| iron_pickaxe | 00:03 |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:03 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:03 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:03 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseDiamond | 1271.1 | 83.8% |
| burrowForNight | 121.8 | 8.0% |
| surfaceForAir | 57.3 | 3.8% |
| loopPace | 50.4 | 3.3% |
| swimToLand | 9.0 | 0.6% |
| lag_parked | 3.7 | 0.2% |
| eat | 2.0 | 0.1% |
| sealNightHole | 1.3 | 0.1% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 11 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 4 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 1 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 02:35 | checkpoint_skip | 142,60,107 | existing split3_iron_ready kept |
| 02:45 | log | 137,64,108 | [water] flooded column — swimming for shore, basin marked |
| 02:49 | checkpoint_skip | 135,63,108 | existing split3_surface_ready kept |
| 03:05 | checkpoint_skip | 135,61,107 | existing split3_iron_ready kept |
| 03:35 | checkpoint_skip | 132,57,109 | existing split3_iron_ready kept |
| 05:10 | milestone | 132,43,109 | raw_iron |
| 19:00 | hurt | 133,-50,111 | hp=20 food=20 |
| 21:32 | log | 135,-58,114 | [gov] night seal failed — shifting 3 dry blocks |
| 21:59 | log | 136,-57,115 | [gov] night seal failed — shifting 3 dry blocks |
| 22:11 | log | 138,-57,116 | [gov] night seal failed — shifting 3 dry blocks |
| 23:08 | hurt | 140,-57,118 | hp=20 food=17 |
| 23:08 | hurt | 140,-57,118 | hp=16 food=17 |
| 23:09 | hurt | 140,-57,118 | hp=12 food=17 |
| 23:09 | hurt | 140,-57,118 | hp=8 food=17 |
| 23:10 | hurt | 140,-57,118 | hp=7 food=17 |
| 23:11 | hurt | 140,-57,118 | hp=6 food=17 |
| 23:12 | hurt | 140,-57,118 | hp=5 food=17 |
| 23:12 | hurt | 140,-57,118 | hp=1 food=17 |
| 23:12 | death | 140,-57,118 | #1 phase=diamond |
| 23:13 | respawn | 140,-57,118 | phase=wood |
| 23:13 | phase | 2,73,-7 | diamond -> wood |
| 23:13 | log | 2,73,-7 | drop written off @140,-57,118 |
| 24:00 | lag_spike | 11,64,-17 | tick drift 6884ms |
| 24:28 | lag_spike | 2,66,-21 | tick drift 6695ms |
| 25:14 | lag_spike | -8,64,-31 | tick drift 6065ms |

## SWE Root Cause Analysis
- Stop reason: **KILLED** (run ended)
- Biggest time sinks: `phaseDiamond` 1271s (84% wall), `burrowForNight` 122s (8% wall), `surfaceForAir` 57s (4% wall)
- SWE root cause (engineer notes): _to be filled in after review_
