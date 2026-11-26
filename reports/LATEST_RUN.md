# Benchmark Run — run_20261126_013559_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-26T01:35:59.739Z |
| end | 2026-11-26T01:51:36.083Z |
| duration | 936s (15.6 min) |
| wall_clock | 15.6 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | blaze |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 1) |
| final_pos | 1,71,8 |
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
| phaseNetherBlaze | 873.5 | 93.3% |
| loopPace | 53.9 | 5.8% |
| progressionStep | 8.6 | 0.9% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 5 |
| step_budget_aborts | 0 |
| relocations | 0 |
| column_relocations | 1 |
| phase_changes | 1 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 07:22 | nether_progress | -19,66,1 | tunnel work netD=9.5m |
| 08:06 | nether_progress | -30,65,-9 | frontier 56m from portal |
| 08:46 | nether_progress | -35,68,-15 | tunnel work netD=8.7m |
| 09:21 | nether_progress | -35,74,-21 | tunnel work netD=8.3m |
| 09:43 | nether_progress | -35,78,-27 | frontier 74m from portal |
| 10:23 | nether_progress | -35,85,-33 | tunnel work netD=8.3m |
| 11:00 | nether_progress | -35,90,-40 | tunnel work netD=8.2m |
| 11:23 | nether_progress | -35,95,-45 | frontier 93m from portal |
| 12:43 | nether_progress | -32,101,-49 | tunnel work netD=8.0m |
| 13:29 | nether_progress | -27,107,-51 | tunnel work netD=8.1m |
| 14:23 | lag_spike | -27,112,-50 | tick drift 8866ms |
| 14:35 | nether_progress | -27,115,-52 | tunnel work netD=8.1m |
| 14:53 | lag_spike | -27,117,-55 | tick drift 6968ms |
| 15:32 | hurt | -12,110,-55 | hp=20 food=20 |
| 15:35 | step_fail | -12,110,-55 | still in lava |
| 15:35 | hurt | -12,110,-55 | hp=16.3 food=20 |
| 15:35 | hurt | -12,110,-55 | hp=12.5 food=20 |
| 15:35 | hurt | -12,110,-55 | hp=8.6 food=20 |
| 15:35 | hurt | -12,110,-55 | hp=4.7 food=20 |
| 15:35 | nether_progress | -12,110,-55 | tunnel work netD=16.1m |
| 15:35 | hurt | -12,110,-55 | hp=0.8 food=20 |
| 15:35 | death | -12,110,-55 | #1 phase=blaze |
| 15:35 | stop | -12,110,-55 | DEATH_LIMIT_REACHED |
| 15:35 | respawn | -12,110,-55 | phase=wood |
| 15:35 | phase | 1,71,8 | blaze -> wood |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (1 deaths >= limit 1)
- Biggest time sinks: `phaseNetherBlaze` 874s (93% wall), `loopPace` 54s (6% wall), `progressionStep` 9s (1% wall)
- SWE root cause (engineer notes): _to be filled in after review_
