# Benchmark Run — run_20261117_043734_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-17T04:37:34.800Z |
| end | 2026-11-17T04:58:57.862Z |
| duration | 1283s (21.4 min active) |
| wall_clock | 21.4 min |
| clock_mode | active — 0.0 min host-park excluded |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | diamond |
| final_phase | iron |
| clear | false |
| deaths | 1 (limit 2) |
| final_pos | 21,62,26 |
| hp | 20 |
| food | 20 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split3_iron_ready |

### Inventory (final)
- wooden_sword x1
- stick x6
- oak_button x1
- dirt x27
- crafting_table x1
- cobblestone x41
- furnace x1
- stone_sword x1
- stone_pickaxe x1
- sand x3
- sandstone x17
- wooden_pickaxe x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:00 |
| stone_pickaxe | 00:00 |
| furnace | 00:00 |
| food_bank_16 | — |
| raw_iron | 00:00 |
| shield | 00:00 |
| bucket | 00:00 |
| iron_pickaxe | 00:00 |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:00 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | — | FAIL (timeout) |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:00 | PASS |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| burrowSmelt | 642.6 | 50.1% |
| phaseStone | 232.5 | 18.1% |
| stairwayUp | 96.5 | 7.5% |
| burrowForNight | 51.4 | 4.0% |
| foodExpeditionLeg | 50.8 | 4.0% |
| phaseWood | 44.0 | 3.4% |
| sealNightHole | 38.1 | 3.0% |
| stripMine | 35.1 | 2.7% |
| phaseIron | 20.8 | 1.6% |
| loopPace | 18.5 | 1.4% |
| progressionStep | 13.9 | 1.1% |
| ensureFed | 12.7 | 1.0% |
| sprintAway | 8.0 | 0.6% |
| checkpointDone | 6.0 | 0.5% |
| breakOutOfHole | 6.0 | 0.5% |
| phaseDiamond | 4.0 | 0.3% |
| jev | 0.5 | 0.0% |
| checkpointSave | 0.5 | 0.0% |
| dead | 0.5 | 0.0% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 2 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 2 (picks: gather_wood=1, hold_grave=1) |
| server_lag_spikes | 2 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 3 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 09:03 | hurt | 56,-42,136 | hp=7 food=0 |
| 09:07 | hurt | 57,-41,136 | hp=6 food=0 |
| 09:11 | hurt | 57,-41,136 | hp=5 food=0 |
| 09:12 | jev | 55,-42,136 | pick=gather_wood status=ok |
| 09:15 | hurt | 55,-42,136 | hp=4 food=0 |
| 09:16 | step_fail | 55,-42,136 | need iron pick for diamonds |
| 09:19 | hurt | 56,-42,136 | hp=3 food=0 |
| 09:21 | step_fail | 55,-42,136 | scratch shift stuck y=-42 |
| 09:23 | hurt | 55,-42,136 | hp=2 food=0 |
| 09:33 | jev | 55,-42,136 | pick=hold_grave status=ok |
| 09:40 | hurt | 56,-52,135 | hp=1 food=0 |
| 09:41 | death | 56,-52,135 | #1 phase=diamond |
| 09:41 | phase | 56,-52,135 | diamond -> wood |
| 09:41 | respawn | 56,-52,135 | phase=wood |
| 10:35 | log | 2,72,19 | MILESTONE WOOD_GATHER phase=wood inv={"log":3,"cobblestone":0,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ste |
| 10:37 | log | 2,72,19 | drop written off @56,-52,135 |
| 10:48 | phase | 8,72,14 | wood -> stone |
| 14:24 | log | 19,66,18 | MILESTONE STONE_GATHER phase=stone inv={"log":0,"cobblestone":6,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_s |
| 15:20 | log | 17,66,18 | MILESTONE STONE_TOOLS phase=stone inv={"log":0,"cobblestone":2,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_st |
| 15:39 | phase | 16,66,18 | stone -> iron |
| 16:05 | log | 17,66,19 | MILESTONE STONE_GATHER phase=iron inv={"log":0,"cobblestone":12,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_s |
| 16:35 | lag_spike | 16,65,9 | tick drift 6092ms |
| 21:20 | stall | 21,62,26 | active=248s maxD=5.0m dy=2.0m no key-item progress |
| 21:20 | stop | 21,62,26 | STALL_DETECTED |
| 21:23 | log | 21,62,26 | [burrow] night seal failed — not pillaring |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `burrowSmelt` 643s (50% wall), `phaseStone` 233s (18% wall), `stairwayUp` 96s (8% wall)
- SWE root cause (engineer notes): _to be filled in after review_
