# Benchmark Run — run_20261119_210927_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-19T21:09:27.613Z |
| end | 2026-11-19T21:12:54.269Z |
| duration | 207s (3.4 min) |
| wall_clock | 3.4 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | diamond |
| final_phase | wood |
| clear | false |
| deaths | 2 (limit 2) |
| final_pos | -9,77,-6 |
| hp | 20 |
| food | 20 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split3_iron_ready |

### Inventory (final)
_empty_

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:03 |
| stone_pickaxe | 00:03 |
| furnace | — |
| food_bank_16 | 00:03 |
| raw_iron | — |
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
| burrowForNight | 66.3 | 32.1% |
| phaseDiamond | 59.3 | 28.7% |
| sealNightHole | 38.9 | 18.8% |
| surfaceForAir | 32.4 | 15.7% |
| loopPace | 8.8 | 4.3% |
| dead | 0.5 | 0.2% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 1 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 1 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 01:34 | checkpoint_skip | 144,60,107 | existing split3_iron_ready kept |
| 01:35 | hurt | 144,60,107 | hp=3.7 food=20 |
| 01:36 | hurt | 144,60,107 | hp=3.1 food=20 |
| 01:37 | hurt | 144,61,107 | hp=2 food=20 |
| 01:38 | hurt | 144,61,107 | hp=0.5 food=20 |
| 01:38 | death | 144,61,107 | #1 phase=diamond |
| 01:38 | step_fail | 144,61,107 | step cancelled (watchdog) |
| 01:38 | phase | 144,61,107 | diamond -> wood |
| 01:38 | respawn | 144,61,107 | phase=wood |
| 01:39 | log | 2,73,-5 | drop written off @144,61,107 |
| 02:05 | lag_spike | 4,69,-5 | tick drift 5628ms |
| 02:41 | hurt | -3,71,5 | hp=20 food=20 |
| 02:42 | hurt | -3,70,4 | hp=18.3 food=20 |
| 02:45 | hurt | -2,69,3 | hp=16.8 food=20 |
| 02:46 | hurt | -2,68,2 | hp=13.8 food=20 |
| 02:50 | hurt | -2,67,2 | hp=10.8 food=20 |
| 02:50 | log | -1,60,0 | [burrow] night seal failed — not pillaring |
| 02:50 | hurt | -2,62,1 | hp=8.8 food=19 |
| 02:51 | hurt | -2,63,1 | hp=5.8 food=19 |
| 03:18 | hurt | 2,60,4 | hp=3.8 food=17 |
| 03:19 | hurt | 2,60,4 | hp=0.8 food=17 |
| 03:19 | death | 2,60,4 | #2 phase=diamond |
| 03:19 | stop | 2,60,4 | DEATH_LIMIT_REACHED |
| 03:19 | respawn | 2,60,4 | phase=wood |
| 03:26 | log | -9,77,-6 | [burrow] night seal failed — not pillaring |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (2 deaths >= limit 2)
- Biggest time sinks: `burrowForNight` 66s (32% wall), `phaseDiamond` 59s (29% wall), `sealNightHole` 39s (19% wall)
- SWE root cause (engineer notes): _to be filled in after review_
