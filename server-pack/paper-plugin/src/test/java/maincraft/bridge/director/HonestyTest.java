package maincraft.bridge.director;

import org.bukkit.util.BoundingBox;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** M16: честный удар (StrikeGuard), временные блоки мобов и блоки стримера (TempBlocks), фильтр шумов (NoiseGate). */
class HonestyTest {
    @Test
    void strikeNeedsWindupOfTenTicksAndOneHitPerLunge() {
        StrikeGuard g = new StrikeGuard();
        assertEquals(-1, g.lastHitWindup(), "ударов ещё не было");
        assertFalse(g.allowHit(100), "без предупреждения удара нет");
        assertFalse(g.lunge(100), "рывок без предупреждения не взводится");
        assertTrue(g.windup(100), "предупреждение началось");
        assertFalse(g.windup(105), "повтор того же приказа не перезапускает предупреждение");
        assertTrue(g.holding(105));
        assertFalse(g.allowHit(105), "во время предупреждения удара нет");
        // рывок пришёл раньше минимума (кадр 10 Гц): ждёт до 110
        assertTrue(g.lunge(106));
        assertTrue(g.holding(109));
        assertFalse(g.active(109));
        assertFalse(g.allowHit(109));
        assertTrue(g.active(110));
        assertTrue(g.allowHit(112), "один удар в окне");
        assertEquals(12, g.lastHitWindup(), "удар через 12 тиков после начала предупреждения");
        assertFalse(g.allowHit(113), "второй удар за рывок — нет");
        assertTrue(g.spent(113));
        assertEquals(1, g.allowed());
        assertEquals(4, g.refused());
        // новое предупреждение после рывка — новый цикл; окно закрывается через LUNGE_WINDOW
        assertTrue(g.windup(200));
        g.lunge(220);
        assertTrue(g.active(220));
        assertFalse(g.active(220 + StrikeGuard.LUNGE_WINDOW + 1), "окно вышло");
        assertFalse(g.allowHit(220 + StrikeGuard.LUNGE_WINDOW + 1));
        // другой приказ сбрасывает всё
        g.windup(300);
        g.reset();
        assertFalse(g.holding(305));
        assertFalse(g.lunge(320));
    }

    @Test
    void tempBlocksRevertAfterTtlAndOnlyStreamerBlocksBreak() {
        TempBlocks<String> t = new TempBlocks<>(2, 3);
        long a = TempBlocks.pack(-5, 64, 7);
        long b = TempBlocks.pack(30_000_000 - 1, -64, -30_000_000);
        assertEquals(-5, TempBlocks.x(a));
        assertEquals(64, TempBlocks.y(a));
        assertEquals(7, TempBlocks.z(a));
        assertEquals(29_999_999, TempBlocks.x(b));
        assertEquals(-64, TempBlocks.y(b));
        assertEquals(-30_000_000, TempBlocks.z(b));
        assertTrue(t.placed(a, "water", 0, 100));
        assertTrue(t.placed(a, "cobblestone", 50, 100), "повтор — запись прежняя");
        assertTrue(t.placed(b, "air", 10, 100));
        assertFalse(t.canPlace());
        assertFalse(t.placed(TempBlocks.pack(1, 1, 1), "air", 10, 100), "предел временных блоков");
        assertTrue(t.due(99).isEmpty());
        List<TempBlocks.Entry<String>> due = t.due(100);
        assertEquals(1, due.size());
        assertEquals("water", due.get(0).original(), "возвращается то, что было до первого блока");
        assertEquals(1, t.tempCount());
        t.forget(b);
        assertTrue(t.drain().isEmpty());
        // блоки стримера: только поставленные в шоу, старейшие вытесняются
        long s1 = TempBlocks.pack(1, 70, 1);
        assertFalse(t.breakable(s1), "постройка до шоу — не трогать");
        t.streamerPlaced(s1);
        assertTrue(t.breakable(s1));
        t.streamerPlaced(TempBlocks.pack(2, 70, 1));
        t.streamerPlaced(TempBlocks.pack(3, 70, 1));
        t.streamerPlaced(TempBlocks.pack(4, 70, 1));
        assertFalse(t.breakable(s1), "вытеснен после предела");
        assertEquals(3, t.streamerCount());
        t.broken(TempBlocks.pack(4, 70, 1));
        assertFalse(t.breakable(TempBlocks.pack(4, 70, 1)));
        t.clearStreamer();
        assertEquals(0, t.streamerCount());
    }

