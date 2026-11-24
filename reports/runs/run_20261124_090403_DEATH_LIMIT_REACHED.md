# Benchmark Run — run_20261124_090403_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-24T09:04:03.660Z |
| end | 2026-11-24T09:10:57.808Z |
| duration | 414s (6.9 min) |
| wall_clock | 6.9 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | blaze |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 1) |
| final_pos | -8,77,1 |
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
| loopPace | 250.4 | 60.5% |
| phaseNetherBlaze | 163.4 | 39.5% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 6 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 1 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:01 | milestone | 18,41,10 | iron_pickaxe |
| 00:01 | milestone | 18,41,10 | nether_portal |
| 00:01 | split | 18,41,10 | SPLIT_1 auto-passed (nether resume) |
| 00:01 | split | 18,41,10 | SPLIT_2 auto-passed (nether resume) |
| 00:01 | split | 18,41,10 | SPLIT_3 auto-passed (nether resume) |
| 00:01 | split | 18,41,10 | SPLIT_4 passed 00:01 |
| 00:01 | checkpoint_skip | 18,41,10 | existing split3_iron_ready kept |
| 00:01 | checkpoint_skip | 18,41,10 | existing split4_nether_entered kept |
| 00:01 | checkpoint_skip | 18,41,10 | existing split4_diamond_pick kept |
| 00:59 | nether_progress | 19,49,10 | tunnel work netD=8.2m |
| 01:04 | nether_progress | 19,59,10 | frontier 18m from portal |
| 01:18 | nether_progress | 19,78,10 | frontier 37m from portal |
| 01:29 | lag_spike | 19,91,10 | tick drift 6130ms |
| 01:31 | nether_progress | 19,96,10 | frontier 55m from portal |
| 02:05 | lag_spike | 27,104,10 | tick drift 8185ms |
| 02:16 | lag_spike | 30,104,10 | keepalive gap 20414ms |
| 02:16 | lag_spike | 30,104,10 | tick drift 5917ms |
| 03:07 | lag_spike | 30,104,10 | tick drift 5936ms |
| 05:59 | lag_spike | 30,104,10 | tick drift 5611ms |
| 06:50 | nether_progress | 27,93,10 | tunnel work netD=11.3m |
| 06:52 | hurt | 27,41,10 | hp=20 food=20 |
| 06:52 | death | 27,41,10 | #1 phase=blaze |
| 06:52 | stop | 27,41,10 | DEATH_LIMIT_REACHED |
| 06:52 | respawn | 27,41,10 | phase=wood |
| 06:53 | phase | -8,77,1 | blaze -> wood |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (1 deaths >= limit 1)
- Biggest time sinks: `loopPace` 250s (60% wall), `phaseNetherBlaze` 163s (39% wall)
- SWE root cause (engineer notes): _to be filled in after review_
