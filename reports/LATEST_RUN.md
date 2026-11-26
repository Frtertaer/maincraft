# Benchmark Run — run_20261126_003408_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-26T00:34:08.117Z |
| end | 2026-11-26T00:49:12.966Z |
| duration | 905s (15.1 min) |
| wall_clock | 15.1 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | blaze |
| final_phase | blaze |
| clear | false |
| deaths | 0 (limit 1) |
| final_pos | -16,73,10 |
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
- cobbled_deepslate x5
- stone_pickaxe x1
- iron_sword x1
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
| phaseNetherBlaze | 516.9 | 57.1% |
| loopPace | 387.6 | 42.8% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 0 |
| step_budget_aborts | 0 |
| relocations | 0 |
| column_relocations | 0 |
| phase_changes | 0 |

## Last 24 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | 18,41,10 | maxMs=7200s splits=6/18/30/45/40/55m stall=4m deaths<=1 |
| 00:00 | milestone | 18,41,10 | crafting_table |
| 00:00 | milestone | 18,41,10 | stone_pickaxe |
| 00:00 | milestone | 18,41,10 | food_bank_16 |
| 00:00 | milestone | 18,41,10 | shield |
| 00:00 | milestone | 18,41,10 | bucket |
| 00:00 | milestone | 18,41,10 | iron_pickaxe |
| 00:00 | milestone | 18,41,10 | nether_portal |
| 00:00 | split | 18,41,10 | SPLIT_1 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_2 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_3 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_4 passed 00:00 |
| 00:01 | checkpoint_skip | 18,41,10 | existing split3_iron_ready kept |
| 00:01 | checkpoint_skip | 18,41,10 | existing split4_nether_entered kept |
| 00:01 | checkpoint_skip | 18,41,10 | existing split4_diamond_pick kept |
| 00:53 | nether_progress | 18,49,10 | tunnel work netD=8.0m |
| 01:22 | nether_progress | 18,59,10 | frontier 18m from portal |
| 02:01 | nether_progress | 18,68,10 | tunnel work netD=8.0m |
| 02:44 | nether_progress | 25,73,10 | tunnel work netD=8.3m |
| 02:52 | nether_progress | 34,73,10 | frontier 36m from portal |
| 07:34 | nether_progress | 19,76,10 | tunnel work netD=16.2m |
| 08:47 | nether_progress | 12,73,10 | tunnel work netD=8.1m |
| 15:04 | stall | -16,73,10 | active=377s maxD=11.4m dy=0.0m win=6m no key-item progress |
| 15:04 | stop | -16,73,10 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (6m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseNetherBlaze` 517s (57% wall), `loopPace` 388s (43% wall)
- SWE root cause (engineer notes): _to be filled in after review_
