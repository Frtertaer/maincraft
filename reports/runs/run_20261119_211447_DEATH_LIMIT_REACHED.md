# Benchmark Run — run_20261119_211447_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-19T21:14:47.537Z |
| end | 2026-11-19T21:56:15.713Z |
| duration | 2488s (41.5 min) |
| wall_clock | 41.5 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | diamond |
| final_phase | wood |
| clear | false |
| deaths | 2 (limit 2) |
| final_pos | 4,72,10 |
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
| crafting_table | 00:01 |
| stone_pickaxe | 00:01 |
| furnace | 04:29 |
| food_bank_16 | 00:01 |
| raw_iron | — |
| shield | 00:01 |
| bucket | 00:01 |
| iron_pickaxe | 00:01 |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:01 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:01 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:01 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| foodExpeditionLeg | 493.5 | 19.8% |
| phaseStone | 357.4 | 14.4% |
| phaseIron | 313.9 | 12.6% |
| stairwayUp | 310.2 | 12.5% |
| phaseDiamond | 309.8 | 12.5% |
| surfaceForAir | 144.5 | 5.8% |
| loopPace | 112.6 | 4.5% |
| sealNightHole | 107.2 | 4.3% |
| stockFood | 88.8 | 3.6% |
| gotoLogSite | 79.6 | 3.2% |
| nightSealWait | 60.7 | 2.4% |
| burrowForNight | 59.3 | 2.4% |
| burrowSmelt | 18.5 | 0.7% |
| ensureFed | 15.3 | 0.6% |
| lag_parked | 13.1 | 0.5% |
| swimToLand | 3.2 | 0.1% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 4 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 15 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 4 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 22:05 | hurt | 107,61,186 | hp=15 food=17 |
| 22:05 | hurt | 107,61,186 | hp=11 food=17 |
| 22:06 | hurt | 107,61,186 | hp=7 food=17 |
| 22:06 | hurt | 107,61,186 | hp=3 food=17 |
| 22:06 | death | 107,61,186 | #1 phase=diamond |
| 22:06 | respawn | 107,61,186 | phase=diamond |
| 22:06 | phase | -7,75,-5 | diamond -> wood |
| 22:09 | log | -7,75,-5 | drop written off @107,61,186 |
| 24:43 | phase | -5,65,2 | wood -> stone |
| 25:03 | phase | -6,65,2 | stone -> iron |
| 28:22 | night_wait_end | -6,66,2 | first sealed night over — split clocks restarted |
| 38:31 | lag_spike | 67,112,134 | tick drift 5619ms |
| 38:59 | lag_spike | 67,124,134 | tick drift 5885ms |
| 39:11 | lag_spike | 67,127,134 | tick drift 5814ms |
| 39:33 | log | 67,129,134 | [burrow] night seal failed — not pillaring |
| 39:53 | log | 67,120,134 | [burrow] night seal failed — not pillaring |
| 40:04 | lag_spike | 67,120,134 | tick drift 11229ms |
| 40:55 | lag_spike | 67,120,166 | keepalive gap 23753ms |
| 40:56 | lag_spike | 67,120,166 | tick drift 21904ms |
| 41:27 | hurt | 74,71,121 | hp=20 food=11 |
| 41:27 | death | 74,71,121 | #2 phase=iron |
| 41:27 | stop | 74,71,121 | DEATH_LIMIT_REACHED |
| 41:27 | respawn | 74,71,121 | phase=wood |
| 41:28 | phase | 4,72,10 | iron -> wood |
| 41:28 | log | 4,72,10 | [burrow] night seal failed — not pillaring |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (2 deaths >= limit 2)
- Biggest time sinks: `foodExpeditionLeg` 493s (20% wall), `phaseStone` 357s (14% wall), `phaseIron` 314s (13% wall)
- SWE root cause (engineer notes): _to be filled in after review_
