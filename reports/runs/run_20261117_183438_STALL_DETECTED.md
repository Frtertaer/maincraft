# Benchmark Run — run_20261117_183438_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-17T18:34:38.476Z |
| end | 2026-11-17T19:15:08.920Z |
| duration | 2430s (40.5 min) |
| wall_clock | 40.5 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | stone |
| final_phase | iron |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | -37,28,-29 |
| hp | 20 |
| food | 17 |
| food_bank | 16 (cooked 16) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split2_ready_for_iron |

### Inventory (final)
- diorite x54
- flint x1
- leather x1
- cobblestone x56
- furnace x1
- cooked_beef x2
- raw_copper x17
- stick x2
- crafting_table x1
- granite x14
- andesite x53
- cobblestone x62
- stone_pickaxe x1
- gravel x1
- stone_sword x1
- cobblestone x57
- dirt x21
- stone_pickaxe x1
- wooden_sword x1
- stone_axe x1
- stone_sword x1
- cobblestone x64
- cobblestone x29

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:01 |
| stone_pickaxe | 00:01 |
| furnace | 00:01 |
| food_bank_16 | 00:01 |
| raw_iron | — |
| shield | — |
| bucket | — |
| iron_pickaxe | — |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 01:06 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:01 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | — | FAIL (timeout) |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseIron | 1254.6 | 51.6% |
| stripMine | 901.6 | 37.1% |
| phaseStone | 97.4 | 4.0% |
| loopPace | 65.6 | 2.7% |
| stairwayUp | 37.8 | 1.6% |
| burrowSmelt | 22.7 | 0.9% |
| progressionStep | 21.8 | 0.9% |
| surfaceForAir | 15.0 | 0.6% |
| sealNightHole | 13.4 | 0.6% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 32 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 1 |
| step_budget_aborts | 2 |
| relocations | 0 |
| phase_changes | 6 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:01 | milestone | -48,68,-109 | stone_pickaxe |
| 00:01 | milestone | -48,68,-109 | furnace |
| 00:01 | milestone | -48,68,-109 | food_bank_16 |
| 00:01 | split | -48,68,-109 | SPLIT_2 passed 00:01 |
| 00:01 | checkpoint_skip | -48,68,-109 | existing split2_ready_for_iron kept |
| 01:06 | phase | -48,62,-103 | stone -> iron |
| 01:06 | split | -48,62,-103 | SPLIT_1 passed 01:06 |
| 01:19 | log | -48,60,-101 | MILESTONE STONE_GATHER phase=iron inv={"log":5,"cobblestone":9,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_st |
| 02:21 | log | -53,69,-110 | kicked: [object Object] |
| 02:21 | log | -53,70,-110 | connection ended: socketClosed |
| 02:21 | lag_spike | -53,70,-110 | tick drift 7900ms |
| 03:04 | log | -53,70,-110 | STEP_CRASH crash: step budget 100s |
| 03:04 | step_fail | -53,70,-110 | crash: step budget 100s |
| 03:04 | reconnect | -53,70,-110 | connection lost — attempt 1/5 |
| 19:37 | night_wait_end | -57,38,-70 | first sealed night over — split clocks restarted |
| 25:38 | hurt | -55,49,-59 | hp=20 food=20 |
| 35:13 | phase | -37,26,-16 | iron -> wood |
| 35:14 | phase | -37,26,-16 | wood -> stone |
| 40:07 | stall | -36,28,-28 | active=288s maxD=2.3m dy=1.5m no key-item progress |
| 40:07 | stop | -36,28,-28 | STALL_DETECTED |
| 40:11 | log | -36,28,-28 | [burrow] night seal failed — not pillaring |
| 40:17 | phase | -36,28,-28 | stone -> iron |
| 40:18 | phase | -36,28,-28 | iron -> wood |
| 40:18 | phase | -36,28,-28 | wood -> iron |
| 40:29 | log | -37,28,-29 | MILESTONE STONE_TOOLS phase=iron inv={"log":0,"cobblestone":268,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_s |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseIron` 1255s (52% wall), `stripMine` 902s (37% wall), `phaseStone` 97s (4% wall)
- SWE root cause (engineer notes): _to be filled in after review_
