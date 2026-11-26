# Benchmark Run — run_20261126_101808_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-26T10:18:08.026Z |
| end | 2026-11-26T10:19:55.006Z |
| duration | 107s (1.8 min) |
| wall_clock | 1.8 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | blaze |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 1) |
| final_pos | -10,72,11 |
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
| pourLavaLakeObsidian | 44.9 | 41.9% |
| combat | 27.4 | 25.6% |
| phaseNetherBlaze | 27.4 | 25.6% |
| sealNightHole | 5.2 | 4.9% |
| loopPace | 1.7 | 1.6% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 0 |
| step_budget_aborts | 0 |
| relocations | 0 |
| column_relocations | 0 |
| phase_changes | 0 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 01:12 | hurt | 131,-48,94 | hp=2.1 food=20 |
| 01:13 | hurt | 131,-48,94 | hp=2.1 food=19 |
| 01:14 | hurt | 130,-48,94 | hp=2.1 food=20 |
| 01:15 | hurt | 130,-48,94 | hp=3.1 food=20 |
| 01:17 | hurt | 130,-48,94 | hp=4.9 food=20 |
| 01:31 | hurt | 131,-48,94 | hp=14.6 food=20 |
| 01:32 | hurt | 131,-48,94 | hp=13.1 food=20 |
| 01:33 | hurt | 132,-47,95 | hp=11.3 food=20 |
| 01:34 | hurt | 132,-47,95 | hp=10.6 food=20 |
| 01:35 | hurt | 132,-47,95 | hp=8.6 food=20 |
| 01:36 | hurt | 132,-47,95 | hp=6.6 food=20 |
| 01:37 | hurt | 132,-47,95 | hp=4.6 food=20 |
| 01:38 | hurt | 132,-46,95 | hp=2.6 food=20 |
| 01:39 | hurt | 131,-48,95 | hp=2.6 food=19 |
| 01:40 | hurt | 131,-48,95 | hp=3.6 food=20 |
| 01:41 | hurt | 130,-48,95 | hp=4.6 food=20 |
| 01:42 | hurt | 130,-48,95 | hp=4.6 food=20 |
| 01:43 | hurt | 130,-48,95 | hp=4 food=20 |
| 01:44 | hurt | 130,-48,95 | hp=3.8 food=20 |
| 01:45 | hurt | 130,-48,95 | hp=2.2 food=20 |
| 01:46 | hurt | 130,-48,95 | hp=0.6 food=20 |
| 01:46 | death | 130,-48,95 | #1 phase=blaze |
| 01:46 | stop | 130,-48,95 | DEATH_LIMIT_REACHED |
| 01:46 | respawn | 130,-48,95 | phase=wood |
| 01:46 | log | -10,72,11 | [burrow] night seal failed — not pillaring |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (1 deaths >= limit 1)
- Biggest time sinks: `pourLavaLakeObsidian` 45s (42% wall), `combat` 27s (26% wall), `phaseNetherBlaze` 27s (26% wall)
- SWE root cause (engineer notes): _to be filled in after review_
