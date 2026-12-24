package maincraft.bridge.director;

import com.google.gson.JsonObject;
import maincraft.bridge.chaos.BukkitTerrain;
import maincraft.bridge.protocol.Json;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.block.data.BlockData;
import org.bukkit.entity.Enderman;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.function.LongSupplier;
import java.util.function.Supplier;

/**
 * Способности мобов Директора (R1.g: вынесено из DirectorHost): ломание блока стримера, временный булыжник, столб
 * под собой, телепорт эндермена; временные блоки и их возврат по сроку. Каждая способность проверяется здесь второй
 * раз (первый — у Директора): дальность, зона среза, чужие блоки, лимит временных блоков, стример рядом. Отказ
 * считается с причиной ({@code abilities.refused} в stats()), исполнение — в {@code abilities.done}.
 */
final class AbilityController {
    /** Точка (x, z) внутри последнего среза рельефа. */
    interface Area {
        boolean contains(int x, int z);
    }

    /** Блок мира изменился: если он в срезе, срез устарел. */
    interface Touch {
        void touched(World w, int x, int z);
    }

    private final int tempBlockTicks;
    private final Supplier<Player> streamer;
    private final LongSupplier tick;
    private final Area area;
    private final Touch touch;
    /** Временные блоки мобов и блоки, поставленные стримером во время шоу (только их мобы могут ломать). */
    final TempBlocks<BlockData> blocks = new TempBlocks<>(DirectorHost.MAX_TEMP_BLOCKS, DirectorHost.MAX_STREAMER_BLOCKS);
    private final Map<String, Integer> done = new LinkedHashMap<>();
    private final Map<String, Integer> refused = new LinkedHashMap<>();
    private int reverted;

    /**
     * @param tempBlockTicks сколько тиков живёт временный блок
     * @param streamer игрок-стример (null — нет в сети)
     * @param tick текущий тик сервера
     * @param area зона последнего среза
     * @param touch уведомление об изменённом блоке
     */
    AbilityController(int tempBlockTicks, Supplier<Player> streamer, LongSupplier tick, Area area, Touch touch) {
        this.tempBlockTicks = tempBlockTicks;
        this.streamer = streamer;
        this.tick = tick;
        this.area = area;
        this.touch = touch;
    }

    private static String abilityKind(String a) {
        return a == null || !DirectorHost.ABILITIES.contains(a) ? null : a;
    }

    private void refuse(String type, String why) {
        refused.merge(type + ":" + why, 1, Integer::sum);
    }

    /** Приказ способности: проверка и начало (ломание и постановка занимают время, телепорт — сразу). */
    void start(DirectorHost.Ctl c, JsonObject a, long now) {
        String type = abilityKind(Json.string(a.get("type")));
        if (type == null) return;
        if (c.ability != null && c.ability.equals(type) && type.equals("tower")) return;
        int x = (int) Math.floor(Json.number(a.get("x"), Double.NaN));
        int y = (int) Math.floor(Json.number(a.get("y"), Double.NaN));
        int z = (int) Math.floor(Json.number(a.get("z"), Double.NaN));
        if (!type.equals("tower") && (x == Integer.MIN_VALUE || !Double.isFinite(Json.number(a.get("x"), Double.NaN)) || !Double.isFinite(Json.number(a.get("y"), Double.NaN))
                || !Double.isFinite(Json.number(a.get("z"), Double.NaN)))) {
            refuse(type, "bad_point");
            return;
        }
        if (type.equals("teleport")) {
            teleport(c, x, y, z, now);
            return;
        }
        if (c.ability != null && c.ability.equals(type) && c.ax == x && c.ay == y && c.az == z) return; // уже в работе
        c.ability = type;
        c.ax = x;
        c.ay = y;
        c.az = z;
        c.abilitySince = now;
    }

