#!/bin/bash
# Paper 1.21.1. Dedicated host: 4G heap so save-all + checkpoint copies never
# hit GC stalls (16G free RAM on the box).
cd "$(dirname "$0")"
exec /home/box/tools/jdk21/jdk-21.0.12.1+1/bin/java \
  -Xms2500M -Xmx2500M \
  -XX:+UseG1GC -XX:MaxGCPauseMillis=100 \
  -Dpaper.playerconnection.keepalive=300 \
  -jar paper.jar --nogui
