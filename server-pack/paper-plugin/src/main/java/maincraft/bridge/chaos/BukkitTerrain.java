package maincraft.bridge.chaos;

import org.bukkit.FluidCollisionMode;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.entity.LivingEntity;
import org.bukkit.util.BoundingBox;
import org.bukkit.util.RayTraceResult;
import org.bukkit.util.Vector;

/** Terrain для SpotFinder на блоках мира Bukkit (только главный поток); точки появления мобов Директора — тоже. */
public final class BukkitTerrain implements SpotFinder.Terrain {
    private final World world;

    public BukkitTerrain(World world) {
        this.world = world;
    }

    @Override
    public int ground(int x, int z, int yHint, int range, int height) {
        if (!world.isChunkLoaded(x >> 4, z >> 4)) return SpotFinder.NO_GROUND;
        int min = world.getMinHeight() + 1;
        int max = world.getMaxHeight() - height - 1;
        for (int i = 0; i <= range * 2; i++) {
            int dy = (i % 2 == 0) ? i / 2 : -(i + 1) / 2; // 0, -1, 1, -2, 2 …: ближайший к стримеру уровень
            int y = yHint + dy;
            if (y < min || y > max) continue;
            if (standable(x, y, z, height)) return y;
        }
        return SpotFinder.NO_GROUND;
    }

    private boolean standable(int x, int y, int z, int height) {
        Block floor = world.getBlockAt(x, y - 1, z);
        Material f = floor.getType();
        if (!f.isSolid() || f == Material.MAGMA_BLOCK || f == Material.CAMPFIRE || f == Material.SOUL_CAMPFIRE || f == Material.CACTUS) return false;
        for (int k = 0; k < height; k++) {
            Block b = world.getBlockAt(x, y + k, z);
            if (!b.isPassable() || b.isLiquid() || b.getType() == Material.FIRE || b.getType() == Material.POWDER_SNOW) return false;
        }
        return true;
    }

    @Override
    public boolean clear(double x0, double y0, double z0, double x1, double y1, double z1) {
        Vector dir = new Vector(x1 - x0, y1 - y0, z1 - z0);
        double len = dir.length();
        if (len < 1e-6) return true;
        dir.multiply(1 / len);
        // видимость заслоняют только непрозрачные блоки: сквозь стекло и листву камеру видно
        RayTraceResult r = world.rayTraceBlocks(new Location(world, x0, y0, z0), dir, len, FluidCollisionMode.NEVER, true,
                b -> b.getType().isOccluding());
        return r == null;
    }

    @Override
    public boolean occupied(int x, int y, int z) {
        BoundingBox box = new BoundingBox(x, y, z, x + 1, y + 2, z + 1);
        return !world.getNearbyEntities(box, e -> e instanceof LivingEntity).isEmpty();
    }
}
