# Benchmark Run — run_20261124_095938_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-24T09:59:38.460Z |
| end | 2026-11-24T10:10:05.932Z |
| duration | 627s (10.5 min) |
| wall_clock | 10.5 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | blaze |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 1) |
| final_pos | -1,67,4 |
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
| phaseNetherBlaze | 434.4 | 69.2% |
| loopPace | 173.8 | 27.7% |
| combat | 19.2 | 3.1% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 2 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 1 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | split | 18,41,10 | SPLIT_1 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_2 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_3 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_4 passed 00:00 |
| 00:00 | checkpoint_skip | 18,41,10 | existing split3_iron_ready kept |
| 00:00 | checkpoint_skip | 18,41,10 | existing split4_nether_entered kept |
| 00:00 | checkpoint_skip | 18,41,10 | existing split4_diamond_pick kept |
| 00:31 | lag_spike | 19,43,9 | tick drift 5734ms |
| 00:50 | nether_progress | 18,49,10 | tunnel work netD=8.2m |
| 01:04 | nether_progress | 1,49,10 | frontier 18m from portal |
| 01:12 | lag_spike | -2,49,10 | tick drift 6446ms |
| 01:25 | nether_progress | -18,49,10 | frontier 37m from portal |
| 02:01 | nether_progress | -19,52,-3 | tunnel work netD=13.6m |
| 03:16 | nether_progress | -16,59,-7 | tunnel work netD=8.4m |
| 04:57 | nether_progress | -1,70,-11 | tunnel work netD=8.6m |
| 05:08 | hurt | -7,73,-11 | hp=20 food=20 |
| 05:11 | hurt | -9,72,-13 | hp=19.6 food=20 |
| 05:11 | hurt | -9,72,-13 | hp=18.7 food=20 |
| 05:30 | nether_progress | -10,83,-13 | frontier 55m from portal |
| 10:26 | hurt | 20,74,-14 | hp=19.7 food=17 |
| 10:26 | nether_progress | 20,74,-14 | tunnel work netD=41.2m |
| 10:26 | death | 20,74,-14 | #1 phase=blaze |
| 10:26 | stop | 20,74,-14 | DEATH_LIMIT_REACHED |
| 10:27 | respawn | 20,74,-14 | phase=wood |
| 10:27 | phase | -1,67,4 | blaze -> wood |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (1 deaths >= limit 1)
- Biggest time sinks: `phaseNetherBlaze` 434s (69% wall), `loopPace` 174s (28% wall), `combat` 19s (3% wall)
- SWE root cause (engineer notes): _to be filled in after review_
