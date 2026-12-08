package maincraft.bridge.chaos;

import org.junit.jupiter.api.Test;

import java.util.SplittableRandom;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** Поиск точки вне взгляда на воксельной сетке: правило как у хоста песочницы, мир — блоки. */
class SpotFinderTest {
    /** Плоский мир: пол на y = 63 (ноги на 64), стены — столбы непрозрачных блоков. */
    static final class Voxels implements SpotFinder.Terrain {
        final int size = 128;
        final int off = 64;
        final boolean[][][] solid = new boolean[size][80][size];

        Voxels() {
            for (int x = 0; x < size; x++) for (int z = 0; z < size; z++) solid[x][63][z] = true;
        }

        boolean at(int x, int y, int z) {
            int ix = x + off;
            int iz = z + off;
            if (ix < 0 || iz < 0 || ix >= size || iz >= size || y < 0 || y >= 80) return false;
            return solid[ix][y][iz];
        }

        void wall(int x0, int z0, int x1, int z1, int height) {
            for (int x = Math.min(x0, x1); x <= Math.max(x0, x1); x++)
                for (int z = Math.min(z0, z1); z <= Math.max(z0, z1); z++)
                    for (int y = 64; y < 64 + height; y++) solid[x + off][y][z + off] = true;
        }

        @Override
        public int ground(int x, int z, int yHint, int range, int height) {
            for (int i = 0; i <= range * 2; i++) {
                int dy = (i % 2 == 0) ? i / 2 : -(i + 1) / 2;
                int y = yHint + dy;
                if (!at(x, y - 1, z)) continue;
                boolean free = true;
                for (int k = 0; k < height; k++) if (at(x, y + k, z)) free = false;
                if (free) return y;
            }
            return SpotFinder.NO_GROUND;
        }

        /** Прямая видимость: шаги по 0.05 блока (для теста достаточно точно). */
        @Override
        public boolean clear(double x0, double y0, double z0, double x1, double y1, double z1) {
            double len = Math.sqrt((x1 - x0) * (x1 - x0) + (y1 - y0) * (y1 - y0) + (z1 - z0) * (z1 - z0));
            int n = (int) Math.ceil(len / 0.05);
            for (int i = 1; i < n; i++) {
                double t = (double) i / n;
                if (at((int) Math.floor(x0 + (x1 - x0) * t), (int) Math.floor(y0 + (y1 - y0) * t), (int) Math.floor(z0 + (z1 - z0) * t))) return false;
            }
            return true;
        }
    }

    static final double HALF = Math.toRadians(60);

    @Test
    void viewConeAndWalls() {
        Voxels v = new Voxels();
        SpotFinder.Viewer me = new SpotFinder.Viewer(0.5, 64, 0.5, 1.62, 0); // смотрит на +Z
        assertTrue(SpotFinder.inView(me, v, 0.5, 65, 20.5, HALF), "прямо по взгляду");
        assertFalse(SpotFinder.inView(me, v, 0.5, 65, -19.5, HALF), "за спиной");
        assertFalse(SpotFinder.inView(me, v, 20.5, 65, 0.5, HALF), "сбоку 90° — вне ±60°");
        assertTrue(SpotFinder.inView(me, v, 8.5, 65, 18.5, HALF), "24° от взгляда — видно");
        v.wall(-3, 5, 3, 5, 4);
        assertFalse(SpotFinder.inView(me, v, 0.5, 65, 20.5, HALF), "за стеной не видно");
        SpotFinder.Viewer west = new SpotFinder.Viewer(0.5, 64, 0.5, 1.62, 90); // yaw 90 — на −X
        assertTrue(SpotFinder.inView(west, v, -19.5, 65, 0.5, HALF));
    }

    @Test
    void foundSpotsAreInRingOnGroundAndOutOfSight() {
        Voxels v = new Voxels();
        SplittableRandom rng = new SplittableRandom(42);
        for (int k = 0; k < 200; k++) {
            double yaw = rng.nextDouble() * 360 - 180;
            SpotFinder.Viewer me = new SpotFinder.Viewer(rng.nextDouble() * 10 - 5, 64, rng.nextDouble() * 10 - 5, 1.62, yaw);
            SpotFinder.Spot s = SpotFinder.find(me, v, 14, 24, 18, 32, 1.95, HALF, rng);
            assertNotNull(s, "в открытом поле за спиной место есть всегда");
            assertTrue(s.dist() >= 13 && s.dist() <= 25, "кольцо: " + s.dist());
            assertTrue(s.y() == 64, "на земле");
            assertFalse(SpotFinder.mobVisible(me, v, s.x(), s.y(), s.z(), 1.95, HALF), "моб вне взгляда");
        }
    }

    @Test
    void openFieldInFrontIsNeverChosenWhenBehindIsBlocked() {
        Voxels v = new Voxels();
        // за спиной и по бокам (вне обзора) нет земли: всё, что осталось, — открытое поле перед глазами
        for (int x = -64; x < 64; x++) for (int z = -64; z < 64; z++) {
            double ang = Math.toDegrees(Math.atan2(x + 0.5 - 0.5, z + 0.5 - 0.5));
            if (Math.abs(ang) > 55) v.solid[x + 64][63][z + 64] = false;
        }
        SpotFinder.Viewer me = new SpotFinder.Viewer(0.5, 64, 0.5, 1.62, 0);
        assertNull(SpotFinder.find(me, v, 14, 24, 18, 64, 1.95, HALF, new SplittableRandom(1)), "видимое поле — не место для засады");
        // стена в поле зрения закрывает часть кольца — теперь место есть, и оно за стеной
        v.wall(-12, 12, 12, 12, 4);
        SpotFinder.Spot s = SpotFinder.find(me, v, 14, 24, 18, 64, 1.95, HALF, new SplittableRandom(1));
        assertNotNull(s);
        assertTrue(s.z() > 12, "за стеной");
        assertFalse(SpotFinder.mobVisible(me, v, s.x(), s.y(), s.z(), 1.95, HALF));
    }
}
