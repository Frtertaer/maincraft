# Benchmark Run — run_20261124_091328_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-24T09:13:28.101Z |
| end | 2026-11-24T09:21:39.101Z |
| duration | 491s (8.2 min) |
| wall_clock | 8.2 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | blaze |
| final_phase | blaze |
| clear | false |
| deaths | 0 (limit 1) |
| final_pos | 37,104,10 |
| hp | 11.1 |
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
- cobbled_deepslate x8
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
| SPLIT_5 blaze rods | blaze_rod >= 7 within 35m of nether entry | 35:00 | — | pending at cutoff |
| SPLIT_6 stronghold ready | blaze_rod >= 7, ender_pearl >= 12, overworld within 55m of nether entry | 55:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseNetherBlaze | 390.7 | 79.6% |
| loopPace | 100.2 | 20.4% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 12 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 0 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | split | 18,41,10 | SPLIT_3 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_4 passed 00:00 |
| 00:00 | checkpoint_skip | 18,41,10 | existing split3_iron_ready kept |
| 00:00 | checkpoint_skip | 18,41,10 | existing split4_nether_entered kept |
| 00:00 | checkpoint_skip | 18,41,10 | existing split4_diamond_pick kept |
| 01:03 | nether_progress | 19,49,10 | tunnel work netD=8.2m |
| 01:08 | nether_progress | 19,59,10 | frontier 18m from portal |
| 01:21 | nether_progress | 19,78,10 | frontier 37m from portal |
| 01:33 | nether_progress | 19,97,10 | frontier 56m from portal |
| 02:37 | lag_spike | 36,104,10 | tick drift 8279ms |
| 02:49 | lag_spike | 37,104,10 | tick drift 5543ms |
| 03:17 | lag_spike | 37,104,10 | tick drift 5771ms |
| 03:47 | lag_spike | 37,104,10 | tick drift 6668ms |
| 04:00 | lag_spike | 37,104,10 | tick drift 5981ms |
| 04:42 | lag_spike | 37,104,10 | tick drift 6340ms |
| 05:08 | lag_spike | 37,104,10 | tick drift 5535ms |
| 05:35 | lag_spike | 37,104,10 | tick drift 5733ms |
| 06:45 | lag_spike | 37,104,10 | tick drift 5916ms |
| 06:59 | lag_spike | 37,104,10 | tick drift 5706ms |
| 07:12 | lag_spike | 37,104,10 | tick drift 6074ms |
| 07:38 | lag_spike | 37,104,10 | tick drift 6115ms |
| 08:06 | hurt | 37,104,10 | hp=20 food=20 |
| 08:08 | hurt | 37,104,10 | hp=16.9 food=20 |
| 08:10 | stall | 37,104,10 | active=360s maxD=6.7m dy=0.0m win=6m no key-item progress |
| 08:10 | stop | 37,104,10 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (6m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseNetherBlaze` 391s (80% wall), `loopPace` 100s (20% wall)
- SWE root cause (engineer notes): _to be filled in after review_
