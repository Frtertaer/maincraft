package maincraft.bridge.director;

import org.bukkit.ChunkSnapshot;
import org.bukkit.Material;

import java.util.Map;

/**
 * Voxels на снимках чанков: снимки снимаются в главном потоке, читаются в любом (так считается срез рельефа).
 * Один экземпляр — один поток (кеш последнего чанка).
 */
final class SnapshotVoxels implements Voxels {
    private final Map<Long, ChunkSnapshot> chunks;
    private final byte[] table;
    private final int minY;
    private final int maxY;
    private long lastKey = Long.MIN_VALUE;
    private ChunkSnapshot last;

    SnapshotVoxels(Map<Long, ChunkSnapshot> chunks, byte[] table, int minY, int maxY) {
        this.chunks = chunks;
        this.table = table;
        this.minY = minY;
        this.maxY = maxY;
    }

    static long key(int cx, int cz) {
        return ((long) cx << 32) ^ (cz & 0xffffffffL);
    }

    @Override
    public byte at(int x, int y, int z) {
        if (y < minY) return SOLID;
        if (y >= maxY) return AIR;
        long k = key(x >> 4, z >> 4);
        ChunkSnapshot s;
        if (k == lastKey) s = last;
        else {
            s = chunks.get(k);
            lastKey = k;
            last = s;
        }
        if (s == null) return UNKNOWN;
        return table[s.getBlockType(x & 15, y, z & 15).ordinal()];
    }

    /** Классы блоков по ordinal материала (строится в главном потоке при включении плагина). */
    static byte[] table() {
        Material[] all = Material.values();
        byte[] t = new byte[all.length];
        for (Material m : all) t[m.ordinal()] = m.name().startsWith("LEGACY_") || !m.isBlock() ? AIR : classify(m);
        return t;
    }

    static byte classify(Material m) {
        return switch (m) {
            case WATER, BUBBLE_COLUMN, KELP, KELP_PLANT, SEAGRASS, TALL_SEAGRASS -> WATER;
            case LAVA -> LAVA;
            case FIRE, SOUL_FIRE, MAGMA_BLOCK, CACTUS, POWDER_SNOW, SWEET_BERRY_BUSH, CAMPFIRE, SOUL_CAMPFIRE, WITHER_ROSE, COBWEB,
                 POINTED_DRIPSTONE -> HAZARD;
            default -> m.isAir() || !m.isSolid() ? AIR : SOLID;
        };
    }
}
