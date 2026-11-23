# Benchmark Run — run_20261121_024242_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-21T02:42:42.402Z |
| end | 2026-11-21T02:50:44.956Z |
| duration | 483s (8.0 min) |
| wall_clock | 8.0 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | portal |
| final_phase | portal |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 95,-40,119 |
| hp | 20 |
| food | 17 |
| food_bank | 110 (cooked 110) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split4_diamond_pick |

### Inventory (final)
- flint_and_steel x1
- stick x3
- stone_axe x1
- diamond x1
- crafting_table x1
- cooked_mutton x1
- gravel x10
- wheat_seeds x1
- birch_planks x2
- iron_ingot x1
- iron_pickaxe x1
- leather x1
- obsidian x9
- coal x5
- flint x1
- oak_log x2
- stone_sword x1
- stone_pickaxe x1
- cobbled_deepslate x57
- bucket x2
- stone_pickaxe x1
- birch_log x4
- cooked_porkchop x13
- cobbled_deepslate x64
- iron_sword x1
- diamond_pickaxe x1
- cobbled_deepslate x64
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
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:00 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:00 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:00 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | — | pending at cutoff |
| SPLIT_5 blaze rods | blaze_rod >= 7 within 35m of nether entry | 35:00 | — | pending at cutoff |
| SPLIT_6 stronghold ready | blaze_rod >= 7, ender_pearl >= 12, overworld within 55m of nether entry | 55:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| stairwayUp | 134.5 | 27.9% |
| undergroundAirPocket | 116.7 | 24.2% |
| phasePortal | 105.3 | 21.8% |
| pillarShaftUp | 68.5 | 14.2% |
| pourLavaLakeObsidian | 49.4 | 10.2% |
| loopPace | 7.8 | 1.6% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 0 |
| step_budget_aborts | 4 |
| relocations | 0 |
| phase_changes | 0 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 01:50 | hurt | 115,-53,118 | hp=16.1 food=20 |
| 02:57 | hurt | 95,-45,120 | hp=20 food=20 |
| 02:58 | hurt | 96,-47,119 | hp=18 food=20 |
| 02:59 | hurt | 96,-47,119 | hp=19 food=20 |
| 03:00 | hurt | 97,-48,119 | hp=19.1 food=20 |
| 03:01 | hurt | 96,-47,119 | hp=18.8 food=20 |
| 03:02 | hurt | 97,-48,119 | hp=18.1 food=20 |
| 03:03 | hurt | 96,-47,119 | hp=17.4 food=20 |
| 03:04 | hurt | 96,-46,120 | hp=16.4 food=20 |
| 03:05 | hurt | 96,-46,120 | hp=15.4 food=20 |
| 03:06 | hurt | 96,-46,120 | hp=14.4 food=20 |
| 03:07 | hurt | 96,-47,119 | hp=14.4 food=19 |
| 03:08 | hurt | 96,-46,120 | hp=13.4 food=19 |
| 03:09 | hurt | 96,-47,119 | hp=12.4 food=19 |
| 03:10 | hurt | 96,-46,119 | hp=11.4 food=19 |
| 03:11 | hurt | 96,-46,119 | hp=11.4 food=17 |
| 04:52 | log | 95,-40,119 | [water] flooded column — swimming for shore, basin marked |
| 06:00 | log | 95,-40,119 | STEP_CRASH crash: step budget 100s |
| 06:00 | step_fail | 95,-40,119 | crash: step budget 100s |
| 06:01 | log | 95,-40,119 | [water] flooded column — swimming for shore, basin marked |
| 07:41 | log | 95,-40,119 | STEP_CRASH crash: step budget 100s |
| 07:41 | step_fail | 95,-40,119 | crash: step budget 100s |
| 08:01 | stall | 95,-40,119 | active=243s maxD=4.2m dy=1.4m no key-item progress |
| 08:01 | stop | 95,-40,119 | STALL_DETECTED |
| 08:01 | log | 95,-40,119 | [water] flooded column — swimming for shore, basin marked |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `stairwayUp` 135s (28% wall), `undergroundAirPocket` 117s (24% wall), `phasePortal` 105s (22% wall)
- SWE root cause (engineer notes): _to be filled in after review_
