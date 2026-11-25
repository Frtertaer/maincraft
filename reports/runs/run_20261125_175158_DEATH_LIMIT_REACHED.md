# Benchmark Run — run_20261125_175158_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-25T17:51:58.323Z |
| end | 2026-11-25T17:53:00.071Z |
| duration | 62s (1.0 min) |
| wall_clock | 1.0 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | blaze |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 1) |
| final_pos | -10,72,7 |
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
| crafting_table | 00:02 |
| stone_pickaxe | 00:02 |
| furnace | — |
| food_bank_16 | 00:02 |
| raw_iron | — |
| shield | 00:02 |
| bucket | 00:02 |
| iron_pickaxe | 00:02 |
| nether_portal | 00:02 |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:02 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:02 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:02 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | 00:02 | PASS |
| SPLIT_5 blaze rods | blaze_rod >= 7 within 35m of nether entry | 40:00 | — | pending at cutoff |
| SPLIT_6 stronghold ready | blaze_rod >= 7, ender_pearl >= 12, overworld within 55m of nether entry | 55:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseNetherBlaze | 52.0 | 84.1% |
| combat | 8.5 | 13.8% |
| loopPace | 0.6 | 0.9% |
| dead | 0.5 | 0.8% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 0 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 0 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:02 | split | 18,41,10 | SPLIT_4 passed 00:02 |
| 00:02 | checkpoint_skip | 18,41,10 | existing split3_iron_ready kept |
| 00:02 | checkpoint_skip | 18,41,10 | existing split4_nether_entered kept |
| 00:02 | checkpoint_skip | 18,41,10 | existing split4_diamond_pick kept |
| 00:52 | hurt | 23,41,13 | hp=20 food=20 |
| 00:53 | hurt | 24,40,16 | hp=18.9 food=20 |
| 00:54 | nether_progress | 24,40,16 | tunnel work netD=8.3m |
| 00:54 | hurt | 24,40,16 | hp=15.7 food=20 |
| 00:55 | hurt | 23,41,16 | hp=12.6 food=20 |
| 00:55 | hurt | 23,41,16 | hp=11.8 food=20 |
| 00:56 | hurt | 23,41,16 | hp=11.1 food=20 |
| 00:56 | hurt | 23,41,16 | hp=10.2 food=20 |
| 00:57 | hurt | 23,41,16 | hp=9.3 food=20 |
| 00:57 | hurt | 23,41,16 | hp=8.4 food=20 |
| 00:58 | hurt | 23,41,16 | hp=7.5 food=20 |
| 00:58 | hurt | 23,41,16 | hp=6.6 food=20 |
| 00:59 | hurt | 23,41,16 | hp=5.6 food=20 |
| 00:59 | hurt | 23,41,16 | hp=4.6 food=20 |
| 01:00 | hurt | 23,41,16 | hp=3.6 food=20 |
| 01:00 | hurt | 23,41,16 | hp=2.6 food=20 |
| 01:01 | hurt | 23,41,16 | hp=1.6 food=20 |
| 01:01 | hurt | 23,41,16 | hp=0.6 food=20 |
| 01:01 | death | 23,41,16 | #1 phase=blaze |
| 01:01 | stop | 23,41,16 | DEATH_LIMIT_REACHED |
| 01:01 | respawn | 23,41,16 | phase=blaze |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (1 deaths >= limit 1)
- Biggest time sinks: `phaseNetherBlaze` 52s (84% wall), `combat` 9s (14% wall), `loopPace` 1s (1% wall)
- SWE root cause (engineer notes): _to be filled in after review_
