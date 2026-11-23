# Benchmark Run — run_20261120_052058_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-20T05:20:58.829Z |
| end | 2026-11-20T05:34:06.247Z |
| duration | 787s (13.1 min) |
| wall_clock | 13.1 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | diamond |
| final_phase | wood |
| clear | false |
| deaths | 2 (limit 2) |
| final_pos | 10,70,2 |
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
| crafting_table | 00:00 |
| stone_pickaxe | 00:00 |
| furnace | — |
| food_bank_16 | 00:00 |
| raw_iron | — |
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
| phaseDiamond | 539.6 | 68.5% |
| sealNightHole | 81.6 | 10.4% |
| loopGov | 65.3 | 8.3% |
| surfaceForAir | 57.1 | 7.2% |
| gotoLogSite | 29.8 | 3.8% |
| loopPace | 12.9 | 1.6% |
| dead | 0.5 | 0.1% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 0 |
| step_budget_aborts | 0 |
| relocations | 4 |
| phase_changes | 1 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 11:13 | phase | 188,-11,102 | diamond -> wood |
| 11:13 | respawn | 188,-11,102 | phase=wood |
| 11:13 | log | 9,76,-1 | drop written off @188,-11,102 |
| 11:54 | log | 56,60,12 | [burrow] night seal failed — not pillaring |
| 12:11 | hurt | 56,60,12 | hp=20 food=20 |
| 12:12 | hurt | 56,60,12 | hp=19.2 food=20 |
| 12:16 | hurt | 56,59,12 | hp=18.5 food=20 |
| 12:17 | hurt | 56,59,12 | hp=16.5 food=20 |
| 12:18 | hurt | 56,59,12 | hp=14.5 food=20 |
| 12:19 | hurt | 56,59,12 | hp=13.5 food=20 |
| 12:20 | hurt | 56,59,12 | hp=11.5 food=19 |
| 12:21 | hurt | 56,59,12 | hp=9.5 food=19 |
| 12:22 | log | 56,60,12 | [burrow] night seal failed — not pillaring |
| 12:22 | hurt | 56,60,12 | hp=7.5 food=19 |
| 12:45 | log | 56,60,13 | [burrow] night seal failed — not pillaring |
| 13:01 | night_wait_end | 56,60,13 | first sealed night over — split clocks restarted |
| 13:02 | hurt | 56,60,13 | hp=6.5 food=17 |
| 13:03 | hurt | 56,60,13 | hp=4.5 food=17 |
| 13:04 | hurt | 56,60,13 | hp=2.5 food=17 |
| 13:06 | hurt | 56,60,13 | hp=0.5 food=17 |
| 13:06 | death | 56,60,13 | #2 phase=diamond |
| 13:06 | stop | 56,60,13 | DEATH_LIMIT_REACHED |
| 13:06 | respawn | 56,60,13 | phase=wood |
| 13:06 | log | 10,70,2 | [burrow] night seal failed — not pillaring |
| 13:06 | step_fail | 10,70,2 | no log block nearby |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (2 deaths >= limit 2)
- Biggest time sinks: `phaseDiamond` 540s (69% wall), `sealNightHole` 82s (10% wall), `loopGov` 65s (8% wall)
- SWE root cause (engineer notes): _to be filled in after review_
