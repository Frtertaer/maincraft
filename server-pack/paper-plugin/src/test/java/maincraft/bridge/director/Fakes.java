package maincraft.bridge.director;

import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.block.data.BlockData;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;

import java.lang.reflect.Proxy;
import java.util.HashMap;
import java.util.Map;
import java.util.function.Function;

/**
 * Подставные объекты Bukkit для тестов без сервера: интерфейс отвечает только на заданные методы, любой другой вызов —
 * ошибка (тест не пройдёт на том, чего не ожидал).
 */
final class Fakes {
    private static int nextId = 100;

    private Fakes() {}

    /** Объект интерфейса type; answers — ответы по имени метода (аргументы вызова → результат). */
    static <T> T of(Class<T> type, Map<String, Function<Object[], Object>> answers) {
        return type.cast(Proxy.newProxyInstance(type.getClassLoader(), new Class<?>[] {type}, (self, m, args) -> {
            Function<Object[], Object> a = answers.get(m.getName());
            if (a != null) return a.apply(args);
            return switch (m.getName()) {
                case "equals" -> self == args[0];
                case "hashCode" -> System.identityHashCode(self);
                case "toString" -> type.getSimpleName();
                default -> throw new UnsupportedOperationException(type.getSimpleName() + "." + m.getName());
            };
        }));
    }

    /** Сущность type в мире с изменяемыми местом и линией видимости. */
    static final class Body<T extends Entity> {
        final int id = nextId++;
        final Map<String, Function<Object[], Object>> answers = new HashMap<>();
        final T entity;
        Location at;
        boolean sees = true;

        Body(Class<T> type, FakeWorld w, double x, double y, double z) {
            at = new Location(w.world, x, y, z);
            answers.put("getEntityId", a -> id);
            answers.put("getWorld", a -> at.getWorld());
            answers.put("getLocation", a -> at.clone());
            answers.put("hasLineOfSight", a -> sees);
            entity = of(type, answers);
        }
    }

    static Body<Player> player(FakeWorld w, double x, double y, double z) {
        return new Body<>(Player.class, w, x, y, z);
    }

    /** Мир из блоков: чего не ставили — воздух; выгруженные чанки задаются. */
    static final class FakeWorld {
        final Map<Long, BlockData> blocks = new HashMap<>();
        final Map<Long, Boolean> unloaded = new HashMap<>();
        final World world;

        FakeWorld() {
            Map<String, Function<Object[], Object>> a = new HashMap<>();
            a.put("getBlockAt", v -> block((int) v[0], (int) v[1], (int) v[2]));
            a.put("isChunkLoaded", v -> !unloaded.containsKey(SnapshotVoxels.key((int) v[0], (int) v[1])));
            a.put("playSound", v -> null);
            a.put("spawnParticle", v -> null);
            world = of(World.class, a);
        }

        Material type(int x, int y, int z) {
            return blocks.getOrDefault(TempBlocks.pack(x, y, z), data(Material.AIR)).getMaterial();
        }

        void put(int x, int y, int z, Material m) {
            blocks.put(TempBlocks.pack(x, y, z), data(m));
        }

        Block block(int x, int y, int z) {
            long pos = TempBlocks.pack(x, y, z);
            Map<String, Function<Object[], Object>> a = new HashMap<>();
            a.put("getX", v -> x);
            a.put("getY", v -> y);
            a.put("getZ", v -> z);
            a.put("getWorld", v -> world);
            a.put("getLocation", v -> new Location(world, x, y, z));
            a.put("getType", v -> type(x, y, z));
            a.put("getBlockData", v -> blocks.getOrDefault(pos, data(Material.AIR)));
            a.put("setType", v -> blocks.put(pos, data((Material) v[0])));
            a.put("setBlockData", v -> blocks.put(pos, (BlockData) v[0]));
            return of(Block.class, a);
        }
    }

    static BlockData data(Material m) {
        return of(BlockData.class, Map.of("getMaterial", v -> m));
    }
}
