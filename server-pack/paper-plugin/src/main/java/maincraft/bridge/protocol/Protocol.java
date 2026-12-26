package maincraft.bridge.protocol;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Bridge Protocol v1: константы, роли и каналы. Зеркало modules/bridge/src/protocol.js — менять вместе,
 * совместимость проверяет modules/bridge/conformance/conformance.mjs.
 */
public final class Protocol {
    private Protocol() {}

    public static final String PROTO = "mc-bridge/1";
    public static final int VERSION = 1;

    public static final int MAX_FRAME_BYTES = 64 * 1024;
    public static final int RESUME_WINDOW = 2048;
    public static final int KEYFRAME_EVERY_TICKS = 100;
    public static final long BACKPRESSURE_BYTES = 256 * 1024;
    public static final long TIMEOUT_MS = 15_000;
    public static final long HELLO_TIMEOUT_MS = 5_000;
    public static final long TOKEN_MAX_TTL_SEC = 24 * 3600;
    public static final double CONTROL_PER_SEC = 2;
    public static final long CONTROL_TIMEOUT_MS = 5_000;
    public static final int REQUEST_ID_MAX = 64;
    public static final int RECENT_REQUESTS = 256;
    public static final int MAX_ERRORS = 10;

    public static final int CLOSE_NORMAL = 1000;
    public static final int CLOSE_GOING_AWAY = 1001;
    public static final int CLOSE_PROTOCOL = 4400;
    public static final int CLOSE_UNAUTHORIZED = 4401;
    public static final int CLOSE_TIMEOUT = 4408;

    public static final List<String> CHANNELS = List.of("world", "bot", "warden", "director", "persona", "chaos", "telemetry", "mode", "donation", "control");

    /** Режимы сервера: clean — честный забег (только телеметрия и оверлей), show — шоу (Директор, воздействия, донаты). */
    public static final List<String> MODES = List.of("clean", "show");
    /** Режим по умолчанию — clean: после любого перезапуска сервер ничего не меняет в мире, пока владелец не включит show. */
    public static final String MODE_DEFAULT = "clean";
    /** Команды, которые в clean отклоняются (clean_mode) до любого обработчика. */
    public static final Set<String> GATED = Set.of("control.chaos", "control.director");

    /** Тип сообщения сервера → канал. */
    public static final Map<String, String> SERVER_TYPES = Map.ofEntries(
            Map.entry("world.keyframe", "world"),
            Map.entry("world.delta", "world"),
            Map.entry("bot.status", "bot"),
            Map.entry("warden.state", "warden"),
            Map.entry("director.state", "director"),
            Map.entry("persona.update", "persona"),
            Map.entry("chaos.event", "chaos"),
            Map.entry("telemetry.server", "telemetry"),
            Map.entry("mode.state", "mode"),
            // донаты публикует show-сервис (очередь донатов); плагин канал знает, но сам в него не пишет
            Map.entry("donation.event", "donation"),
            Map.entry("donation.text", "donation"),
            Map.entry("control.ack", "control"));

    public record Role(List<String> read, Set<String> write) {}

    /**
     * Роли. overlay только читает; app управляет шоу (воздействия, Директор, бот) — такой токен получает сайт;
     * operator — то же и смена режима clean ↔ show (консоль владельца, show-сервис); tool читает всё и ничего не пишет.
     */
    public static final Map<String, Role> ROLES = Map.of(
            "overlay", new Role(List.of("world", "bot", "warden", "director", "persona", "chaos", "mode", "donation"), Set.of()),
            "app", new Role(CHANNELS, Set.of("control.chaos", "control.director", "control.bot")),
            "operator", new Role(CHANNELS, Set.of("control.chaos", "control.director", "control.bot", "control.mode")),
            "tool", new Role(CHANNELS, Set.of()));

    /** Канал сообщения сервера или null (сессия, batch). */
    public static String channelOf(String t) {
        return SERVER_TYPES.get(t);
    }

    /** Пересечение запрошенного с правом роли, в порядке CHANNELS; control — только тем, кто пишет. */
    public static List<String> grantedChannels(String role, List<String> want) {
        Role r = ROLES.get(role);
        List<String> out = new ArrayList<>();
        if (r == null) return out;
        List<String> asked = want == null || want.isEmpty() ? r.read() : want;
        for (String ch : CHANNELS) {
            if (!asked.contains(ch) || !r.read().contains(ch)) continue;
            if (ch.equals("control") && r.write().isEmpty()) continue;
            out.add(ch);
        }
        return out;
    }

    /** Подпись режима для индикатора (оверлей, приложение, /bridge). */
    public static String modeLabel(String mode) {
        return "show".equals(mode) ? "SHOW MODE" : "CLEAN RUN";
    }

    public static boolean canWrite(String role, String t) {
        Role r = ROLES.get(role);
        return r != null && r.write().contains(t);
    }

    /** Байт в UTF-8 без аллокаций (как utf8Length в JS). */
    public static int utf8Length(CharSequence s) {
        int n = 0;
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c < 0x80) n += 1;
            else if (c < 0x800) n += 2;
            else if (Character.isHighSurrogate(c) && i + 1 < s.length()) {
                n += 4;
                i++;
            } else n += 3;
        }
        return n;
    }

    /** Тип сообщения: строчные латинские слова через одну точку. */
    public static boolean validType(String t) {
        if (t == null || t.isEmpty()) return false;
        int dots = 0;
        boolean prevDot = true;
        for (int i = 0; i < t.length(); i++) {
            char c = t.charAt(i);
            if (c == '.') {
                if (prevDot || ++dots > 1) return false;
                prevDot = true;
            } else if (c >= 'a' && c <= 'z') prevDot = false;
            else return false;
        }
        return !prevDot;
    }
}
