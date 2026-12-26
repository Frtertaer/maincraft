package maincraft.bridge.hub;

import maincraft.bridge.protocol.Json;

/**
 * Сущность мира в виде протокола: {id, type, x, y, z, yaw, hp, maxHp, flags}. Координаты в блоках с 2 знаками,
 * угол и здоровье с 1 знаком — как quantizeEntity в protocol.js (половина округляется вверх, как Math.round).
 */
public record Entity(int id, String type, double x, double y, double z, double yaw, double hp, double maxHp, int flags) {
    /** Пометки сущности (как в снапшоте оверлея). */
    public static final int NEAR = 1;
    public static final int CHAOS = 2;
    public static final int NEMESIS = 4;
    public static final int HUNTING = 8;
    /** Моб ИИ-Директора (метка maincraftbridge:director, режим show). */
    public static final int DIRECTOR = 16;

    static double q2(double v) {
        return Math.round(v * 100) / 100.0 + 0.0;
    }

    static double q1(double v) {
        return Math.round(v * 10) / 10.0 + 0.0;
    }

    /** Округлённая копия: так сущность хранится на сервере и сравнивается между тиками. */
    public static Entity of(int id, String type, double x, double y, double z, double yaw, double hp, double maxHp, int flags) {
        return new Entity(id, type, q2(x), q2(y), q2(z), q1(yaw), q1(hp), q1(maxHp), flags);
    }

    /** JSON всей сущности, порядок полей как у quantizeEntity. */
    public void appendJson(StringBuilder sb) {
        sb.append("{\"id\":").append(id).append(",\"type\":");
        Json.appendString(sb, type);
        Json.appendNum(sb.append(",\"x\":"), x);
        Json.appendNum(sb.append(",\"y\":"), y);
        Json.appendNum(sb.append(",\"z\":"), z);
        Json.appendNum(sb.append(",\"yaw\":"), yaw);
        Json.appendNum(sb.append(",\"hp\":"), hp);
        Json.appendNum(sb.append(",\"maxHp\":"), maxHp);
        sb.append(",\"flags\":").append(flags).append('}');
    }

    public String toJson() {
        StringBuilder sb = new StringBuilder(96);
        appendJson(sb);
        return sb.toString();
    }

    /**
     * Изменившиеся поля относительно prev (абсолютные значения: повторное применение безопасно) или false, если
     * ничего не изменилось. prev = null — вся сущность.
     */
    public boolean appendDelta(Entity prev, StringBuilder sb) {
        if (prev == null) {
            appendJson(sb);
            return true;
        }
        int mark = sb.length();
        sb.append("{\"id\":").append(id);
        boolean any = false;
        if (!type.equals(prev.type)) {
            Json.appendString(sb.append(",\"type\":"), type);
            any = true;
        }
        if (x != prev.x) {
            Json.appendNum(sb.append(",\"x\":"), x);
            any = true;
        }
        if (y != prev.y) {
            Json.appendNum(sb.append(",\"y\":"), y);
            any = true;
        }
        if (z != prev.z) {
            Json.appendNum(sb.append(",\"z\":"), z);
            any = true;
        }
        if (yaw != prev.yaw) {
            Json.appendNum(sb.append(",\"yaw\":"), yaw);
            any = true;
        }
        if (hp != prev.hp) {
            Json.appendNum(sb.append(",\"hp\":"), hp);
            any = true;
        }
        if (maxHp != prev.maxHp) {
            Json.appendNum(sb.append(",\"maxHp\":"), maxHp);
            any = true;
        }
        if (flags != prev.flags) {
            sb.append(",\"flags\":").append(flags);
            any = true;
        }
        if (!any) {
            sb.setLength(mark);
            return false;
        }
        sb.append('}');
        return true;
    }
}
