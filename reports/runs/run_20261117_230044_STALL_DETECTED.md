# Benchmark Run — run_20261117_230044_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-17T23:00:44.629Z |
| end | 2026-11-17T23:06:08.527Z |
| duration | 324s (5.4 min) |
| wall_clock | 5.4 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | diamond |
| final_phase | diamond |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | -23,-17,62 |
| hp | 20 |
| food | 20 |
| food_bank | 8 (cooked 8) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split3_iron_ready |

### Inventory (final)
- stone_pickaxe x1
- leather x1
- bucket x1
- iron_ingot x1
- cooked_beef x1
- raw_iron x7
- coal x6
- flint_and_steel x1
- furnace x1
- crafting_table x1
- raw_gold x1
- flint x1
- gravel x3
- stone_axe x1
- tuff x9
- dirt x13
- cobbled_deepslate x58
- stone_sword x1
- iron_pickaxe x1
- cobblestone x64
- shield x1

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
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:00 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:00 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| loopPace | 198.8 | 61.4% |
| phaseDiamond | 105.3 | 32.5% |
| lag_parked | 19.0 | 5.9% |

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

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | milestone | -23,-10,62 | stone_pickaxe |
| 00:00 | milestone | -23,-10,62 | furnace |
| 00:00 | milestone | -23,-10,62 | raw_iron |
| 00:00 | milestone | -23,-10,62 | shield |
| 00:00 | milestone | -23,-10,62 | bucket |
| 00:00 | milestone | -23,-10,62 | iron_pickaxe |
| 00:00 | split | -23,-10,62 | SPLIT_1 auto-passed (past stone era) |
| 00:00 | split | -23,-10,62 | SPLIT_2 auto-passed (past surface prep) |
| 00:00 | split | -23,-10,62 | SPLIT_3 passed 00:00 |
| 00:01 | checkpoint_skip | -23,-10,62 | existing split3_iron_ready kept |
| 00:28 | log | -23,-17,61 | MILESTONE DIAMOND_SHAFT phase=diamond inv={"log":0,"cobblestone":64,"iron_ingot":1,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_a |
| 01:10 | lag_spike | -23,-17,62 | tick drift 8381ms |
| 01:28 | lag_spike | -23,-17,62 | keepalive gap 33124ms |
| 01:38 | log | -23,-17,63 | connection ended: socketClosed |
| 01:39 | lag_spike | -23,-17,63 | tick drift 29004ms |
| 01:51 | reconnect | -23,-17,63 | connection lost — attempt 1/5 |
| 02:14 | log | -23,-17,62 | connection ended: socketClosed |
| 02:27 | reconnect | -23,-17,62 | connection lost — attempt 1/5 |
| 02:32 | reconnect | -23,-17,62 | connection lost — attempt 2/5 |
| 02:47 | reconnect | -23,-17,62 | connection lost — attempt 3/5 |
| 03:17 | reconnect | -23,-17,62 | connection lost — attempt 4/5 |
| 04:00 | lag_spike | -23,-17,62 | tick drift 6452ms |
| 04:19 | reconnect | -23,-17,62 | connection lost — attempt 5/5 |
| 04:29 | stall | -23,-17,62 | active=240s maxD=1.8m dy=0.0m no key-item progress |
| 04:29 | stop | -23,-17,62 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `loopPace` 199s (61% wall), `phaseDiamond` 105s (33% wall), `lag_parked` 19s (6% wall)
- SWE root cause (engineer notes): _to be filled in after review_
