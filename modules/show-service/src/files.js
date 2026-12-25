/** Файлы состояния сервиса: права только владельцу. */
import { mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** Записать файл целиком: временный рядом и rename — полузаписанного файла не бывает. */
export function replaceFile(file, body) {
  const tmp = `${file}.tmp-${process.pid}`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(tmp, body, { mode: 0o600 });
    renameSync(tmp, file);
  } catch (e) {
    try {
      unlinkSync(tmp); // недописанный файл занимал бы место, которого и так может не быть
    } catch {
      // его и не было
    }
    throw e;
  }
}
