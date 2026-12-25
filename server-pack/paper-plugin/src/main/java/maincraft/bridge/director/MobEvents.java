package maincraft.bridge.director;

import com.google.gson.JsonObject;
import maincraft.bridge.protocol.Json;
import maincraft.bridge.world.TickStats;
import org.bukkit.Location;
import org.bukkit.entity.Creeper;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Projectile;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.event.entity.EntityTransformEvent;

/**
 * Что случилось с мобами Директора и стримером — события ack кадра: mob_hurt, mob_died, bot_hurt, bot_died (о стримере
 * — и когда мобов на сцене нет, пока Директор на связи). Превращения мобов Директора отменяются. Только главный поток.
 */
public final class MobEvents implements Listener {
    private final DirectorStage stage;
    private int transformsBlocked;

    MobEvents(DirectorStage stage) {
        this.stage = stage;
    }

    /** Кто нанёс удар: сущность-источник (стрелок у снаряда). */
    private static Entity source(EntityDamageEvent e) {
        if (!(e instanceof EntityDamageByEntityEvent ee)) return null;
        Entity d = ee.getDamager();
        if (d instanceof Projectile pr) return pr.getShooter() instanceof Entity shooter ? shooter : null;
        return d;
    }

    private static String via(EntityDamageEvent e) {
        if (!(e instanceof EntityDamageByEntityEvent ee)) return "other";
        Entity d = ee.getDamager();
        if (d instanceof Projectile) return "arrow";
        if (d instanceof Creeper || e.getCause() == EntityDamageEvent.DamageCause.ENTITY_EXPLOSION) return "explosion";
        return "melee";
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onDamage(EntityDamageEvent e) {
        Entity victim = e.getEntity();
        Player p = stage.streamer();
        if (stage.mob(victim) != null) {
            JsonObject o = DirectorStage.event("mob_hurt");
            o.addProperty("id", victim.getEntityId());
            o.add("amount", Json.num(TickStats.round3(e.getFinalDamage())));
            o.addProperty("byBot", p != null && source(e) == p);
            o.addProperty("via", via(e));
            stage.push(o);
        } else if (p != null && victim == p && stage.directing()) {
            DirectorMob by = stage.mob(source(e));
            String how = via(e);
            JsonObject o = DirectorStage.event("bot_hurt");
            o.addProperty("by", by == null ? null : by.mob.getEntityId());
            o.add("amount", Json.num(TickStats.round3(e.getFinalDamage())));
            o.addProperty("via", how);
            // удар ближнего боя прошёл onStrike: сколько тиков моб предупреждал перед ним (живая проверка честности)
            if (by != null && how.equals("melee") && by.guard.lastHitWindup() >= 0) o.addProperty("windup", by.guard.lastHitWindup());
            stage.push(o);
        }
    }

    /**
     * Ванильное превращение (зомби под водой → утопленник, кадавр → зомби, скелет в рыхлом снегу → зимогор) делает
     * из моба Директора новую сущность с той же подписью: ни Директор, ни плагин о ней не знают, и CLEAN RUN её не
     * уберёт (нашёл полный стресс, сцена «вода»). Мобы Директора — его марионетки: превращение отменяется, Spigot сам
     * останавливает таймер превращения (без повтора события каждый тик).
     */
    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void onTransform(EntityTransformEvent e) {
        if (stage.mob(e.getEntity()) == null) return;
        e.setCancelled(true);
        transformsBlocked++;
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onDeath(EntityDeathEvent e) {
        LivingEntity le = e.getEntity();
        Player p = stage.streamer();
        if (stage.mob(le) != null) {
            Location l = le.getLocation();
            JsonObject o = DirectorStage.event("mob_died");
            o.addProperty("id", le.getEntityId());
            o.addProperty("byBot", p != null && le.getKiller() == p);
            DirectorStage.coords(o, l.getX(), l.getY(), l.getZ());
            stage.push(o);
            stage.mobs.remove(le.getEntityId());
        } else if (p != null && le == p && stage.directing()) {
            EntityDamageEvent last = le.getLastDamageCause();
            DirectorMob by = last == null ? null : stage.mob(source(last));
            JsonObject o = DirectorStage.event("bot_died");
            o.addProperty("by", by == null ? null : by.mob.getEntityId());
            stage.push(o);
        }
    }

    int transformsBlocked() {
        return transformsBlocked;
    }
}
