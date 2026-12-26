package maincraft.bridge.director;

import com.google.gson.JsonObject;
import org.bukkit.Location;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;
import org.bukkit.entity.Projectile;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.util.BoundingBox;

/**
 * Удар ближнего боя мобов Директора (M16).
 *
 * windup — моб стоит, смотрит на точку и рычит (звук и частицы в начале); lunge — рывок: на окно
 * StrikeGuard.LUNGE_WINDOW тиков моб сам бежит к стримеру (путь каждые LUNGE_REPATH тиков, скорость LUNGE_SPEED) и
 * бьёт, как только дотянулся (досягаемость ванильная, inMeleeReach), один удар. Ванильную цель рывок не ставит:
 * MeleeAttackGoal проверяет цель не чаще раза в 20 тиков — столько же длится окно, и моб часто не успевал даже побежать.
 *
 * Честность: удар по стримеру проходит, только если моб перед ним предупреждал не меньше 10 тиков, в окне рывка,
 * один раз за рывок и при линии видимости (StrikeGuard); иначе удар отменяется и считается (strikes.refused,
 * strikes.throughWall). Других игроков мобы Директора не задевают. Только главный поток.
 */
public final class StrikeController implements Listener {
    /** Досягаемость удара ближнего боя, как у ванильного моба (Mob.isWithinMeleeAttackRange): рамка шире на √2.04 − 0.6. */
    static final double MELEE_REACH = Math.sqrt(2.04) - 0.6;
    /** Рывок чуть быстрее шага (множитель скорости Pathfinder). */
    static final double LUNGE_SPEED = 1.2;
    /** В рывке путь к стримеру — каждые столько тиков, замах при досягаемости — не чаще SWING_EVERY. */
    static final int LUNGE_REPATH = 4;
    static final int SWING_EVERY = 4;

    private final DirectorStage stage;
    private int windups;
    private int allowed;
    private int refused;
    private int throughWall;
    private int paths;

    StrikeController(DirectorStage stage) {
        this.stage = stage;
    }

    /** Приказ windup или lunge. */
    void order(DirectorMob c, DirectorMob.Mode mode, long now) {
        if (mode == DirectorMob.Mode.WINDUP) warn(c, now);
        else if (!c.guard.lunge(now)) {
            // кадр с предупреждением потерялся: предупреждение начинается сейчас, рывок подождёт минимум
            warn(c, now);
            c.guard.lunge(now);
        }
    }

    private void warn(DirectorMob c, long now) {
        if (c.guard.windup(now)) growl(c);
    }

    /** Начало предупреждения: рык (звук вида) и частицы над головой — зритель и стример видят замах. */
    private void growl(DirectorMob c) {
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

    /** Тик моба с приказом lunge: окно открыто — бежать и бить, иначе стоять. */
    void tick(DirectorMob c, Player p, long now) {
        if (c.guard.active(now) && p != null && p.getWorld() == c.mob.getWorld()) lunge(c, p, now);
        else c.stand();
    }

    /**
     * Засчитать ли удар, решает onStrike (окно, один удар, линия видимости); игрок в кадрах неуязвимости удар не
     * принимает — замах повторится через SWING_EVERY тиков, пока окно открыто.
     */
    private void lunge(DirectorMob c, Player p, long now) {
        Mob m = c.mob;
        if (m.getTarget() != null) m.setTarget(null);
        if (!m.isAggressive()) m.setAggressive(true); // зомби поднимает руки: рывок виден
        m.lookAt(p);
        c.forgetPath();
        if (now >= c.swingAt && inMeleeReach(m.getBoundingBox(), p.getBoundingBox()) && m.hasLineOfSight(p)) {
            c.swingAt = now + SWING_EVERY;
            m.swingMainHand();
            m.attack(p);
            return;
        }
        if (now >= c.lungePathAt || !m.getPathfinder().hasPath()) {
            c.lungePathAt = now + LUNGE_REPATH;
            if (m.getPathfinder().moveTo(p, LUNGE_SPEED)) paths++;
        }
    }

    /** Досягает ли моб цели ударом: рамка моба шире на MELEE_REACH по горизонтали пересекает рамку цели. */
    static boolean inMeleeReach(BoundingBox mob, BoundingBox target) {
        return mob.clone().expand(MELEE_REACH, 0, MELEE_REACH).overlaps(target);
    }

    /** Дальний бой (снаряд) и взрыв не проверяются: у них своё ванильное предупреждение. */
    @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
    public void onStrike(EntityDamageByEntityEvent e) {
        Entity d = e.getDamager();
        DirectorMob c = stage.mob(d);
        if (c == null || d instanceof Projectile || c.kind.equals("creeper")) return;
        if (e.getCause() == EntityDamageEvent.DamageCause.ENTITY_EXPLOSION) return;
        Player p = stage.streamer();
        if (p == null || e.getEntity() != p) {
            // мобы Директора охотятся только на стримера: зрители и другие игроки не задеваются
            if (e.getEntity() instanceof Player) e.setCancelled(true);
            return;
        }
        if (!c.mob.hasLineOfSight(p)) {
            throughWall++;
            e.setCancelled(true);
        } else if (!c.guard.allowHit(stage.now())) {
            refused++;
            e.setCancelled(true);
        } else allowed++;
    }

    /** Сколько раз рывок строил путь (для счётчика paths хоста). */
    int paths() {
        return paths;
    }

    JsonObject stats() {
        JsonObject o = new JsonObject();
        o.addProperty("windups", windups);
        o.addProperty("allowed", allowed);
        o.addProperty("refused", refused);
        o.addProperty("throughWall", throughWall);
        return o;
    }
}
