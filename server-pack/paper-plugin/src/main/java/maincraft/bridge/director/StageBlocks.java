package maincraft.bridge.director;

import com.google.gson.JsonObject;
import org.bukkit.Chunk;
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
import org.bukkit.event.block.BlockPistonExtendEvent;
import org.bukkit.event.block.BlockPistonRetractEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.EntityChangeBlockEvent;
import org.bukkit.event.entity.EntityExplodeEvent;
import org.bukkit.event.world.ChunkLoadEvent;
import org.bukkit.event.world.WorldUnloadEvent;
import org.bukkit.util.BoundingBox;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Блоки сцены Директора (M16): временный булыжник мобов и его возврат, блоки стримера (только их мобам можно ломать;
 * постройки до шоу не трогаются), событие bot_placed и устаревание среза рельефа, когда блоки в нём меняются.
 *
 * Учёт — TempBlocks, свой у каждого мира: та же точка в другом мире — другой блок. Временный блок записан и в своём
 * чанке (ChunkMemo): если к сроку чанк выгружен или сервер упал, блок вернётся, когда чанк снова загрузится.
 *
 * Мир не портится: булыжник встаёт только туда, куда и игрок ставит блок, ничего не ломая (free). Игрок не проваливается:
 * пока он держится на временном блоке, блоки вокруг него ждут (HOLD_RADIUS) — мост через лаву не исчезнет под ним и
 * по обе стороны от него. Только главный поток.
 */
public final class StageBlocks implements Listener {
    static final int MAX_TEMP_BLOCKS = 256;
    static final int MAX_STREAMER_BLOCKS = 4096;
    /** Рядом игрок, который держится на временном блоке: возврат отложен, повтор через столько тиков. */
    static final int HOLD_RETRY = 200;
    /** Возврат ждут блоки не дальше стольких от игрока, который держится на временном блоке. */
    static final int HOLD_RADIUS = 8;
    /** Блок держит и того, кто подпрыгнул или падает на него с такой высоты, блоков. */
    static final double HOLD_ABOVE = 3;
    /** Чанк загрузился с забытыми блоками: вернуть через столько тиков — вошедший игрок уже стоит в мире и виден. */
    static final int ADOPT_DELAY = 100;

    private final DirectorStage stage;
    private final ChunkMemo memo;
    private final int ttl;
    private final Map<World, TempBlocks<BlockData>> worlds = new LinkedHashMap<>();
    private int reverted;

    /** @param ttl сколько тиков стоит временный булыжник */
    StageBlocks(DirectorStage stage, ChunkMemo memo, int ttl) {
        this.stage = stage;
        this.memo = memo;
        this.ttl = ttl;
    }

    private TempBlocks<BlockData> ledger(World w) {
        return worlds.computeIfAbsent(w, k -> new TempBlocks<>(MAX_TEMP_BLOCKS, MAX_STREAMER_BLOCKS));
    }

    private void remember(Block b) {
        memo.write(b.getChunk(), ledger(b.getWorld()).in(b.getX() >> 4, b.getZ() >> 4));
    }

    private static long pos(Block b) {
        return TempBlocks.pack(b.getX(), b.getY(), b.getZ());
    }

    // ------------------------------------------------------------------ мобы ставят и ломают

    /**
     * Можно ли мобу занять клетку булыжником: воздух, вода, лава, трава — всё, что и игрок заменяет блоком, ничего не
     * ломая. Табличка, посев, редстоун, рельсы — нет: их содержимое не вернуть. Огонь — тоже нет: вернулся бы через минуту.
     */
    static boolean free(Block b) {
        Material m = b.getType();
        return b.isReplaceable() && m != Material.FIRE && m != Material.SOUL_FIRE;
    }

