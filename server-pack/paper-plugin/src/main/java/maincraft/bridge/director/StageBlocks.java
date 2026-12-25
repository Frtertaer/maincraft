package maincraft.bridge.director;

import com.google.gson.JsonObject;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.block.data.BlockData;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockExplodeEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.EntityChangeBlockEvent;
import org.bukkit.event.entity.EntityExplodeEvent;

/**
 * Блоки сцены Директора (M16): временный булыжник мобов и его возврат, блоки стримера (только их мобам можно ломать;
 * постройки до шоу не трогаются), событие bot_placed и устаревание среза рельефа, когда блоки в нём меняются. Учёт —
 * TempBlocks, здесь — мир. Только главный поток.
 */
public final class StageBlocks implements Listener {
    static final int MAX_TEMP_BLOCKS = 256;
    static final int MAX_STREAMER_BLOCKS = 4096;
    /** Блок под ногами стримера не убираем: повтор через столько тиков. */
    static final int UNDERFOOT_RETRY = 200;

    private final DirectorStage stage;
    private final int ttl;
    private final TempBlocks<BlockData> ledger = new TempBlocks<>(MAX_TEMP_BLOCKS, MAX_STREAMER_BLOCKS);
    private int reverted;

    /** @param ttl сколько тиков стоит временный булыжник */
    StageBlocks(DirectorStage stage, int ttl) {
        this.stage = stage;
        this.ttl = ttl;
    }

    private static long pos(Block b) {
        return TempBlocks.pack(b.getX(), b.getY(), b.getZ());
    }

    // ------------------------------------------------------------------ мобы ставят и ломают

    /** Можно ли мобу сломать блок: его поставил стример во время шоу или это временный булыжник мобов. */
    boolean breakable(Block b) {
        long pos = pos(b);
        return ledger.breakable(pos) || ledger.isTemp(pos);
    }

    /** Моб ломает блок: частицы и звук — как у игрока, добычи нет. */
    void destroy(Block b) {
        World w = b.getWorld();
        BlockData was = b.getBlockData();
        w.spawnParticle(Particle.BLOCK, b.getLocation().add(0.5, 0.5, 0.5), 24, 0.3, 0.3, 0.3, was);
        w.playSound(b.getLocation(), was.getSoundGroup().getBreakSound(), 1f, 0.9f);
        b.setType(Material.AIR, true);
        gone(b);
    }

    boolean canPlace() {
        return ledger.canPlace();
    }

    /** Временный булыжник моба на месте b; false — предел временных блоков исчерпан. */
    boolean place(Block b, long now) {
        if (!ledger.placed(pos(b), b.getBlockData(), now, ttl)) return false;
        b.setType(Material.COBBLESTONE, false);
        b.getWorld().playSound(b.getLocation(), Sound.BLOCK_STONE_PLACE, 1f, 1f);
        stage.touch(b);
        return true;
    }

    // ------------------------------------------------------------------ возврат

    /** Раз в секунду вернуть временные блоки, срок которых вышел. */
    void tick(long now) {
        if (now % 20 != 0 || ledger.tempCount() == 0) return;
        for (TempBlocks.Entry<BlockData> e : ledger.due(now)) revert(e);
    }

    /** Вернуть все временные блоки (clean, выключение, clear). */
    int revertAll() {
        int before = reverted;
        for (TempBlocks.Entry<BlockData> e : ledger.drain()) revert(e);
        return reverted - before;
    }

    /** Вернуть то, что было до булыжника, — только если там всё ещё наш булыжник. */
    private void revert(TempBlocks.Entry<BlockData> e) {
        Player p = stage.streamer();
        World w = p != null ? p.getWorld() : Bukkit.getWorlds().isEmpty() ? null : Bukkit.getWorlds().get(0);
        if (w == null) return;
        int x = TempBlocks.x(e.pos());
        int y = TempBlocks.y(e.pos());
        int z = TempBlocks.z(e.pos());
        if (!w.isChunkLoaded(x >> 4, z >> 4)) return;
        Block b = w.getBlockAt(x, y, z);
        if (b.getType() != Material.COBBLESTONE) return; // стример уже сломал или заменил — не трогаем
        // стример стоит в клетке, куда вернётся вода или воздух, — безопасно; блок под ногами стримера не убираем
        if (p != null && standsOn(p.getLocation(), x, y, z)) {
            ledger.placed(e.pos(), e.original(), stage.now(), UNDERFOOT_RETRY);
            return;
        }
        b.setBlockData(e.original(), true);
        reverted++;
        stage.touch(b);
    }

    private static boolean standsOn(Location l, int x, int y, int z) {
        return l.getBlockX() == x && l.getBlockZ() == z && l.getBlockY() == y + 1;
    }

    /** Шоу кончилось: блоки стримера этого шоу мобам больше не «шоу-постройки». */
    void forgetStreamer() {
        ledger.clearStreamer();
    }

    // ------------------------------------------------------------------ блоки меняются

    /** Блока больше нет (сломан, взорван): ни возвращать, ни ломать его не надо, срез устарел. */
    private void gone(Block b) {
        long pos = pos(b);
        ledger.broken(pos);
        ledger.forget(pos);
        stage.touch(b);
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onPlace(BlockPlaceEvent e) {
        Block b = e.getBlockPlaced();
        stage.touch(b);
        ledger.forget(pos(b)); // на месте нашего временного блока теперь блок игрока — возвращать нечего
        Player p = stage.streamer();
        if (p == null || e.getPlayer() != p || !stage.show()) return;
        ledger.streamerPlaced(pos(b));
        if (!stage.directing()) return;
        JsonObject o = DirectorStage.event("bot_placed");
        o.addProperty("x", b.getX());
        o.addProperty("y", b.getY());
        o.addProperty("z", b.getZ());
        stage.push(o);
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onBreak(BlockBreakEvent e) {
        Block b = e.getBlock();
        if (ledger.isTemp(pos(b))) e.setDropItems(false); // булыжник мобов — не добыча
        gone(b);
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onExplode(EntityExplodeEvent e) {
        for (Block b : e.blockList()) gone(b);
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onBlockExplode(BlockExplodeEvent e) {
        for (Block b : e.blockList()) gone(b);
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onChange(EntityChangeBlockEvent e) {
        stage.touch(e.getBlock());
    }

    /** Счётчики блоков — в раздел abilities. */
    void stats(JsonObject o) {
        o.addProperty("tempBlocks", ledger.tempCount());
        o.addProperty("streamerBlocks", ledger.streamerCount());
        o.addProperty("reverted", reverted);
    }
}