    @Test
    void noiseGateDropsFarAndThrottles() {
        NoiseGate n = new NoiseGate();
        assertFalse(n.accept("step", 6, Double.POSITIVE_INFINITY, 0), "мобов нет — некому слушать");
        assertFalse(n.accept("step", 6, 10.1, 0), "дальше радиуса + 4");
        assertTrue(n.accept("step", 6, 10, 0));
        assertFalse(n.accept("step", 6, 3, 5), "шаги — не чаще раза в 6 тиков");
        assertTrue(n.accept("step", 6, 3, 6));
        assertTrue(n.accept("block_place", 8, 3, 6), "другой вид — свой счётчик");
        // не больше 20 шумов в секунду
        NoiseGate m = new NoiseGate();
        int ok = 0;
        for (int k = 0; k < 40; k++) if (m.accept("kind" + k, 10, 1, 100)) ok++;
        assertEquals(NoiseGate.PER_SECOND, ok);
        assertTrue(m.accept("late", 10, 1, 120), "следующая секунда");
        assertEquals(2, n.far());
        assertEquals(1, n.throttled());
    }

    @Test
    void noiseKindsAndRadii() {
        assertEquals("step", NoiseListener.noiseKind("step"));
        assertNull(NoiseListener.noiseKind("flap"));
        assertNull(NoiseListener.noiseKind("sculk_sensor_tendrils_clicking"));
        assertEquals(10, NoiseListener.noiseRadius("step", true));
        assertEquals(6, NoiseListener.noiseRadius("step", false));
        assertEquals(24, NoiseListener.noiseRadius("explode", false));
    }

    @Test
    void orderNamesAreLowercaseAndUnknownOnesAreIgnored() {
        assertEquals(DirectorMob.Mode.WINDUP, DirectorMob.Mode.of("windup"));
        assertEquals(DirectorMob.Mode.LUNGE, DirectorMob.Mode.of("lunge"));
        assertNull(DirectorMob.Mode.of("LUNGE"));
        assertNull(DirectorMob.Mode.of("fly"));
        assertNull(DirectorMob.Mode.of(null));
        for (String id : List.of("break", "place", "tower", "teleport")) assertEquals(id, AbilityController.Ability.of(id).id);
        assertNull(AbilityController.Ability.of("heal"));
        assertNull(AbilityController.Ability.of(null));
    }

    /** Рамка сущности ширины w и высоты h, стоящей в (x, y, z). */
    private static BoundingBox box(double x, double y, double z, double w, double h) {
        return new BoundingBox(x - w / 2, y, z - w / 2, x + w / 2, y + h, z + w / 2);
    }

    @Test
    void lungeReachMatchesVanillaMelee() {
        // зомби (0.6 × 1.95) и игрок (0.6 × 1.8): по оси достаёт до 0.3 + (√2.04 − 0.6) + 0.3 ≈ 1.43 блока между центрами
        BoundingBox zombie = box(0, 64, 0, 0.6, 1.95);
        assertTrue(StrikeController.inMeleeReach(zombie, box(1.4, 64, 0, 0.6, 1.8)), "1.4 блока — достаёт");
        assertTrue(StrikeController.inMeleeReach(zombie, box(1.4, 64, 1.4, 0.6, 1.8)), "по диагонали рамки тоже пересекаются");
        assertFalse(StrikeController.inMeleeReach(zombie, box(1.5, 64, 0, 0.6, 1.8)), "1.5 блока — нет");
        assertFalse(StrikeController.inMeleeReach(zombie, box(1, 66.5, 0, 0.6, 1.8)), "игрок над головой — по вертикали досягаемость не растёт");
        assertTrue(StrikeController.inMeleeReach(zombie, box(1, 65.5, 0, 0.6, 1.8)), "игрок на блоке рядом — достаёт");
        // паук шире (1.4): достаёт дальше
        assertTrue(StrikeController.inMeleeReach(box(0, 64, 0, 1.4, 0.9), box(1.8, 64, 0, 0.6, 1.8)));
        assertEquals(Math.sqrt(2.04) - 0.6, StrikeController.MELEE_REACH, 1e-12);
        // рамка моба не меняется: проверка не портит рамку, которую вернул сервер
        assertEquals(0.6, zombie.getWidthX(), 1e-12);
    }
}
