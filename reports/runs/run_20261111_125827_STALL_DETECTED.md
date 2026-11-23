# Benchmark Run — run_20261111_125827_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-11T10:58:27.911Z |
| end | 2026-11-11T11:37:14.292Z |
| duration | 1961s (32.7 min active) |
| wall_clock | 38.8 min |
| clock_mode | active — 6.1 min host-park excluded |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | wood |
| final_phase | iron |
| clear | false |
| deaths | 1 (limit 2) |
| final_pos | -59,71,75 |
| hp | 20 |
| food | 11 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | not reached |

### Inventory (final)
- dirt x38
- cobblestone x16
- coal x3
- stick x3
- furnace x1
- stone_sword x1
- stone_pickaxe x1
- wooden_pickaxe x1
- oak_planks x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 01:19 |
| stone_pickaxe | 03:14 |
| furnace | 03:52 |
| food_bank_16 | — |
| raw_iron | — |
| shield | — |
| bucket | — |
| iron_pickaxe | — |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 05:30 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | — | FAIL (timeout) |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | — | FAIL (timeout) |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseStone | 738.3 | 31.7% |
| burrowSmelt | 682.3 | 29.3% |
| lag_parked | 365.4 | 15.7% |
| foodExpeditionLeg | 209.6 | 9.0% |
| phaseWood | 192.1 | 8.3% |
| loopPace | 48.5 | 2.1% |
| sealNightHole | 43.7 | 1.9% |
| stockFood | 14.1 | 0.6% |
| phaseIron | 14.1 | 0.6% |
| swimToLand | 11.5 | 0.5% |
| stairwayUp | 4.0 | 0.2% |
| surfaceForAir | 2.5 | 0.1% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 5 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 5 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 17:08 | hurt | 125,62,172 | hp=11 food=9 |
| 17:09 | hurt | 125,62,172 | hp=8 food=9 |
| 17:09 | log | 125,62,172 | [burrow] night seal failed — not pillaring |
| 17:10 | hurt | 125,62,172 | hp=5 food=9 |
| 17:11 | hurt | 125,62,172 | hp=2 food=9 |
| 17:11 | death | 125,62,172 | #1 phase=iron |
| 17:11 | respawn | 125,62,172 | phase=wood |
| 17:12 | phase | 10,76,-3 | iron -> wood |
| 17:12 | log | 10,76,-3 | [burrow] night seal failed — not pillaring |
| 17:12 | log | 10,76,-3 | drop written off @125,62,172 |
| 17:15 | log | 10,73,-3 | [burrow] night seal failed — not pillaring |
| 17:15 | log | 10,73,-3 | [burrow] night seal failed — not pillaring |
| 17:15 | log | 10,73,-3 | [gov] night seal failed — shifting 3 dry blocks |
| 17:16 | hurt | 10,71,-3 | hp=20 food=20 |
| 25:08 | night_wait_end | 9,68,-6 | first sealed night over — split clocks restarted |
| 27:26 | log | -66,81,69 | MILESTONE WOOD_GATHER phase=wood inv={"log":3,"cobblestone":0,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ste |
| 27:37 | phase | -66,81,69 | wood -> stone |
| 27:41 | log | -66,81,69 | MILESTONE WOOD_TOOLS phase=stone inv={"log":0,"cobblestone":0,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ste |
| 28:55 | log | -65,73,76 | MILESTONE STONE_GATHER phase=stone inv={"log":0,"cobblestone":1,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_s |
| 34:21 | log | -64,81,70 | MILESTONE STONE_TOOLS phase=stone inv={"log":0,"cobblestone":0,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_st |
| 35:39 | phase | -59,75,73 | stone -> iron |
| 36:01 | log | -59,74,75 | MILESTONE STONE_GATHER phase=iron inv={"log":0,"cobblestone":13,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_s |
| 38:43 | stall | -59,71,75 | active=246s maxD=8.7m no key-item progress |
| 38:43 | stop | -59,71,75 | STALL_DETECTED |
| 38:46 | log | -59,71,75 | [burrow] night seal failed — not pillaring |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseStone` 738s (32% wall), `burrowSmelt` 682s (29% wall), `lag_parked` 365s (16% wall)
- SWE root cause (engineer notes): _to be filled in after review_
