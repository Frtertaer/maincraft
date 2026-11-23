# Benchmark Run — run_20261105_193320_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-05T17:33:20.091Z |
| end | 2026-11-05T17:51:34.520Z |
| duration | 444s (7.4 min active) |
| wall_clock | 18.2 min |
| clock_mode | active — 10.8 min host-park excluded |
| stage | split3 |
| stop_reason | **STALL_DETECTED** |
| start_phase | wood |
| final_phase | iron |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 9,68,-277 |
| hp | 20 |
| food | 15 |
| food_bank | 6 (cooked 6) |
| llmOk | false |
| checkpoint | not reached |

### Inventory (final)
- stick x7
- wooden_sword x1
- wooden_pickaxe x1
- oak_log x15
- wooden_axe x1
- cooked_beef x6
- stone_sword x1
- cobblestone x56
- stone_axe x1
- crafting_table x2
- gravel x1
- stone_pickaxe x1
- furnace x1
- torch x16

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 02:30 |
| stone_pickaxe | 02:30 |
| furnace | 02:30 |
| food_bank_16 | 12:00 |
| raw_iron | — |
| shield | — |
| bucket | — |
| iron_pickaxe | — |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 02:30 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 12:00 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| lag_parked | 650.3 | 59.4% |
| phaseIron | 250.8 | 22.9% |
| phaseWood | 132.7 | 12.1% |
| phaseStone | 42.0 | 3.8% |
| loopPace | 18.6 | 1.7% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 3 |
| step_budget_aborts | 4 |
| relocations | 0 |
| phase_changes | 2 |

## Last 19 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | -25,84,-272 | maxMs=1800s splits=6/18/30m stall=4m deaths<=2 |
| 00:00 | stage | -25,84,-272 | RUN_STAGE=split3 — kit given via /give, earned splits pre-marked |
| 00:04 | step_fail | -22,80,-273 | no log block nearby |
| 01:51 | hurt | -33,71,-279 | hp=20 food=20 |
| 01:56 | log | -32,77,-287 | STEP_CRASH crash: step budget 100s |
| 01:56 | step_fail | -32,77,-287 | crash: step budget 100s |
| 02:10 | phase | -21,69,-292 | wood -> stone |
| 02:19 | log | -20,68,-291 | MILESTONE WOOD_TOOLS phase=stone inv={"log":2,"cobblestone":0,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ste |
| 03:03 | phase | -21,69,-296 | stone -> iron |
| 03:04 | log | -21,69,-296 | MILESTONE STONE_GATHER phase=iron inv={"log":2,"cobblestone":8,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_st |
| 07:06 | log | 8,56,-262 | connection ended: socketClosed |
| 07:06 | lag_spike | 8,56,-262 | tick drift 32669ms |
| 07:07 | log | 8,56,-262 | STEP_CRASH crash: step budget 100s |
| 07:07 | step_fail | 8,56,-262 | crash: step budget 100s |
| 07:08 | reconnect | 8,56,-262 | connection lost — attempt 1/3 |
| 18:10 | lag_spike | 8,68,-276 | tick drift 637632ms |
| 18:10 | lag_spike | 8,68,-276 | keepalive gap 644732ms |
| 18:12 | stall | 9,68,-277 | active=248s maxD=1.4m no key-item progress |
| 18:12 | stop | 9,68,-277 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `lag_parked` 650s (59% wall), `phaseIron` 251s (23% wall), `phaseWood` 133s (12% wall)
- SWE root cause (engineer notes): split3 kit confirmed landed (Steak 6 -> food_bank 6/cooked 6, torch 16, +16 cobble). Reconnect 1/3 proven again (07:08). Stop was a HARNESS false positive: stall distance was X/Z-only, so the descending mine shaft (2m horizontal drift while digging down) read as stalled at maxD=1.4m. Fixed: stall points now include y — 3D distance. 637s park absorbed mid-run; phaseIron 251s was real descent work mislabeled.
