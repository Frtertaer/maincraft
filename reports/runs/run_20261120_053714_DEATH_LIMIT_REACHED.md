# Benchmark Run — run_20261120_053714_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-20T05:37:14.436Z |
| end | 2026-11-20T06:34:07.137Z |
| duration | 3413s (56.9 min) |
| wall_clock | 56.9 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | diamond |
| final_phase | wood |
| clear | false |
| deaths | 2 (limit 2) |
| final_pos | -8,69,23 |
| hp | 20 |
| food | 20 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split2_ready_for_iron |

### Inventory (final)
- oak_log x3
- dirt x2

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:01 |
| stone_pickaxe | 00:01 |
| furnace | 24:59 |
| food_bank_16 | 00:01 |
| raw_iron | — |
| shield | 00:01 |
| bucket | 00:01 |
| iron_pickaxe | 00:01 |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:01 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:01 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:01 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | — | FAIL (timeout) |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseIron | 955.2 | 28.0% |
| phaseDiamond | 758.4 | 22.2% |
| phaseStone | 593.0 | 17.4% |
| phaseWood | 348.6 | 10.2% |
| surfaceForAir | 149.3 | 4.4% |
| loopPace | 109.6 | 3.2% |
| foodExpeditionLeg | 92.4 | 2.7% |
| nightSealWait | 67.9 | 2.0% |
| stripMine | 60.7 | 1.8% |
| sealNightHole | 58.6 | 1.7% |
| ensureFed | 40.1 | 1.2% |
| smelt | 32.7 | 1.0% |
| stairwayUp | 30.6 | 0.9% |
| gotoLogSite | 30.3 | 0.9% |
| burrowForNight | 27.7 | 0.8% |
| stockFood | 26.0 | 0.8% |
| swimToLand | 15.7 | 0.5% |
| sprintAway | 4.9 | 0.1% |
| stashDeposit | 4.0 | 0.1% |
| burrowSmelt | 4.0 | 0.1% |
| eat | 1.5 | 0.0% |
| checkpointSave | 1.0 | 0.0% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 4 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 6 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 4 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 50:24 | phase | -6,21,71 | iron -> wood |
| 52:09 | hurt | -6,17,74 | hp=20 food=20 |
| 52:10 | hurt | -6,17,74 | hp=20 food=20 |
| 52:10 | hurt | -6,17,74 | hp=20 food=20 |
| 52:11 | hurt | -6,17,74 | hp=20 food=20 |
| 52:11 | hurt | -6,17,74 | hp=20 food=20 |
| 52:12 | hurt | -6,17,74 | hp=19.8 food=20 |
| 52:12 | hurt | -6,17,74 | hp=19.4 food=20 |
| 52:13 | hurt | -6,17,74 | hp=18.9 food=20 |
| 52:13 | hurt | -6,17,74 | hp=18.2 food=20 |
| 52:14 | hurt | -6,17,74 | hp=17.5 food=20 |
| 52:14 | hurt | -6,17,74 | hp=16.6 food=20 |
| 54:12 | hurt | -8,16,73 | hp=18.2 food=17 |
| 55:25 | hurt | -4,17,75 | hp=20 food=20 |
| 55:28 | hurt | -4,16,75 | hp=19.2 food=20 |
| 55:31 | hurt | -4,16,75 | hp=16.2 food=20 |
| 55:34 | hurt | -4,16,75 | hp=13.2 food=20 |
| 55:37 | hurt | -4,16,75 | hp=9.2 food=19 |
| 55:44 | hurt | -4,16,75 | hp=6.2 food=17 |
| 55:47 | hurt | -4,16,75 | hp=2.2 food=17 |
| 55:47 | death | -4,16,75 | #2 phase=iron |
| 55:47 | stop | -4,16,75 | DEATH_LIMIT_REACHED |
| 55:47 | respawn | -4,16,75 | phase=wood |
| 55:51 | log | -2,73,11 | [burrow] night seal failed — not pillaring |
| 56:51 | log | -8,69,23 | MILESTONE WOOD_GATHER phase=wood inv={"log":3,"cobblestone":0,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ste |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (2 deaths >= limit 2)
- Biggest time sinks: `phaseIron` 955s (28% wall), `phaseDiamond` 758s (22% wall), `phaseStone` 593s (17% wall)
- SWE root cause (engineer notes): _to be filled in after review_
