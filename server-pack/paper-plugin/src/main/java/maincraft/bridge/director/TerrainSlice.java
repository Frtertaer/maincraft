package maincraft.bridge.director;

import com.google.gson.JsonObject;

import java.util.Base64;

/**
 * Срез рельефа вокруг стримера для ИИ-Директора (modules/ai-director, карта 2.5D): прямоугольник w × d столбцов,
 * для каждого — класс клетки и уровень пола, связанный со стримером.
 *
 * Карта Директора плоская: столб высоты h над общим полом. Настоящий мир — холмы, пещеры в несколько ярусов и вода,
 * поэтому срез строится обходом в ширину от ног стримера: из клетки на уровне y в соседнюю можно шагнуть на уровень
 * y, y + 1 (над головой есть место для прыжка) или спрыгнуть на y − 1 … y − 3 (над нижней клеткой свободно) — как
 * ходит сухопутный моб. Первый достигнутый уровень столба (ближайший по шагам, при равенстве — ближе по высоте) и
 * есть его пол: в пещере это пол пещеры, а не поверхность над ней; стример на столбе — пол на верху столба, а земля
 * вокруг достигнута спрыгиванием. Достигнутые клетки — FLOOR (WATER, если
 * ноги в воде; LAVA — лава, в неё не шагают), остальные — WALL (стена, обрыв выше шага, ствол, листва) или UNKNOWN
 * (чанк не загружен). Уровень пола уходит смещением от уровня стримера (dy): Директор меряет по нему высоту
 * мобов и стримера над полом (столб, на который стример залез, — это стена высотой в его прыжки).
 *
 * Чистая математика: мир — через Voxels; в плагине считается вне главного потока по снимкам чанков.
 */
public final class TerrainSlice {
    public static final byte FLOOR = 0;
    public static final byte WATER = 1;
    public static final byte LAVA = 2;
    public static final byte WALL = 3;
    public static final byte UNKNOWN = 4;
    /** Самая длинная сторона среза: 128 × 128 клеток × 2 байта в base64 — 44 КБ, кадр протокола — 64 КБ. */
    public static final int MAX_SIDE = 128;
    public static final int MIN_SIDE = 8;

    public final int x0;
    public final int z0;
    public final int w;
    public final int d;
    /** Уровень ног стримера (опорный уровень dy); у пустого среза — уровень запроса. */
    public final int refY;
    /** Класс клетки, индекс (z − z0) · w + (x − x0). */
    public final byte[] cls;
    /** Уровень пола минус refY, в пределах ±127; у WALL и UNKNOWN — 0. */
    public final byte[] dy;
    /** Сколько клеток достигнуто обходом (FLOOR, WATER, LAVA). */
    public final int reached;

    private TerrainSlice(int x0, int z0, int w, int d, int refY, byte[] cls, byte[] dy, int reached) {
        this.x0 = x0;
        this.z0 = z0;
        this.w = w;
        this.d = d;
        this.refY = refY;
        this.cls = cls;
        this.dy = dy;
        this.reached = reached;
    }

    /** Шаги по высоте при обходе: ровно, вверх на блок, спрыгнуть на 1–3 (урона от падения нет). */
    static final int[] STEPS = {0, 1, -1, -2, -3};

    static boolean open(byte b) {
        return b == Voxels.AIR || b == Voxels.WATER;
    }

    /** Над нижней клеткой свободно от y0 до y1 включительно: моб шагнул на уровне головы и падает. */
    static boolean fallClear(Voxels v, int x, int z, int y0, int y1) {
        for (int y = y0; y <= y1; y++) if (!open(v.at(x, y, z))) return false;
        return true;
    }

    /**
     * Класс клетки, если в столбце (x, z) можно стоять ногами на уровне y: ноги и голова свободны (воздух или вода),
     * под ногами твёрдый блок — FLOOR; ноги в воде — WATER (плыть можно и без дна); ноги в лаве — LAVA. Иначе −1.
     */
    static int stand(Voxels v, int x, int y, int z) {
        byte feet = v.at(x, y, z);
        if (feet == Voxels.LAVA) return LAVA;
        if (!open(feet)) return -1;
        byte head = v.at(x, y + 1, z);
        if (!open(head)) return -1;
        if (feet == Voxels.WATER) return WATER;
        return v.at(x, y - 1, z) == Voxels.SOLID ? FLOOR : -1;
    }

