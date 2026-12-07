# Профили стрима 1080p60

Подробности и обоснование — в [`docs/STREAM_60FPS_SETUP.md`](../docs/STREAM_60FPS_SETUP.md).

| Файл | Назначение | Как проверено в облаке |
|---|---|---|
| `obs/Maincraft_1080p60_NVENC/` | Профиль OBS: 1920×1080, 60 FPS, NVENC H.264, CBR 6000, ключевой кадр 2 с, P5, high quality, два прохода (¼), 2 B-кадра | Разбор INI и JSON. Импорт в живой OBS не проверялся: нет доступа к стрим-машине |
| `obs/Maincraft_1080p60_x264/` | То же на x264 (veryfast) для машин без NVIDIA | То же |
| `ffmpeg/x264-1080p60-cbr.sh` | Стрим или запись без OBS (VPS, рестрим) | Тестовое кодирование 10 с: H.264 High, 1920×1080, 60/1, ключевые кадры ровно через 2.000 с, около 6.2 Мбит/с |
| `ffmpeg/nvenc-1080p60-cbr.sh` | То же на NVENC | Все параметры принимаются ffmpeg 6.1.1. Кодирование не запускалось: в контейнере нет GPU (`Cannot load libcuda.so.1`) |
| `jvm/paper-aikar.flags` | Paper, куча до 12 ГБ (G1, флаги Aikar) | `java -Xms2g -Xmx2g @файл -version` на OpenJDK 21.0.13 |
| `jvm/paper-aikar-12g-plus.flags` | Paper, куча больше 12 ГБ | То же. На куче меньше 1 ГБ JVM отвергает `SurvivorRatio=32` при регионах 16 МБ — профиль не для малых куч |
| `jvm/paper-zgc.flags` | Paper на ZGC с поколениями (Java 21+) | То же |
| `jvm/client.flags` | Клиент Minecraft (G1, пауза 50 мс, 4 ГБ) | Флаги приняты JVM (память и pre-touch проверены отдельно не были) |
| `node/mineflayer.flags` | Бот на Node.js: реже сборки молодого поколения | `node` 22 принимает флаги, лимит кучи 2240 МБ |

Использование:

```bash
java -Xms10G -Xmx10G @stream-profiles/jvm/paper-aikar.flags -jar paper.jar --nogui
```

```bash
STREAM_URL="rtmp://live.twitch.tv/app/КЛЮЧ" INPUT_ARGS="-f x11grab -framerate 60 -video_size 1920x1080 -i :0.0 -f pulse -i default" stream-profiles/ffmpeg/nvenc-1080p60-cbr.sh
```

Ключ трансляции передаётся только через переменную окружения и в репозиторий не попадает.

Для OBS до версии 30.2 замените в `basic.ini` идентификатор кодировщика `obs_nvenc_h264_tex` на `jim_nvenc`.
Новые версии OBS сами переносят старый идентификатор.
