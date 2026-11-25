# Benchmark Run — run_20261125_175933_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-25T17:59:33.584Z |
| end | 2026-11-25T18:01:02.295Z |
| duration | 89s (1.5 min) |
| wall_clock | 1.5 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | blaze |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 1) |
| final_pos | -1,71,7 |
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
| crafting_table | 00:01 |
| stone_pickaxe | 00:01 |
| furnace | — |
| food_bank_16 | 00:01 |
| raw_iron | — |
| shield | 00:01 |
| bucket | 00:01 |
| iron_pickaxe | 00:01 |
| nether_portal | 00:01 |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:01 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:01 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:01 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | 00:01 | PASS |
| SPLIT_5 blaze rods | blaze_rod >= 7 within 35m of nether entry | 40:00 | — | pending at cutoff |
| SPLIT_6 stronghold ready | blaze_rod >= 7, ender_pearl >= 12, overworld within 55m of nether entry | 55:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseNetherBlaze | 67.3 | 75.9% |
| combat | 13.3 | 15.0% |
| loopPace | 4.7 | 5.3% |
| dead | 2.9 | 3.3% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 0 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 1 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:01 | split | 18,41,10 | SPLIT_4 passed 00:01 |
| 00:01 | checkpoint_skip | 18,41,10 | existing split3_iron_ready kept |
| 00:01 | checkpoint_skip | 18,41,10 | existing split4_nether_entered kept |
| 00:01 | checkpoint_skip | 18,41,10 | existing split4_diamond_pick kept |
| 01:18 | nether_progress | 24,41,16 | tunnel work netD=8.5m |
| 01:18 | hurt | 24,41,16 | hp=18.9 food=20 |
| 01:19 | hurt | 25,40,18 | hp=16.3 food=20 |
| 01:19 | hurt | 25,41,18 | hp=12.7 food=20 |
| 01:19 | hurt | 26,41,19 | hp=12 food=20 |
| 01:20 | hurt | 26,41,19 | hp=11.1 food=20 |
| 01:20 | hurt | 26,41,19 | hp=10.2 food=20 |
| 01:21 | hurt | 26,41,19 | hp=9.3 food=20 |
| 01:21 | hurt | 26,41,19 | hp=8.4 food=20 |
| 01:22 | hurt | 26,41,19 | hp=7.5 food=20 |
| 01:22 | hurt | 26,41,19 | hp=6.6 food=20 |
| 01:23 | hurt | 26,41,19 | hp=5.6 food=20 |
| 01:23 | hurt | 26,41,19 | hp=4.6 food=20 |
| 01:24 | hurt | 26,41,19 | hp=3.6 food=20 |
| 01:24 | hurt | 26,41,19 | hp=2.6 food=20 |
| 01:28 | hurt | 26,41,19 | hp=1.6 food=20 |
| 01:28 | hurt | 26,41,19 | hp=0.6 food=20 |
| 01:28 | death | 26,41,19 | #1 phase=blaze |
| 01:28 | stop | 26,41,19 | DEATH_LIMIT_REACHED |
| 01:28 | phase | 26,41,19 | blaze -> wood |
| 01:28 | respawn | 26,41,19 | phase=wood |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (1 deaths >= limit 1)
- Biggest time sinks: `phaseNetherBlaze` 67s (76% wall), `combat` 13s (15% wall), `loopPace` 5s (5% wall)
- SWE root cause (engineer notes): _to be filled in after review_
