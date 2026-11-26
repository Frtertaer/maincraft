# Benchmark Run — run_20261126_033122_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-26T03:31:22.726Z |
| end | 2026-11-26T04:06:13.488Z |
| duration | 2091s (34.8 min) |
| wall_clock | 34.8 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | blaze |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 1) |
| final_pos | -7,77,1 |
| hp | 20 |
| food | 20 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split4_diamond_pick |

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
| nether_portal | 00:00 |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:00 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:00 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:00 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | 00:00 | PASS |
| SPLIT_5 blaze rods | blaze_rod >= 7 within 35m of nether entry | 40:00 | — | pending at cutoff |
| SPLIT_6 stronghold ready | blaze_rod >= 7, ender_pearl >= 12, overworld within 55m of nether entry | 55:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseNetherBlaze | 1822.5 | 87.2% |
| loopPace | 199.4 | 9.5% |
| progressionStep | 47.6 | 2.3% |
| combat | 20.7 | 1.0% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 1 |
| jev_calls | 0 |
| server_lag_spikes | 1 |
| step_budget_aborts | 0 |
| relocations | 0 |
| column_relocations | 2 |
| phase_changes | 0 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 18:30 | nether_progress | 26,96,-51 | tunnel work netD=8.1m |
| 19:13 | nether_progress | 28,88,-53 | tunnel work netD=8.5m |
| 20:33 | nether_progress | 25,80,-54 | tunnel work netD=8.6m |
| 20:52 | hurt | 23,77,-50 | hp=20 food=20 |
| 21:11 | zero_hit_abort | 18,76,-48 | [2026-11-26T03:52:33.901Z] [combat] 0 hits in 10s — ignore 854 magma_cube |
| 22:54 | nether_progress | 30,73,-54 | tunnel work netD=8.1m |
| 23:30 | nether_progress | 31,81,-54 | tunnel work netD=8.1m |
| 24:26 | nether_progress | 33,90,-53 | tunnel work netD=8.2m |
| 25:46 | nether_progress | 32,98,-52 | tunnel work netD=8.2m |
| 26:06 | nether_progress | 32,107,-53 | frontier 92m from portal |
| 27:15 | nether_progress | 36,114,-52 | tunnel work netD=8.0m |
| 28:51 | nether_progress | 72,114,-52 | frontier 110m from portal |
| 30:01 | nether_progress | 64,113,-52 | tunnel work netD=8.1m |
| 31:10 | nether_progress | 75,110,-53 | tunnel work netD=12.5m |
| 32:19 | nether_progress | 60,108,-47 | tunnel work netD=8.2m |
| 34:10 | nether_progress | 61,115,-45 | tunnel work netD=8.3m |
| 34:48 | nether_progress | 77,102,-45 | tunnel work netD=20.1m |
| 34:48 | hurt | 77,102,-45 | hp=20 food=20 |
| 34:48 | hurt | 76,102,-45 | hp=11 food=20 |
| 34:49 | hurt | 76,102,-45 | hp=7.6 food=20 |
| 34:49 | hurt | 76,102,-45 | hp=4.1 food=20 |
| 34:50 | hurt | 76,102,-45 | hp=0.5 food=20 |
| 34:50 | death | 76,102,-45 | #1 phase=blaze |
| 34:50 | stop | 76,102,-45 | DEATH_LIMIT_REACHED |
| 34:50 | respawn | 76,102,-45 | phase=wood |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (1 deaths >= limit 1)
- Biggest time sinks: `phaseNetherBlaze` 1822s (87% wall), `loopPace` 199s (10% wall), `progressionStep` 48s (2% wall)
- SWE root cause (engineer notes): _to be filled in after review_
