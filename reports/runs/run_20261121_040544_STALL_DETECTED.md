# Benchmark Run — run_20261121_040544_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-21T04:05:44.752Z |
| end | 2026-11-21T04:10:27.177Z |
| duration | 282s (4.7 min) |
| wall_clock | 4.7 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | nether |
| final_phase | nether |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 120,-54,113 |
| hp | 20 |
| food | 20 |
| food_bank | 120 (cooked 120) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split4_diamond_pick |

### Inventory (final)
- stick x1
- diamond x1
- gravel x8
- cobbled_deepslate x64
- stone_axe x1
- cobbled_deepslate x14
- wheat_seeds x1
- white_wool x1
- iron_ingot x1
- obsidian x10
- iron_pickaxe x1
- leather x1
- stone_pickaxe x1
- cobbled_deepslate x64
- coal x5
- flint x1
- oak_log x2
- stone_sword x1
- bucket x1
- cooked_porkchop x15
- iron_sword x1
- bucket x1
- cobblestone x1
- diamond_pickaxe x1
- birch_log x6
- flint_and_steel x1
- crafting_table x2
- shield x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:00 |
| stone_pickaxe | 00:00 |
| furnace | — |
| food_bank_16 | 00:00 |
| raw_iron | — |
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
| SPLIT_5 blaze rods | blaze_rod >= 7 within 35m of nether entry | 35:00 | — | pending at cutoff |
| SPLIT_6 stronghold ready | blaze_rod >= 7, ender_pearl >= 12, overworld within 55m of nether entry | 55:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| loopPace | 238.1 | 84.3% |
| carvePortalNiche | 41.7 | 14.8% |
| eat | 2.0 | 0.7% |
| lavaEscape | 0.5 | 0.2% |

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

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:01 | hurt | 123,-55,113 | hp=20 food=20 |
| 00:01 | hurt | 123,-55,113 | hp=17 food=20 |
| 00:02 | hurt | 123,-55,113 | hp=14 food=20 |
| 00:02 | step_fail | 123,-55,113 | portal niche blocked |
| 00:02 | hurt | 123,-55,113 | hp=11 food=20 |
| 00:03 | hurt | 124,-55,113 | hp=7.6 food=20 |
| 00:24 | step_fail | 121,-54,113 | portal niche blocked |
| 00:42 | step_fail | 120,-54,113 | portal niche blocked |
| 00:57 | step_fail | 120,-54,113 | portal niche blocked |
| 01:12 | step_fail | 120,-54,113 | portal niche blocked |
| 01:27 | step_fail | 120,-54,113 | portal niche blocked |
| 01:43 | step_fail | 120,-54,113 | portal niche blocked |
| 01:59 | step_fail | 120,-54,113 | portal niche blocked |
| 02:14 | step_fail | 120,-54,113 | portal niche blocked |
| 02:29 | step_fail | 120,-54,113 | portal niche blocked |
| 02:45 | step_fail | 120,-54,113 | portal niche blocked |
| 03:00 | step_fail | 120,-54,113 | portal niche blocked |
| 03:15 | step_fail | 120,-54,113 | portal niche blocked |
| 03:30 | step_fail | 120,-54,113 | portal niche blocked |
| 03:46 | step_fail | 120,-54,113 | portal niche blocked |
| 04:01 | step_fail | 120,-54,113 | portal niche blocked |
| 04:16 | step_fail | 120,-54,113 | portal niche blocked |
| 04:31 | step_fail | 120,-54,113 | portal niche blocked |
| 04:41 | stall | 120,-54,113 | active=240s maxD=0.0m dy=0.0m no key-item progress |
| 04:41 | stop | 120,-54,113 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `loopPace` 238s (84% wall), `carvePortalNiche` 42s (15% wall), `eat` 2s (1% wall)
- SWE root cause (engineer notes): _to be filled in after review_
