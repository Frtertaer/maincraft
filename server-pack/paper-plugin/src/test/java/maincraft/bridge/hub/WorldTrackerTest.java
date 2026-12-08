package maincraft.bridge.hub;

import maincraft.bridge.protocol.Protocol;
import maincraft.bridge.protocol.ProtocolException;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class WorldTrackerTest {
    @Test
    void quantizationMatchesProtocolJs() {
        // Math.round в JS: половина — вверх (к +∞); -0 превращается в 0
        Entity e = Entity.of(1, "zombie", 1.005, -0.004, -2.5049, -0.04, 19.95, 20, 3);
        assertEquals("{\"id\":1,\"type\":\"zombie\",\"x\":1,\"y\":0,\"z\":-2.5,\"yaw\":0,\"hp\":20,\"maxHp\":20,\"flags\":3}", e.toJson());
        assertEquals("{\"id\":2,\"type\":\"a\\\"b\",\"x\":0.1,\"y\":64,\"z\":-0.15,\"yaw\":-179.9,\"hp\":0.5,\"maxHp\":1,\"flags\":0}",
                Entity.of(2, "a\"b", 0.1, 64, -0.155, -179.94, 0.45, 1, 0).toJson());
    }

    @Test
    void deltaCarriesOnlyChangedFieldsAndGone() {
        WorldTracker w = new WorldTracker();
        String first = w.update(List.of(Entity.of(1, "zombie", 1, 2, 3, 0, 20, 20, 0), Entity.of(2, "spider", 5, 2, 3, 90, 16, 16, 1)));
        assertEquals("{\"entities\":[{\"id\":1,\"type\":\"zombie\",\"x\":1,\"y\":2,\"z\":3,\"yaw\":0,\"hp\":20,\"maxHp\":20,\"flags\":0},"
                + "{\"id\":2,\"type\":\"spider\",\"x\":5,\"y\":2,\"z\":3,\"yaw\":90,\"hp\":16,\"maxHp\":16,\"flags\":1}],\"gone\":[]}", first);
        assertNull(w.update(List.of(Entity.of(1, "zombie", 1.001, 2, 3, 0, 20, 20, 0), Entity.of(2, "spider", 5, 2, 3, 90, 16, 16, 1))),
                "изменения меньше шага округления — не изменения");
        assertEquals("{\"entities\":[{\"id\":1,\"x\":1.5,\"flags\":8}],\"gone\":[2]}",
                w.update(List.of(Entity.of(1, "zombie", 1.5, 2, 3, 0, 20, 20, 8))));
        assertEquals("{\"entities\":[],\"gone\":[1]}", w.update(List.of()));
        assertEquals(0, w.size());
    }

    @Test
    void keyframePartsFitTheFrameAndKeepOrder() {
        List<Entity> many = new ArrayList<>();
        for (int i = 0; i < 2000; i++) many.add(Entity.of(i, "zombie", i * 1.25, 64, -i * 0.5, i % 360, 20, 20, i % 16));
        List<WorldTracker.Part> parts = WorldTracker.split(many, 7, Protocol.MAX_FRAME_BYTES, 256);
        assertTrue(parts.size() > 1);
        int seen = 0;
        for (WorldTracker.Part p : parts) {
            String env = maincraft.bridge.protocol.Json.envelope("world.keyframe", p.json(), 123456789, 987654321, 1796600000123L);
            assertTrue(Protocol.utf8Length(env) <= Protocol.MAX_FRAME_BYTES, "часть " + p.part());
            assertEquals(parts.size(), p.parts());
            assertTrue(p.json().startsWith("{\"kf\":7,\"part\":" + p.part() + ",\"parts\":" + parts.size() + ",\"entities\":[{\"id\":" + seen + ","));
            seen += p.json().split("\\{\"id\":", -1).length - 1;
        }
        assertEquals(2000, seen);
        assertEquals(List.of(new WorldTracker.Part(0, 1, "{\"kf\":1,\"part\":0,\"parts\":1,\"entities\":[]}")), WorldTracker.split(List.of(), 1, 65536, 256));
        assertThrows(ProtocolException.class, () -> WorldTracker.split(List.of(Entity.of(1, "x".repeat(70000), 0, 0, 0, 0, 0, 0, 0)), 1, 65536, 256));
    }
}
