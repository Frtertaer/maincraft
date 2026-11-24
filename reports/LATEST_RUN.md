# Benchmark Run — run_20261124_155000_SPLIT_5_TIMEOUT

## Summary
| field | value |
|---|---|
| start | 2026-11-24T15:50:00.235Z |
| end | 2026-11-24T16:25:01.978Z |
| duration | 2102s (35.0 min) |
| wall_clock | 35.0 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **SPLIT_5_TIMEOUT** |
| start_phase | blaze |
| final_phase | blaze |
| clear | false |
| deaths | 0 (limit 1) |
| final_pos | 278,106,95 |
| hp | 20 |
| food | 20 |
| food_bank | 112 (cooked 112) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split4_diamond_pick |

### Inventory (final)
- stick x1
- diamond x1
- cooked_porkchop x14
- bucket x1
- basalt x64
- bucket x1
- flint_and_steel x1
- gold_nugget x5
- basalt x64
- basalt x64
- iron_ingot x1
- stone_axe x1
- basalt x64
- leather x1
- birch_log x6
- quartz x3
- coal x5
- basalt x64
- flint x1
- basalt x64
- oak_log x2
- blackstone x2
- basalt x37
- stone_sword x1
- gold_ingot x3
- netherrack x62
- netherrack x64
- netherrack x46
- netherrack x55
- diamond_pickaxe x1
- basalt x64
- iron_sword x1
- crafting_table x1
- iron_pickaxe x1
- shield x1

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
| SPLIT_5 blaze rods | blaze_rod >= 7 within 35m of nether entry | 35:00 | — | FAIL (timeout) |
| SPLIT_6 stronghold ready | blaze_rod >= 7, ender_pearl >= 12, overworld within 55m of nether entry | 55:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseNetherBlaze | 1431.3 | 68.1% |
| loopPace | 666.5 | 31.7% |
| eat | 3.9 | 0.2% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 8 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 0 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 12:31 | nether_progress | 150,105,20 | frontier 148m from portal |
| 13:49 | nether_progress | 170,101,33 | frontier 166m from portal |
| 14:24 | nether_progress | 186,98,33 | tunnel work netD=15.1m |
| 14:38 | nether_progress | 191,98,32 | frontier 184m from portal |
| 15:38 | nether_progress | 195,105,33 | tunnel work netD=8.2m |
| 16:27 | nether_progress | 207,107,33 | frontier 202m from portal |
| 17:09 | lag_spike | 215,112,34 | tick drift 5956ms |
| 17:29 | nether_progress | 224,115,34 | frontier 221m from portal |
| 19:04 | lag_spike | 225,115,34 | tick drift 5612ms |
| 20:08 | lag_spike | 225,115,34 | tick drift 5692ms |
| 21:51 | nether_progress | 227,112,26 | tunnel work netD=9.1m |
| 22:25 | lag_spike | 231,112,26 | tick drift 5564ms |
| 23:51 | nether_progress | 229,109,57 | tunnel work netD=31.0m |
| 24:52 | nether_progress | 233,106,74 | tunnel work netD=17.9m |
| 26:17 | nether_progress | 241,93,76 | frontier 239m from portal |
| 26:51 | nether_progress | 246,85,76 | tunnel work netD=8.4m |
| 27:42 | nether_progress | 261,82,76 | tunnel work netD=15.1m |
| 27:44 | nether_progress | 263,81,76 | frontier 257m from portal |
| 28:20 | nether_progress | 263,88,76 | tunnel work netD=8.0m |
| 29:04 | nether_progress | 269,103,76 | tunnel work netD=8.4m |
| 29:36 | nether_progress | 275,114,76 | frontier 276m from portal |
| 32:11 | nether_progress | 279,100,75 | tunnel work netD=14.4m |
| 32:11 | hurt | 279,99,75 | hp=20 food=19 |
| 34:22 | nether_progress | 275,106,86 | tunnel work netD=11.8m |
| 35:01 | stop | 278,106,95 | SPLIT_5_TIMEOUT |

## SWE Root Cause Analysis
- Stop reason: **SPLIT_5_TIMEOUT** (fewer than 7 blaze rods within 35m of nether entry)
- Biggest time sinks: `phaseNetherBlaze` 1431s (68% wall), `loopPace` 666s (32% wall), `eat` 4s (0% wall)
- SWE root cause (engineer notes): _to be filled in after review_
