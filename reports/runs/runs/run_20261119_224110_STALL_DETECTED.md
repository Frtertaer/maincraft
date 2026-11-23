# Benchmark Run — run_20261119_224110_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-19T22:41:10.120Z |
| end | 2026-11-19T23:10:54.521Z |
| duration | 1784s (29.7 min) |
| wall_clock | 29.7 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | iron |
| final_phase | iron |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | -42,88,124 |
| hp | 20 |
| food | 20 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split2_ready_for_iron |

### Inventory (final)
- birch_log x3
- diorite x18
- granite x6
- furnace x2
- flint x1
- coal x7
- oak_sapling x3
- dirt x2
- wooden_pickaxe x1
- cobblestone x12
- cobblestone x63
- oak_planks x1
- crafting_table x1
- cobblestone x64
- stone_pickaxe x1
- stick x3
- stone_pickaxe x1
- stone_sword x1
- cobblestone x64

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
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:01 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:01 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | — | pending at cutoff |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| nightSealWait | 757.8 | 42.5% |
| stairwayUp | 421.8 | 23.6% |
| phaseIron | 321.9 | 18.0% |
| foodExpeditionLeg | 199.4 | 11.2% |
| loopPace | 34.3 | 1.9% |
| sealNightHole | 30.7 | 1.7% |
| burrowSmelt | 15.8 | 0.9% |
| eat | 2.3 | 0.1% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 1 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 1 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 0 |

## Last 13 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | -47,61,55 | maxMs=3600s splits=6/18/30/45m stall=4m deaths<=2 |
| 00:01 | milestone | -47,61,55 | crafting_table |
| 00:01 | milestone | -47,61,55 | stone_pickaxe |
| 00:01 | milestone | -47,61,55 | furnace |
| 00:01 | milestone | -47,61,55 | food_bank_16 |
| 00:01 | split | -47,61,55 | SPLIT_1 auto-passed (past stone era) |
| 00:01 | split | -47,61,55 | SPLIT_2 auto-passed (past surface prep) |
| 00:01 | checkpoint_skip | -47,61,55 | existing split2_ready_for_iron kept |
| 14:01 | night_wait_end | -33,58,75 | first sealed night over — split clocks restarted |
| 18:57 | lag_spike | -33,69,76 | tick drift 5727ms |
| 29:42 | stall | -42,88,124 | active=288s maxD=3.0m dy=2.0m no key-item progress |
| 29:42 | stop | -42,88,124 | STALL_DETECTED |
| 29:44 | log | -42,88,124 | [burrow] night seal failed — not pillaring |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `nightSealWait` 758s (42% wall), `stairwayUp` 422s (24% wall), `phaseIron` 322s (18% wall)
- SWE root cause (engineer notes): _to be filled in after review_
