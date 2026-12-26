package maincraft.bridge.director;

import java.util.HashMap;
import java.util.Map;

/**
 * Какие шумы стримера отправлять Директору (M16), чистая логика без Bukkit (JUnit: NoiseGateTest).
 *
 * Источник — игровые события сервера (GenericGameEvent: шаги, плеск, выстрел, блоки, удары) и смена режима
 * (подкрался, побежал). Шум уходит, только если ближайший моб Директора в пределах радиуса шума (+ запас 4 блока):
 * дальние шумы никто не услышит, а мост они нагружают. Каждого вида — не чаще раза в minGap тиков (шаги идут каждый
 * тик бега), всего — не больше perSecond за секунду.
 */
public final class NoiseGate {
    public static final double MARGIN = 4;
    public static final int PER_SECOND = 20;

    private final Map<String, Long> last = new HashMap<>();
    private long windowStart = Long.MIN_VALUE;
    private int inWindow;
    private int passed;
    private int far;
    private int throttled;

    /** Минимальный промежуток между шумами одного вида, тиков. */
    public static int minGap(String kind) {
        return switch (kind) {
            case "step", "swim", "hit_ground" -> 6;
            case "splash" -> 4;
            default -> 2;
        };
    }

    /**
     * @param kind вид шума
     * @param radius радиус шума, блоков
     * @param nearest расстояние до ближайшего моба Директора, блоков (Infinity — мобов нет)
     * @param now тик сервера
     */
    public boolean accept(String kind, double radius, double nearest, long now) {
        if (!(nearest <= radius + MARGIN)) {
            far++;
            return false;
        }
        Long prev = last.get(kind);
        if (prev != null && now - prev < minGap(kind)) {
            throttled++;
            return false;
        }
        if (windowStart == Long.MIN_VALUE || now - windowStart >= 20) {
            windowStart = now;
            inWindow = 0;
        }
        if (inWindow >= PER_SECOND) {
            throttled++;
            return false;
        }
        inWindow++;
        last.put(kind, now);
        passed++;
        return true;
    }

    public int passed() {
        return passed;
    }

    public int far() {
        return far;
    }

    public int throttled() {
        return throttled;
    }
}
