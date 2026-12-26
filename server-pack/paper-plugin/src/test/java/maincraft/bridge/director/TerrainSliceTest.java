package maincraft.bridge.director;

import com.google.gson.JsonObject;
import org.junit.jupiter.api.Test;

import java.util.Base64;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** Срез рельефа для Директора: обход проходимых столбцов от ног стримера на воксельной сетке. */
class TerrainSliceTest {
    /** Мир 64 × 96 × 64 с углом (0, 0, 0): по умолчанию воздух, пол — твёрдый слой y = 63 (ноги на 64). */
    static final class Grid implements Voxels {
        final int size = 64;
        final int height = 96;
        final byte[] b = new byte[size * height * size];
        int unknownFromX = Integer.MAX_VALUE;

        Grid floor(int y) {
            for (int x = 0; x < size; x++) for (int z = 0; z < size; z++) set(x, y, z, SOLID);
            return this;
        }

        void set(int x, int y, int z, byte v) {
            b[(x * height + y) * size + z] = v;
        }

        void box(int x0, int y0, int z0, int x1, int y1, int z1, byte v) {
            for (int x = x0; x <= x1; x++) for (int y = y0; y <= y1; y++) for (int z = z0; z <= z1; z++) set(x, y, z, v);
        }

        @Override
        public byte at(int x, int y, int z) {
            if (x >= unknownFromX) return UNKNOWN;
            if (x < 0 || z < 0 || x >= size || z >= size) return UNKNOWN;
            if (y < 0) return SOLID;
            if (y >= height) return AIR;
            return b[(x * height + y) * size + z];
        }
    }

    static TerrainSlice slice(Grid g, int sx, int sy, int sz) {
        return TerrainSlice.compute(g, 0, 0, 64, 64, sx, sy, sz, 0, 96);
    }

    @Test
    void flatWorldIsAllFloorAtStreamerLevel() {
        Grid g = new Grid().floor(63);
        TerrainSlice s = slice(g, 32, 64, 32);
        assertEquals(64, s.refY);
        assertEquals(64 * 64, s.reached);
        for (int i = 0; i < s.cls.length; i++) {
            assertEquals(TerrainSlice.FLOOR, s.cls[i]);
            assertEquals(0, s.dy[i]);
        }
    }

    @Test
    void airborneStreamerSnapsToTheGroundBelow() {
        Grid g = new Grid().floor(63);
        TerrainSlice s = slice(g, 10, 66, 10); // в прыжке: ноги на 66
        assertEquals(64, s.refY);
        assertEquals(64 * 64, s.reached);
    }

    @Test
    void wallsBlockAndAreWalkedAround() {
        Grid g = new Grid().floor(63);
        // стена высотой 2 вдоль x = 40 от z = 0 до z = 50: обойти можно по z > 50
        g.box(40, 64, 0, 40, 65, 50, Voxels.SOLID);
        TerrainSlice s = slice(g, 20, 64, 20);
        assertEquals(TerrainSlice.WALL, s.clsAt(40, 10));
        assertEquals(TerrainSlice.FLOOR, s.clsAt(50, 10)); // за стеной, но достижимо в обход
        assertEquals(64 * 64 - 51, s.reached);
        // замкнутая комната: внутрь не попасть
        g.box(5, 64, 50, 15, 65, 50, Voxels.SOLID);
        g.box(5, 64, 60, 15, 65, 60, Voxels.SOLID);
        g.box(5, 64, 50, 5, 65, 60, Voxels.SOLID);
        g.box(15, 64, 50, 15, 65, 60, Voxels.SOLID);
        TerrainSlice r = slice(g, 20, 64, 20);
        assertEquals(TerrainSlice.WALL, r.clsAt(10, 55));
    }

