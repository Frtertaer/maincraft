#!/usr/bin/env bash
cd /workspace/maincraft/agent || exit 1
exec node --max-old-space-size=3072 --report-on-signal --report-signal=SIGUSR2 --report-filename=/workspace/maincraft/logs/node-report.json src/clear-run.js >> ../logs/clear-run.log 2>> ../logs/clear-run.err
