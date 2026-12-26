package maincraft.bridge.director;

import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.LongPredicate;

/**
 * Учёт блоков для способностей мобов Директора (M16), чистая логика без Bukkit (JUnit: TempBlocksTest).
 *
 * Временные блоки: моб ставит булыжник (мост через воду, башня под собой) — блок записан вместе с тем, что было
 * на его месте, и через ttl тиков возвращается назад (если там всё ещё наш булыжник). Переход в clean, выключение
 * плагина и «clear» возвращают все сразу. Больше cap временных блоков моб не ставит. Один экземпляр — один мир.
 *
 * Блоки стримера: что стример поставил во время шоу. Ломать мобы могут только их — постройки, которые стояли
 * до шоу (дом, ферма), не трогаются никогда.
 *
 * @param <T> что было на месте блока (BlockData в плагине, строка в тестах)
 */
public final class TempBlocks<T> {
    public record Entry<T>(long pos, T original, long until) {}

    private final Map<Long, Entry<T>> temp = new LinkedHashMap<>();
    private final Set<Long> streamer = new LinkedHashSet<>();
    private final int cap;
    private final int streamerCap;

    public TempBlocks(int cap, int streamerCap) {
        this.cap = cap;
        this.streamerCap = streamerCap;
    }

    /** Позиция блока одним числом (x, z — 26 бит, y — 12 бит, как у позиций блоков сервера). */
    public static long pack(int x, int y, int z) {
        return ((long) (x & 0x3FFFFFF) << 38) | ((long) (z & 0x3FFFFFF) << 12) | (y & 0xFFFL);
    }

    public static int x(long p) {
        return (int) (p >> 38);
    }

    public static int y(long p) {
        return (int) (p << 52 >> 52);
    }

    public static int z(long p) {
        return (int) (p << 26 >> 38);
    }

    /** Можно ли поставить ещё один временный блок. */
    public boolean canPlace() {
        return temp.size() < cap;
    }

    /**
     * Моб поставил блок на pos, где было original. Если там уже есть запись, срок новый, а вернётся то, что было до
     * первого блока. Возвращает false, если предел исчерпан.
     */
    public boolean placed(long pos, T original, long now, int ttl) {
        Entry<T> e = temp.get(pos);
        if (e == null && temp.size() >= cap) return false;
        temp.put(pos, new Entry<>(pos, e == null ? original : e.original(), now + ttl));
        return true;
    }

    public boolean isTemp(long pos) {
        return temp.containsKey(pos);
    }

    /** Блок сломан раньше срока: вернуть то, что было, при ближайшей проверке. */
    public void expire(long pos, long now) {
        temp.computeIfPresent(pos, (k, e) -> new Entry<>(pos, e.original(), now));
    }

    /** Возвращать нечего (на месте временного блока — чужой). Возвращает false, если такой записи и не было. */
    public boolean forget(long pos) {
        return temp.remove(pos) != null;
    }

    /**
     * Вернуть блок к until: он поставлен раньше (чанк выгружался, сервер упал) или его возврат отложен. Уже есть в
     * учёте — запись прежняя. Предел не мешает: блок уже стоит.
     */
    public void adopt(long pos, T original, long until) {
        temp.putIfAbsent(pos, new Entry<>(pos, original, until));
    }

    /** Есть ли среди временных блоков подходящий. */
    public boolean any(LongPredicate p) {
        for (long pos : temp.keySet()) if (p.test(pos)) return true;
        return false;
    }

    /** Временные блоки чанка (cx, cz). */
    public List<Entry<T>> in(int cx, int cz) {
        List<Entry<T>> out = new ArrayList<>();
        for (Entry<T> e : temp.values()) if (x(e.pos()) >> 4 == cx && z(e.pos()) >> 4 == cz) out.add(e);
        return out;
    }

    /** Записи, срок которых вышел (из учёта удаляются): их надо вернуть. */
    public List<Entry<T>> due(long now) {
        List<Entry<T>> out = new ArrayList<>();
        for (Iterator<Entry<T>> it = temp.values().iterator(); it.hasNext(); ) {
            Entry<T> e = it.next();
            if (e.until() <= now) {
                out.add(e);
                it.remove();
            }
        }
        return out;
    }

    /** Все временные блоки (из учёта удаляются): вернуть при clean и выключении. */
    public List<Entry<T>> drain() {
        List<Entry<T>> out = new ArrayList<>(temp.values());
        temp.clear();
        return out;
    }

    public int tempCount() {
        return temp.size();
    }

    /** Стример поставил блок во время шоу. Старейшие записи вытесняются после streamerCap. */
    public void streamerPlaced(long pos) {
        streamer.remove(pos);
        streamer.add(pos);
        while (streamer.size() > streamerCap) {
            Iterator<Long> it = streamer.iterator();
            it.next();
            it.remove();
        }
    }

    /** Блок сломан (кем угодно): больше не блок стримера. */
    public void broken(long pos) {
        streamer.remove(pos);
    }

    /** Ломать мобу можно только блок, который стример поставил во время шоу. */
    public boolean breakable(long pos) {
        return streamer.contains(pos);
    }

    public int streamerCount() {
        return streamer.size();
    }

    /** Новое шоу: блоки стримера прошлого шоу больше не его «шоу-постройки». */
    public void clearStreamer() {
        streamer.clear();
    }
}
