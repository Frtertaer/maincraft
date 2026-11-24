# Benchmark Run — run_20261124_064945_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-24T06:49:45.137Z |
| end | 2026-11-24T06:52:12.020Z |
| duration | 147s (2.4 min) |
| wall_clock | 2.4 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | blaze |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 1) |
| final_pos | 3,76,12 |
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
| phaseNetherBlaze | 141.3 | 96.2% |
| loopPace | 5.4 | 3.7% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 3 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 1 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | milestone | 18,41,10 | food_bank_16 |
| 00:00 | milestone | 18,41,10 | shield |
| 00:00 | milestone | 18,41,10 | bucket |
| 00:00 | milestone | 18,41,10 | iron_pickaxe |
| 00:00 | milestone | 18,41,10 | nether_portal |
| 00:00 | split | 18,41,10 | SPLIT_1 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_2 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_3 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_4 passed 00:00 |
| 00:00 | checkpoint_skip | 18,41,10 | existing split3_iron_ready kept |
| 00:00 | checkpoint_skip | 18,41,10 | existing split4_nether_entered kept |
| 00:00 | checkpoint_skip | 18,41,10 | existing split4_diamond_pick kept |
| 00:23 | lag_spike | 19,41,10 | tick drift 6748ms |
| 00:50 | nether_progress | 19,49,10 | tunnel work netD=8.2m |
| 00:55 | nether_progress | 19,59,10 | frontier 18m from portal |
| 01:09 | nether_progress | 19,78,10 | frontier 37m from portal |
| 01:18 | nether_progress | 19,97,10 | frontier 56m from portal |
| 01:54 | lag_spike | 24,104,10 | tick drift 5982ms |
| 01:56 | nether_progress | 25,104,10 | tunnel work netD=8.3m |
| 02:21 | lag_spike | 29,104,10 | tick drift 5670ms |
| 02:25 | hurt | 26,41,10 | hp=20 food=20 |
| 02:25 | death | 26,42,10 | #1 phase=blaze |
| 02:25 | stop | 26,42,10 | DEATH_LIMIT_REACHED |
| 02:26 | respawn | 26,42,10 | phase=wood |
| 02:26 | phase | 3,76,12 | blaze -> wood |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (1 deaths >= limit 1)
- Biggest time sinks: `phaseNetherBlaze` 141s (96% wall), `loopPace` 5s (4% wall)
- SWE root cause (engineer notes): _to be filled in after review_
