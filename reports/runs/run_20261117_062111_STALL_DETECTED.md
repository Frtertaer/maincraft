# Benchmark Run — run_20261117_062111_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-17T06:21:11.543Z |
| end | 2026-11-17T06:34:02.982Z |
| duration | 771s (12.9 min active) |
| wall_clock | 12.9 min |
| clock_mode | active — 0.0 min host-park excluded |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | diamond |
| final_phase | diamond |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 66,-41,139 |
| hp | 1 |
| food | 0 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split3_iron_ready |

### Inventory (final)
- stick x5
- iron_ingot x11
- coal x53
- copper_ingot x6
- flint_and_steel x1
- oak_sapling x1
- crafting_table x2
- bucket x1
- oak_log x1
- lapis_lazuli x4
- diamond x2
- furnace x1
- cobbled_deepslate x64
- gravel x2
- iron_sword x1
- cobblestone x55
- tuff x19
- stone_pickaxe x1
- cobbled_deepslate x17
- cobbled_deepslate x64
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
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | — | pending at cutoff |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:00 | PASS |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| burrowSmelt | 230.0 | 29.8% |
| smelt | 182.3 | 23.6% |
| stairwayUp | 180.0 | 23.3% |
| sealNightHole | 48.9 | 6.3% |
| ensureFed | 43.3 | 5.6% |
| loopGov | 40.2 | 5.2% |
| progressionStep | 29.9 | 3.9% |
| sprintAway | 8.0 | 1.0% |
| loopPace | 6.1 | 0.8% |
| jev | 2.2 | 0.3% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 3 (picks: hold_grave=3) |
| server_lag_spikes | 0 |
| step_budget_aborts | 0 |
| relocations | 1 |
| phase_changes | 0 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | checkpoint_skip | 55,-38,135 | existing split3_iron_ready kept |
| 01:53 | hurt | 65,-36,136 | hp=18 food=0 |
| 01:57 | hurt | 66,-35,136 | hp=17 food=0 |
| 02:01 | hurt | 66,-34,136 | hp=16 food=0 |
| 02:05 | hurt | 66,-35,137 | hp=15 food=0 |
| 02:09 | hurt | 66,-35,139 | hp=14 food=0 |
| 02:13 | hurt | 66,-35,139 | hp=13 food=0 |
| 02:17 | hurt | 66,-35,139 | hp=12 food=0 |
| 02:21 | hurt | 66,-35,139 | hp=11 food=0 |
| 02:25 | hurt | 67,-35,139 | hp=10 food=0 |
| 02:29 | hurt | 67,-35,139 | hp=9 food=0 |
| 02:33 | hurt | 67,-35,139 | hp=8 food=0 |
| 02:37 | hurt | 67,-35,139 | hp=7 food=0 |
| 02:41 | hurt | 68,-34,139 | hp=6 food=0 |
| 02:45 | hurt | 68,-34,139 | hp=5 food=0 |
| 02:49 | hurt | 68,-33,139 | hp=4 food=0 |
| 02:53 | hurt | 67,-35,139 | hp=3 food=0 |
| 02:57 | hurt | 66,-35,139 | hp=2 food=0 |
| 03:25 | jev | 66,-35,139 | pick=hold_grave status=ok |
| 07:03 | step_fail | 66,-38,139 | scratch shift stuck y=-38 |
| 07:05 | jev | 66,-38,139 | pick=hold_grave status=ok |
| 09:07 | step_fail | 66,-41,139 | scratch shift stuck y=-41 |
| 09:08 | jev | 66,-41,139 | pick=hold_grave status=ok |
| 12:48 | stall | 66,-41,139 | active=240s maxD=0.5m dy=0.0m no key-item progress |
| 12:48 | stop | 66,-41,139 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `burrowSmelt` 230s (30% wall), `smelt` 182s (24% wall), `stairwayUp` 180s (23% wall)
- SWE root cause (engineer notes): _to be filled in after review_
