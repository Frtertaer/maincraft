# Benchmark Run — run_20261106_010419_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-05T23:04:19.073Z |
| end | 2026-11-05T23:11:22.707Z |
| duration | 424s (7.1 min active) |
| wall_clock | 7.1 min |
| clock_mode | active — 0.0 min host-park excluded |
| stage | split2 |
| stop_reason | **STALL_DETECTED** |
| start_phase | wood |
| final_phase | iron |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 13,63,-261 |
| hp | 20 |
| food | 15 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | not reached |

### Inventory (final)
- crafting_table x2
- cobblestone x52
- diorite x4
- granite x4
- wooden_axe x1
- stone_axe x1
- dirt x1
- furnace x1
- stick x7
- stone_pickaxe x1
- stone_sword x1
- wooden_sword x1
- wooden_pickaxe x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 02:30 |
| stone_pickaxe | 02:30 |
| furnace | 02:30 |
| food_bank_16 | — |
| raw_iron | — |
| shield | — |
| bucket | — |
| iron_pickaxe | — |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 02:30 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | — | pending at cutoff |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseStone | 179.4 | 42.3% |
| stairwayUp | 85.0 | 20.1% |
| phaseWood | 70.9 | 16.7% |
| foodExpeditionLeg | 60.9 | 14.4% |
| phaseIron | 18.1 | 4.3% |
| loopPace | 8.9 | 2.1% |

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

## Last 10 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | -24,84,-271 | maxMs=1200s splits=6/18/30m stall=4m deaths<=2 |
| 00:00 | stage | -24,84,-271 | RUN_STAGE=split2 — kit given via /give, earned splits pre-marked |
| 00:08 | hurt | -25,77,-271 | hp=20 food=20 |
| 00:54 | log | -16,75,-275 | MILESTONE WOOD_GATHER phase=wood inv={"log":4,"cobblestone":0,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ste |
| 01:07 | phase | 2,71,-268 | wood -> stone |
| 01:13 | log | 2,71,-268 | MILESTONE WOOD_TOOLS phase=stone inv={"log":1,"cobblestone":0,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ste |
| 02:45 | log | 2,65,-260 | MILESTONE STONE_GATHER phase=stone inv={"log":0,"cobblestone":2,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_s |
| 03:03 | phase | 2,66,-263 | stone -> iron |
| 07:02 | stall | 13,63,-261 | active=240s maxD=7.3m no key-item progress |
| 07:02 | stop | 13,63,-261 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseStone` 179s (42% wall), `stairwayUp` 85s (20% wall), `phaseWood` 71s (17% wall)
- SWE root cause (engineer notes): _to be filled in after review_
