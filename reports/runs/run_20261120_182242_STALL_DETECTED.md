# Benchmark Run — run_20261120_182242_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-20T18:22:42.666Z |
| end | 2026-11-20T18:35:02.563Z |
| duration | 740s (12.3 min) |
| wall_clock | 12.3 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | portal |
| final_phase | nether |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 125,-55,113 |
| hp | 20 |
| food | 20 |
| food_bank | 134 (cooked 134) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split4_diamond_pick |

### Inventory (final)
- stick x1
- diamond x1
- gravel x8
- water_bucket x1
- stone_axe x1
- cooked_mutton x1
- wheat_seeds x1
- white_wool x1
- iron_ingot x1
- obsidian x10
- iron_pickaxe x1
- leather x1
- cooked_porkchop x16
- cobbled_deepslate x64
- coal x5
- flint x1
- oak_log x2
- stone_sword x1
- cobbled_deepslate x64
- stone_pickaxe x1
- iron_sword x1
- bucket x1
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
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:00 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:00 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:00 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| pourLavaLakeObsidian | 455.7 | 61.6% |
| loopPace | 243.4 | 32.9% |
| carvePortalNiche | 40.8 | 5.5% |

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

## Last 16 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | 130,-55,116 | maxMs=2700s splits=6/18/30/45m stall=4m deaths<=2 |
| 00:00 | milestone | 130,-55,116 | crafting_table |
| 00:00 | milestone | 130,-55,116 | stone_pickaxe |
| 00:00 | milestone | 130,-55,116 | food_bank_16 |
| 00:00 | milestone | 130,-55,116 | shield |
| 00:00 | milestone | 130,-55,116 | bucket |
| 00:00 | milestone | 130,-55,116 | iron_pickaxe |
| 00:00 | split | 130,-55,116 | SPLIT_1 auto-passed (past stone era) |
| 00:00 | split | 130,-55,116 | SPLIT_2 auto-passed (past surface prep) |
| 00:00 | split | 130,-55,116 | SPLIT_3 passed 00:00 |
| 00:00 | checkpoint_skip | 130,-55,116 | existing split3_iron_ready kept |
| 00:00 | checkpoint_skip | 130,-55,116 | existing split4_diamond_pick kept |
| 07:40 | log | 130,-55,114 | MILESTONE OBSIDIAN phase=nether inv={"log":8,"cobblestone":56,"iron_ingot":1,"diamond":2,"obsidian":10,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_st |
| 07:40 | phase | 130,-55,114 | portal -> nether |
| 12:19 | stall | 125,-55,113 | active=240s maxD=0.0m dy=0.0m no key-item progress |
| 12:19 | stop | 125,-55,113 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `pourLavaLakeObsidian` 456s (62% wall), `loopPace` 243s (33% wall), `carvePortalNiche` 41s (6% wall)
- SWE root cause (engineer notes): _to be filled in after review_
