# Benchmark Run — run_20261121_041144_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-21T04:11:44.335Z |
| end | 2026-11-21T04:16:29.722Z |
| duration | 285s (4.8 min) |
| wall_clock | 4.8 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | nether |
| final_phase | blaze |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 19,41,10 |
| hp | 20 |
| food | 20 |
| food_bank | 120 (cooked 120) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split4_nether_entered |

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
- stone_pickaxe x1
- coal x5
- flint x1
- oak_log x2
- stone_sword x1
- cobbled_deepslate x61
- cobbled_deepslate x64
- cobbled_deepslate x28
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
| nether_portal | 00:28 |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:00 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:00 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:00 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | 00:28 | PASS |
| SPLIT_5 blaze rods | blaze_rod >= 7 within 35m of nether entry | 35:00 | — | pending at cutoff |
| SPLIT_6 stronghold ready | blaze_rod >= 7, ender_pearl >= 12, overworld within 55m of nether entry | 55:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| loopPace | 222.6 | 78.0% |
| carvePortalNiche | 42.5 | 14.9% |
| checkpointSave | 14.1 | 4.9% |
| phaseNetherBlaze | 5.9 | 2.1% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 0 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 1 |

## Last 21 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | 120,-54,113 | maxMs=7200s splits=6/18/30/45/35/55m stall=4m deaths<=2 |
| 00:00 | milestone | 119,-54,112 | crafting_table |
| 00:00 | milestone | 119,-54,112 | stone_pickaxe |
| 00:00 | milestone | 119,-54,112 | food_bank_16 |
| 00:00 | milestone | 119,-54,112 | shield |
| 00:00 | milestone | 119,-54,112 | bucket |
| 00:00 | milestone | 119,-54,112 | iron_pickaxe |
| 00:00 | split | 119,-54,112 | SPLIT_1 auto-passed (nether resume) |
| 00:00 | split | 119,-54,112 | SPLIT_2 auto-passed (nether resume) |
| 00:00 | split | 119,-54,112 | SPLIT_3 auto-passed (nether resume) |
| 00:00 | checkpoint_skip | 119,-54,112 | existing split3_iron_ready kept |
| 00:00 | checkpoint_skip | 119,-54,112 | existing split4_diamond_pick kept |
| 00:28 | milestone | 121,-53,111 | nether_portal |
| 00:28 | split | 121,-53,111 | SPLIT_4 passed 00:28 |
| 00:28 | checkpoint | 121,-53,111 | save-all -> split4_nether_entered |
| 00:37 | respawn | 121,-53,113 | phase=blaze |
| 00:37 | phase | 18,41,10 | nether -> blaze |
| 00:43 | checkpoint_done | 18,41,10 | /workspace/maincraft/checkpoints/split4_nether_entered |
| 00:56 | log | 19,41,10 | MILESTONE PORTAL phase=blaze inv={"log":8,"cobblestone":0,"iron_ingot":1,"diamond":2,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_steel": |
| 04:44 | stall | 19,41,10 | active=242s maxD=1.7m dy=0.0m no key-item progress |
| 04:44 | stop | 19,41,10 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `loopPace` 223s (78% wall), `carvePortalNiche` 43s (15% wall), `checkpointSave` 14s (5% wall)
- SWE root cause (engineer notes): _to be filled in after review_
