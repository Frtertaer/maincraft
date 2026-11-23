# Benchmark Run — run_20261105_201439_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-05T18:14:39.048Z |
| end | 2026-11-05T18:39:21.849Z |
| duration | 852s (14.2 min active) |
| wall_clock | 24.7 min |
| clock_mode | active — 10.5 min host-park excluded |
| stage | split2 |
| stop_reason | **STALL_DETECTED** |
| start_phase | wood |
| final_phase | iron |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 141,68,-287 |
| hp | 20 |
| food | 6 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | not reached |

### Inventory (final)
- stone_axe x1
- stick x7
- crafting_table x1
- coal x3
- oak_sapling x1
- stone_pickaxe x1
- cobblestone x10
- stone_pickaxe x1
- stone_sword x1
- dirt x22
- wheat_seeds x2
- stone_sword x1
- wooden_pickaxe x1
- oak_planks x1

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
| lag_parked | 631.2 | 42.6% |
| foodExpeditionLeg | 247.7 | 16.7% |
| burrowSmelt | 232.1 | 15.6% |
| phaseStone | 178.1 | 12.0% |
| phaseWood | 69.2 | 4.7% |
| phaseIron | 36.0 | 2.4% |
| loopPace | 30.5 | 2.1% |
| stockFood | 29.2 | 2.0% |
| ensureFed | 24.0 | 1.6% |
| sealNightHole | 4.5 | 0.3% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 2 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 2 |

## Last 16 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | -25,84,-270 | maxMs=1200s splits=6/18/30m stall=4m deaths<=2 |
| 00:00 | stage | -25,84,-270 | RUN_STAGE=split2 — kit given via /give, earned splits pre-marked |
| 00:19 | step_fail | -21,76,-273 | no log block nearby |
| 00:58 | log | 13,73,-366 | MILESTONE WOOD_GATHER phase=wood inv={"log":3,"cobblestone":0,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ste |
| 01:09 | phase | 15,66,-374 | wood -> stone |
| 01:14 | log | 14,66,-375 | MILESTONE WOOD_TOOLS phase=stone inv={"log":1,"cobblestone":0,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ste |
| 02:38 | log | 14,56,-365 | MILESTONE STONE_GATHER phase=stone inv={"log":0,"cobblestone":10,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ |
| 03:03 | phase | 14,64,-373 | stone -> iron |
| 05:37 | lag_spike | 67,70,-373 | tick drift 49701ms |
| 05:37 | log | 67,70,-373 | connection ended: socketClosed |
| 15:58 | lag_spike | 67,70,-373 | tick drift 601471ms |
| 16:23 | reconnect | 67,70,-373 | connection lost — attempt 1/3 |
| 20:50 | night_wait_end | 141,68,-287 | first sealed night over — split1 clock restarted |
| 24:39 | stall | 141,68,-287 | active=262s maxD=18.1m no key-item progress |
| 24:39 | stop | 141,68,-287 | STALL_DETECTED |
| 24:42 | log | 141,68,-287 | [burrow] night seal failed — not pillaring |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `lag_parked` 631s (43% wall), `foodExpeditionLeg` 248s (17% wall), `burrowSmelt` 232s (16% wall)
- SWE root cause (engineer notes): _to be filled in after review_
