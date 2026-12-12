package maincraft.bridge.world;

import java.util.Arrays;

/**
 * Скользящее окно длительностей (мс) для telemetry.server: последние N значений, перцентили с линейной
 * интерполяцией (тип 7, как percentile() в modules/core/src/stats.js) и максимум окна.
 */
public final class TickStats {
    private final double[] a;
    private int size;
    private int head;
    private long total;

    public TickStats(int window) {
        if (window < 1) throw new IllegalArgumentException("окно ≥ 1");
        a = new double[window];
    }

    public void add(double ms) {
        a[head] = ms;
        head = (head + 1) % a.length;
        if (size < a.length) size++;
        total++;
    }

    public int size() {
        return size;
    }

    /** Сколько значений пришло всего (не только в окне). */
    public long total() {
        return total;
    }

    /** Последние n значений (не больше размера окна) в порядке поступления. */
    public double[] last(int n) {
        int k = Math.min(n, size);
        double[] out = new double[k];
        for (int i = 0; i < k; i++) out[i] = a[Math.floorMod(head - k + i, a.length)];
        return out;
    }

    public record Summary(int samples, double p50, double p95, double p99, double max) {}

    public Summary summary() {
        if (size == 0) return new Summary(0, 0, 0, 0, 0);
        double[] s = Arrays.copyOf(a, size); // окно заполнено с начала массива, пока size < длины; потом — весь массив
        Arrays.sort(s);
        return new Summary(size, percentile(s, 50), percentile(s, 95), percentile(s, 99), s[s.length - 1]);
    }

    /** Перцентиль p ∈ [0, 100] отсортированного массива. */
    public static double percentile(double[] sorted, double p) {
        int n = sorted.length;
        if (n == 0) return Double.NaN;
        if (n == 1) return sorted[0];
        double rank = p / 100 * (n - 1);
        int lo = (int) Math.floor(rank);
        int hi = (int) Math.ceil(rank);
        return sorted[lo] + (sorted[hi] - sorted[lo]) * (rank - lo);
    }

    /** Округление до 3 знаков для отчёта. */
    public static double round3(double v) {
        return Math.round(v * 1000) / 1000.0;
    }
}
