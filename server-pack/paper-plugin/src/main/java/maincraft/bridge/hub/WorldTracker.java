package maincraft.bridge.hub;

import maincraft.bridge.protocol.Protocol;
import maincraft.bridge.protocol.ProtocolException;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Мир на стороне сервера, как WorldTracker в protocol.js: из полного списка сущностей тика — delta (изменившиеся
 * поля и gone) и текущее состояние для keyframe. Порядок сущностей — порядок первого появления.
 */
public final class WorldTracker {
    private final LinkedHashMap<Integer, Entity> entities = new LinkedHashMap<>();
    private final Set<Integer> seen = new HashSet<>();

    /** JSON delta {"entities":[…],"gone":[…]} или null, если ничего не изменилось. Сущности уже округлены (Entity.of). */
    public String update(List<Entity> list) {
        seen.clear();
        StringBuilder sb = new StringBuilder(64 + list.size() * 48);
        sb.append("{\"entities\":[");
        int changed = 0;
        for (Entity e : list) {
            seen.add(e.id());
            Entity prev = entities.get(e.id());
            int mark = sb.length();
            if (changed > 0) sb.append(',');
            if (e.appendDelta(prev, sb)) changed++;
            else sb.setLength(mark);
            entities.put(e.id(), e);
        }
        sb.append("],\"gone\":[");
        int gone = 0;
        for (Iterator<Map.Entry<Integer, Entity>> it = entities.entrySet().iterator(); it.hasNext(); ) {
            int id = it.next().getKey();
            if (seen.contains(id)) continue;
            if (gone++ > 0) sb.append(',');
            sb.append(id);
            it.remove();
        }
        if (changed == 0 && gone == 0) return null;
        return sb.append("]}").toString();
    }

    public List<Entity> list() {
        return new ArrayList<>(entities.values());
    }

    public int size() {
        return entities.size();
    }

    /** Часть keyframe: d = {kf, part, parts, entities}. */
    public record Part(int part, int parts, String json) {}

    /**
     * keyframe → части, каждая с конвертом не больше maxBytes (overhead — запас на конверт), как splitKeyframe:
     * пустой мир — одна пустая часть.
     */
    public static List<Part> split(List<Entity> list, long kf, int maxBytes, int overhead) {
        int budget = maxBytes - overhead;
        List<List<String>> parts = new ArrayList<>();
        List<String> cur = new ArrayList<>();
        int size = 2;
        for (Entity e : list) {
            String j = e.toJson();
            int n = Protocol.utf8Length(j) + 1;
            if (n > budget) throw new ProtocolException("entity_too_big", "сущность " + e.id() + ": " + n + " байт");
            if (!cur.isEmpty() && size + n > budget) {
                parts.add(cur);
                cur = new ArrayList<>();
                size = 2;
            }
            cur.add(j);
            size += n;
        }
        parts.add(cur);
        List<Part> out = new ArrayList<>(parts.size());
        for (int i = 0; i < parts.size(); i++) {
            StringBuilder sb = new StringBuilder();
            sb.append("{\"kf\":").append(kf).append(",\"part\":").append(i).append(",\"parts\":").append(parts.size()).append(",\"entities\":[");
            List<String> p = parts.get(i);
            for (int k = 0; k < p.size(); k++) {
                if (k > 0) sb.append(',');
                sb.append(p.get(k));
            }
            out.add(new Part(i, parts.size(), sb.append("]}").toString()));
        }
        return out;
    }
}
