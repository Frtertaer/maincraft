# Benchmark Run — run_20261117_224528_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-17T22:45:28.693Z |
| end | 2026-11-17T22:56:14.359Z |
| duration | 646s (10.8 min) |
| wall_clock | 10.8 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | diamond |
| final_phase | dead |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | -22,-17,71 |
| hp | 20 |
| food | 19 |
| food_bank | 8 (cooked 8) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split3_iron_ready |

### Inventory (final)
- cobbled_deepslate x64
- stone_pickaxe x1
- leather x1
- bucket x1
- iron_ingot x1
- cooked_beef x1
- raw_iron x7
- coal x6
- flint_and_steel x1
- raw_gold x1
- flint x1
- stone_axe x1
- cobblestone x64
- cobbled_deepslate x8
- tuff x9
- dirt x11
- furnace x1
- stone_sword x1
- gravel x3
- iron_pickaxe x1
- crafting_table x1
- shield x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:11 |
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
| phaseDiamond | 467.2 | 72.4% |
| loopPace | 177.9 | 27.6% |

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
| 00:00 | run_start | -1,11,37 | maxMs=2700s splits=6/18/30/45m stall=4m deaths<=2 |
| 00:00 | milestone | -1,11,37 | stone_pickaxe |
| 00:00 | milestone | -1,11,37 | furnace |
| 00:00 | milestone | -1,11,37 | raw_iron |
| 00:00 | milestone | -1,11,37 | shield |
| 00:00 | milestone | -1,11,37 | bucket |
| 00:00 | milestone | -1,11,37 | iron_pickaxe |
| 00:00 | split | -1,11,37 | SPLIT_1 auto-passed (past stone era) |
| 00:00 | split | -1,11,37 | SPLIT_2 auto-passed (past surface prep) |
| 00:00 | split | -1,11,37 | SPLIT_3 passed 00:00 |
| 00:00 | checkpoint_skip | -1,11,37 | existing split3_iron_ready kept |
| 00:03 | log | -1,11,37 | MILESTONE FLINT_STEEL phase=diamond inv={"log":0,"cobblestone":562,"iron_ingot":1,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_an |
| 00:11 | milestone | -2,11,37 | crafting_table |
| 00:35 | log | -1,11,37 | MILESTONE DIAMOND_SHAFT phase=diamond inv={"log":0,"cobblestone":568,"iron_ingot":1,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_ |
| 07:28 | log | -22,-17,71 | connection ended: socketClosed |
| 07:55 | reconnect | -22,-17,71 | connection lost — attempt 1/5 |
| 08:00 | reconnect | -22,-17,71 | connection lost — attempt 2/5 |
| 08:15 | reconnect | -22,-17,71 | connection lost — attempt 3/5 |
| 08:45 | reconnect | -22,-17,71 | connection lost — attempt 4/5 |
| 09:45 | reconnect | -22,-17,71 | connection lost — attempt 5/5 |
| 10:31 | stall | -22,-17,71 | active=370s maxD=2.8m dy=1.2m no key-item progress |
| 10:31 | stop | -22,-17,71 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseDiamond` 467s (72% wall), `loopPace` 178s (28% wall)
- SWE root cause (engineer notes): _to be filled in after review_
