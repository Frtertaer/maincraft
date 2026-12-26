package maincraft.bridge.director;

import org.bukkit.Chunk;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.block.data.BlockData;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.persistence.PersistentDataContainer;
import org.bukkit.util.BoundingBox;

import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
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

    /** Игрок (рамка 0.6 × 1.8) в списке игроков мира. */
    static Body<Player> player(FakeWorld w, double x, double y, double z) {
        Body<Player> p = new Body<>(Player.class, w, x, y, z);
        p.answers.put("getBoundingBox", a -> new BoundingBox(p.at.getX() - 0.3, p.at.getY(), p.at.getZ() - 0.3, p.at.getX() + 0.3, p.at.getY() + 1.8, p.at.getZ() + 0.3));
        w.players.add(p.entity);
        return p;
    }

    /** Мир из блоков: чего не ставили — воздух. Обращение к блоку выгруженного чанка — ошибка: на сервере оно грузит чанк. */
    static final class FakeWorld {
        final Map<Long, BlockData> blocks = new HashMap<>();
        final List<Player> players = new ArrayList<>();
        final World world;
        private final Set<Long> unloaded = new HashSet<>();
        private final Map<Long, Map<NamespacedKey, Object>> memos = new HashMap<>();

        FakeWorld() {
            Map<String, Function<Object[], Object>> a = new HashMap<>();
            a.put("getBlockAt", v -> {
                if (unloaded.contains(SnapshotVoxels.key((int) v[0] >> 4, (int) v[2] >> 4))) throw new AssertionError("обращение к блоку выгруженного чанка");
                return block((int) v[0], (int) v[1], (int) v[2]);
            });
            a.put("getPlayers", v -> players);
            a.put("isChunkLoaded", v -> !unloaded.contains(SnapshotVoxels.key((int) v[0], (int) v[1])));
            a.put("playSound", v -> null);
            a.put("spawnParticle", v -> null);
            world = of(World.class, a);
        }

        void unload(int cx, int cz) {
            unloaded.add(SnapshotVoxels.key(cx, cz));
        }

        /** Чанк загружен; его данные (PersistentDataContainer) — те же, что до выгрузки. */
        Chunk load(int cx, int cz) {
            long k = SnapshotVoxels.key(cx, cz);
            unloaded.remove(k);
            Map<NamespacedKey, Object> memo = memos.computeIfAbsent(k, x -> new HashMap<>());
            PersistentDataContainer data = of(PersistentDataContainer.class,
                    Map.of("get", v -> memo.get((NamespacedKey) v[0]), "set", v -> memo.put((NamespacedKey) v[0], v[2]), "remove", v -> memo.remove((NamespacedKey) v[0])));
            return of(Chunk.class, Map.of("getX", v -> cx, "getZ", v -> cz, "getWorld", v -> world, "getPersistentDataContainer", v -> data));
        }

        /** Сколько чанков хранят запись. */
        long memos() {
            return memos.values().stream().filter(m -> !m.isEmpty()).count();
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
            a.put("getChunk", v -> load(x >> 4, z >> 4));
            a.put("getLocation", v -> new Location(world, x, y, z));
            a.put("getType", v -> type(x, y, z));
            a.put("isReplaceable", v -> REPLACEABLE.contains(type(x, y, z)));
            a.put("getBlockData", v -> blocks.getOrDefault(pos, data(Material.AIR)));
            a.put("setType", v -> blocks.put(pos, data((Material) v[0])));
            a.put("setBlockData", v -> blocks.put(pos, (BlockData) v[0]));
            return of(Block.class, a);
        }
    }

    /** Клетки, которые игрок заменяет блоком, ничего не ломая (как на сервере; здесь — нужные тестам). */
    private static final Set<Material> REPLACEABLE = Set.of(Material.AIR, Material.WATER, Material.LAVA, Material.SHORT_GRASS, Material.FIRE);

    static BlockData data(Material m) {
        return of(BlockData.class, Map.of("getMaterial", v -> m, "getAsString", v -> "minecraft:" + m.name().toLowerCase(Locale.ROOT)));
    }

    /** Данные блока из строки, как Bukkit.createBlockData: незнакомый блок — IllegalArgumentException. */
    static BlockData parse(String s) {
        return data(Material.valueOf(s.substring("minecraft:".length()).toUpperCase(Locale.ROOT)));
    }
}
