# Benchmark Run — run_20261120_023126_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-20T02:31:26.817Z |
| end | 2026-11-20T02:53:03.525Z |
| duration | 1297s (21.6 min) |
| wall_clock | 21.6 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | diamond |
| final_phase | diamond |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 151,31,106 |
| hp | 5 |
| food | 10 |
| food_bank | 142 (cooked 142) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split3_iron_ready |

### Inventory (final)
- diorite x64
- stick x3
- raw_copper x4
- bucket x1
- cooked_mutton x1
- cooked_porkchop x17
- iron_sword x1
- gravel x20
- iron_ingot x1
- oak_log x2
- water_bucket x1
- raw_iron x7
- diorite x34
- stone_axe x1
- birch_log x4
- stone_sword x1
- clay_ball x4
- crafting_table x2
- coal x4
- flint_and_steel x1
- granite x10
- cobblestone x64
- cobblestone x64
- cobblestone x64
- cobblestone x64
- cobblestone x17
- flint x2
- shield x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:01 |
| stone_pickaxe | 00:01 |
| furnace | — |
| food_bank_16 | 00:01 |
| raw_iron | 11:45 |
| shield | 00:01 |
| bucket | 00:01 |
| iron_pickaxe | 00:01 |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:01 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:01 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:01 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| stripMine | 647.4 | 49.9% |
| sprintAway | 214.7 | 16.6% |
| stairwayUp | 167.5 | 12.9% |
| phaseDiamond | 134.1 | 10.3% |
| burrowSmelt | 60.1 | 4.6% |
| burrowForNight | 55.0 | 4.2% |
| sealNightHole | 10.1 | 0.8% |
| stashDeposit | 5.3 | 0.4% |
| loopPace | 2.2 | 0.2% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 1 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 0 |
| step_budget_aborts | 0 |
| relocations | 1 |
| phase_changes | 0 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 01:48 | log | 138,54,101 | MILESTONE DIAMOND_SHAFT phase=diamond inv={"log":6,"cobblestone":29,"iron_ingot":1,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_a |
| 05:35 | hurt | 141,36,104 | hp=20 food=20 |
| 05:35 | hurt | 141,36,104 | hp=19 food=20 |
| 05:36 | hurt | 141,36,104 | hp=18 food=20 |
| 05:36 | hurt | 141,36,104 | hp=17 food=20 |
| 05:37 | hurt | 141,36,104 | hp=16 food=20 |
| 05:37 | hurt | 141,36,104 | hp=15 food=20 |
| 05:38 | hurt | 141,36,104 | hp=14 food=20 |
| 05:38 | hurt | 141,36,104 | hp=13 food=20 |
| 05:39 | hurt | 141,36,104 | hp=13 food=20 |
| 05:39 | hurt | 141,36,104 | hp=12 food=19 |
| 05:40 | hurt | 141,36,104 | hp=11 food=19 |
| 05:40 | hurt | 141,36,104 | hp=10 food=19 |
| 05:41 | hurt | 141,36,104 | hp=9 food=19 |
| 05:44 | hurt | 141,37,105 | hp=9 food=17 |
| 05:45 | hurt | 141,37,105 | hp=8 food=17 |
| 05:45 | hurt | 141,37,105 | hp=7 food=17 |
| 05:46 | hurt | 141,37,105 | hp=6 food=17 |
| 11:45 | milestone | 143,15,120 | raw_iron |
| 18:28 | log | 151,31,106 | [gov] method switch burrow -> walk away toward 152,155 |
| 19:19 | log | 151,31,106 | [gov] method switch burrow -> walk away toward 155,155 |
| 20:09 | log | 151,31,106 | [gov] method switch burrow -> walk away toward 154,155 |
| 21:00 | log | 151,31,106 | [gov] method switch burrow -> walk away toward 140,153 |
| 21:26 | stall | 151,31,106 | active=240s maxD=1.6m dy=1.0m no key-item progress |
| 21:26 | stop | 151,31,106 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `stripMine` 647s (50% wall), `sprintAway` 215s (17% wall), `stairwayUp` 167s (13% wall)
- SWE root cause (engineer notes): _to be filled in after review_
