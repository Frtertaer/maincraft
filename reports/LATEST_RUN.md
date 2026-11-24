# Benchmark Run — run_20261124_221047_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-24T22:10:47.439Z |
| end | 2026-11-24T22:41:55.044Z |
| duration | 1868s (31.1 min) |
| wall_clock | 31.1 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | blaze |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 1) |
| final_pos | -5,77,-1 |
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
| phaseNetherBlaze | 1777.4 | 95.2% |
| loopPace | 89.1 | 4.8% |
| dead | 0.8 | 0.0% |
| lag_parked | 0.1 | 0.0% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 9 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 1 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 09:21 | lag_spike | 175,114,11 | keepalive gap 24194ms |
| 09:21 | lag_spike | 175,114,11 | tick drift 10088ms |
| 09:34 | nether_progress | 186,114,11 | frontier 184m from portal |
| 10:29 | lag_spike | 201,114,-11 | tick drift 5745ms |
| 11:03 | nether_progress | 201,114,-32 | frontier 202m from portal |
| 11:23 | lag_spike | 201,114,-42 | tick drift 6340ms |
| 15:09 | lag_spike | 173,115,-109 | tick drift 5563ms |
| 15:32 | nether_progress | 173,115,-128 | frontier 220m from portal |
| 16:56 | nether_progress | 174,112,-136 | tunnel work netD=8.8m |
| 18:05 | nether_progress | 173,114,-144 | tunnel work netD=8.0m |
| 18:19 | lag_spike | 173,114,-149 | tick drift 5631ms |
| 18:40 | nether_progress | 174,114,-155 | frontier 238m from portal |
| 19:17 | lag_spike | 174,112,-153 | tick drift 5812ms |
| 21:30 | nether_progress | 174,108,-160 | tunnel work netD=8.1m |
| 26:33 | log | 181,105,-157 | MILESTONE BLAZE_FIGHT phase=blaze inv={"log":8,"cobblestone":0,"iron_ingot":1,"diamond":2,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_st |
| 26:45 | nether_progress | 181,103,-160 | tunnel work netD=12.6m |
| 26:50 | nether_progress | 200,103,-161 | frontier 257m from portal |
| 27:15 | nether_progress | 224,104,-161 | frontier 275m from portal |
| 27:19 | log | 227,104,-159 | MILESTONE NETHER_EXPLORE phase=blaze inv={"log":8,"cobblestone":0,"iron_ingot":1,"diamond":2,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and |
| 29:33 | nether_progress | 230,100,-157 | tunnel work netD=8.1m |
| 31:07 | hurt | 214,61,-116 | hp=20 food=17 |
| 31:07 | death | 214,61,-116 | #1 phase=blaze |
| 31:07 | stop | 214,61,-116 | DEATH_LIMIT_REACHED |
| 31:07 | phase | 214,61,-116 | blaze -> wood |
| 31:07 | respawn | 214,61,-116 | phase=wood |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (1 deaths >= limit 1)
- Biggest time sinks: `phaseNetherBlaze` 1777s (95% wall), `loopPace` 89s (5% wall), `dead` 1s (0% wall)
- SWE root cause (engineer notes): _to be filled in after review_
