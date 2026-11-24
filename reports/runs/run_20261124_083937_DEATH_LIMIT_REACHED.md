# Benchmark Run — run_20261124_083937_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-24T08:39:37.288Z |
| end | 2026-11-24T08:47:11.160Z |
| duration | 454s (7.6 min) |
| wall_clock | 7.6 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | blaze |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 1) |
| final_pos | 3,71,8 |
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
| phaseNetherBlaze | 441.1 | 97.2% |
| loopPace | 12.5 | 2.8% |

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
| 00:32 | lag_spike | 18,44,9 | tick drift 6336ms |
| 00:49 | nether_progress | 18,49,10 | tunnel work netD=8.2m |
| 01:03 | nether_progress | 1,49,10 | frontier 18m from portal |
| 01:11 | lag_spike | -2,49,10 | tick drift 5882ms |
| 01:20 | nether_progress | -18,49,10 | frontier 37m from portal |
| 01:54 | nether_progress | -19,52,0 | tunnel work netD=10.7m |
| 03:47 | nether_progress | -20,58,-6 | tunnel work netD=8.3m |
| 04:40 | nether_progress | -20,65,-10 | tunnel work netD=8.1m |
| 05:24 | nether_progress | -18,69,-18 | tunnel work netD=8.1m |
| 05:32 | nether_progress | -18,72,-18 | frontier 55m from portal |
| 05:50 | nether_progress | -18,99,-18 | frontier 74m from portal |
| 06:24 | nether_progress | -11,104,-18 | tunnel work netD=8.2m |
| 07:29 | nether_progress | 1,95,-16 | tunnel work netD=14.2m |
| 07:33 | hurt | 1,74,-16 | hp=20 food=20 |
| 07:33 | death | 1,74,-16 | #1 phase=blaze |
| 07:33 | stop | 1,74,-16 | DEATH_LIMIT_REACHED |
| 07:33 | respawn | 1,74,-16 | phase=wood |
| 07:33 | phase | 3,71,8 | blaze -> wood |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (1 deaths >= limit 1)
- Biggest time sinks: `phaseNetherBlaze` 441s (97% wall), `loopPace` 12s (3% wall)
- SWE root cause (engineer notes): _to be filled in after review_
