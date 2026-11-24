# Benchmark Run — run_20261124_061926_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-24T06:19:26.777Z |
| end | 2026-11-24T06:30:06.214Z |
| duration | 639s (10.7 min) |
| wall_clock | 10.7 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | blaze |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 1) |
| final_pos | 23,84,-28 |
| hp | 0 |
| food | 18 |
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
| phaseNetherBlaze | 591.5 | 92.5% |
| loopPace | 46.4 | 7.2% |
| lavaEscape | 1.2 | 0.2% |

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
| 00:00 | milestone | 18,41,10 | nether_portal |
| 00:00 | split | 18,41,10 | SPLIT_1 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_2 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_3 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_4 passed 00:00 |
| 00:00 | checkpoint_skip | 18,41,10 | existing split3_iron_ready kept |
| 00:00 | checkpoint_skip | 18,41,10 | existing split4_nether_entered kept |
| 00:00 | checkpoint_skip | 18,41,10 | existing split4_diamond_pick kept |
| 00:44 | nether_progress | 19,49,10 | tunnel work netD=8.2m |
| 01:00 | nether_progress | 1,49,10 | frontier 18m from portal |
| 01:21 | nether_progress | -18,49,9 | frontier 36m from portal |
| 02:58 | nether_progress | -18,58,-6 | tunnel work netD=8.2m |
| 03:36 | hurt | -17,59,-9 | hp=20 food=20 |
| 04:43 | nether_progress | -14,65,-19 | tunnel work netD=8.0m |
| 05:13 | nether_progress | -13,74,-21 | frontier 55m from portal |
| 05:58 | nether_progress | -12,79,-28 | tunnel work netD=8.3m |
| 06:53 | nether_progress | -13,87,-28 | tunnel work netD=8.3m |
| 07:00 | nether_progress | -13,96,-28 | frontier 73m from portal |
| 10:37 | nether_progress | 24,94,-28 | tunnel work netD=33.8m |
| 10:37 | hurt | 24,83,-28 | hp=20 food=18 |
| 10:37 | hurt | 24,83,-28 | hp=12 food=18 |
| 10:38 | hurt | 24,83,-28 | hp=8 food=18 |
| 10:39 | hurt | 23,84,-28 | hp=4 food=18 |
| 10:39 | death | 23,84,-28 | #1 phase=blaze |
| 10:39 | stop | 23,84,-28 | DEATH_LIMIT_REACHED |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (1 deaths >= limit 1)
- Biggest time sinks: `phaseNetherBlaze` 592s (93% wall), `loopPace` 46s (7% wall), `lavaEscape` 1s (0% wall)
- SWE root cause (engineer notes): _to be filled in after review_
