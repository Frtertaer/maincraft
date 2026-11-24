# Benchmark Run — run_20261124_210516_SPLIT_5_TIMEOUT

## Summary
| field | value |
|---|---|
| start | 2026-11-24T21:05:16.139Z |
| end | 2026-11-24T21:45:17.650Z |
| duration | 2402s (40.0 min) |
| wall_clock | 40.0 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **SPLIT_5_TIMEOUT** |
| start_phase | blaze |
| final_phase | blaze |
| clear | false |
| deaths | 0 (limit 1) |
| final_pos | 185,92,-96 |
| hp | 20 |
| food | 20 |
| food_bank | 112 (cooked 112) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split4_diamond_pick |

### Inventory (final)
- gravel x8
- bucket x1
- stone_axe x1
- bucket x1
- birch_log x6
- gold_nugget x3
- wheat_seeds x1
- flint_and_steel x1
- iron_ingot x1
- crafting_table x1
- basalt x64
- leather x1
- coal x5
- quartz x2
- flint x1
- cooked_porkchop x14
- oak_log x2
- stick x1
- netherrack x63
- netherrack x64
- basalt x9
- basalt x64
- netherrack x11
- diamond x1
- blackstone x18
- stone_sword x1
- golden_boots x1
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
| SPLIT_5 blaze rods | blaze_rod >= 7 within 35m of nether entry | 40:00 | — | FAIL (timeout) |
| SPLIT_6 stronghold ready | blaze_rod >= 7, ender_pearl >= 12, overworld within 55m of nether entry | 55:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseNetherBlaze | 2147.7 | 89.4% |
| loopPace | 253.7 | 10.6% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 1 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 0 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 11:06 | nether_progress | 39,114,-69 | frontier 109m from portal |
| 14:52 | lag_spike | 55,114,-73 | tick drift 7882ms |
| 17:26 | nether_progress | 105,114,-48 | frontier 128m from portal |
| 18:16 | nether_progress | 115,114,-71 | frontier 146m from portal |
| 19:09 | nether_progress | 128,114,-88 | frontier 164m from portal |
| 19:50 | nether_progress | 128,114,-116 | frontier 182m from portal |
| 20:39 | nether_progress | 143,114,-129 | frontier 201m from portal |
| 21:35 | nether_progress | 168,114,-132 | frontier 219m from portal |
| 23:42 | nether_progress | 172,114,-155 | frontier 237m from portal |
| 24:49 | nether_progress | 173,111,-171 | tunnel work netD=16.5m |
| 26:36 | nether_progress | 198,103,-160 | frontier 255m from portal |
| 26:49 | log | 204,102,-162 | MILESTONE NETHER_EXPLORE phase=blaze inv={"log":8,"cobblestone":0,"iron_ingot":1,"diamond":2,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and |
| 29:17 | nether_progress | 180,108,-162 | tunnel work netD=12.6m |
| 29:57 | nether_progress | 175,111,-156 | tunnel work netD=8.3m |
| 31:34 | nether_progress | 174,107,-168 | tunnel work netD=16.2m |
| 32:36 | nether_progress | 175,99,-169 | tunnel work netD=8.1m |
| 33:16 | nether_progress | 182,95,-167 | tunnel work netD=8.0m |
| 34:06 | nether_progress | 222,94,-164 | frontier 273m from portal |
| 34:35 | log | 244,94,-161 | MILESTONE BLAZE_FIGHT phase=blaze inv={"log":8,"cobblestone":0,"iron_ingot":1,"diamond":2,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_st |
| 36:28 | nether_progress | 240,91,-147 | tunnel work netD=24.5m |
| 36:28 | hurt | 240,91,-147 | hp=20 food=20 |
| 36:42 | log | 239,89,-133 | MILESTONE NETHER_EXPLORE phase=blaze inv={"log":8,"cobblestone":0,"iron_ingot":1,"diamond":2,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and |
| 37:24 | nether_progress | 210,88,-111 | tunnel work netD=46.3m |
| 38:23 | nether_progress | 185,91,-95 | tunnel work netD=15.7m |
| 40:00 | stop | 185,92,-96 | SPLIT_5_TIMEOUT |

## SWE Root Cause Analysis
- Stop reason: **SPLIT_5_TIMEOUT** (fewer than 7 blaze rods within 40m of nether entry)
- Biggest time sinks: `phaseNetherBlaze` 2148s (89% wall), `loopPace` 254s (11% wall)
- SWE root cause (engineer notes): _to be filled in after review_