    /** Можно ли мобу сломать блок: его поставил стример во время шоу или это временный булыжник мобов. */
    boolean breakable(Block b) {
        long pos = pos(b);
        TempBlocks<BlockData> l = ledger(b.getWorld());
        return l.breakable(pos) || (l.isTemp(pos) && b.getType() == Material.COBBLESTONE);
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

    boolean canPlace(World w) {
        return ledger(w).canPlace();
    }

    /** Временный булыжник моба на месте b (клетка free); false — предел временных блоков исчерпан. */
    boolean place(Block b, long now) {
        if (!ledger(b.getWorld()).placed(pos(b), b.getBlockData(), now, ttl)) return false;
        remember(b);
        b.setType(Material.COBBLESTONE, false);
        b.getWorld().playSound(b.getLocation(), Sound.BLOCK_STONE_PLACE, 1f, 1f);
        stage.touch(b);
        return true;
    }

    // ------------------------------------------------------------------ возврат

    /** Раз в секунду вернуть временные блоки, срок которых вышел. */
    void tick(long now) {
        if (now % 20 == 0) worlds.forEach((w, l) -> revert(w, l.due(now)));
    }

    /** Вернуть все временные блоки (clean, выключение, clear); в выгруженных чанках — когда те загрузятся. */
    int revertAll() {
        int before = reverted;
        worlds.forEach((w, l) -> revert(w, l.drain()));
        return reverted - before;
    }

    private void revert(World w, List<TempBlocks.Entry<BlockData>> list) {
        if (list.isEmpty()) return;
        List<Player> held = w.getPlayers().stream().filter(p -> onTemp(w, p, list)).toList();
        for (TempBlocks.Entry<BlockData> e : list) revert(w, e, held);
    }

    /** Вернуть то, что было до булыжника, — если на его месте не появилось что-то чужое. */
    private void revert(World w, TempBlocks.Entry<BlockData> e, List<Player> held) {
        int x = TempBlocks.x(e.pos());
        int y = TempBlocks.y(e.pos());
        int z = TempBlocks.z(e.pos());
        if (!w.isChunkLoaded(x >> 4, z >> 4)) return; // запись осталась в чанке: загрузится — вернём (onChunkLoad)
        Block b = w.getBlockAt(x, y, z);
        boolean ours = b.getType() == Material.COBBLESTONE;
        if (ours && held.stream().anyMatch(p -> near(p, x, y, z))) {
            ledger(w).adopt(e.pos(), e.original(), stage.now() + HOLD_RETRY);
            return;
        }
        if (ours || refill(b.getType(), e.original().getMaterial())) {
            b.setBlockData(e.original(), true);
            reverted++;
            stage.touch(b);
        }
        remember(b);
    }

    /** Булыжник сломали раньше срока: вода и трава возвращаются в пустую клетку. Лава — нет: в клетке может быть игрок. */
    private static boolean refill(Material now, Material was) {
        return air(now) ? !air(was) && was != Material.LAVA : now == Material.WATER && was == Material.WATER;
    }

    private static boolean air(Material m) {
        return m == Material.AIR || m == Material.CAVE_AIR || m == Material.VOID_AIR;
    }

    /** Держится ли игрок на временном блоке — на учтённом или из списка возвращаемых. */
    private boolean onTemp(World w, Player p, List<TempBlocks.Entry<BlockData>> list) {
        return ledger(w).any(pos -> holds(p, pos)) || list.stream().anyMatch(e -> holds(p, e.pos()));
    }

    /** Стоит на блоке (хотя бы краем), подпрыгнул или падает на него. */
    private static boolean holds(Player p, long pos) {
        BoundingBox box = p.getBoundingBox();
        double above = box.getMinY() - (TempBlocks.y(pos) + 1);
        int x = TempBlocks.x(pos);
        int z = TempBlocks.z(pos);
        return above > -0.5 && above < HOLD_ABOVE && box.getMaxX() > x && box.getMinX() < x + 1 && box.getMaxZ() > z && box.getMinZ() < z + 1;
    }

    private static boolean near(Player p, int x, int y, int z) {
        BoundingBox box = p.getBoundingBox();
        return Math.abs(box.getCenterX() - x - 0.5) <= HOLD_RADIUS && Math.abs(box.getMinY() - y - 1) <= HOLD_RADIUS && Math.abs(box.getCenterZ() - z - 0.5) <= HOLD_RADIUS;
    }

    /** Чанк с записью, о которой память не знает (выгружался или сервер упал): вернуть блоки через ADOPT_DELAY. */
    int adopt(Chunk c) {
        Map<Long, BlockData> left = memo.read(c);
        if (left.isEmpty()) return 0;
        TempBlocks<BlockData> l = ledger(c.getWorld());
        left.forEach((pos, was) -> l.adopt(pos, was, stage.now() + ADOPT_DELAY));
        return left.size();
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onChunkLoad(ChunkLoadEvent e) {
        adopt(e.getChunk());
    }

    /** Мир выгружается: память о нём не нужна, записи остались в его чанках. */
    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onWorldUnload(WorldUnloadEvent e) {
        worlds.remove(e.getWorld());
    }

    /** Шоу кончилось: блоки стримера этого шоу мобам больше не «шоу-постройки». */
    void forgetStreamer() {
        worlds.values().forEach(TempBlocks::clearStreamer);
    }

    // ------------------------------------------------------------------ блоки меняются

    /** Блок сломан или взорван: стример его больше не «ставил»; что было под временным — вернётся; срез устарел. */
    private void gone(Block b) {
        TempBlocks<BlockData> l = ledger(b.getWorld());
        l.broken(pos(b));
        l.expire(pos(b), stage.now());
        stage.touch(b);
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onPlace(BlockPlaceEvent e) {
        Block b = e.getBlockPlaced();
        stage.touch(b);
        if (ledger(b.getWorld()).forget(pos(b))) remember(b); // на месте временного блока — блок игрока, возвращать нечего
        Player p = stage.streamer();
        if (p == null || e.getPlayer() != p || !stage.show()) return;
        ledger(b.getWorld()).streamerPlaced(pos(b));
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
        if (ledger(b.getWorld()).isTemp(pos(b))) e.setDropItems(false); // булыжник мобов — не добыча
        gone(b);
    }

    /** Поршень не двигает булыжник мобов: сдвинутый остался бы в мире. */
    @EventHandler(ignoreCancelled = true)
    public void onExtend(BlockPistonExtendEvent e) {
        if (moves(e.getBlocks())) e.setCancelled(true);
    }

    @EventHandler(ignoreCancelled = true)
    public void onRetract(BlockPistonRetractEvent e) {
        if (moves(e.getBlocks())) e.setCancelled(true);
    }

    private boolean moves(List<Block> blocks) {
        return blocks.stream().anyMatch(b -> ledger(b.getWorld()).isTemp(pos(b)));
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
        o.addProperty("tempBlocks", worlds.values().stream().mapToInt(TempBlocks::tempCount).sum());
        o.addProperty("streamerBlocks", worlds.values().stream().mapToInt(TempBlocks::streamerCount).sum());
        o.addProperty("reverted", reverted);
    }
}
