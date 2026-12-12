package maincraft.bridge.world;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;

class TickStatsTest {
    @Test
    void percentilesLikeCoreStats() {
        TickStats s = new TickStats(100);
        for (int i = 1; i <= 100; i++) s.add(i);
        TickStats.Summary r = s.summary();
        // numpy.percentile(range(1, 101), [50, 95, 99]) = 50.5, 95.05, 99.01
        assertEquals(50.5, r.p50(), 1e-9);
        assertEquals(95.05, r.p95(), 1e-9);
        assertEquals(99.01, r.p99(), 1e-9);
        assertEquals(100, r.max(), 1e-9);
        for (int i = 0; i < 100; i++) s.add(1000); // окно скользит: старые значения уходят
        assertEquals(1000, s.summary().p50(), 1e-9);
        assertEquals(200, s.total());
        assertEquals(0, new TickStats(4).summary().samples());
    }

    @Test
    void lastValuesInArrivalOrderAcrossTheWrap() {
        TickStats s = new TickStats(5);
        assertEquals(0, s.last(3).length);
        s.add(1);
        s.add(2);
        assertArrayEquals(new double[] {1, 2}, s.last(20), 1e-9);
        for (int i = 3; i <= 8; i++) s.add(i); // окно 5: 4..8, голова перешла через край
        assertArrayEquals(new double[] {6, 7, 8}, s.last(3), 1e-9);
        assertArrayEquals(new double[] {4, 5, 6, 7, 8}, s.last(20), 1e-9);
    }
}
