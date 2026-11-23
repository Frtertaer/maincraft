# Benchmark Run — run_20261106_005307_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-05T22:53:07.077Z |
| end | 2026-11-05T23:03:36.123Z |
| duration | 492s (8.2 min active) |
| wall_clock | 10.5 min |
| clock_mode | active — 2.3 min host-park excluded |
| stage | split2 |
| stop_reason | **STALL_DETECTED** |
| start_phase | wood |
| final_phase | iron |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 45,58,-264 |
| hp | 20 |
| food | 16 |
| food_bank | 5 (cooked 1) |
| llmOk | false |
| checkpoint | not reached |

### Inventory (final)
- stone_axe x1
- stone_axe x1
- porkchop x2
- oak_planks x1
- stick x10
- crafting_table x1
- chicken x2
- feather x3
- cobblestone x50
- oak_log x14
- dirt x3
- cooked_porkchop x1
- stone_pickaxe x1
- furnace x2
- stone_sword x1
- birch_sapling x1
- stone_sword x1
- stone_pickaxe x1
- oak_sapling x2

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
| phaseIron | 275.4 | 43.8% |
| lag_parked | 137.3 | 21.8% |
| phaseStone | 96.0 | 15.3% |
| phaseWood | 51.5 | 8.2% |
| foodExpeditionLeg | 21.3 | 3.4% |
| smelt | 20.2 | 3.2% |
| loopPace | 17.5 | 2.8% |
| stockFood | 9.5 | 1.5% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 3 |
| step_budget_aborts | 2 |
| relocations | 0 |
| phase_changes | 2 |

## Last 17 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | -22,79,-264 | maxMs=1200s splits=6/18/30m stall=4m deaths<=2 |
| 00:00 | stage | -22,79,-264 | RUN_STAGE=split2 — kit given via /give, earned splits pre-marked |
| 00:30 | log | -17,72,-265 | MILESTONE WOOD_GATHER phase=wood inv={"log":3,"cobblestone":0,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ste |
| 00:49 | phase | -24,51,-260 | wood -> stone |
| 00:53 | log | -24,50,-259 | MILESTONE WOOD_TOOLS phase=stone inv={"log":1,"cobblestone":0,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ste |
| 01:12 | log | -24,50,-259 | MILESTONE STONE_GATHER phase=stone inv={"log":1,"cobblestone":3,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_s |
| 02:24 | log | -24,50,-258 | MILESTONE STONE_TOOLS phase=stone inv={"log":0,"cobblestone":7,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_st |
| 02:29 | phase | -24,50,-258 | stone -> iron |
| 02:38 | log | -24,50,-258 | MILESTONE STONE_GATHER phase=iron inv={"log":0,"cobblestone":9,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_st |
| 03:31 | lag_spike | 2,72,-272 | tick drift 6720ms |
| 06:19 | lag_spike | 37,70,-264 | tick drift 147275ms |
| 06:19 | lag_spike | 37,70,-264 | keepalive gap 153465ms |
| 07:15 | hurt | 42,65,-269 | hp=20 food=18 |
| 08:42 | log | 42,63,-268 | STEP_CRASH crash: step budget 100s |
| 08:42 | step_fail | 42,63,-268 | crash: step budget 100s |
| 10:28 | stall | 45,58,-264 | active=240s maxD=14.6m no key-item progress |
| 10:28 | stop | 45,58,-264 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseIron` 275s (44% wall), `lag_parked` 137s (22% wall), `phaseStone` 96s (15% wall)
- SWE root cause (engineer notes): _to be filled in after review_
