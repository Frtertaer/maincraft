# Benchmark Run — run_20261124_194950_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-24T19:49:50.390Z |
| end | 2026-11-24T20:03:06.387Z |
| duration | 796s (13.3 min) |
| wall_clock | 13.3 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | blaze |
| final_phase | blaze |
| clear | false |
| deaths | 0 (limit 1) |
| final_pos | 160,85,-97 |
| hp | 20 |
| food | 20 |
| food_bank | 120 (cooked 120) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split4_diamond_pick |

### Inventory (final)
- bucket x1
- stone_axe x1
- bucket x1
- gold_nugget x20
- basalt x64
- wheat_seeds x1
- netherrack x64
- iron_ingot x1
- cooked_porkchop x15
- basalt x64
- leather x1
- birch_log x6
- coal x5
- flint_and_steel x1
- flint x1
- oak_log x2
- quartz x1
- basalt x64
- blackstone x1
- basalt x32
- diamond x1
- stone_sword x1
- gravel x8
- stick x1
- golden_boots x1
- shield x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | — |
| stone_pickaxe | — |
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
| SPLIT_5 blaze rods | blaze_rod >= 7 within 35m of nether entry | 25:00 | — | pending at cutoff |
| SPLIT_6 stronghold ready | blaze_rod >= 7, ender_pearl >= 12, overworld within 55m of nether entry | 55:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| loopPace | 468.8 | 58.9% |
| phaseNetherBlaze | 327.0 | 41.1% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 0 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 0 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:01 | milestone | 177,109,-160 | bucket |
| 00:01 | milestone | 177,109,-160 | iron_pickaxe |
| 00:01 | milestone | 177,109,-160 | nether_portal |
| 00:01 | split | 177,109,-160 | SPLIT_1 auto-passed (nether resume) |
| 00:01 | split | 177,109,-160 | SPLIT_2 auto-passed (nether resume) |
| 00:01 | split | 177,109,-160 | SPLIT_3 auto-passed (nether resume) |
| 00:01 | split | 177,109,-160 | SPLIT_4 passed 00:01 |
| 00:01 | checkpoint_skip | 177,109,-160 | existing split3_iron_ready kept |
| 00:01 | checkpoint_skip | 177,109,-160 | existing split4_nether_entered kept |
| 00:01 | checkpoint_skip | 177,109,-160 | existing split4_diamond_pick kept |
| 00:26 | log | 177,102,-161 | MILESTONE BLAZE_FIGHT phase=blaze inv={"log":8,"cobblestone":0,"iron_ingot":1,"diamond":2,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_st |
| 00:47 | nether_progress | 181,102,-161 | tunnel work netD=8.1m |
| 01:07 | nether_progress | 194,102,-161 | frontier 18m from portal |
| 01:30 | nether_progress | 213,102,-161 | frontier 37m from portal |
| 01:35 | log | 220,102,-161 | MILESTONE NETHER_EXPLORE phase=blaze inv={"log":8,"cobblestone":0,"iron_ingot":1,"diamond":2,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and |
| 01:43 | log | 217,100,-161 | MILESTONE BLAZE_FIGHT phase=blaze inv={"log":8,"cobblestone":0,"iron_ingot":1,"diamond":2,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_st |
| 03:50 | nether_progress | 231,100,-161 | frontier 55m from portal |
| 03:58 | log | 247,100,-161 | MILESTONE NETHER_EXPLORE phase=blaze inv={"log":8,"cobblestone":0,"iron_ingot":1,"diamond":2,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and |
| 04:04 | log | 227,100,-159 | MILESTONE FORTRESS phase=blaze inv={"log":8,"cobblestone":0,"iron_ingot":1,"diamond":2,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_steel |
| 04:09 | log | 247,100,-161 | MILESTONE NETHER_EXPLORE phase=blaze inv={"log":8,"cobblestone":0,"iron_ingot":1,"diamond":2,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and |
| 04:45 | nether_progress | 229,97,-120 | tunnel work netD=43.4m |
| 05:44 | nether_progress | 189,95,-98 | tunnel work netD=26.5m |
| 06:16 | nether_progress | 180,92,-92 | tunnel work netD=11.2m |
| 13:15 | stall | 160,85,-97 | active=360s maxD=0.0m dy=0.0m win=6m no key-item progress |
| 13:15 | stop | 160,85,-97 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (6m of active time without key-item progress and <20m movement)
- Biggest time sinks: `loopPace` 469s (59% wall), `phaseNetherBlaze` 327s (41% wall)
- SWE root cause (engineer notes): _to be filled in after review_
