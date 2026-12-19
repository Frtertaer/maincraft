#!/usr/bin/env bash
# 1080p60, x264, CBR 6000 Кбит/с, ключевой кадр строго каждые 2 с (120 кадров).
#
#   STREAM_URL="rtmp://live.twitch.tv/app/<ключ>" INPUT_ARGS="-f x11grab -framerate 60 -video_size 1920x1080 -i :0.0 -f pulse -i default" \
#     stream-profiles/ffmpeg/x264-1080p60-cbr.sh
#
# STREAM_URL — адрес RTMP вместе с ключом (не храните его в репозитории) или путь к файлу .flv для записи.
# INPUT_ARGS — источник: x11grab/pulse на Linux, gdigrab/ddagrab + dshow на Windows, или -re -i файл для рестрима.
# BITRATE, PRESET — переопределяют битрейт (Кбит/с) и пресет x264.
set -euo pipefail
: "${STREAM_URL:?задайте STREAM_URL (rtmp://... или файл .flv)}"
: "${INPUT_ARGS:?задайте INPUT_ARGS (источник видео/звука для ffmpeg)}"
BITRATE="${BITRATE:-6000}"
PRESET="${PRESET:-veryfast}"
FPS=60
GOP=$((FPS * 2))

# shellcheck disable=SC2086 # INPUT_ARGS намеренно разбивается на аргументы
exec ffmpeg -hide_banner -thread_queue_size 1024 ${INPUT_ARGS} \
  -c:v libx264 -preset "${PRESET}" -profile:v high -pix_fmt yuv420p \
  -b:v "${BITRATE}k" -minrate "${BITRATE}k" -maxrate "${BITRATE}k" -bufsize "$((BITRATE * 2))k" \
  -g "${GOP}" -keyint_min "${GOP}" -sc_threshold 0 \
  -x264-params "nal-hrd=cbr:force-cfr=1" \
  -r "${FPS}" -fps_mode cfr \
  -c:a aac -b:a 160k -ar 48000 -ac 2 \
  "$@" -f flv "${STREAM_URL}"
