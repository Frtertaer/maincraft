# Benchmark Run — run_20261109_025114_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-09T00:51:14.970Z |
| end | 2026-11-09T00:58:28.846Z |
| duration | 434s (7.2 min active) |
| wall_clock | 7.2 min |
| clock_mode | active — 0.0 min host-park excluded |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | wood |
| final_phase | iron |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | -20,57,-266 |
| hp | 20 |
| food | 20 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | not reached |

### Inventory (final)
- stone_axe x1
- raw_iron x2
- andesite x1
- dirt x2
- stick x1
- cobblestone x5
- crafting_table x1
- furnace x1
- stone_sword x1
- stone_pickaxe x1
- wooden_pickaxe x1
- oak_planks x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:50 |
| stone_pickaxe | 01:44 |
| furnace | 02:38 |
| food_bank_16 | — |
| raw_iron | 03:12 |
| shield | — |
| bucket | — |
| iron_pickaxe | — |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 02:42 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | — | pending at cutoff |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseIron | 143.2 | 33.0% |
| loopPace | 99.0 | 22.8% |
| phaseStone | 94.6 | 21.8% |
| phaseWood | 54.1 | 12.5% |
| stairwayUp | 42.5 | 9.8% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 0 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 2 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:50 | milestone | -24,50,-258 | crafting_table |
| 00:54 | phase | -24,50,-258 | wood -> stone |
| 00:59 | log | -24,50,-258 | MILESTONE WOOD_TOOLS phase=stone inv={"log":0,"cobblestone":0,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ste |
| 01:27 | log | -25,49,-257 | MILESTONE STONE_GATHER phase=stone inv={"log":0,"cobblestone":4,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_s |
| 01:44 | milestone | -25,48,-258 | stone_pickaxe |
| 02:38 | milestone | -23,48,-257 | furnace |
| 02:42 | phase | -22,48,-257 | stone -> iron |
| 02:42 | split | -22,48,-257 | SPLIT_1 passed 02:42 |
| 02:42 | log | -23,48,-257 | MILESTONE STONE_TOOLS phase=iron inv={"log":0,"cobblestone":8,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ste |
| 03:12 | milestone | -16,53,-266 | raw_iron |
| 03:49 | step_fail | -20,57,-266 | smelt: no furnace nearby and could not place one |
| 04:05 | step_fail | -20,57,-266 | smelt: no furnace nearby and could not place one |
| 04:20 | step_fail | -20,57,-266 | smelt: no furnace nearby and could not place one |
| 04:36 | step_fail | -20,57,-266 | smelt: no furnace nearby and could not place one |
| 04:52 | step_fail | -20,57,-266 | smelt: no furnace nearby and could not place one |
| 05:08 | step_fail | -20,57,-266 | smelt: no furnace nearby and could not place one |
| 05:23 | step_fail | -20,57,-266 | smelt: no furnace nearby and could not place one |
| 05:39 | step_fail | -20,57,-266 | smelt: no furnace nearby and could not place one |
| 05:55 | step_fail | -20,57,-266 | smelt: no furnace nearby and could not place one |
| 06:11 | step_fail | -20,57,-266 | smelt: no furnace nearby and could not place one |
| 06:26 | step_fail | -20,57,-266 | smelt: no furnace nearby and could not place one |
| 06:42 | step_fail | -20,57,-266 | smelt: no furnace nearby and could not place one |
| 06:58 | step_fail | -20,57,-266 | smelt: no furnace nearby and could not place one |
| 07:12 | stall | -20,57,-266 | active=240s maxD=5.2m no key-item progress |
| 07:12 | stop | -20,57,-266 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseIron` 143s (33% wall), `loopPace` 99s (23% wall), `phaseStone` 95s (22% wall)
- SWE root cause (engineer notes): _to be filled in after review_