    /** Тик способности в работе: время вышло — исполнить или отказать с причиной. */
    void tick(DirectorHost.Ctl c, long now, Player p) {
        String type = c.ability;
        int need = type.equals("break") ? DirectorHost.BREAK_TICKS : DirectorHost.PLACE_TICKS;
        Mob m = c.mob;
        Location l = m.getLocation();
        if (type.equals("tower")) {
            c.ax = l.getBlockX();
            c.ay = l.getBlockY();
            c.az = l.getBlockZ();
        } else if (Math.hypot(l.getX() - (c.ax + 0.5), l.getZ() - (c.az + 0.5)) > DirectorHost.ABILITY_REACH || Math.abs(l.getY() - c.ay) > 4) {
            refuse(type, "far");
            c.ability = null;
            return;
        }
        if (now - c.abilitySince < need) {
            if (type.equals("break") && (now - c.abilitySince) % 5 == 0) m.swingMainHand();
            return;
        }
        c.ability = null;
        World w = m.getWorld();
        if (!w.isChunkLoaded(c.ax >> 4, c.az >> 4) || !area.contains(c.ax, c.az)) {
            refuse(type, "outside");
            return;
        }
        Block b = w.getBlockAt(c.ax, c.ay, c.az);
        long pos = TempBlocks.pack(c.ax, c.ay, c.az);
        switch (type) {
            case "break" -> {
                // только блок, который стример поставил во время шоу; временный булыжник мобов — тоже можно
                if (!blocks.breakable(pos) && !blocks.isTemp(pos)) {
                    refuse(type, "not_streamer_block");
                    return;
                }
                BlockData was = b.getBlockData();
                w.spawnParticle(Particle.BLOCK, b.getLocation().add(0.5, 0.5, 0.5), 24, 0.3, 0.3, 0.3, was);
                w.playSound(b.getLocation(), was.getSoundGroup().getBreakSound(), 1f, 0.9f);
                b.setType(Material.AIR, true);
                blocks.broken(pos);
                blocks.forget(pos);
                touch.touched(w, c.ax, c.az);
                done.merge(type, 1, Integer::sum);
            }
            case "place" -> {
                if (!placeable(b, p)) {
                    refuse(type, "occupied");
                    return;
                }
                if (!placeTemp(b, now)) refuse(type, "temp_cap");
                else done.merge(type, 1, Integer::sum);
            }
            case "tower" -> {
                // моб поднимается на блок и ставит булыжник туда, где стоял; над головой нужно 2 свободных блока
                Block feet = w.getBlockAt(c.ax, c.ay, c.az);
                Block h1 = w.getBlockAt(c.ax, c.ay + (int) Math.ceil(DirectorHost.height(c.kind)), c.az);
                Block h2 = w.getBlockAt(c.ax, c.ay + (int) Math.ceil(DirectorHost.height(c.kind)) + 1, c.az);
                if (!feet.isPassable() || feet.isLiquid() || !h1.isPassable() || !h2.isPassable() || (p != null && p.getLocation().getBlockX() == c.ax && p.getLocation().getBlockZ() == c.az)) {
                    refuse(type, "no_room");
                    return;
                }
                if (p != null && l.getY() > p.getLocation().getY() + 2) {
                    refuse(type, "high_enough");
                    return;
                }
                if (!blocks.canPlace()) {
                    refuse(type, "temp_cap");
                    return;
                }
                m.teleport(l.clone().add(0, 1.05, 0));
                if (placeTemp(feet, now)) done.merge(type, 1, Integer::sum);
            }
            default -> {
            }
        }
    }

    /** Можно ли поставить временный булыжник: воздух или жидкость, в клетке нет стримера и сущностей. */
    private static boolean placeable(Block b, Player p) {
        if (!(b.isPassable() || b.isLiquid()) || b.getType().isSolid()) return false;
        if (p != null && p.getWorld() == b.getWorld()) {
            Location pl = p.getLocation();
            if (pl.getBlockX() == b.getX() && pl.getBlockZ() == b.getZ() && Math.abs(pl.getBlockY() - b.getY()) <= 1) return false;
        }
        return b.getWorld().getNearbyEntities(b.getLocation().add(0.5, 0.5, 0.5), 0.6, 0.6, 0.6).isEmpty();
    }

    private boolean placeTemp(Block b, long now) {
        long pos = TempBlocks.pack(b.getX(), b.getY(), b.getZ());
        BlockData was = b.getBlockData();
        if (!blocks.placed(pos, was, now, tempBlockTicks)) return false;
        b.setType(Material.COBBLESTONE, false);
        b.getWorld().playSound(b.getLocation(), Sound.BLOCK_STONE_PLACE, 1f, 1f);
        touch.touched(b.getWorld(), b.getX(), b.getZ());
        return true;
    }

