# Benchmark Run — run_20261124_073522_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-24T07:35:22.131Z |
| end | 2026-11-24T07:55:12.337Z |
| duration | 1190s (19.8 min) |
| wall_clock | 19.8 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | blaze |
| final_phase | blaze |
| clear | false |
| deaths | 0 (limit 1) |
| final_pos | -30,104,21 |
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
- iron_sword x1
- basalt x47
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
| phaseNetherBlaze | 1001.7 | 84.2% |
| loopPace | 188.1 | 15.8% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 26 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 0 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 13:40 | lag_spike | -8,104,21 | tick drift 5675ms |
| 14:06 | lag_spike | -28,104,21 | tick drift 7409ms |
| 14:17 | lag_spike | -35,104,19 | tick drift 5931ms |
| 14:30 | lag_spike | -35,104,19 | tick drift 5798ms |
| 14:47 | lag_spike | -35,104,19 | tick drift 8634ms |
| 14:57 | lag_spike | -35,104,19 | tick drift 6211ms |
| 15:10 | lag_spike | -35,104,19 | tick drift 5727ms |
| 15:23 | lag_spike | -35,104,19 | tick drift 5645ms |
| 15:37 | lag_spike | -35,104,19 | tick drift 5956ms |
| 16:04 | lag_spike | -27,104,19 | tick drift 5810ms |
| 16:32 | lag_spike | -18,104,19 | tick drift 6097ms |
| 16:56 | lag_spike | -23,104,18 | tick drift 5708ms |
| 17:14 | lag_spike | -28,104,19 | tick drift 5694ms |
| 17:43 | lag_spike | -30,104,21 | tick drift 6380ms |
| 17:57 | lag_spike | -30,104,21 | tick drift 6114ms |
| 18:09 | lag_spike | -30,104,21 | tick drift 5587ms |
| 18:22 | lag_spike | -30,104,21 | tick drift 5836ms |
| 18:36 | lag_spike | -30,104,21 | tick drift 6208ms |
| 18:49 | lag_spike | -30,104,21 | tick drift 6423ms |
| 19:03 | lag_spike | -30,104,21 | tick drift 6235ms |
| 19:17 | lag_spike | -30,104,21 | tick drift 6085ms |
| 19:31 | lag_spike | -30,104,21 | tick drift 6338ms |
| 19:46 | lag_spike | -30,104,21 | tick drift 7704ms |
| 19:49 | stall | -30,104,21 | active=681s maxD=10.5m dy=0.0m win=6m no key-item progress |
| 19:49 | stop | -30,104,21 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (6m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseNetherBlaze` 1002s (84% wall), `loopPace` 188s (16% wall)
- SWE root cause (engineer notes): _to be filled in after review_
