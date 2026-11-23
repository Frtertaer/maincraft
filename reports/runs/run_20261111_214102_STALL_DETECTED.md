# Benchmark Run — run_20261111_214102_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-11T19:41:02.703Z |
| end | 2026-11-11T19:45:05.051Z |
| duration | 242s (4.0 min active) |
| wall_clock | 4.0 min |
| clock_mode | active — 0.0 min host-park excluded |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | iron |
| final_phase | iron |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | -52,33,19 |
| hp | 20 |
| food | 19 |
| food_bank | 16 (cooked 8) |
| llmOk | false |
| checkpoint | not reached |

### Inventory (final)
- granite x21
- oak_sapling x1
- chicken x4
- feather x5
- coal x34
- cooked_porkchop x1
- flint x2
- raw_copper x19
- furnace x1
- raw_iron x4
- bucket x1
- lapis_lazuli x36
- diorite x13
- andesite x3
- cobblestone x19
- andesite x62
- cobblestone x64
- cobblestone x64
- cobblestone x64
- torch x5
- crafting_table x2
- shield x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:00 |
| stone_pickaxe | — |
| furnace | 00:00 |
| food_bank_16 | 00:00 |
| raw_iron | 00:00 |
| shield | 00:00 |
| bucket | 00:01 |
| iron_pickaxe | — |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | — | pending at cutoff |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:00 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseIron | 216.7 | 89.4% |
| loopPace | 25.5 | 10.5% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 0 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 0 |

## Last 22 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | -52,33,19 | maxMs=900s splits=6/18/30m stall=4m deaths<=2 |
| 00:00 | milestone | -52,33,19 | crafting_table |
| 00:00 | milestone | -52,33,19 | furnace |
| 00:00 | milestone | -52,33,19 | food_bank_16 |
| 00:00 | milestone | -52,33,19 | raw_iron |
| 00:00 | milestone | -52,33,19 | shield |
| 00:00 | split | -52,33,19 | SPLIT_2 passed 00:00 |
| 00:01 | milestone | -52,33,19 | bucket |
| 00:12 | log | -52,34,19 | MILESTONE IRON_BUCKET phase=iron inv={"log":0,"cobblestone":211,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_s |
| 00:22 | step_fail | -52,34,19 | smelt: no furnace nearby and could not place one |
| 00:44 | step_fail | -52,34,19 | smelt: no furnace nearby and could not place one |
| 01:06 | step_fail | -52,34,19 | smelt: no furnace nearby and could not place one |
| 01:28 | step_fail | -52,34,19 | smelt: no furnace nearby and could not place one |
| 01:50 | step_fail | -52,34,19 | smelt: no furnace nearby and could not place one |
| 02:11 | step_fail | -52,34,19 | smelt: no furnace nearby and could not place one |
| 02:33 | step_fail | -52,34,19 | smelt: no furnace nearby and could not place one |
| 02:56 | step_fail | -52,34,19 | smelt: no furnace nearby and could not place one |
| 03:17 | step_fail | -52,34,19 | smelt: no furnace nearby and could not place one |
| 03:39 | step_fail | -52,34,19 | smelt: no furnace nearby and could not place one |
| 04:01 | step_fail | -52,34,19 | smelt: no furnace nearby and could not place one |
| 04:01 | stall | -52,34,19 | active=240s maxD=1.7m dy=1.1m no key-item progress |
| 04:01 | stop | -52,34,19 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseIron` 217s (89% wall), `loopPace` 26s (11% wall)
- SWE root cause (engineer notes): _to be filled in after review_