    /** Эндермен: телепорт в стоячую клетку в 32 блоках, не ближе 2 блоков к стримеру, раз в 2 с. */
    private void teleport(DirectorHost.Ctl c, int x, int y, int z, long now) {
        if (!(c.mob instanceof Enderman)) {
            refuse("teleport", "not_enderman");
            return;
        }
        if (now < c.teleportReadyAt) {
            refuse("teleport", "cooldown");
            return;
        }
        Mob m = c.mob;
        World w = m.getWorld();
        Location l = m.getLocation();
        if (Math.hypot(l.getX() - (x + 0.5), l.getZ() - (z + 0.5)) > 32 || !w.isChunkLoaded(x >> 4, z >> 4) || !area.contains(x, z)) {
            refuse("teleport", "far");
            return;
        }
        Player p = streamer.get();
        if (p != null && p.getWorld() == w && Math.hypot(p.getLocation().getX() - (x + 0.5), p.getLocation().getZ() - (z + 0.5)) < 2) {
            refuse("teleport", "streamer");
            return;
        }
        int ground = new BukkitTerrain(w).ground(x, z, y, 4, 3);
        if (ground == maincraft.bridge.chaos.SpotFinder.NO_GROUND || w.getBlockAt(x, ground, z).isLiquid()) {
            refuse("teleport", "no_spot");
            return;
        }
        Location to = new Location(w, x + 0.5, ground, z + 0.5, l.getYaw(), l.getPitch());
        w.playSound(l, Sound.ENTITY_ENDERMAN_TELEPORT, 1f, 1f);
        if (m.teleport(to)) {
            w.playSound(to, Sound.ENTITY_ENDERMAN_TELEPORT, 1f, 1f);
            c.teleportReadyAt = now + DirectorHost.TELEPORT_COOLDOWN;
            done.merge("teleport", 1, Integer::sum);
        } else refuse("teleport", "blocked");
    }

    /** Вернуть временные блоки, срок которых вышел (только если там всё ещё наш булыжник). */
    void revertDue(long now) {
        for (TempBlocks.Entry<BlockData> e : blocks.due(now)) revert(e);
    }

    private void revert(TempBlocks.Entry<BlockData> e) {
        World w = null;
        Player p = streamer.get();
        if (p != null) w = p.getWorld();
        if (w == null) w = Bukkit.getWorlds().isEmpty() ? null : Bukkit.getWorlds().get(0);
        if (w == null) return;
        int x = TempBlocks.x(e.pos());
        int y = TempBlocks.y(e.pos());
        int z = TempBlocks.z(e.pos());
        if (!w.isChunkLoaded(x >> 4, z >> 4)) return;
        Block b = w.getBlockAt(x, y, z);
        if (b.getType() != Material.COBBLESTONE) return; // стример уже сломал или заменил — не трогаем
        // стример стоит в клетке, куда вернётся вода или воздух, — безопасно; блок под ногами стримера не убираем
        if (p != null && p.getWorld() == w && p.getLocation().getBlockX() == x && p.getLocation().getBlockZ() == z && p.getLocation().getBlockY() == y + 1) {
            blocks.placed(e.pos(), e.original(), tick.getAsLong(), 200);
            return;
        }
        b.setBlockData(e.original(), true);
        reverted++;
        touch.touched(w, x, z);
    }

    /** Вернуть все временные блоки (clean, выключение, clear). */
    int revertAll() {
        int before = reverted;
        for (TempBlocks.Entry<BlockData> e : blocks.drain()) revert(e);
        return reverted - before;
    }

    /** Счётчики для stats(): исполнено, отказы с причиной, временные блоки, блоки стримера, возвращено. */
    JsonObject stats() {
        JsonObject ab = new JsonObject();
        ab.add("done", Json.GSON.toJsonTree(done));
        ab.add("refused", Json.GSON.toJsonTree(refused));
        ab.addProperty("tempBlocks", blocks.tempCount());
        ab.addProperty("streamerBlocks", blocks.streamerCount());
        ab.addProperty("reverted", reverted);
        return ab;
    }
}
