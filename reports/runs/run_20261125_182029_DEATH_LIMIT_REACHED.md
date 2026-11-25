# Benchmark Run — run_20261125_182029_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-25T18:20:29.891Z |
| end | 2026-11-25T18:21:54.929Z |
| duration | 85s (1.4 min) |
| wall_clock | 1.4 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | blaze |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 1) |
| final_pos | -7,77,1 |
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
| phaseNetherBlaze | 58.7 | 69.0% |
| combat | 18.7 | 22.0% |
| loopPace | 5.0 | 5.9% |
| dead | 2.3 | 2.7% |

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
| 00:02 | milestone | 18,41,10 | food_bank_16 |
| 00:02 | milestone | 18,41,10 | shield |
| 00:02 | milestone | 18,41,10 | bucket |
| 00:02 | milestone | 18,41,10 | iron_pickaxe |
| 00:02 | milestone | 18,41,10 | nether_portal |
| 00:02 | split | 18,41,10 | SPLIT_1 auto-passed (nether resume) |
| 00:02 | split | 18,41,10 | SPLIT_2 auto-passed (nether resume) |
| 00:02 | split | 18,41,10 | SPLIT_3 auto-passed (nether resume) |
| 00:02 | split | 18,41,10 | SPLIT_4 passed 00:02 |
| 00:02 | checkpoint_skip | 18,41,10 | existing split3_iron_ready kept |
| 00:02 | checkpoint_skip | 18,41,10 | existing split4_nether_entered kept |
| 00:02 | checkpoint_skip | 18,41,10 | existing split4_diamond_pick kept |
| 01:08 | hurt | 23,41,11 | hp=17.6 food=20 |
| 01:18 | hurt | 24,41,11 | hp=20 food=20 |
| 01:19 | hurt | 24,41,11 | hp=20 food=20 |
| 01:20 | hurt | 25,42,11 | hp=15 food=20 |
| 01:21 | hurt | 23,41,11 | hp=10.4 food=20 |
| 01:21 | hurt | 23,40,12 | hp=9.9 food=20 |
| 01:23 | hurt | 23,40,12 | hp=6.2 food=20 |
| 01:23 | hurt | 23,40,12 | hp=2.5 food=20 |
| 01:23 | death | 23,40,12 | #1 phase=blaze |
| 01:23 | stop | 23,40,12 | DEATH_LIMIT_REACHED |
| 01:23 | phase | 23,40,12 | blaze -> wood |
| 01:23 | respawn | 23,40,12 | phase=wood |
| 01:24 | step_fail | -7,77,1 | still in lava |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (1 deaths >= limit 1)
- Biggest time sinks: `phaseNetherBlaze` 59s (69% wall), `combat` 19s (22% wall), `loopPace` 5s (6% wall)
- SWE root cause (engineer notes): _to be filled in after review_
