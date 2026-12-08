package maincraft.bridge.chaos;

import java.util.random.RandomGenerator;

/**
 * Точка появления моба вне взгляда стримера — то же правило, что nemesisSpot/inView в
 * modules/chaos-director/sim/host.js: кольцо r0–r1 блоков вокруг стримера, свободная клетка на земле, ни голову
 * (0.85 роста), ни середину (0.4 роста) моба стример не видит — точка за краем обзора камеры (±viewHalf от взгляда)
 * или за препятствием. Из подходящих — ближе к prefer блокам. Чистая математика: мир — через Terrain.
 */
public final class SpotFinder {
    private SpotFinder() {}

    /** Нет земли в столбце. */
    public static final int NO_GROUND = Integer.MIN_VALUE;

    /** Мир для поиска: в плагине — блоки Bukkit, в тестах — воксельная сетка. */
    public interface Terrain {
        /**
         * Уровень ног ближайшей к yHint (±range) точки столбца (x, z), где блок под ногами твёрдый, а height блоков
         * над ним свободны; NO_GROUND — нет такой (или чанк не загружен).
         */
        int ground(int x, int z, int yHint, int range, int height);

        /** Прямая видимость: между точками нет непрозрачных блоков. */
        boolean clear(double x0, double y0, double z0, double x1, double y1, double z1);

        /** Клетка занята другим мобом. */
        default boolean occupied(int x, int y, int z) {
            return false;
        }
    }

    /** Стример: ноги (x, y, z), высота глаз над ногами, yaw Minecraft в градусах (0 — на +Z, 90 — на −X). */
    public record Viewer(double x, double y, double z, double eye, double yawDeg) {
        double fx() {
            return -Math.sin(Math.toRadians(yawDeg));
        }

        double fz() {
            return Math.cos(Math.toRadians(yawDeg));
        }
    }

    public record Spot(double x, double y, double z, double dist) {}

    /** Видит ли стример точку: угол от взгляда в пределах обзора и прямая видимость от глаз. */
    public static boolean inView(Viewer v, Terrain t, double x, double y, double z, double viewHalfRad) {
        double dx = x - v.x();
        double dz = z - v.z();
        double d = Math.hypot(dx, dz);
        if (d > 1e-6 && (v.fx() * dx + v.fz() * dz) / d < Math.cos(viewHalfRad)) return false;
        return t.clear(v.x(), v.y() + v.eye(), v.z(), x, y, z);
    }

    /** Видна ли стримеру хоть одна из двух точек моба ростом h, стоящего ногами в (x, y, z). */
    public static boolean mobVisible(Viewer v, Terrain t, double x, double y, double z, double h, double viewHalfRad) {
        return inView(v, t, x, y + h * 0.85, z, viewHalfRad) || inView(v, t, x, y + h * 0.4, z, viewHalfRad);
    }

    /**
     * Лучшая из tries случайных точек кольца или null.
     * @param height сколько блоков свободно над ногами (рост моба, округлённый вверх)
     */
    public static Spot find(Viewer v, Terrain t, double r0, double r1, double prefer, int tries, double mobHeight, double viewHalfRad,
                            RandomGenerator rng) {
        int height = Math.max(1, (int) Math.ceil(mobHeight - 1e-9));
        Spot best = null;
        double bestScore = Double.NEGATIVE_INFINITY;
        int yHint = (int) Math.floor(v.y());
        for (int k = 0; k < tries; k++) {
            double a = rng.nextDouble() * 2 * Math.PI;
            double r = r0 + rng.nextDouble() * (r1 - r0);
            int bx = (int) Math.floor(v.x() + Math.cos(a) * r);
            int bz = (int) Math.floor(v.z() + Math.sin(a) * r);
            int y = t.ground(bx, bz, yHint, 8, height);
            if (y == NO_GROUND) continue;
            if (t.occupied(bx, y, bz)) continue;
            double x = bx + 0.5;
            double z = bz + 0.5;
            double dist = Math.hypot(x - v.x(), z - v.z());
            if (dist < r0 - 1 || dist > r1 + 1) continue;
            if (mobVisible(v, t, x, y, z, mobHeight, viewHalfRad)) continue;
            double score = -Math.abs(dist - prefer);
            if (score > bestScore) {
                bestScore = score;
                best = new Spot(x, y, z, dist);
            }
        }
        return best;
    }
}
