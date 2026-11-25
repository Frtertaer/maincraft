# Benchmark Run — run_20261125_220949_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-25T22:09:49.113Z |
| end | 2026-11-25T22:19:46.131Z |
| duration | 597s (10.0 min) |
| wall_clock | 10.0 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | blaze |
| final_phase | blaze |
| clear | false |
| deaths | 0 (limit 1) |
| final_pos | 17,77,10 |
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
- cobbled_deepslate x46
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
| loopPace | 329.8 | 55.2% |
| phaseNetherBlaze | 267.0 | 44.7% |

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

## Last 22 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | 18,41,10 | maxMs=7200s splits=6/18/30/45/40/55m stall=4m deaths<=1 |
| 00:01 | milestone | 18,41,10 | crafting_table |
| 00:01 | milestone | 18,41,10 | stone_pickaxe |
| 00:01 | milestone | 18,41,10 | food_bank_16 |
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
| 01:05 | nether_progress | 18,50,11 | tunnel work netD=9.1m |
| 01:33 | nether_progress | 18,59,11 | frontier 18m from portal |
| 02:55 | nether_progress | 18,74,11 | tunnel work netD=8.2m |
| 03:01 | nether_progress | 18,77,11 | frontier 36m from portal |
| 03:29 | hurt | 17,77,10 | hp=20 food=20 |
| 09:56 | stall | 17,77,10 | active=415s maxD=3.0m dy=1.0m win=6m no key-item progress |
| 09:56 | stop | 17,77,10 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (6m of active time without key-item progress and <20m movement)
- Biggest time sinks: `loopPace` 330s (55% wall), `phaseNetherBlaze` 267s (45% wall)
- SWE root cause (engineer notes): _to be filled in after review_
