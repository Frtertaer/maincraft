# Benchmark Run — run_20261125_020044_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-25T02:00:44.769Z |
| end | 2026-11-25T02:09:47.809Z |
| duration | 543s (9.1 min) |
| wall_clock | 9.1 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | blaze |
| final_phase | blaze |
| clear | false |
| deaths | 0 (limit 1) |
| final_pos | 25,111,11 |
| hp | 20 |
| food | 20 |
| food_bank | 120 (cooked 120) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split4_diamond_pick |

### Inventory (final)
- stick x1
- diamond x1
- gravel x8
- bucket x1
- stone_axe x1
- bucket x1
- wheat_seeds x1
- iron_ingot x1
- cooked_porkchop x15
- iron_pickaxe x1
- leather x1
- coal x5
- flint x1
- oak_log x2
- stone_sword x1
- basalt x15
- cobbled_deepslate x5
- cobbled_deepslate x28
- iron_sword x1
- stone_pickaxe x1
- diamond_pickaxe x1
- birch_log x6
- flint_and_steel x1
- crafting_table x2
- shield x1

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
| phaseNetherBlaze | 469.0 | 86.4% |
| loopPace | 73.9 | 13.6% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 11 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 0 |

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
| 00:23 | lag_spike | 19,41,10 | tick drift 9943ms |
| 00:54 | nether_progress | 21,48,8 | tunnel work netD=8.6m |
| 01:00 | nether_progress | 21,59,8 | frontier 19m from portal |
| 01:09 | nether_progress | 21,78,8 | frontier 37m from portal |
| 01:30 | lag_spike | 21,81,8 | tick drift 5533ms |
| 01:44 | lag_spike | 21,88,8 | tick drift 6403ms |
| 02:14 | nether_progress | 21,97,8 | frontier 56m from portal |
| 02:25 | lag_spike | 21,100,8 | tick drift 5802ms |
| 02:46 | nether_progress | 21,106,8 | tunnel work netD=8.0m |
| 03:24 | lag_spike | 24,110,9 | tick drift 5987ms |
| 04:13 | lag_spike | 25,110,10 | tick drift 5793ms |
| 04:40 | lag_spike | 25,112,11 | tick drift 5511ms |
| 05:08 | lag_spike | 25,112,11 | tick drift 5806ms |
| 05:22 | lag_spike | 25,112,11 | tick drift 7208ms |
| 07:26 | lag_spike | 25,112,11 | tick drift 5765ms |
| 08:29 | lag_spike | 25,112,11 | tick drift 5565ms |
| 09:02 | stall | 25,111,11 | active=369s maxD=4.7m dy=0.8m win=6m no key-item progress |
| 09:02 | stop | 25,111,11 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (6m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseNetherBlaze` 469s (86% wall), `loopPace` 74s (14% wall)
- SWE root cause (engineer notes): _to be filled in after review_
