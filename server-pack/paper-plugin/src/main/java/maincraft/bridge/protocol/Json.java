package maincraft.bridge.protocol;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonPrimitive;
import com.google.gson.TypeAdapter;
import com.google.gson.stream.JsonReader;
import com.google.gson.stream.JsonToken;

import java.io.IOException;
import java.io.StringReader;
import java.util.List;

/**
 * JSON протокола: строгий разбор (как JSON.parse), конверт и batch в том же виде, что у modules/bridge, числа
 * как в JS (целые без «.0»). Null-поля сохраняются: {"reason":null} в control.ack, как у сервера на Node.
 */
public final class Json {
    private Json() {}

    public static final Gson GSON = new GsonBuilder().serializeNulls().disableHtmlEscaping().create();
    private static final TypeAdapter<JsonElement> ELEMENT = GSON.getAdapter(JsonElement.class);
    private static final double MAX_SAFE = 9.007199254740991E15;

    /** Строгий разбор всего текста; любая ошибка — ProtocolException("bad_json"). */
    public static JsonElement parse(String text) {
        try {
            JsonReader r = new JsonReader(new StringReader(text));
            r.setLenient(false);
            JsonElement el = ELEMENT.read(r);
            if (el == null || r.peek() != JsonToken.END_DOCUMENT) throw new ProtocolException("bad_json");
            return el;
        } catch (IOException | RuntimeException | StackOverflowError e) {
            if (e instanceof ProtocolException pe) throw pe;
            throw new ProtocolException("bad_json");
        }
    }

    /** Входящее сообщение клиента: тип и d (для batch d = null). */
    public record Message(String t, JsonObject d) {}

    /** Разбор входящего текста, коды ошибок как у decode() в protocol.js. */
    public static Message decode(String text) {
        JsonElement el = parse(text);
        if (!el.isJsonObject()) throw new ProtocolException("bad_envelope");
        JsonObject m = el.getAsJsonObject();
        JsonElement v = m.get("v");
        if (!isNumber(v) || v.getAsDouble() != Protocol.VERSION) throw new ProtocolException("bad_version");
        String t = string(m.get("t"));
        if (t == null || !Protocol.validType(t)) throw new ProtocolException("bad_type");
        JsonElement d = m.get("d");
        if (t.equals("batch")) {
            if (d == null || !d.isJsonArray()) throw new ProtocolException("bad_envelope", "batch.d должен быть массивом");
            return new Message(t, null);
        }
        if (d == null || !d.isJsonObject()) throw new ProtocolException("bad_envelope", "d должен быть объектом");
        return new Message(t, d.getAsJsonObject());
    }

    /** Конверт сообщения сервера с уже закодированной нагрузкой d. */
    public static String envelope(String t, String d, long seq, long tick, long ts) {
        StringBuilder sb = new StringBuilder(d.length() + t.length() + 64);
        sb.append("{\"v\":").append(Protocol.VERSION).append(",\"t\":\"").append(t).append("\",\"seq\":").append(seq)
                .append(",\"tick\":").append(tick).append(",\"ts\":").append(ts).append(",\"d\":").append(d).append('}');
        return sb.toString();
    }

    /** batch из уже закодированных сообщений, без повторной сериализации. */
    public static String batch(List<String> encoded, long seq, long tick, long ts) {
        int n = 64;
        for (String s : encoded) n += s.length() + 1;
        StringBuilder sb = new StringBuilder(n);
        sb.append("{\"v\":").append(Protocol.VERSION).append(",\"t\":\"batch\",\"seq\":").append(seq).append(",\"tick\":").append(tick)
                .append(",\"ts\":").append(ts).append(",\"d\":[");
        for (int i = 0; i < encoded.size(); i++) {
            if (i > 0) sb.append(',');
            sb.append(encoded.get(i));
        }
        return sb.append("]}").toString();
    }

    public static String encode(JsonElement el) {
        return GSON.toJson(el);
    }

    /** Число как в JS: целое — без дробной части. */
    public static JsonPrimitive num(double v) {
        if (v == Math.rint(v) && Math.abs(v) < MAX_SAFE) return new JsonPrimitive((long) v);
        return new JsonPrimitive(v);
    }

    /** Запись числа в JSON как у JSON.stringify для конечных значений (целые без «.0»; NaN и ∞ — null). */
    public static StringBuilder appendNum(StringBuilder sb, double v) {
        if (Double.isNaN(v) || Double.isInfinite(v)) return sb.append("null");
        if (v == Math.rint(v) && Math.abs(v) < MAX_SAFE) return sb.append((long) v);
        return sb.append(v);
    }

    /** Строка JSON с экранированием по правилам JSON.stringify. */
    public static StringBuilder appendString(StringBuilder sb, String s) {
        sb.append('"');
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"' -> sb.append("\\\"");
                case '\\' -> sb.append("\\\\");
                case '\n' -> sb.append("\\n");
                case '\r' -> sb.append("\\r");
                case '\t' -> sb.append("\\t");
                case '\b' -> sb.append("\\b");
                case '\f' -> sb.append("\\f");
                default -> {
                    if (c < 0x20) sb.append(String.format("\\u%04x", (int) c));
                    else sb.append(c);
                }
            }
        }
        return sb.append('"');
    }

    public static boolean isNumber(JsonElement el) {
        return el != null && el.isJsonPrimitive() && el.getAsJsonPrimitive().isNumber();
    }

    /** Строка или null (не строка, нет поля). */
    public static String string(JsonElement el) {
        return el != null && el.isJsonPrimitive() && el.getAsJsonPrimitive().isString() ? el.getAsString() : null;
    }

    /** Конечное число или запасное значение. */
    public static double number(JsonElement el, double fallback) {
        if (!isNumber(el)) return fallback;
        double v = el.getAsDouble();
        return Double.isFinite(v) ? v : fallback;
    }

    /** Целое (как Number.isInteger) или null. */
    public static Long integer(JsonElement el) {
        if (!isNumber(el)) return null;
        double d = el.getAsDouble();
        if (!Double.isFinite(d) || d != Math.rint(d) || Math.abs(d) > MAX_SAFE) return null;
        return (long) d;
    }
}
