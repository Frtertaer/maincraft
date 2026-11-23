# Benchmark Run — run_20261111_215425_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-11T19:54:25.118Z |
| end | 2026-11-11T21:06:15.895Z |
| duration | 1788s (29.8 min active) |
| wall_clock | 71.8 min |
| clock_mode | active — 42.0 min host-park excluded |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | wood |
| final_phase | iron |
| clear | false |
| deaths | 1 (limit 2) |
| final_pos | -35,61,-45 |
| hp | 4 |
| food | 16 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | not reached |

### Inventory (final)
- stick x6
- white_wool x1
- stone_pickaxe x1
- crafting_table x2
- wooden_pickaxe x1
- wheat_seeds x1
- wooden_hoe x1
- oak_planks x1
- stone_sword x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:49 |
| stone_pickaxe | 02:26 |
| furnace | 02:59 |
| food_bank_16 | 08:00 |
| raw_iron | — |
| shield | — |
| bucket | — |
| iron_pickaxe | — |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 03:31 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | — | FAIL (timeout) |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| lag_parked | 2522.7 | 58.5% |
| burrowSmelt | 473.1 | 11.0% |
| phaseStone | 303.6 | 7.0% |
| foodExpeditionLeg | 211.9 | 4.9% |
| swimToLand | 160.6 | 3.7% |
| ensureFed | 123.1 | 2.9% |
| stockFood | 88.8 | 2.1% |
| phaseWood | 74.6 | 1.7% |
| burrowForNight | 71.1 | 1.6% |
| lootDrops | 59.9 | 1.4% |
| surfaceForAir | 54.2 | 1.3% |
| eat | 51.7 | 1.2% |
| loopPace | 39.3 | 0.9% |
| smelt | 24.0 | 0.6% |
| phaseIron | 20.5 | 0.5% |
| stairwayUp | 13.5 | 0.3% |
| sprintAway | 10.0 | 0.2% |
| sealNightHole | 5.3 | 0.1% |
| combat | 2.5 | 0.1% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 6 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 5 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 33:36 | lag_spike | 11,67,49 | keepalive gap 797407ms |
| 34:34 | log | 12,67,50 | MILESTONE STONE_TOOLS phase=stone inv={"log":4,"cobblestone":3,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_st |
| 34:59 | phase | 12,67,49 | stone -> iron |
| 35:04 | log | 12,67,49 | MILESTONE STONE_GATHER phase=iron inv={"log":4,"cobblestone":9,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_st |
| 35:24 | hurt | -2,64,2 | hp=18 food=9 |
| 37:10 | hurt | -12,66,-17 | hp=16 food=1 |
| 37:27 | hurt | -37,73,-7 | hp=14 food=0 |
| 37:31 | hurt | -46,74,-18 | hp=13 food=0 |
| 37:35 | hurt | -46,74,-23 | hp=12 food=0 |
| 37:39 | hurt | -40,72,-29 | hp=11 food=0 |
| 37:43 | hurt | -37,73,-32 | hp=10 food=0 |
| 37:47 | hurt | -37,73,-32 | hp=9 food=0 |
| 37:51 | hurt | -37,73,-32 | hp=8 food=0 |
| 37:55 | hurt | -37,73,-32 | hp=7 food=0 |
| 37:59 | hurt | -37,73,-32 | hp=6 food=0 |
| 38:03 | hurt | -37,73,-32 | hp=5 food=0 |
| 67:27 | lag_spike | -36,63,-40 | tick drift 1741447ms |
| 67:28 | lag_spike | -36,63,-40 | keepalive gap 1746448ms |
| 68:22 | step_fail | -39,61,-49 | step cancelled (watchdog) |
| 68:35 | log | -36,62,-48 | [water] flooded column — swimming for shore, basin marked |
| 69:28 | log | -36,62,-47 | [water] flooded column — swimming for shore, basin marked |
| 70:22 | log | -37,62,-47 | [water] flooded column — swimming for shore, basin marked |
| 71:16 | log | -36,62,-47 | [water] flooded column — swimming for shore, basin marked |
| 71:49 | stall | -35,62,-45 | active=249s maxD=5.7m dy=0.9m no key-item progress |
| 71:49 | stop | -35,62,-45 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `lag_parked` 2523s (59% wall), `burrowSmelt` 473s (11% wall), `phaseStone` 304s (7% wall)
- SWE root cause (engineer notes): _to be filled in after review_
