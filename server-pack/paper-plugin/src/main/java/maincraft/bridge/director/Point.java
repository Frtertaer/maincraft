package maincraft.bridge.director;

import com.google.gson.JsonObject;
import maincraft.bridge.protocol.Json;

/** Точка мира из сообщения Директора. */
record Point(double x, double y, double z) {
    /** Поля x, y, z объекта; null — объекта нет, координаты нет или она не конечна. */
    static Point of(JsonObject o) {
        if (o == null) return null;
        double x = Json.number(o.get("x"), Double.NaN);
        double y = Json.number(o.get("y"), Double.NaN);
        double z = Json.number(o.get("z"), Double.NaN);
        return Double.isFinite(x) && Double.isFinite(y) && Double.isFinite(z) ? new Point(x, y, z) : null;
    }
}
