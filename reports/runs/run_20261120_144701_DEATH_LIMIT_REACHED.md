# Benchmark Run — run_20261120_144701_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-20T14:47:01.196Z |
| end | 2026-11-20T15:03:54.954Z |
| duration | 1014s (16.9 min) |
| wall_clock | 16.9 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | diamond |
| final_phase | wood |
| clear | false |
| deaths | 2 (limit 2) |
| final_pos | -9,77,-1 |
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
| phaseDiamond | 842.8 | 83.1% |
| surfaceForAir | 50.3 | 5.0% |
| sealNightHole | 48.9 | 4.8% |
| combat | 38.1 | 3.8% |
| swimToLand | 19.4 | 1.9% |
| loopPace | 12.9 | 1.3% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 2 |
| jev_calls | 0 |
| server_lag_spikes | 1 |
| step_budget_aborts | 2 |
| relocations | 0 |
| phase_changes | 1 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 14:44 | hurt | 123,-10,95 | hp=17 food=20 |
| 14:45 | hurt | 123,-10,95 | hp=17 food=20 |
| 14:46 | hurt | 123,-10,95 | hp=16.4 food=20 |
| 14:46 | zero_hit_abort | 123,-10,95 | [2026-11-20T15:01:47.735Z] [combat] 0 hits in 10s — ignore 1528 cave_spider |
| 14:47 | hurt | 123,-10,96 | hp=15.2 food=20 |
| 14:48 | hurt | 123,-10,96 | hp=13.8 food=20 |
| 14:49 | hurt | 123,-10,96 | hp=11.9 food=20 |
| 14:49 | hurt | 123,-10,95 | hp=10.1 food=20 |
| 14:50 | hurt | 123,-10,94 | hp=8.2 food=20 |
| 14:51 | hurt | 123,-10,93 | hp=6.2 food=20 |
| 14:51 | hurt | 122,-10,93 | hp=4.2 food=20 |
| 14:52 | hurt | 122,-10,93 | hp=2.2 food=20 |
| 14:53 | hurt | 123,-10,93 | hp=0.2 food=20 |
| 14:53 | death | 123,-10,93 | #1 phase=diamond |
| 14:53 | respawn | 123,-10,93 | phase=wood |
| 14:53 | phase | 4,63,-1 | diamond -> wood |
| 14:54 | log | 4,63,-1 | drop written off @123,-10,93 |
| 15:39 | log | 2,60,4 | [burrow] night seal failed — not pillaring |
| 16:01 | log | 2,61,4 | [burrow] night seal failed — not pillaring |
| 16:21 | log | 2,61,4 | [burrow] night seal failed — not pillaring |
| 16:33 | hurt | 2,60,4 | hp=20 food=20 |
| 16:33 | death | 2,60,4 | #2 phase=diamond |
| 16:33 | stop | 2,60,4 | DEATH_LIMIT_REACHED |
| 16:33 | respawn | 2,60,4 | phase=wood |
| 16:53 | log | -9,77,-1 | [burrow] night seal failed — not pillaring |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (2 deaths >= limit 2)
- Biggest time sinks: `phaseDiamond` 843s (83% wall), `surfaceForAir` 50s (5% wall), `sealNightHole` 49s (5% wall)
- SWE root cause (engineer notes): _to be filled in after review_
