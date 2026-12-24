package maincraft.bridge.director;

/**
 * Честный удар моба Директора (M16): удар ближнего боя проходит, только если моб перед ним стоял и предупреждал
 * (режим windup) не меньше MIN_WINDUP тиков сервера, и только в окне рывка (режим lunge) — один удар за рывок.
 * Без предупреждения, после окна или второй удар за рывок — удар отменяется (StrikeController.onStrike), как и удар
 * сквозь стену (линии видимости нет).
 *
 * Кадры Директора идут с частотой 10 Гц, поэтому рывок, пришедший раньше MIN_WINDUP тиков предупреждения, не
 * отменяется, а откладывается: моб стоит и рычит, пока предупреждение не наберёт минимум. Чистая логика без Bukkit
 * (JUnit: HonestyTest). Длина предупреждения перед последним разрешённым ударом уходит в событие bot_hurt (живая
 * проверка: server-pack/scripts/director-alien.mjs).
 */
public final class StrikeGuard {
    /** Минимум предупреждения, тиков (0.5 с). */
    public static final int MIN_WINDUP = 10;
    /** Окно рывка после взвода, тиков: 14 тиков симулятора + запас на частоту кадров. */
    public static final int LUNGE_WINDOW = 20;

    private long windupSince = -1;
    private long armedAt = Long.MAX_VALUE;
    private long lungeUntil = Long.MIN_VALUE;
    private boolean struck;
    private int refused;
    private int allowed;
    private long lastHitWindup = -1;

    /**
     * Приказ «предупреждать». Возвращает true, если предупреждение только началось (звук и частицы — один раз).
     */
    public boolean windup(long now) {
        if (windupSince >= 0 && lungeUntil == Long.MIN_VALUE) return false;
        windupSince = now;
        armedAt = Long.MAX_VALUE;
        lungeUntil = Long.MIN_VALUE;
        struck = false;
        return true;
    }

    /**
     * Приказ «рывок». Без предупреждения не взводится (false). Рывок раньше минимума предупреждения ждёт его конца.
     */
    public boolean lunge(long now) {
        if (windupSince < 0) return false;
        if (lungeUntil != Long.MIN_VALUE) return true; // рывок уже взведён этим предупреждением
        armedAt = Math.max(now, windupSince + MIN_WINDUP);
        lungeUntil = armedAt + LUNGE_WINDOW;
        struck = false;
        return true;
    }

    /** Любой другой приказ (идти, стоять, бой дальний): предупреждение и рывок сброшены. */
    public void reset() {
        windupSince = -1;
        armedAt = Long.MAX_VALUE;
        lungeUntil = Long.MIN_VALUE;
        struck = false;
    }

    /** Моб стоит и предупреждает (или ждёт конца минимума перед рывком). */
    public boolean holding(long now) {
        return windupSince >= 0 && now < armedAt;
    }

    /** Окно рывка открыто: моб нацелен на стримера, удар ещё не нанесён. */
    public boolean active(long now) {
        return now >= armedAt && now <= lungeUntil && !struck;
    }

    /** Окно рывка закрылось (удар был или время вышло): моб снова стоит до нового приказа. */
    public boolean spent(long now) {
        return lungeUntil != Long.MIN_VALUE && (struck || now > lungeUntil);
    }

    /** Удар по стримеру: разрешён один раз в окне рывка. Отказ считается. */
    public boolean allowHit(long now) {
        if (active(now)) {
            struck = true;
            allowed++;
            lastHitWindup = now - windupSince;
            return true;
        }
        refused++;
        return false;
    }

    /** Сколько тиков от начала предупреждения прошло к последнему разрешённому удару (−1 — ударов не было). */
    public long lastHitWindup() {
        return lastHitWindup;
    }

    public int refused() {
        return refused;
    }

    public int allowed() {
        return allowed;
    }
}
