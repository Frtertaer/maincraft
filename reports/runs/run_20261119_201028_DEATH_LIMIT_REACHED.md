# Benchmark Run — run_20261119_201028_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-19T20:10:28.234Z |
| end | 2026-11-19T20:23:44.262Z |
| duration | 796s (13.3 min) |
| wall_clock | 13.3 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | diamond |
| final_phase | wood |
| clear | false |
| deaths | 2 (limit 2) |
| final_pos | 5,68,-3 |
| hp | 20 |
| food | 20 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split3_iron_ready |

### Inventory (final)
_empty_

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:00 |
| stone_pickaxe | 00:00 |
| furnace | — |
| food_bank_16 | — |
| raw_iron | 06:11 |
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
| phaseDiamond | 378.2 | 47.5% |
| nightSealWait | 200.5 | 25.2% |
| phaseWood | 132.3 | 16.6% |
| sealNightHole | 62.7 | 7.9% |
| loopPace | 21.8 | 2.7% |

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

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 06:16 | hurt | 135,-51,102 | hp=12.4 food=17 |
| 06:19 | hurt | 135,-51,102 | hp=8.4 food=17 |
| 06:22 | hurt | 135,-51,102 | hp=4.4 food=17 |
| 06:25 | hurt | 135,-51,102 | hp=0.4 food=17 |
| 06:25 | death | 135,-51,102 | #1 phase=diamond |
| 06:25 | log | 135,-51,102 | drop written off @135,-51,102 |
| 06:25 | respawn | 135,-51,102 | phase=wood |
| 06:25 | phase | 3,76,12 | diamond -> wood |
| 07:03 | log | 2,71,11 | [burrow] night seal failed — not pillaring |
| 09:48 | night_wait_end | 3,71,11 | first sealed night over — split clocks restarted |
| 12:01 | log | 1,72,18 | MILESTONE WOOD_GATHER phase=wood inv={"log":4,"cobblestone":0,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ste |
| 12:22 | log | 4,72,16 | MILESTONE WOOD_TOOLS phase=wood inv={"log":2,"cobblestone":0,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_stee |
| 12:53 | log | -6,72,38 | MILESTONE WOOD_GATHER phase=wood inv={"log":3,"cobblestone":0,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ste |
| 13:03 | hurt | -6,72,38 | hp=20 food=20 |
| 13:03 | hurt | -5,72,38 | hp=17.5 food=20 |
| 13:04 | hurt | -5,72,39 | hp=15.3 food=20 |
| 13:05 | hurt | -5,72,39 | hp=12.7 food=20 |
| 13:06 | hurt | -4,72,40 | hp=10 food=20 |
| 13:08 | hurt | -4,72,40 | hp=7 food=20 |
| 13:09 | hurt | -4,73,41 | hp=4 food=20 |
| 13:10 | hurt | -5,73,40 | hp=1 food=20 |
| 13:10 | death | -5,73,40 | #2 phase=wood |
| 13:10 | stop | -5,73,40 | DEATH_LIMIT_REACHED |
| 13:10 | respawn | -5,73,40 | phase=wood |
| 13:14 | log | 5,68,-3 | MILESTONE WOOD_TOOLS phase=wood inv={"log":0,"cobblestone":0,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_stee |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (2 deaths >= limit 2)
- Biggest time sinks: `phaseDiamond` 378s (48% wall), `nightSealWait` 201s (25% wall), `phaseWood` 132s (17% wall)
- SWE root cause (engineer notes): _to be filled in after review_
