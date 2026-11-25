# Benchmark Run — run_20261125_112831_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-25T11:28:31.167Z |
| end | 2026-11-25T11:31:03.562Z |
| duration | 152s (2.5 min) |
| wall_clock | 2.5 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | blaze |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 1) |
| final_pos | 7,71,-5 |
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
| phaseNetherBlaze | 138.1 | 90.6% |
| combat | 9.1 | 6.0% |
| loopPace | 4.9 | 3.2% |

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

## Last 24 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | 18,41,10 | maxMs=7200s splits=6/18/30/45/40/55m stall=4m deaths<=1 |
| 00:01 | milestone | 18,41,10 | crafting_table |
| 00:01 | milestone | 18,41,10 | stone_pickaxe |
| 00:01 | milestone | 18,41,10 | food_bank_16 |
| 00:01 | milestone | 18,41,10 | shield |
| 00:01 | milestone | 18,41,10 | bucket |
| 00:01 | milestone | 18,41,10 | iron_pickaxe |
| 00:01 | milestone | 18,41,10 | nether_portal |
| 00:01 | split | 18,41,10 | SPLIT_1 auto-passed (nether resume) |
| 00:01 | split | 18,41,10 | SPLIT_2 auto-passed (nether resume) |
| 00:01 | split | 18,41,10 | SPLIT_3 auto-passed (nether resume) |
| 00:01 | split | 18,41,10 | SPLIT_4 passed 00:01 |
| 00:01 | checkpoint_skip | 18,41,10 | existing split3_iron_ready kept |
| 00:01 | checkpoint_skip | 18,41,10 | existing split4_nether_entered kept |
| 00:01 | checkpoint_skip | 18,41,10 | existing split4_diamond_pick kept |
| 01:32 | nether_progress | 19,48,14 | tunnel work netD=8.1m |
| 02:29 | hurt | 20,48,13 | hp=20 food=20 |
| 02:29 | hurt | 19,47,13 | hp=14.6 food=20 |
| 02:30 | hurt | 19,47,13 | hp=9 food=20 |
| 02:31 | hurt | 19,46,11 | hp=3.3 food=20 |
| 02:31 | death | 19,46,11 | #1 phase=blaze |
| 02:31 | stop | 19,46,11 | DEATH_LIMIT_REACHED |
| 02:31 | respawn | 19,46,11 | phase=wood |
| 02:32 | phase | 7,71,-5 | blaze -> wood |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (1 deaths >= limit 1)
- Biggest time sinks: `phaseNetherBlaze` 138s (91% wall), `combat` 9s (6% wall), `loopPace` 5s (3% wall)
- SWE root cause (engineer notes): _to be filled in after review_