    /**
     * Срез w × d с углом (x0, z0) от ног стримера (sx, sy, sz). Уровни вне [minY + 1, maxY − 2] не рассматриваются.
     */
    public static TerrainSlice compute(Voxels v, int x0, int z0, int w, int d, int sx, int sy, int sz, int minY, int maxY) {
        if (w < MIN_SIDE || d < MIN_SIDE || w > MAX_SIDE || d > MAX_SIDE) throw new IllegalArgumentException("размер среза " + w + "×" + d);
        if (sx < x0 || sz < z0 || sx >= x0 + w || sz >= z0 + d) throw new IllegalArgumentException("стример вне среза");
        int n = w * d;
        byte[] cls = new byte[n];
        byte[] dy = new byte[n];
        int[] level = new int[n];
        java.util.Arrays.fill(level, Integer.MIN_VALUE);
        int lo = minY + 1;
        int hi = maxY - 2;
        // опора стримера: он мог подпрыгнуть или стоять на полублоке — ближайший уровень, где можно стоять
        int seedY = Integer.MIN_VALUE;
        int seedCls = -1;
        for (int k : new int[] {0, -1, -2, -3, 1}) {
            int y = sy + k;
            if (y < lo || y > hi) continue;
            int c = stand(v, sx, y, sz);
            if (c >= 0) {
                seedY = y;
                seedCls = c;
                break;
            }
        }
        int refY = seedY == Integer.MIN_VALUE ? sy : seedY;
        int reached = 0;
        if (seedY != Integer.MIN_VALUE) {
            int[] queue = new int[n];
            int head = 0;
            int tail = 0;
            int s = (sz - z0) * w + (sx - x0);
            level[s] = seedY;
            cls[s] = (byte) seedCls;
            queue[tail++] = s;
            reached++;
            int[] dxs = {1, -1, 0, 0};
            int[] dzs = {0, 0, 1, -1};
            while (head < tail) {
                int i = queue[head++];
                if (cls[i] == LAVA) continue; // в лаву не шагают и из неё не идут
                int cx = i % w;
                int cz = i / w;
                int y = level[i];
                int wx = x0 + cx;
                int wz = z0 + cz;
                boolean jump = open(v.at(wx, y + 2, wz)); // для шага вверх над головой нужен блок воздуха
                for (int k = 0; k < 4; k++) {
                    int nx = cx + dxs[k];
                    int nz = cz + dzs[k];
                    if (nx < 0 || nz < 0 || nx >= w || nz >= d) continue;
                    int j = nz * w + nx;
                    if (level[j] != Integer.MIN_VALUE) continue;
                    for (int step : STEPS) {
                        int ny = y + step;
                        if (ny < lo || ny > hi || (step == 1 && !jump)) continue;
                        int c = stand(v, x0 + nx, ny, z0 + nz);
                        if (c < 0) continue;
                        if (step < -1 && !fallClear(v, x0 + nx, z0 + nz, ny + 2, y + 1)) continue;
                        if (step == -1 && !open(v.at(x0 + nx, y + 1, z0 + nz))) continue;
                        level[j] = ny;
                        cls[j] = (byte) c;
                        queue[tail++] = j;
                        reached++;
                        break;
                    }
                }
            }
        }
        for (int i = 0; i < n; i++) {
            if (level[i] != Integer.MIN_VALUE) {
                dy[i] = (byte) Math.max(-127, Math.min(127, level[i] - refY));
                continue;
            }
            int wx = x0 + i % w;
            int wz = z0 + i / w;
            cls[i] = v.at(wx, refY, wz) == Voxels.UNKNOWN ? UNKNOWN : WALL;
        }
        return new TerrainSlice(x0, z0, w, d, refY, cls, dy, reached);
    }

    public byte clsAt(int x, int z) {
        return cls[(z - z0) * w + (x - x0)];
    }

    /** Уровень пола столбца (абсолютный y) или Integer.MIN_VALUE, если клетка не достигнута. */
    public int floorAt(int x, int z) {
        int i = (z - z0) * w + (x - x0);
        return cls[i] == WALL || cls[i] == UNKNOWN ? Integer.MIN_VALUE : refY + dy[i];
    }

    /** {x0, z0, w, d, y, reached, cls, dy}: cls и dy — base64 по байту на клетку (dy — со знаком). */
    public JsonObject toJson() {
        JsonObject o = new JsonObject();
        o.addProperty("x0", x0);
        o.addProperty("z0", z0);
        o.addProperty("w", w);
        o.addProperty("d", d);
        o.addProperty("y", refY);
        o.addProperty("reached", reached);
        Base64.Encoder b64 = Base64.getEncoder();
        o.addProperty("cls", b64.encodeToString(cls));
        o.addProperty("dy", b64.encodeToString(dy));
        return o;
    }
}
