# Benchmark Run — run_20261126_075109_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-26T07:51:09.801Z |
| end | 2026-11-26T08:01:38.077Z |
| duration | 628s (10.5 min) |
| wall_clock | 10.5 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | blaze |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 1) |
| final_pos | 2,76,10 |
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
| phaseNetherBlaze | 555.5 | 88.4% |
| loopPace | 57.7 | 9.2% |
| progressionStep | 7.7 | 1.2% |
| lag_parked | 5.7 | 0.9% |
| combat | 1.2 | 0.2% |
| dead | 0.5 | 0.1% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 3 |
| step_budget_aborts | 0 |
| relocations | 0 |
| column_relocations | 1 |
| phase_changes | 1 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | checkpoint_skip | 18,41,10 | existing split3_iron_ready kept |
| 00:00 | checkpoint_skip | 18,41,10 | existing split4_nether_entered kept |
| 00:00 | checkpoint_skip | 18,41,10 | existing split4_diamond_pick kept |
| 00:46 | nether_progress | 18,49,10 | tunnel work netD=8.0m |
| 01:24 | nether_progress | 18,57,11 | tunnel work netD=8.3m |
| 01:30 | nether_progress | 18,59,11 | frontier 18m from portal |
| 02:24 | nether_progress | -7,68,11 | frontier 36m from portal |
| 03:51 | nether_progress | -21,66,-1 | tunnel work netD=18.2m |
| 05:08 | nether_progress | -21,65,-21 | frontier 55m from portal |
| 06:29 | nether_progress | -14,72,-33 | tunnel work netD=8.5m |
| 07:47 | nether_progress | -14,80,-31 | tunnel work netD=8.5m |
| 09:38 | nether_progress | -6,82,-31 | tunnel work netD=8.3m |
| 10:05 | hurt | -6,84,-33 | hp=20 food=20 |
| 10:05 | hurt | -6,83,-33 | hp=18 food=20 |
| 10:20 | lag_spike | -6,83,-33 | tick drift 15668ms |
| 10:21 | hurt | -6,83,-33 | hp=14.6 food=20 |
| 10:21 | hurt | -6,83,-33 | hp=11.2 food=20 |
| 10:21 | hurt | -6,83,-33 | hp=7.6 food=20 |
| 10:21 | hurt | -6,83,-33 | hp=3.9 food=20 |
| 10:21 | death | -6,83,-33 | #1 phase=blaze |
| 10:21 | stop | -6,83,-33 | DEATH_LIMIT_REACHED |
| 10:21 | lag_spike | -6,83,-33 | keepalive gap 23584ms |
| 10:21 | respawn | -6,83,-33 | phase=wood |
| 10:21 | phase | 3,76,10 | blaze -> wood |
| 10:28 | lag_spike | 3,76,10 | tick drift 6688ms |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (1 deaths >= limit 1)
- Biggest time sinks: `phaseNetherBlaze` 555s (88% wall), `loopPace` 58s (9% wall), `progressionStep` 8s (1% wall)
- SWE root cause (engineer notes): _to be filled in after review_
