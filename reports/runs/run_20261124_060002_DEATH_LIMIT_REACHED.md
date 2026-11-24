# Benchmark Run — run_20261124_060002_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-24T06:00:02.847Z |
| end | 2026-11-24T06:07:27.025Z |
| duration | 444s (7.4 min) |
| wall_clock | 7.4 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | blaze |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 1) |
| final_pos | 5,64,2 |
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
| SPLIT_5 blaze rods | blaze_rod >= 7 within 35m of nether entry | 35:00 | — | pending at cutoff |
| SPLIT_6 stronghold ready | blaze_rod >= 7, ender_pearl >= 12, overworld within 55m of nether entry | 55:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseNetherBlaze | 392.5 | 88.4% |
| combat | 25.8 | 5.8% |
| loopPace | 25.8 | 5.8% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 5 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 1 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:01 | checkpoint_skip | 18,41,10 | existing split4_nether_entered kept |
| 00:01 | checkpoint_skip | 18,41,10 | existing split4_diamond_pick kept |
| 00:36 | lag_spike | 19,43,11 | tick drift 6326ms |
| 00:56 | nether_progress | 19,49,10 | tunnel work netD=8.2m |
| 01:04 | lag_spike | 19,49,10 | tick drift 7604ms |
| 01:10 | nether_progress | 1,49,10 | frontier 19m from portal |
| 01:18 | lag_spike | -1,49,10 | keepalive gap 21618ms |
| 01:18 | lag_spike | -1,49,10 | tick drift 7441ms |
| 01:35 | nether_progress | -18,49,5 | frontier 37m from portal |
| 02:25 | nether_progress | -18,52,-3 | tunnel work netD=8.2m |
| 03:05 | hurt | -18,55,-9 | hp=20 food=20 |
| 03:11 | nether_progress | -18,56,-11 | tunnel work netD=8.1m |
| 04:22 | nether_progress | -18,64,-22 | tunnel work netD=8.4m |
| 04:26 | nether_progress | -18,64,-26 | frontier 55m from portal |
| 06:54 | nether_progress | -16,73,-16 | tunnel work netD=15.8m |
| 07:04 | lag_spike | -16,76,-15 | tick drift 6749ms |
| 07:15 | hurt | -13,75,-15 | hp=20 food=20 |
| 07:18 | hurt | -13,75,-16 | hp=14.6 food=20 |
| 07:18 | hurt | -15,76,-18 | hp=8.6 food=20 |
| 07:19 | hurt | -15,76,-18 | hp=4.6 food=20 |
| 07:20 | hurt | -14,77,-18 | hp=0.6 food=20 |
| 07:20 | death | -14,77,-18 | #1 phase=blaze |
| 07:20 | stop | -14,77,-18 | DEATH_LIMIT_REACHED |
| 07:21 | respawn | -14,77,-18 | phase=wood |
| 07:21 | phase | 5,64,2 | blaze -> wood |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (1 deaths >= limit 1)
- Biggest time sinks: `phaseNetherBlaze` 393s (88% wall), `combat` 26s (6% wall), `loopPace` 26s (6% wall)
- SWE root cause (engineer notes): _to be filled in after review_
