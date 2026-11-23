# Benchmark Run — run_20261105_195343_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-05T17:53:43.325Z |
| end | 2026-11-05T18:03:09.954Z |
| duration | 435s (7.2 min active) |
| wall_clock | 9.4 min |
| clock_mode | active — 2.2 min host-park excluded |
| stage | split3 |
| stop_reason | **STALL_DETECTED** |
| start_phase | wood |
| final_phase | iron |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | -33,76,-279 |
| hp | 20 |
| food | 20 |
| food_bank | 6 (cooked 6) |
| llmOk | false |
| checkpoint | not reached |

### Inventory (final)
- oak_log x4
- stone_pickaxe x1
- stone_sword x1
- stone_axe x1
- crafting_table x1
- furnace x1
- cobblestone x24
- stick x4
- cooked_beef x6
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
| phaseIron | 217.0 | 38.3% |
| phaseWood | 187.4 | 33.1% |
| lag_parked | 131.7 | 23.2% |
| gotoLogSite | 21.5 | 3.8% |
| loopPace | 8.5 | 1.5% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 2 |
| step_budget_aborts | 2 |
| relocations | 0 |
| phase_changes | 2 |

## Last 13 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | -38,74,-271 | maxMs=1800s splits=6/18/30m stall=4m deaths<=2 |
| 00:00 | stage | -38,74,-271 | RUN_STAGE=split3 — kit given via /give, earned splits pre-marked |
| 00:04 | step_fail | -36,74,-271 | no log block nearby |
| 00:44 | step_fail | -33,76,-279 | trek to forest biome (0.4,-0.9) |
| 03:49 | lag_spike | -32,76,-279 | tick drift 141726ms |
| 03:50 | lag_spike | -32,76,-279 | keepalive gap 143492ms |
| 04:27 | log | -33,76,-279 | STEP_CRASH crash: step budget 100s |
| 04:27 | step_fail | -33,76,-279 | crash: step budget 100s |
| 05:21 | phase | -33,76,-279 | wood -> stone |
| 05:23 | phase | -33,76,-279 | stone -> iron |
| 05:45 | log | -33,76,-279 | MILESTONE WOOD_GATHER phase=iron inv={"log":4,"cobblestone":24,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_st |
| 09:25 | stall | -33,76,-279 | active=240s maxD=1.1m no key-item progress |
| 09:25 | stop | -33,76,-279 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseIron` 217s (38% wall), `phaseWood` 187s (33% wall), `lag_parked` 132s (23% wall)
- SWE root cause (engineer notes): REAL stall — bot sat 1.1m at surface (-33,76,-279) for 4 min: phaseIron 'pre-descend wood' needs logs for torches, but 'no log block nearby' + 'trek to forest (0.4,-0.9)' fail and each ~100s step-budget crash retried the same spot instead of wandering. 3D-stall fix verified working (descent no longer false-fires). New bug documented: wood-scarcity loop in phaseIron pre-descend has no demote-wander fallback when the remembered site is unreachable. split3 kit landed (food_bank=6).