    @Test
    void oneBlockStepsClimbButTwoBlockCliffsDoNot() {
        Grid g = new Grid().floor(63);
        // лестница вверх по x: 30..33 — ступени +1..+4; на x = 40 обрыв +2 к площадке
        for (int k = 0; k < 4; k++) g.box(30 + k, 64, 0, 30 + k, 64 + k, 63, Voxels.SOLID);
        g.box(34, 64, 0, 63, 67, 63, Voxels.SOLID); // площадка на уровне ступени 4 (пол 68)
        TerrainSlice s = slice(g, 10, 64, 10);
        assertEquals(1, s.dy[10 * 64 + 30]);
        assertEquals(4, s.dy[10 * 64 + 33]);
        assertEquals(TerrainSlice.FLOOR, s.clsAt(50, 10));
        assertEquals(68, s.floorAt(50, 10));

        Grid c = new Grid().floor(63);
        c.box(40, 64, 0, 63, 65, 63, Voxels.SOLID); // уступ +2 без ступеней
        TerrainSlice t = slice(c, 10, 64, 10);
        assertEquals(TerrainSlice.WALL, t.clsAt(50, 10));
        assertEquals(Integer.MIN_VALUE, t.floorAt(50, 10));
    }

    @Test
    void streamerOnAPillarStillSeesTheGroundAround() {
        Grid g = new Grid().floor(63);
        g.box(32, 64, 32, 32, 66, 32, Voxels.SOLID); // столб в 3 блока: ноги стримера на 67
        TerrainSlice s = slice(g, 32, 67, 32);
        assertEquals(67, s.refY);
        assertEquals(64 * 64, s.reached);
        assertEquals(67, s.floorAt(32, 32));
        assertEquals(64, s.floorAt(33, 32));
        assertEquals(-3, s.dy[32 * 64 + 40]);
        // с земли на тот же столб не залезть: он стена
        TerrainSlice ground = slice(g, 10, 64, 10);
        assertEquals(TerrainSlice.WALL, ground.clsAt(32, 32));
        // обрыв в 4 блока не спрыгнуть: нижняя земля только в обход (здесь обхода нет)
        Grid c = new Grid().floor(59);
        c.box(0, 60, 0, 31, 63, 63, Voxels.SOLID); // плато x < 32 с ногами на 64, внизу земля с ногами на 60
        TerrainSlice t = slice(c, 10, 64, 10);
        assertEquals(TerrainSlice.WALL, t.clsAt(40, 10));
        Grid c3 = new Grid().floor(60);
        c3.box(0, 61, 0, 31, 63, 63, Voxels.SOLID); // обрыв ровно в 3: спрыгнуть можно
        TerrainSlice t3 = slice(c3, 10, 64, 10);
        assertEquals(61, t3.floorAt(40, 10));
    }

    @Test
    void lowCeilingPreventsTheJumpUp() {
        Grid g = new Grid().floor(63);
        g.box(30, 64, 0, 63, 64, 63, Voxels.SOLID); // ступень +1 по x ≥ 30
        g.box(29, 66, 0, 29, 66, 63, Voxels.SOLID); // потолок на 66 над клеткой перед ступенью: прыгнуть нельзя
        g.box(28, 66, 0, 28, 66, 63, Voxels.SOLID);
        TerrainSlice s = slice(g, 10, 64, 10);
        assertEquals(TerrainSlice.WALL, s.clsAt(40, 10));
    }

    @Test
    void caveFloorIsChosenNotTheSurfaceAbove() {
        Grid g = new Grid();
        // сплошная скала 0..70, поверхность — ноги на 71; пещера: пустота y 40..43 в квадрате 20..40
        g.box(0, 0, 0, 63, 70, 63, Voxels.SOLID);
        g.box(20, 40, 20, 40, 43, 40, Voxels.AIR);
        TerrainSlice s = slice(g, 30, 40, 30);
        assertEquals(40, s.refY);
        assertEquals(21 * 21, s.reached);
        assertEquals(TerrainSlice.FLOOR, s.clsAt(25, 25));
        assertEquals(40, s.floorAt(25, 25));
        assertEquals(TerrainSlice.WALL, s.clsAt(5, 5)); // над скалой есть поверхность, но в пещере до неё не дойти
        // с поверхности, наоборот, пещера не видна
        TerrainSlice top = slice(g, 5, 71, 5);
        assertEquals(64 * 64, top.reached);
        assertEquals(71, top.floorAt(30, 30));
    }

