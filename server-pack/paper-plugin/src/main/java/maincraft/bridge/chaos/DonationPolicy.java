package maincraft.bridge.chaos;

import com.google.gson.JsonObject;

import java.util.Locale;
import java.util.Set;

/**
 * Флаги донатов на сервере (раздел donations в config.yml) — второй рубеж после очереди донатов show-сервиса.
 * Сервис решает, что сделать за донат; сервер проверяет ещё раз и не верит, что сервис настроен так же.
 *
 * <ul>
 *   <li>triggerGameplay = false — воздействия от зрителей (source donation, chat, vote) отклоняются: donations_off.
 *       Команды владельца (app, site) и Директора это не трогает;</li>
 *   <li>showTextInWorld = false — у воздействий от зрителей снимаются text, name и donor: насмешка звучит нейтральной
 *       фразой, немезида зовётся «Немезида», ни текст доната, ни ник зрителя в мир (чат, надписи, имена мобов) не
 *       попадают. На оверлей (chaos.event) ник по-прежнему уходит — это не мир.</li>
 * </ul>
 * Значения по умолчанию — false: деньги трогают игру и текст попадает в мир, только если владелец включил это сам.
 * Переключение командой /bridge donations живёт до перезапуска. Только главный поток.
 */
public final class DonationPolicy {
    /** Источники воздействий от зрителей. */
    public static final Set<String> VIEWER_SOURCES = Set.of("donation", "chat", "vote");

    private boolean triggerGameplay;
    private boolean showTextInWorld;

    public DonationPolicy(boolean triggerGameplay, boolean showTextInWorld) {
        this.triggerGameplay = triggerGameplay;
        this.showTextInWorld = showTextInWorld;
    }

    public boolean triggerGameplay() {
        return triggerGameplay;
    }

    public boolean showTextInWorld() {
        return showTextInWorld;
    }

    public void setTriggerGameplay(boolean v) {
        triggerGameplay = v;
    }

    public void setShowTextInWorld(boolean v) {
        showTextInWorld = v;
    }

    /** Воздействие от зрителей? Неизвестный или пустой источник — нет (команды владельца). */
    public static boolean fromViewers(String source) {
        return source != null && VIEWER_SOURCES.contains(source);
    }

    /** Причина отказа или null. */
    public String refuse(String source) {
        return fromViewers(source) && !triggerGameplay ? "donations_off" : null;
    }

    /** Параметры для мира: без текста и ников зрителей, если showTextInWorld выключен. Исходный объект не меняется. */
    public JsonObject worldParams(String source, JsonObject params) {
        if (!fromViewers(source) || showTextInWorld) return params;
        JsonObject p = params.deepCopy();
        p.remove("text");
        p.remove("name");
        p.remove("donor");
        return p;
    }

    public JsonObject toJson() {
        JsonObject o = new JsonObject();
        o.addProperty("triggerGameplay", triggerGameplay);
        o.addProperty("showTextInWorld", showTextInWorld);
        return o;
    }

    /** "1|true|yes|on" → true, "0|false|no|off" → false, иначе def (пусто, null, мусор). */
    public static boolean parseFlag(String raw, boolean def) {
        if (raw == null) return def;
        String s = raw.strip().toLowerCase(Locale.ROOT);
        return switch (s) {
            case "1", "true", "yes", "on" -> true;
            case "0", "false", "no", "off" -> false;
            default -> def;
        };
    }
}
