# Benchmark Run — run_20261125_092725_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-25T09:27:25.625Z |
| end | 2026-11-25T09:39:41.304Z |
| duration | 736s (12.3 min) |
| wall_clock | 12.3 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | blaze |
| final_phase | blaze |
| clear | false |
| deaths | 0 (limit 1) |
| final_pos | 38,99,16 |
| hp | 20 |
| food | 20 |
| food_bank | 104 (cooked 104) |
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
- birch_log x6
- iron_pickaxe x1
- leather x1
- coal x5
- flint x1
- oak_log x2
- stone_sword x1
- cooked_porkchop x13
- cobbled_deepslate x7
- iron_sword x1
- stone_pickaxe x1
- diamond_pickaxe x1
- flint_and_steel x1
- crafting_table x2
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
| SPLIT_5 blaze rods | blaze_rod >= 7 within 35m of nether entry | 40:00 | — | pending at cutoff |
| SPLIT_6 stronghold ready | blaze_rod >= 7, ender_pearl >= 12, overworld within 55m of nether entry | 55:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseNetherBlaze | 323.0 | 43.9% |
| loopPace | 298.2 | 40.5% |
| combat | 112.3 | 15.3% |
| eat | 2.0 | 0.3% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 4 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 0 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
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
| 00:54 | hurt | 18,45,10 | hp=17 food=20 |
| 01:23 | hurt | 17,46,10 | hp=20 food=20 |
| 02:12 | nether_progress | 18,55,14 | tunnel work netD=8.2m |
| 02:16 | nether_progress | 18,59,14 | frontier 19m from portal |
| 02:57 | nether_progress | 18,78,14 | frontier 37m from portal |
| 04:18 | nether_progress | 18,93,16 | tunnel work netD=8.5m |
| 04:26 | lag_spike | 18,93,16 | tick drift 5632ms |
| 04:29 | nether_progress | 18,96,16 | frontier 56m from portal |
| 05:21 | nether_progress | 10,99,16 | tunnel work netD=8.2m |
| 05:38 | lag_spike | -2,99,16 | tick drift 6530ms |
| 06:30 | lag_spike | 38,99,16 | tick drift 5740ms |
| 09:39 | lag_spike | 38,99,16 | tick drift 5530ms |
| 12:15 | stall | 38,99,16 | active=411s maxD=11.5m dy=0.0m win=6m no key-item progress |
| 12:15 | stop | 38,99,16 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (6m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseNetherBlaze` 323s (44% wall), `loopPace` 298s (41% wall), `combat` 112s (15% wall)
- SWE root cause (engineer notes): _to be filled in after review_
