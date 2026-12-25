package maincraft.bridge.chaos;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonPrimitive;
import maincraft.bridge.protocol.Json;

import java.lang.management.GarbageCollectorMXBean;
import java.lang.management.ManagementFactory;
import java.lang.management.ThreadMXBean;
import java.util.ArrayDeque;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Сколько воздействия занимают главный поток: по каждому эффекту последние 16 исполнений и максимум. Исполнение дольше
 * половины тика запоминается с разбивкой: cpuMs — считал сам поток (поиск точки, загрузка классов), gcMs — сборки
 * мусора за это время, остальное — поток ждал процессор или диск.
 */
final class ExecTimes {
    /** Половина бюджета тика (50 мс). */
    static final double SLOW_MS = 25;
    private static final int KEEP = 16;
    private static final int KEEP_SLOW = 8;
    private static final ThreadMXBean THREADS = ManagementFactory.getThreadMXBean();

    /** Начало исполнения: часы, процессорное время этого потока и время сборок мусора с запуска. */
    record Mark(long wallNs, long cpuNs, long gcMs) {
        static Mark now() {
            long gc = 0;
            for (GarbageCollectorMXBean b : ManagementFactory.getGarbageCollectorMXBeans()) gc += Math.max(0, b.getCollectionTime());
            return new Mark(System.nanoTime(), THREADS.isCurrentThreadCpuTimeSupported() ? THREADS.getCurrentThreadCpuTime() : 0, gc);
        }
    }

    private static final class Effect {
        final ArrayDeque<Double> recent = new ArrayDeque<>();
        double maxMs;
        int runs;
    }

    private final Map<String, Effect> effects = new LinkedHashMap<>();
    private final ArrayDeque<JsonObject> slow = new ArrayDeque<>();

    /** Исполнение эффекта, начатое в from, закончилось сейчас (на том же потоке). */
    void add(String effect, Mark from) {
        Mark to = Mark.now();
        double ms = (to.wallNs - from.wallNs) / 1e6;
        Effect e = effects.computeIfAbsent(effect, k -> new Effect());
        e.runs++;
        e.maxMs = Math.max(e.maxMs, ms);
        if (e.recent.size() == KEEP) e.recent.removeFirst();
        e.recent.addLast(ms);
        if (ms <= SLOW_MS) return;
        JsonObject o = new JsonObject();
        o.addProperty("effect", effect);
        o.addProperty("run", e.runs); // какое по счёту: первое платит за то, чего не сделал прогрев
        o.add("ms", num(ms));
        o.add("cpuMs", num((to.cpuNs - from.cpuNs) / 1e6));
        o.addProperty("gcMs", to.gcMs - from.gcMs);
        if (slow.size() == KEEP_SLOW) slow.removeFirst();
        slow.addLast(o);
    }

    /** Поля сводки /bridge: execMs и execMaxMs по эффектам, slow — последние долгие исполнения. */
    void writeTo(JsonObject out) {
        JsonObject recent = new JsonObject();
        JsonObject max = new JsonObject();
        effects.forEach((name, e) -> {
            JsonArray a = new JsonArray();
            for (double v : e.recent) a.add(num(v));
            recent.add(name, a);
            max.add(name, num(e.maxMs));
        });
        JsonArray list = new JsonArray();
        slow.forEach(list::add);
        out.add("execMs", recent);
        out.add("execMaxMs", max);
        out.add("slow", list);
    }

    private static JsonPrimitive num(double v) {
        return Json.num(Math.round(v * 1000) / 1000.0);
    }
}
