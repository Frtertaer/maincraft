# Benchmark Run — run_20261126_043536_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-26T04:35:36.178Z |
| end | 2026-11-26T05:01:11.276Z |
| duration | 1535s (25.6 min) |
| wall_clock | 25.6 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | blaze |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 1) |
| final_pos | 9,71,-4 |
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
| phaseNetherBlaze | 1116.1 | 72.7% |
| loopPace | 417.9 | 27.2% |
| dead | 0.7 | 0.0% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 17 |
| step_budget_aborts | 0 |
| relocations | 0 |
| column_relocations | 0 |
| phase_changes | 1 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 01:11 | nether_progress | 18,59,10 | frontier 18m from portal |
| 02:01 | nether_progress | 18,78,10 | frontier 37m from portal |
| 02:39 | lag_spike | 18,82,10 | tick drift 5656ms |
| 05:13 | lag_spike | 17,85,10 | tick drift 5842ms |
| 05:27 | lag_spike | 17,85,10 | tick drift 6545ms |
| 06:58 | lag_spike | 17,86,10 | tick drift 5811ms |
| 07:36 | lag_spike | 17,86,10 | tick drift 5582ms |
| 08:04 | lag_spike | 17,85,10 | tick drift 5503ms |
| 10:57 | lag_spike | 17,86,10 | tick drift 5536ms |
| 11:45 | lag_spike | 17,84,10 | tick drift 5561ms |
| 12:02 | lag_spike | 18,83,11 | tick drift 6038ms |
| 14:11 | lag_spike | 17,86,10 | tick drift 5506ms |
| 15:17 | lag_spike | 18,83,9 | tick drift 5607ms |
| 15:29 | lag_spike | 18,83,9 | tick drift 5549ms |
| 19:30 | lag_spike | 17,86,10 | tick drift 6706ms |
| 21:15 | lag_spike | 17,85,10 | tick drift 5751ms |
| 22:20 | lag_spike | 17,87,10 | tick drift 5874ms |
| 23:56 | lag_spike | 17,87,10 | tick drift 6019ms |
| 25:23 | lag_spike | 18,83,9 | tick drift 5685ms |
| 25:33 | nether_progress | 17,62,9 | tunnel work netD=23.3m |
| 25:34 | hurt | 17,41,9 | hp=20 food=20 |
| 25:34 | death | 17,41,9 | #1 phase=blaze |
| 25:34 | stop | 17,41,9 | DEATH_LIMIT_REACHED |
| 25:34 | phase | 17,41,9 | blaze -> wood |
| 25:34 | respawn | 17,41,9 | phase=wood |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (1 deaths >= limit 1)
- Biggest time sinks: `phaseNetherBlaze` 1116s (73% wall), `loopPace` 418s (27% wall), `dead` 1s (0% wall)
- SWE root cause (engineer notes): _to be filled in after review_
