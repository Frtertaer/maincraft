# Benchmark Run — run_20261125_212458_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-25T21:24:58.227Z |
| end | 2026-11-25T21:45:15.378Z |
| duration | 1217s (20.3 min) |
| wall_clock | 20.3 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | blaze |
| final_phase | blaze |
| clear | false |
| deaths | 0 (limit 1) |
| final_pos | 72,84,0 |
| hp | 20 |
| food | 20 |
| food_bank | 96 (cooked 96) |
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
- iron_pickaxe x1
- leather x1
- coal x5
- flint x1
- oak_log x2
- stone_sword x1
- blackstone x2
- basalt x3
- iron_sword x1
- cooked_porkchop x12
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
| phaseNetherBlaze | 933.0 | 76.7% |
| loopPace | 252.1 | 20.7% |
| combat | 31.7 | 2.6% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 3 |
| step_budget_aborts | 0 |
| relocations | 0 |
| column_relocations | 6 |
| phase_changes | 0 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | milestone | 18,41,10 | iron_pickaxe |
| 00:00 | milestone | 18,41,10 | nether_portal |
| 00:00 | split | 18,41,10 | SPLIT_1 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_2 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_3 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_4 passed 00:00 |
| 00:00 | checkpoint_skip | 18,41,10 | existing split3_iron_ready kept |
| 00:00 | checkpoint_skip | 18,41,10 | existing split4_nether_entered kept |
| 00:00 | checkpoint_skip | 18,41,10 | existing split4_diamond_pick kept |
| 00:37 | hurt | 20,43,8 | hp=20 food=20 |
| 00:38 | hurt | 18,35,5 | hp=16.4 food=20 |
| 00:50 | hurt | 18,35,6 | hp=15.3 food=20 |
| 00:55 | hurt | 18,35,6 | hp=15.2 food=20 |
| 00:55 | hurt | 18,35,6 | hp=9.3 food=20 |
| 02:51 | nether_progress | 22,42,1 | tunnel work netD=8.3m |
| 03:49 | nether_progress | 27,49,1 | tunnel work netD=8.2m |
| 03:57 | nether_progress | 32,48,1 | frontier 18m from portal |
| 04:59 | nether_progress | 42,65,0 | frontier 36m from portal |
| 08:08 | nether_progress | 50,84,0 | frontier 54m from portal |
| 08:24 | lag_spike | 62,84,0 | tick drift 5571ms |
| 10:33 | lag_spike | 38,84,0 | tick drift 6579ms |
| 11:06 | lag_spike | 58,84,0 | tick drift 6481ms |
| 11:16 | nether_progress | 75,84,0 | frontier 73m from portal |
| 20:15 | stall | 73,84,0 | active=538s maxD=5.9m dy=0.0m win=6m no key-item progress |
| 20:15 | stop | 73,84,0 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (6m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseNetherBlaze` 933s (77% wall), `loopPace` 252s (21% wall), `combat` 32s (3% wall)
- SWE root cause (engineer notes): _to be filled in after review_
