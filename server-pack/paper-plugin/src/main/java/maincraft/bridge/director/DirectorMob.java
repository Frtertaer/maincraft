package maincraft.bridge.director;

import com.destroystokyo.paper.entity.Pathfinder;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Location;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;

import java.util.Locale;
import java.util.Set;

/** Моб Директора: сущность, приказ в силе и его простое исполнение (стоять, идти, стрелять). Только главный поток. */
final class DirectorMob {
    /** Приказ (поле mode; в сообщении — строчными). Порядок исполнения и честность — в описании DirectorHost. */
    enum Mode {
        HOLD(NamedTextColor.GRAY),
        MOVE(NamedTextColor.GOLD),
        ENGAGE(NamedTextColor.RED),
        WINDUP(NamedTextColor.LIGHT_PURPLE),
        LUNGE(NamedTextColor.RED);

        private final NamedTextColor label;

        Mode(NamedTextColor label) {
            this.label = label;
        }

        /** Режим по имени из сообщения; null — такого нет. */
        static Mode of(String name) {
            for (Mode m : values()) if (m.name().toLowerCase(Locale.ROOT).equals(name)) return m;
            return null;
        }
    }

    /** Способность в работе: что, где и с какого тика. */
    record Work(AbilityController.Ability ability, int x, int y, int z, long since) {
        boolean same(AbilityController.Ability a, int bx, int by, int bz) {
            return ability == a && x == bx && y == by && z == bz;
        }

        Work at(Location l) {
            return new Work(ability, l.getBlockX(), l.getBlockY(), l.getBlockZ(), since);
        }
    }

    /** Кому можно engage: дальний бой и крипер — ванильный ИИ со своим предупреждением (тетива, шипение). */
    private static final Set<String> VANILLA_COMBAT = Set.of("skeleton", "pillager", "witch", "creeper");
    static final int REPATH_EVERY = 5;
    static final int MAX_LABEL = 40;

    final Mob mob;
    final String kind;
    final StrikeGuard guard = new StrikeGuard();
    Mode mode = Mode.HOLD; // до первого приказа — стоять: моб не знает, где стример
    /** Куда смотреть стоя; null — всё равно. */
    Point look;
    Work work;
    long teleportReadyAt;
    long lungePathAt;
    long swingAt;
    private Point goal;
    private double speed = 1;
    private Point pathTo; // куда построен путь; null — перестроить
    private String label;

    DirectorMob(Mob mob, String kind) {
        this.mob = mob;
        this.kind = kind;
        this.label = kind;
    }

    /** Режим, который этому виду разрешён: ближний бой — только через windup и lunge, engage для него — стоять. */
    Mode allowed(Mode m) {
        return m == Mode.ENGAGE && !VANILLA_COMBAT.contains(kind) ? Mode.HOLD : m;
    }

    void goal(Point to, double speed) {
        this.goal = to;
        this.speed = Math.max(0.3, Math.min(1.6, speed));
    }

    // ------------------------------------------------------------------ исполнение

    /** Бой ванильного ИИ: цель — стример. */
    void engage(Player p) {
        if (p != null && mob.getTarget() != p && p.getWorld() == mob.getWorld()) mob.setTarget(p);
    }

    /** Цель и поза боя сняты. */
    private void calm() {
        if (mob.getTarget() != null) mob.setTarget(null);
        if (mob.isAggressive()) mob.setAggressive(false);
    }

    /** Стоять (без цели и пути) и смотреть на точку приказа, если она есть. */
    void stand() {
        calm();
        if (mob.getPathfinder().hasPath()) mob.getPathfinder().stopPathfinding();
        pathTo = null;
        lungePathAt = 0;
        if (look != null) mob.lookAt(look.x(), look.y(), look.z());
    }

    /**
     * Идти к точке приказа: путь перестраивается не чаще раза в REPATH_EVERY тиков и только если точка сдвинулась больше
     * чем на 1.5 блока или моб встал, не дойдя. Возвращает true, если путь построен заново.
     */
    boolean walk(long now) {
        calm();
        if (goal == null || (now + mob.getEntityId()) % REPATH_EVERY != 0) return false;
        Pathfinder pf = mob.getPathfinder();
        Location l = mob.getLocation();
        double moved = pathTo == null ? Double.MAX_VALUE : Math.abs(goal.x() - pathTo.x()) + Math.abs(goal.y() - pathTo.y()) + Math.abs(goal.z() - pathTo.z());
        double far = Math.hypot(l.getX() - goal.x(), l.getZ() - goal.z());
        if (moved <= 1.5 && (pf.hasPath() || far <= 1.5)) return false;
        pf.moveTo(new Location(mob.getWorld(), goal.x(), goal.y(), goal.z()), speed);
        pathTo = goal;
        return true;
    }

    /** Путь построен не к точке приказа (рывок): следующий приказ «идти» строит свой заново. */
    void forgetPath() {
        pathTo = null;
    }

    // ------------------------------------------------------------------ подпись

    void label(String text) {
        label = text.length() > MAX_LABEL ? text.substring(0, MAX_LABEL) : text;
    }

    /** Подпись над мобом цветом режима (только для отладки и демо: видна в эфире). */
    void showLabel() {
        mob.customName(Component.text(label, mode.label));
        mob.setCustomNameVisible(true);
    }

    void hideLabel() {
        mob.customName(null);
        mob.setCustomNameVisible(false);
    }
}
