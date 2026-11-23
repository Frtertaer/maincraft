# Benchmark Run — run_20261117_181518_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-17T18:15:18.511Z |
| end | 2026-11-17T18:19:23.062Z |
| duration | 245s (4.1 min) |
| wall_clock | 4.1 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | iron |
| final_phase | iron |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | -65,19,-298 |
| hp | 20 |
| food | 20 |
| food_bank | 8 (cooked 8) |
| llmOk | false |
| checkpoint | not reached |

### Inventory (final)
- wooden_sword x1
- granite x63
- cobblestone x64
- diorite x44
- granite x57
- andesite x17
- cooked_beef x1
- flint x3
- coal x28
- furnace x1
- diorite x63
- copper_ingot x9
- raw_copper x4
- iron_ingot x8
- lapis_lazuli x30
- gravel x3
- raw_iron x16
- cobblestone x15
- cobblestone x64
- leather x1
- cobblestone x64
- cobblestone x64
- cobblestone x64
- cobblestone x62
- cobblestone x63
- cobblestone x64
- cobblestone x63

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | — |
| stone_pickaxe | — |
| furnace | 00:00 |
| food_bank_16 | — |
| raw_iron | 00:00 |
| shield | — |
| bucket | — |
| iron_pickaxe | — |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | — | pending at cutoff |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | — | pending at cutoff |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| burrowSmelt | 240.0 | 98.1% |
| sealNightHole | 4.0 | 1.6% |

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

## Last 7 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | -65,19,-298 | maxMs=2400s splits=6/18/30m stall=4m deaths<=2 |
| 00:00 | log | -65,19,-298 | [gov] night seal failed — shifting 3 dry blocks |
| 00:00 | milestone | -65,19,-298 | furnace |
| 00:00 | milestone | -65,19,-298 | raw_iron |
| 04:00 | stall | -65,19,-298 | active=240s maxD=0.0m dy=0.0m no key-item progress |
| 04:00 | stop | -65,19,-298 | STALL_DETECTED |
| 04:00 | log | -65,19,-298 | [burrow] night seal failed — not pillaring |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `burrowSmelt` 240s (98% wall), `sealNightHole` 4s (2% wall)
- SWE root cause (engineer notes): _to be filled in after review_
