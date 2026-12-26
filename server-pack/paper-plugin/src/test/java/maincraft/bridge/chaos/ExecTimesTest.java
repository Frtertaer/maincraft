package maincraft.bridge.chaos;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** Время исполнения воздействий: последние 16 и максимум; у долгого видно, считал поток или ждал. */
class ExecTimesTest {
    private static JsonObject stats(ExecTimes t) {
        JsonObject o = new JsonObject();
        t.writeTo(o);
        return o;
    }

    /** Поток считает, пока не наберёт ms процессорного времени (по часам — не меньше). */
    private static void burn(double ms) {
        ExecTimes.Mark from = ExecTimes.Mark.now();
        while ((ExecTimes.Mark.now().cpuNs() - from.cpuNs()) / 1e6 < ms) Thread.onSpinWait();
    }

    @Test
    void slowRunSaysWhetherTheThreadWasBusyOrWaiting() throws InterruptedException {
        ExecTimes t = new ExecTimes();
        t.add("nemesis", ExecTimes.Mark.now()); // быстрое: в slow не попадает
        ExecTimes.Mark busy = ExecTimes.Mark.now();
        burn(ExecTimes.SLOW_MS + 5);
        t.add("nemesis", busy);
        ExecTimes.Mark idle = ExecTimes.Mark.now();
        Thread.sleep(40);
        t.add("taunt", idle);

        JsonArray slow = stats(t).getAsJsonArray("slow");
        assertEquals(2, slow.size(), slow.toString());
        JsonObject a = slow.get(0).getAsJsonObject();
        JsonObject b = slow.get(1).getAsJsonObject();
        assertEquals("nemesis", a.get("effect").getAsString());
        assertEquals(2, a.get("run").getAsInt());
        assertTrue(a.get("cpuMs").getAsDouble() >= ExecTimes.SLOW_MS, a.toString());
        assertEquals("taunt", b.get("effect").getAsString());
        assertTrue(b.get("ms").getAsDouble() >= 39 && b.get("cpuMs").getAsDouble() < 20, b.toString());
        assertTrue(b.get("gcMs").getAsLong() >= 0);
    }

    @Test
    void keepsTheLastSixteenRunsAndTheMaximum() {
        ExecTimes t = new ExecTimes();
        ExecTimes.Mark now = ExecTimes.Mark.now();
        t.add("nemesis", new ExecTimes.Mark(now.wallNs() - 20_000_000, now.cpuNs(), now.gcMs())); // 20 мс назад
        for (int i = 0; i < 20; i++) t.add("nemesis", ExecTimes.Mark.now());
        JsonObject o = stats(t);
        assertEquals(16, o.getAsJsonObject("execMs").getAsJsonArray("nemesis").size());
        assertTrue(o.getAsJsonObject("execMs").getAsJsonArray("nemesis").get(0).getAsDouble() < 20, "самое долгое уже вытеснено");
        assertTrue(o.getAsJsonObject("execMaxMs").get("nemesis").getAsDouble() >= 20);
    }
}
