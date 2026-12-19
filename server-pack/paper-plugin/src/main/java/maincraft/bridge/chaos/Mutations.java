package maincraft.bridge.chaos;

import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;
import org.bukkit.potion.PotionEffect;
import org.bukkit.potion.PotionEffectType;

import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.function.Function;

/**
 * Мутация босса (boss_mutation) на настоящем мобе. Эффекты зелий с длительностью мутации: истекают сами, даже если
 * сервер перезапустится посреди мутации. Поведение — контроллеры на тике (только пока плагин работает):
 * - berserker: Сила и Скорость, свечение, всегда идёт на стримера и не отступает;
 * - stalker: Скорость; пока стример смотрит на него (в обзоре и на прямой видимости) — замирает, отвернулся — идёт;
 * - food_hunter: бросается на стримера, пока тот ест (Скорость II на время еды).
 */
final class Mutations {
    private static final class Active {
        final UUID mob;
        final String archetype;
        final long until;

        Active(UUID mob, String archetype, long until) {
            this.mob = mob;
            this.archetype = archetype;
            this.until = until;
        }
    }

    private final Map<UUID, Active> active = new HashMap<>();
    private final double viewHalfRad;

    Mutations(double viewHalfRad) {
        this.viewHalfRad = viewHalfRad;
    }

    int size() {
        return active.size();
    }

    boolean mutated(UUID mob) {
        return active.containsKey(mob);
    }

    void mutate(Mob mob, String archetype, int durationTicks, Player streamer, long now) {
        Active prev = active.remove(mob.getUniqueId());
        if (prev != null) clear(mob, prev.archetype);
        switch (archetype) {
            case "berserker" -> {
                mob.addPotionEffect(new PotionEffect(PotionEffectType.STRENGTH, durationTicks, 0, false, true));
                mob.addPotionEffect(new PotionEffect(PotionEffectType.SPEED, durationTicks, 0, false, true));
                mob.addPotionEffect(new PotionEffect(PotionEffectType.GLOWING, durationTicks, 0, false, false));
            }
            case "stalker" -> mob.addPotionEffect(new PotionEffect(PotionEffectType.SPEED, durationTicks, 0, false, false));
            case "food_hunter" -> mob.addPotionEffect(new PotionEffect(PotionEffectType.GLOWING, durationTicks, 0, false, false));
            default -> throw new IllegalArgumentException("архетип " + archetype);
        }
        mob.setTarget(streamer);
        active.put(mob.getUniqueId(), new Active(mob.getUniqueId(), archetype, now + durationTicks));
    }

    /** Контроллеры мутаций; ended — мутация кончилась (срок, смерть моба). */
    void tick(long now, Player streamer, Function<UUID, Entity> lookup, java.util.function.BiConsumer<UUID, String> ended) {
        for (var it = active.values().iterator(); it.hasNext(); ) {
            Active a = it.next();
            Entity e = lookup.apply(a.mob);
            if (!(e instanceof Mob mob) || !mob.isValid() || mob.isDead() || now >= a.until) {
                if (e instanceof Mob m && m.isValid()) clear(m, a.archetype);
                it.remove();
                ended.accept(a.mob, a.archetype);
                continue;
            }
            if (streamer == null || !streamer.getWorld().equals(mob.getWorld())) continue;
            switch (a.archetype) {
                case "berserker" -> {
                    if (now % 20 == 0 && mob.getTarget() != streamer) mob.setTarget(streamer);
                }
                case "stalker" -> {
                    if (now % 2 != 0) break;
                    Location l = mob.getLocation();
                    boolean seen = SpotFinder.mobVisible(viewer(streamer), new BukkitTerrain(mob.getWorld()), l.getX(), l.getY(), l.getZ(),
                            mob.getHeight(), viewHalfRad);
                    if (seen) {
                        mob.setTarget(null);
                        mob.getPathfinder().stopPathfinding();
                        mob.addPotionEffect(new PotionEffect(PotionEffectType.SLOWNESS, 10, 4, false, false));
                    } else {
                        mob.removePotionEffect(PotionEffectType.SLOWNESS);
                        if (mob.getTarget() != streamer) mob.setTarget(streamer);
                    }
                }
                case "food_hunter" -> {
                    if (eating(streamer)) {
                        mob.addPotionEffect(new PotionEffect(PotionEffectType.SPEED, 10, 1, false, false));
                        if (mob.getTarget() != streamer) mob.setTarget(streamer);
                    }
                }
                default -> { }
            }
        }
    }

    static boolean eating(Player p) {
        if (!p.isHandRaised()) return false;
        ItemStack it = p.getActiveItem();
        return it != null && it.getType() != Material.AIR && it.getType().isEdible();
    }

    static SpotFinder.Viewer viewer(Player p) {
        Location l = p.getLocation();
        return new SpotFinder.Viewer(l.getX(), l.getY(), l.getZ(), p.getEyeHeight(), l.getYaw());
    }

    /** Снять эффекты мутации досрочно (остановка плагина). */
    void endAll(Function<UUID, Entity> lookup) {
        endAll(lookup, (id, archetype) -> {});
    }

    /** То же, с сообщением о каждой снятой мутации (моб, характер). */
    void endAll(Function<UUID, Entity> lookup, java.util.function.BiConsumer<UUID, String> ended) {
        for (Map.Entry<UUID, Active> e : new java.util.ArrayList<>(active.entrySet())) {
            Active a = e.getValue();
            if (lookup.apply(a.mob) instanceof Mob m && m.isValid()) clear(m, a.archetype);
            ended.accept(e.getKey(), a.archetype);
        }
        active.clear();
    }

    private static void clear(Mob mob, String archetype) {
        switch (archetype) {
            case "berserker" -> {
                mob.removePotionEffect(PotionEffectType.STRENGTH);
                mob.removePotionEffect(PotionEffectType.SPEED);
                mob.removePotionEffect(PotionEffectType.GLOWING);
            }
            case "stalker" -> {
                mob.removePotionEffect(PotionEffectType.SPEED);
                mob.removePotionEffect(PotionEffectType.SLOWNESS);
            }
            case "food_hunter" -> {
                mob.removePotionEffect(PotionEffectType.GLOWING);
                mob.removePotionEffect(PotionEffectType.SPEED);
            }
            default -> { }
        }
    }
}
