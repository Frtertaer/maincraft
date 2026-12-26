#!/usr/bin/env bash
# 1080p60, NVIDIA NVENC H.264, CBR 6000 Кбит/с, ключевой кадр строго каждые 2 с (120 кадров).
# Параметры совпадают с OBS-профилем Maincraft_1080p60_NVENC: P5, high quality, два прохода в четверть разрешения, 2 B-кадра.
#
#   STREAM_URL="rtmp://live.twitch.tv/app/<ключ>" INPUT_ARGS="-f x11grab -framerate 60 -video_size 1920x1080 -i :0.0 -f pulse -i default" \
#     stream-profiles/ffmpeg/nvenc-1080p60-cbr.sh
#
# Требуется ffmpeg, собранный с NVENC, и драйвер NVIDIA. Переменные — как в x264-1080p60-cbr.sh.
set -euo pipefail
: "${STREAM_URL:?задайте STREAM_URL (rtmp://... или файл .flv)}"
: "${INPUT_ARGS:?задайте INPUT_ARGS (источник видео/звука для ffmpeg)}"
BITRATE="${BITRATE:-6000}"
FPS=60
GOP=$((FPS * 2))

# shellcheck disable=SC2086 # INPUT_ARGS намеренно разбивается на аргументы
exec ffmpeg -hide_banner -thread_queue_size 1024 ${INPUT_ARGS} \
  -c:v h264_nvenc -preset p5 -tune hq -multipass qres -profile:v high -pix_fmt yuv420p \
  -rc cbr -b:v "${BITRATE}k" -maxrate "${BITRATE}k" -bufsize "$((BITRATE * 2))k" \
  -g "${GOP}" -keyint_min "${GOP}" -no-scenecut 1 -forced-idr 1 -bf 2 -spatial-aq 1 \
  -r "${FPS}" -fps_mode cfr \
  -c:a aac -b:a 160k -ar 48000 -ac 2 \
  "$@" -f flv "${STREAM_URL}"
