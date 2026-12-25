package maincraft.bridge.director;

import org.bukkit.Chunk;
import org.bukkit.NamespacedKey;
import org.bukkit.block.data.BlockData;
import org.bukkit.persistence.PersistentDataContainer;
import org.bukkit.persistence.PersistentDataType;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Function;

/**
 * Временные блоки чанка записаны в нём самом (PersistentDataContainer). Чанк сохраняется вместе с булыжником и с этой
 * записью, поэтому они не расходятся, что бы ни случилось: чанк выгрузился раньше срока, стример ушёл в другой мир,
 * сервер упал. Чанк загрузился — по записи блок возвращается (StageBlocks). Запись — строки «x y z данные_блока».
 */
final class ChunkMemo {
    private final NamespacedKey key;
    private final Function<String, BlockData> parse;

    /** @param parse данные блока из строки (Bukkit.createBlockData); незнакомые — IllegalArgumentException */
    ChunkMemo(NamespacedKey key, Function<String, BlockData> parse) {
        this.key = key;
        this.parse = parse;
    }

    /** Записать временные блоки чанка целиком (нет ни одного — убрать запись). */
    void write(Chunk c, List<TempBlocks.Entry<BlockData>> entries) {
        PersistentDataContainer d = c.getPersistentDataContainer();
        if (entries.isEmpty()) {
            d.remove(key);
            return;
        }
        List<String> out = new ArrayList<>(entries.size());
        for (TempBlocks.Entry<BlockData> e : entries)
            out.add(TempBlocks.x(e.pos()) + " " + TempBlocks.y(e.pos()) + " " + TempBlocks.z(e.pos()) + " " + e.original().getAsString());
        d.set(key, PersistentDataType.LIST.strings(), out);
    }

    /** Что записано в чанке: позиция → что было на месте булыжника. */
    Map<Long, BlockData> read(Chunk c) {
        List<String> raw = c.getPersistentDataContainer().get(key, PersistentDataType.LIST.strings());
        if (raw == null) return Map.of();
        Map<Long, BlockData> out = new LinkedHashMap<>();
        for (String s : raw) {
            String[] f = s.split(" ", 4);
            if (f.length == 4) out.put(TempBlocks.pack(Integer.parseInt(f[0]), Integer.parseInt(f[1]), Integer.parseInt(f[2])), data(f[3]));
        }
        return out;
    }

    /** Блок из другой версии сервера не разобрать: вместо него — воздух, булыжнику там всё равно не место. */
    private BlockData data(String s) {
        try {
            return parse.apply(s);
        } catch (IllegalArgumentException e) {
            return parse.apply("minecraft:air");
        }
    }
}
