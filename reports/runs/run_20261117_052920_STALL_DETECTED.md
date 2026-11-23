# Benchmark Run — run_20261117_052920_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-17T05:29:20.322Z |
| end | 2026-11-17T05:38:16.971Z |
| duration | 537s (8.9 min active) |
| wall_clock | 8.9 min |
| clock_mode | active — 0.0 min host-park excluded |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | stone |
| final_phase | iron |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | -66,54,-14 |
| hp | 20 |
| food | 20 |
| food_bank | 16 (cooked 16) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split2_ready_for_iron |

### Inventory (final)
- oak_log x10
- stick x4
- leather x1
- cobblestone x64
- crafting_table x1
- gravel x1
- cobblestone x37
- cobblestone x64
- stone_pickaxe x1
- furnace x1
- stone_sword x1
- wooden_sword x1
- stone_pickaxe x1
- wooden_pickaxe x1
- dirt x23
- cooked_beef x2

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:03 |
| stone_pickaxe | 00:03 |
| furnace | 00:03 |
| food_bank_16 | 00:03 |
| raw_iron | — |
| shield | — |
| bucket | — |
| iron_pickaxe | — |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:52 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:03 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseIron | 275.4 | 51.3% |
| loopPace | 191.0 | 35.6% |
| phaseStone | 54.8 | 10.2% |
| swimToLand | 15.3 | 2.8% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 184 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 0 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 1 |

## Last 12 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | -123,64,-38 | maxMs=2700s splits=6/18/30m stall=4m deaths<=2 |
| 00:03 | milestone | -123,64,-38 | crafting_table |
| 00:03 | milestone | -123,64,-38 | stone_pickaxe |
| 00:03 | milestone | -123,64,-38 | furnace |
| 00:03 | milestone | -123,64,-38 | food_bank_16 |
| 00:04 | split | -123,64,-38 | SPLIT_2 passed 00:03 |
| 00:04 | checkpoint_skip | -123,64,-38 | existing split2_ready_for_iron kept |
| 00:52 | phase | -123,58,-32 | stone -> iron |
| 00:52 | split | -123,58,-32 | SPLIT_1 passed 00:52 |
| 00:55 | log | -123,56,-32 | MILESTONE STONE_GATHER phase=iron inv={"log":10,"cobblestone":10,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ |
| 08:56 | stall | -66,54,-14 | active=337s maxD=10.4m dy=1.0m no key-item progress |
| 08:56 | stop | -66,54,-14 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseIron` 275s (51% wall), `loopPace` 191s (36% wall), `phaseStone` 55s (10% wall)
- SWE root cause (engineer notes): _to be filled in after review_
