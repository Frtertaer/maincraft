# Benchmark Run — run_20261117_054026_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-17T05:40:26.635Z |
| end | 2026-11-17T06:13:25.710Z |
| duration | 1977s (32.9 min active) |
| wall_clock | 33.0 min |
| clock_mode | active — 0.0 min host-park excluded |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | iron |
| final_phase | wood |
| clear | false |
| deaths | 2 (limit 2) |
| final_pos | -6,77,1 |
| hp | 0 |
| food | 17 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | not reached |

### Inventory (final)
_empty_

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:01 |
| stone_pickaxe | 00:01 |
| furnace | 00:01 |
| food_bank_16 | 00:01 |
| raw_iron | 13:31 |
| shield | — |
| bucket | — |
| iron_pickaxe | — |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:01 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:01 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | — | FAIL (timeout) |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseIron | 709.1 | 35.8% |
| burrowSmelt | 225.2 | 11.4% |
| sealNightHole | 200.0 | 10.1% |
| phaseStone | 187.9 | 9.5% |
| stripMine | 185.8 | 9.4% |
| ensureFed | 78.0 | 3.9% |
| phaseWood | 66.9 | 3.4% |
| loopPace | 64.2 | 3.2% |
| foodExpeditionLeg | 57.0 | 2.9% |
| burrowForNight | 46.5 | 2.4% |
| smelt | 42.7 | 2.2% |
| stairwayUp | 35.3 | 1.8% |
| gotoLogSite | 24.9 | 1.3% |
| surfaceForAir | 23.4 | 1.2% |
| swimToLand | 18.1 | 0.9% |
| combat | 9.7 | 0.5% |
| lag_parked | 2.4 | 0.1% |
| dead | 1.6 | 0.1% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 4 |
| combat_zero_hit_aborts | 1 |
| jev_calls | 0 |
| server_lag_spikes | 1 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 6 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 25:40 | log | -96,71,86 | MILESTONE STONE_GATHER phase=iron inv={"log":0,"cobblestone":8,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_st |
| 30:16 | log | -124,61,65 | [burrow] night seal failed — not pillaring |
| 30:41 | log | -124,60,64 | [burrow] night seal failed — not pillaring |
| 31:03 | log | -124,59,64 | [burrow] night seal failed — not pillaring |
| 31:26 | log | -124,58,64 | [burrow] night seal failed — not pillaring |
| 31:48 | log | -124,57,64 | [burrow] night seal failed — not pillaring |
| 32:31 | log | -122,61,65 | [burrow] night seal failed — not pillaring |
| 32:39 | log | -122,61,65 | [burrow] night seal failed — not pillaring |
| 32:47 | hurt | -122,61,65 | hp=20 food=20 |
| 32:48 | hurt | -122,61,65 | hp=18.7 food=20 |
| 32:49 | hurt | -122,61,65 | hp=17 food=20 |
| 32:50 | hurt | -122,61,65 | hp=15.3 food=20 |
| 32:51 | hurt | -122,61,65 | hp=13.3 food=20 |
| 32:52 | hurt | -122,61,65 | hp=11.3 food=20 |
| 32:53 | hurt | -122,61,65 | hp=9.3 food=20 |
| 32:54 | hurt | -122,61,65 | hp=8.3 food=20 |
| 32:55 | hurt | -122,61,65 | hp=6.3 food=19 |
| 32:56 | hurt | -122,61,65 | hp=4.3 food=19 |
| 32:57 | hurt | -122,61,65 | hp=2.3 food=19 |
| 32:58 | hurt | -122,61,65 | hp=1.3 food=19 |
| 32:58 | death | -122,61,65 | #2 phase=iron |
| 32:58 | stop | -122,61,65 | DEATH_LIMIT_REACHED |
| 32:58 | respawn | -122,61,65 | phase=wood |
| 32:58 | phase | -6,77,1 | iron -> wood |
| 32:59 | log | -6,77,1 | [burrow] night seal failed — not pillaring |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (2 deaths >= limit 2)
- Biggest time sinks: `phaseIron` 709s (36% wall), `burrowSmelt` 225s (11% wall), `sealNightHole` 200s (10% wall)
- SWE root cause (engineer notes): _to be filled in after review_
