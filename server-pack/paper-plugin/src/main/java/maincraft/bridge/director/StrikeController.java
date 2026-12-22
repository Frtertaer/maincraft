package maincraft.bridge.director;

import com.google.gson.JsonObject;
import org.bukkit.Location;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;
import org.bukkit.entity.Projectile;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.util.BoundingBox;

import java.util.function.LongSupplier;
import java.util.function.Supplier;

/**
 * Удары ближнего боя мобов Директора (R1.g: вынесено из DirectorHost): заход «предупреждение (windup) → рывок
 * (lunge)», рык и частицы в начале предупреждения, рывок к стримеру и замах, проверка каждого удара по стримеру
 * (StrikeGuard: предупреждение ≥ 10 тиков, окно рывка, один удар, линия видимости). Счётчики — {@code strikes} в
 * stats(): windups, allowed, refused, throughWall.
 */
final class StrikeController {
    /** Досягаемость удара ближнего боя, как у ванильного моба (Mob.isWithinMeleeAttackRange): рамка шире на √2.04 − 0.6. */
    static final double MELEE_REACH = Math.sqrt(2.04) - 0.6;
    /** Рывок чуть быстрее шага (множитель скорости Pathfinder). */
    static final double LUNGE_SPEED = 1.2;
    /** В рывке путь к стримеру — каждые столько тиков, замах при досягаемости — не чаще. */
    static final int LUNGE_REPATH = 4;
    static final int SWING_EVERY = 4;

    private final Supplier<Player> streamer;
    private final LongSupplier tick;
    private final Runnable pathed;
    private int windups;
    private int allowed;
    private int refused;
    private int throughWall;

    /**
     * @param streamer игрок-стример (null — нет в сети)
     * @param tick текущий тик сервера
     * @param pathed построен путь (счётчик путей DirectorHost)
     */
    StrikeController(Supplier<Player> streamer, LongSupplier tick, Runnable pathed) {
        this.streamer = streamer;
        this.tick = tick;
        this.pathed = pathed;
    }

    /**
     * Режим приказа кадра (индекс в DirectorHost.MODES): windup (3) начинает предупреждение, lunge (4) — рывок; если
     * кадр с предупреждением потерялся, предупреждение начинается сейчас, и рывок подождёт минимум. Другой режим
     * (m ≥ 0) сбрасывает заход; отрицательный m — режим не задан, заход как был.
     */
    void order(DirectorHost.Ctl c, int m, long now) {
        if (m == 3) {
            c.mode = 3;
            if (c.guard.windup(now)) growl(c);
        } else if (m == 4) {
            if (!c.guard.lunge(now)) {
                if (c.guard.windup(now)) growl(c);
                c.guard.lunge(now);
            }
            c.mode = 4;
        } else if (m >= 0) c.guard.reset();
    }

    /** Тик моба в режиме lunge: окно рывка открыто и стример в том же мире — рывок (true); иначе стоять (false). */
    boolean lungeTick(DirectorHost.Ctl c, Player p, long n) {
        if (!c.guard.active(n) || p == null || p.getWorld() != c.mob.getWorld()) return false;
        lunge(c, p, n);
        return true;
    }

    /**
     * Рывок (окно StrikeGuard открыто): моб сам бежит к стримеру и бьёт, как только дотянулся. Засчитать ли удар,
     * решает onStrike (окно, один удар, линия видимости); игрок в кадрах неуязвимости удар не принимает — замах
     * повторится через SWING_EVERY тиков, пока окно открыто.
     */
    private void lunge(DirectorHost.Ctl c, Player p, long n) {
        Mob m = c.mob;
        if (m.getTarget() != null) m.setTarget(null);
        if (!m.isAggressive()) m.setAggressive(true); // зомби поднимает руки: рывок виден
        m.lookAt(p);
        c.px = Double.NaN;
        if (n >= c.swingAt && inMeleeReach(m.getBoundingBox(), p.getBoundingBox()) && m.hasLineOfSight(p)) {
            c.swingAt = n + SWING_EVERY;
            m.swingMainHand();
            m.attack(p);
            return;
        }
        if (n >= c.lungePathAt || !m.getPathfinder().hasPath()) {
            c.lungePathAt = n + LUNGE_REPATH;
            if (m.getPathfinder().moveTo(p, LUNGE_SPEED)) pathed.run();
        }
    }

    /** Досягает ли моб цели ударом: рамка моба шире на MELEE_REACH по горизонтали пересекает рамку цели. */
    static boolean inMeleeReach(BoundingBox mob, BoundingBox target) {
        return mob.clone().expand(MELEE_REACH, 0, MELEE_REACH).overlaps(target);
    }

    /** Начало предупреждения: рык (звук вида) и частицы над головой — зритель и стример видят замах. */
    private void growl(DirectorHost.Ctl c) {
        windups++;
        Mob m = c.mob;
        Location l = m.getEyeLocation();
        Sound snd = switch (c.kind) {
            case "spider" -> Sound.ENTITY_SPIDER_AMBIENT;
            case "enderman" -> Sound.ENTITY_ENDERMAN_STARE;
            case "vindicator" -> Sound.ENTITY_VINDICATOR_CELEBRATE;
            case "husk" -> Sound.ENTITY_HUSK_AMBIENT;
            case "drowned" -> Sound.ENTITY_DROWNED_AMBIENT;
            default -> Sound.ENTITY_ZOMBIE_AMBIENT;
        };
        m.getWorld().playSound(l, snd, 1.2f, 0.7f);
        m.getWorld().spawnParticle(Particle.ANGRY_VILLAGER, l.clone().add(0, 0.5, 0), 3, 0.25, 0.1, 0.25, 0);
    }

    /**
     * Честный удар: ближний бой моба Директора c по стримеру — только после предупреждения, в окне рывка, один раз и
     * при линии видимости. Дальний бой (снаряд) и взрыв не проверяются: у них своё ванильное предупреждение. Удар по
     * другому игроку отменяется: мобы Директора охотятся только на стримера.
     */
    void onStrike(EntityDamageByEntityEvent e, DirectorHost.Ctl c) {
        Entity d = e.getDamager();
        if (d instanceof Projectile || c.kind.equals("creeper")) return;
        if (e.getCause() == EntityDamageEvent.DamageCause.ENTITY_EXPLOSION) return;
        Player p = streamer.get();
        if (p == null || e.getEntity() != p) {
            if (e.getEntity() instanceof Player) e.setCancelled(true);
            return;
        }
        long now = tick.getAsLong();
        if (!c.mob.hasLineOfSight(p)) {
            throughWall++;
            e.setCancelled(true);
            return;
        }
        if (!c.guard.allowHit(now)) {
            refused++;
            e.setCancelled(true);
            return;
        }
        allowed++;
    }

    JsonObject stats() {
        JsonObject st = new JsonObject();
        st.addProperty("windups", windups);
        st.addProperty("allowed", allowed);
        st.addProperty("refused", refused);
        st.addProperty("throughWall", throughWall);
        return st;
    }
}
