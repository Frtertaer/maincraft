# Benchmark Run — run_20261110_175639_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-10T15:56:39.903Z |
| end | 2026-11-10T16:22:26.728Z |
| duration | 1309s (21.8 min active) |
| wall_clock | 25.8 min |
| clock_mode | active — 4.0 min host-park excluded |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | iron |
| final_phase | iron |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 79,36,103 |
| hp | 20 |
| food | 6 |
| food_bank | 26 (cooked 24) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split2_ready_for_iron |

### Inventory (final)
- feather x1
- wooden_pickaxe x1
- stick x1
- chicken x1
- leather x1
- stone_sword x1
- stone_pickaxe x1
- cooked_beef x3
- cobblestone x43
- cobblestone x64
- granite x3
- crafting_table x1
- dirt x13
- andesite x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:00 |
| stone_pickaxe | 00:00 |
| furnace | — |
| food_bank_16 | 00:00 |
| raw_iron | — |
| shield | — |
| bucket | — |
| iron_pickaxe | — |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:00 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:00 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| burrowSmelt | 569.7 | 36.8% |
| phaseIron | 492.0 | 31.8% |
| lag_parked | 238.0 | 15.4% |
| stairwayUp | 144.1 | 9.3% |
| checkpointDone | 61.1 | 3.9% |
| progressionStep | 16.1 | 1.0% |
| loopPace | 15.3 | 1.0% |
| checkpointSave | 6.0 | 0.4% |
| sealNightHole | 4.5 | 0.3% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 4 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 0 |

## Last 16 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | 71,71,62 | maxMs=1800s splits=6/18/30m stall=4m deaths<=2 |
| 00:00 | milestone | 71,71,62 | crafting_table |
| 00:00 | milestone | 71,71,62 | stone_pickaxe |
| 00:00 | milestone | 71,71,62 | food_bank_16 |
| 00:00 | split | 71,71,62 | SPLIT_1 passed 00:00 |
| 00:00 | split | 71,71,62 | SPLIT_2 passed 00:00 |
| 00:00 | checkpoint | 71,71,62 | save-all -> split2_ready_for_iron |
| 00:07 | checkpoint_done | 71,70,63 | /workspace/maincraft/checkpoints/split2_ready_for_iron |
| 02:12 | step_fail | 87,72,85 | Cannot read properties of null (reading 'x') |
| 03:07 | lag_spike | 78,52,84 | tick drift 12566ms |
| 03:07 | lag_spike | 78,52,84 | keepalive gap 25520ms |
| 10:14 | lag_spike | 78,45,94 | tick drift 245423ms |
| 10:15 | lag_spike | 78,45,94 | keepalive gap 247645ms |
| 22:54 | night_wait_end | 77,33,106 | first sealed night over — split clocks restarted |
| 25:45 | stall | 79,36,103 | active=240s maxD=6.3m no key-item progress |
| 25:45 | stop | 79,36,103 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `burrowSmelt` 570s (37% wall), `phaseIron` 492s (32% wall), `lag_parked` 238s (15% wall)
- SWE root cause (engineer notes): _to be filled in after review_