    @Test
    void waterIsSwimmableAndLavaIsAnEdge() {
        Grid g = new Grid().floor(63);
        // озеро: вода в y 61..64 (дно 60), в нём можно плыть; берег — пол 63
        g.box(30, 61, 0, 40, 64, 63, Voxels.WATER);
        g.box(30, 60, 0, 40, 60, 63, Voxels.SOLID);
        // за озером лавовая полоса шириной 1 вдоль всей карты на x = 50: дальше только через неё
        g.box(50, 64, 0, 50, 64, 63, Voxels.LAVA);
        TerrainSlice s = slice(g, 10, 64, 10);
        assertEquals(TerrainSlice.WATER, s.clsAt(35, 10));
        assertEquals(64, s.floorAt(35, 10)); // поверхность воды на уровне ног
        assertEquals(TerrainSlice.FLOOR, s.clsAt(45, 10));
        assertEquals(TerrainSlice.LAVA, s.clsAt(50, 10));
        assertEquals(TerrainSlice.WALL, s.clsAt(55, 10)); // через лаву не ходят
        // глубокая вода без дна в срезе: всё равно WATER
        Grid deep = new Grid().floor(63);
        deep.box(30, 40, 0, 40, 64, 63, Voxels.WATER);
        deep.box(30, 63, 0, 40, 63, 63, Voxels.WATER);
        TerrainSlice t = slice(deep, 10, 64, 10);
        assertEquals(TerrainSlice.WATER, t.clsAt(35, 30));
        assertEquals(TerrainSlice.FLOOR, t.clsAt(50, 30));
    }

    @Test
    void hazardsAreWallsAndUnloadedChunksAreUnknown() {
        Grid g = new Grid().floor(63);
        g.box(20, 64, 0, 20, 64, 63, Voxels.HAZARD); // полоса кактусов: дальше не пройти
        g.unknownFromX = 48;
        TerrainSlice s = slice(g, 10, 64, 10);
        assertEquals(TerrainSlice.WALL, s.clsAt(20, 10));
        assertEquals(TerrainSlice.WALL, s.clsAt(30, 10));
        assertEquals(TerrainSlice.UNKNOWN, s.clsAt(50, 10));
        assertEquals(20 * 64, s.reached);
    }

    @Test
    void jsonCarriesBase64BytesAndLimitsAreEnforced() {
        Grid g = new Grid().floor(63);
        g.box(40, 64, 0, 40, 65, 63, Voxels.SOLID);
        TerrainSlice s = TerrainSlice.compute(g, 8, 4, 48, 40, 20, 64, 20, 0, 96);
        JsonObject j = s.toJson();
        assertEquals(8, j.get("x0").getAsInt());
        assertEquals(4, j.get("z0").getAsInt());
        assertEquals(48, j.get("w").getAsInt());
        assertEquals(40, j.get("d").getAsInt());
        assertEquals(64, j.get("y").getAsInt());
        byte[] cls = Base64.getDecoder().decode(j.get("cls").getAsString());
        byte[] dy = Base64.getDecoder().decode(j.get("dy").getAsString());
        assertArrayEquals(s.cls, cls);
        assertArrayEquals(s.dy, dy);
        assertEquals(48 * 40, cls.length);
        assertEquals(TerrainSlice.WALL, cls[(10 - 4) * 48 + (40 - 8)]);
        assertTrue(j.get("reached").getAsInt() > 0);
        assertThrows(IllegalArgumentException.class, () -> TerrainSlice.compute(g, 0, 0, 129, 64, 10, 64, 10, 0, 96));
        assertThrows(IllegalArgumentException.class, () -> TerrainSlice.compute(g, 0, 0, 4, 64, 1, 64, 10, 0, 96));
        assertThrows(IllegalArgumentException.class, () -> TerrainSlice.compute(g, 0, 0, 32, 32, 40, 64, 10, 0, 96));
        // 128 × 128: base64 обоих массивов укладывается в кадр протокола (64 КБ) с запасом под конверт
        Grid big = new Grid().floor(63);
        TerrainSlice m = TerrainSlice.compute(big, -32, -32, 128, 128, 10, 64, 10, 0, 96);
        assertTrue(m.toJson().toString().length() < 48 * 1024);
    }

    @Test
    void streamerInsideAWallGivesAnEmptySlice() {
        Grid g = new Grid();
        g.box(0, 0, 0, 63, 90, 63, Voxels.SOLID);
        TerrainSlice s = slice(g, 30, 50, 30);
        assertEquals(0, s.reached);
        assertEquals(50, s.refY);
        assertEquals(TerrainSlice.WALL, s.clsAt(30, 30));
    }
}
