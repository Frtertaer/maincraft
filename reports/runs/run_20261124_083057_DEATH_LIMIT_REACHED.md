# Benchmark Run — run_20261124_083057_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-24T08:30:57.098Z |
| end | 2026-11-24T08:36:22.561Z |
| duration | 325s (5.4 min) |
| wall_clock | 5.4 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | blaze |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 1) |
| final_pos | -5,76,1 |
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
| SPLIT_5 blaze rods | blaze_rod >= 7 within 35m of nether entry | 35:00 | — | pending at cutoff |
| SPLIT_6 stronghold ready | blaze_rod >= 7, ender_pearl >= 12, overworld within 55m of nether entry | 55:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseNetherBlaze | 282.0 | 86.7% |
| combat | 30.1 | 9.2% |
| loopPace | 13.2 | 4.1% |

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
| 01:00 | nether_progress | 1,49,10 | frontier 18m from portal |
| 01:10 | lag_spike | -2,49,10 | tick drift 7717ms |
| 01:20 | nether_progress | -18,49,10 | frontier 37m from portal |
| 01:53 | nether_progress | -19,52,0 | tunnel work netD=10.7m |
| 02:41 | nether_progress | -19,56,-7 | tunnel work netD=8.3m |
| 04:03 | nether_progress | -19,64,-18 | tunnel work netD=8.1m |
| 04:53 | hurt | -6,73,-18 | hp=20 food=20 |
| 04:54 | hurt | -6,72,-19 | hp=14.4 food=20 |
| 05:06 | hurt | -6,72,-18 | hp=17.3 food=20 |
| 05:07 | hurt | -6,72,-18 | hp=16.8 food=20 |
| 05:07 | hurt | -6,72,-18 | hp=16.1 food=20 |
| 05:09 | hurt | -6,72,-18 | hp=15.7 food=20 |
| 05:09 | hurt | -6,72,-18 | hp=14.8 food=20 |
| 05:11 | hurt | -7,72,-17 | hp=14.1 food=20 |
| 05:16 | hurt | -7,72,-18 | hp=14.1 food=19 |
| 05:17 | hurt | -7,72,-17 | hp=8.1 food=19 |
| 05:18 | hurt | -7,72,-17 | hp=8.1 food=20 |
| 05:22 | hurt | -7,72,-18 | hp=12.5 food=20 |
| 05:22 | hurt | -7,72,-18 | hp=9 food=20 |
| 05:22 | hurt | -7,72,-18 | hp=5.3 food=20 |
| 05:22 | hurt | -7,72,-17 | hp=1.6 food=20 |
| 05:22 | death | -7,72,-17 | #1 phase=blaze |
| 05:22 | stop | -7,72,-17 | DEATH_LIMIT_REACHED |
| 05:22 | respawn | -7,72,-17 | phase=wood |
| 05:23 | phase | -5,76,1 | blaze -> wood |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (1 deaths >= limit 1)
- Biggest time sinks: `phaseNetherBlaze` 282s (87% wall), `combat` 30s (9% wall), `loopPace` 13s (4% wall)
- SWE root cause (engineer notes): _to be filled in after review_
