package maincraft.bridge.director;

import com.google.gson.JsonObject;
import org.bukkit.ExplosionResult;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.damage.DamageSource;
import org.bukkit.entity.Arrow;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Zombie;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockExplodeEvent;
import org.bukkit.event.block.BlockPistonExtendEvent;
import org.bukkit.event.block.BlockPistonRetractEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent.DamageCause;
import org.bukkit.event.world.ChunkLoadEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** Части хоста Директора на общей сцене: проверка ударов, блоки мобов и стримера, очередь событий, связь с Директором. */
class StageTest {
    private final Fakes.FakeWorld world = new Fakes.FakeWorld();
    private final Fakes.Body<Player> streamer = Fakes.player(world, 0.5, 64, 0.5);
    private final Fakes.Body<Zombie> zombie = new Fakes.Body<>(Zombie.class, world, 2.5, 64, 0.5);
    private long tick = 1000;
    private long clock = 50_000;
    private boolean show = true;
    private Player online = streamer.entity;
    private DirectorStage stage;
    private DirectorMob mob;

    @BeforeEach
    void setUp() {
        stage = new DirectorStage(() -> online, () -> show, () -> tick, () -> clock, 15);
        mob = new DirectorMob(zombie.entity, "zombie");
        stage.mobs.put(zombie.id, mob);
    }

    // ------------------------------------------------------------------ удары

    /** Прошёл ли удар damager → victim через StrikeController. */
    @SuppressWarnings("deprecation") // события сервера создаёт сам сервер; без него — только этим конструктором
    private static boolean hits(StrikeController s, Entity damager, Entity victim, DamageCause cause) {
        EntityDamageByEntityEvent e = new EntityDamageByEntityEvent(damager, victim, cause, Fakes.of(DamageSource.class, Map.of()), 3.0);
        s.onStrike(e);
        return !e.isCancelled();
    }

    @Test
    void strikePassesOnlyInsideTheLungeWindowOnceAndWithLineOfSight() {
        StrikeController s = new StrikeController(stage);
        assertFalse(hits(s, zombie.entity, streamer.entity, DamageCause.ENTITY_ATTACK), "без предупреждения");
        mob.guard.windup(tick);
        mob.guard.lunge(tick + 10);
        tick += 9;
        assertFalse(hits(s, zombie.entity, streamer.entity, DamageCause.ENTITY_ATTACK), "предупреждал только 9 тиков");
        tick += 3;
        zombie.sees = false;
        assertFalse(hits(s, zombie.entity, streamer.entity, DamageCause.ENTITY_ATTACK), "сквозь стену");
        zombie.sees = true;
        assertTrue(hits(s, zombie.entity, streamer.entity, DamageCause.ENTITY_ATTACK), "отказ сквозь стену не тратит единственный удар рывка");
        assertEquals(12, mob.guard.lastHitWindup());
        assertFalse(hits(s, zombie.entity, streamer.entity, DamageCause.ENTITY_ATTACK), "второй удар за рывок");
        JsonObject st = s.stats();
        assertEquals(1, st.get("allowed").getAsInt());
        assertEquals(3, st.get("refused").getAsInt());
        assertEquals(1, st.get("throughWall").getAsInt());
    }

    @Test
    void directorMobsNeverHurtOtherPlayersAndOthersAreNotChecked() {
        StrikeController s = new StrikeController(stage);
        Fakes.Body<Player> viewer = Fakes.player(world, 3.5, 64, 0.5);
        Fakes.Body<Zombie> wild = new Fakes.Body<>(Zombie.class, world, 1.5, 64, 0.5);
        Fakes.Body<Arrow> arrow = new Fakes.Body<>(Arrow.class, world, 1.5, 64, 0.5);
        mob.guard.windup(tick);
        mob.guard.lunge(tick + 10);
        tick += 12;
        assertFalse(hits(s, zombie.entity, viewer.entity, DamageCause.ENTITY_ATTACK), "зрителя моб Директора не задевает даже в рывке");
        assertTrue(hits(s, zombie.entity, wild.entity, DamageCause.ENTITY_ATTACK), "мобов друг друга — не наше дело");
        assertTrue(hits(s, wild.entity, streamer.entity, DamageCause.ENTITY_ATTACK), "дикий моб бьёт как обычно");
        assertTrue(hits(s, arrow.entity, streamer.entity, DamageCause.PROJECTILE), "снаряд — своё ванильное предупреждение");
        assertTrue(hits(s, zombie.entity, streamer.entity, DamageCause.ENTITY_ATTACK), "рывок по стримеру цел");
        online = null;
        assertFalse(hits(s, zombie.entity, streamer.entity, DamageCause.ENTITY_ATTACK), "стример ещё не определён — игрока не бьём");
        assertEquals(0, s.stats().get("refused").getAsInt(), "чужие удары не считаются отказами честности");
    }

    // ------------------------------------------------------------------ блоки

    /** Блоки сцены с временным булыжником на 100 тиков; записи — в чанках мира, как у нового запуска плагина. */
    private StageBlocks blocks() {
        return new StageBlocks(stage, new ChunkMemo(new NamespacedKey("maincraft", "director_temp"), Fakes::parse), 100);
    }

    private void after(StageBlocks b, int ticks) {
        for (int i = 0; i < ticks; i++) b.tick(++tick);
    }

    @Test
    void temporaryCobblestoneReturnsWhatWasThere() {
        StageBlocks b = blocks();
        world.put(5, 63, 5, Material.WATER);
        assertTrue(b.place(world.block(5, 63, 5), tick));
        assertTrue(b.place(world.block(5, 64, 5), tick));
        assertEquals(Material.COBBLESTONE, world.type(5, 63, 5));
        after(b, 80);
        assertEquals(Material.COBBLESTONE, world.type(5, 63, 5), "срок ещё не вышел");
        after(b, 40);
        assertEquals(Material.WATER, world.type(5, 63, 5), "вода вернулась");
        assertEquals(Material.AIR, world.type(5, 64, 5));
        assertEquals(0, world.memos(), "и запись в чанке стёрта");
    }

    @Test
    void blocksWaitWhileAPlayerHoldsOnToOneOfThem() {
        StageBlocks b = blocks();
        for (int x = 0; x < 12; x++) b.place(world.block(x, 64, 5), tick); // мост
        for (int x : new int[] {100, 200, 300, 400}) b.place(world.block(x, 64, 5), tick);
        streamer.at = new org.bukkit.Location(world.world, 2.5, 65, 5.5); // стоит на мосту
        Fakes.player(world, 100.5, 66.2, 5.5); // зритель подпрыгнул
        Fakes.player(world, 199.8, 65, 5.5); // стоит краем: центр — над соседней клеткой
        Fakes.player(world, 300.5, 70, 5.5); // высоко над блоком
        Fakes.player(world, 400.5, 61, 5.5); // под блоком
        after(b, 120);
        for (int x = 0; x <= 10; x++) assertEquals(Material.COBBLESTONE, world.type(x, 64, 5), "мост вокруг стримера: " + x);
        assertEquals(Material.AIR, world.type(11, 64, 5), "дальше " + StageBlocks.HOLD_RADIUS + " блоков мост убран");
        assertEquals(Material.COBBLESTONE, world.type(100, 64, 5), "под прыжком");
        assertEquals(Material.COBBLESTONE, world.type(200, 64, 5), "под краем ног");
        assertEquals(Material.AIR, world.type(300, 64, 5), "далеко над блоком — не держится");
        assertEquals(Material.AIR, world.type(400, 64, 5), "под блоком — не держится");
        b.revertAll();
        assertEquals(Material.COBBLESTONE, world.type(2, 64, 5), "и CLEAN RUN не роняет игрока");
        world.players.clear();
        after(b, StageBlocks.HOLD_RETRY + 20);
        assertEquals(Material.AIR, world.type(2, 64, 5), "сошёл — убран при следующей проверке");
        assertEquals(0, world.memos());
    }

    @Test
    void brokenCobblestoneStillGivesBackWaterAndGrassButNotLava() {
        StageBlocks b = blocks();
        Material[] was = {Material.WATER, Material.SHORT_GRASS, Material.LAVA, Material.WATER, Material.WATER};
        for (int x = 0; x < was.length; x++) {
            world.put(x, 63, 0, was[x]);
            b.place(world.block(x, 63, 0), tick);
            b.onBreak(new BlockBreakEvent(world.block(x, 63, 0), streamer.entity));
            world.put(x, 63, 0, Material.AIR); // сервер убирает блок после события
        }
        assertFalse(b.breakable(world.block(0, 63, 0)), "ломать мобу уже нечего");
        assertTrue(b.place(world.block(3, 63, 0), tick), "моб снова поставил булыжник туда же");
        placedBy(b, streamer.entity, 4, 63, 0);
        after(b, 20);
        assertEquals(Material.WATER, world.type(0, 63, 0));
        assertEquals(Material.SHORT_GRASS, world.type(1, 63, 0));
        assertEquals(Material.AIR, world.type(2, 63, 0), "лава на игрока не прольётся");
        assertEquals(Material.COBBLESTONE, world.type(3, 63, 0), "новый срок");
        assertEquals(Material.OAK_PLANKS, world.type(4, 63, 0), "блок стримера не тронут");
        after(b, 100);
        assertEquals(Material.WATER, world.type(3, 63, 0), "вернулось то, что было до первого булыжника");
        assertEquals(0, world.memos());
    }

    @Test
    void mobsUseOnlyCellsAPlayerCouldFillWithoutBreakingAnything() {
        Material[] cells = {Material.AIR, Material.WATER, Material.LAVA, Material.SHORT_GRASS, Material.OAK_SIGN, Material.WHEAT, Material.REDSTONE_WIRE, Material.FIRE};
        for (int x = 0; x < cells.length; x++) world.put(x, 64, 0, cells[x]);
        for (int x = 0; x < cells.length; x++) assertEquals(x < 4, StageBlocks.free(world.block(x, 64, 0)), cells[x].name());
    }

    @Test
    void unloadedChunkReturnsItsBlocksWhenItLoadsAgain() {
        StageBlocks b = blocks();
        world.put(5, 63, 5, Material.WATER);
        b.place(world.block(5, 63, 5), tick);
        b.place(world.block(40, 64, 5), tick);
        world.unload(0, 0);
        after(b, 120);
        assertEquals(Material.AIR, world.type(40, 64, 5), "загруженный чанк — в срок");
        assertEquals(1, world.memos(), "выгруженный не тронут, запись в нём осталась");
        b.onChunkLoad(new ChunkLoadEvent(world.load(0, 0), false));
        after(b, StageBlocks.ADOPT_DELAY - 20);
        assertEquals(Material.COBBLESTONE, world.type(5, 63, 5), "вошедшему игроку — время встать");
        after(b, 40);
        assertEquals(Material.WATER, world.type(5, 63, 5));
        assertEquals(0, world.memos());
        // чанк выгрузился и вернулся до срока: срок прежний, не короче
        b.place(world.block(6, 64, 6), tick);
        after(b, 10);
        world.unload(0, 0);
        b.onChunkLoad(new ChunkLoadEvent(world.load(0, 0), false));
        after(b, 60);
        assertEquals(Material.COBBLESTONE, world.type(6, 64, 6));
        // CLEAN RUN, а чанк выгружен: вернётся, когда загрузится
        world.unload(0, 0);
        assertEquals(0, b.revertAll());
        b.onChunkLoad(new ChunkLoadEvent(world.load(0, 0), false));
        after(b, StageBlocks.ADOPT_DELAY + 20);
        assertEquals(Material.AIR, world.type(6, 64, 6));
    }

    @Test
    void crashDoesNotLeaveCobblestoneBehind() {
        world.put(5, 63, 5, Material.WATER);
        blocks().place(world.block(5, 63, 5), tick);
        world.put(7, 64, 7, Material.STONE); // сосед по чанку ни при чём
        StageBlocks next = blocks(); // новый запуск плагина: память пуста, запись — в чанке
        next.adopt(world.load(0, 0));
        after(next, StageBlocks.ADOPT_DELAY + 20);
        assertEquals(Material.WATER, world.type(5, 63, 5));
        assertEquals(Material.STONE, world.type(7, 64, 7));
        assertEquals(0, world.memos());
    }

    @Test
    void otherWorldHasItsOwnBlocks() {
        StageBlocks b = blocks();
        Fakes.FakeWorld nether = new Fakes.FakeWorld();
        b.place(world.block(5, 64, 5), tick);
        placedBy(b, streamer.entity, 7, 64, 7);
        streamer.at = new org.bukkit.Location(nether.world, 0.5, 64, 0.5);
        nether.put(5, 64, 5, Material.COBBLESTONE);
        nether.put(7, 64, 7, Material.OAK_PLANKS);
        assertTrue(b.breakable(world.block(7, 64, 7)));
        assertFalse(b.breakable(nether.block(7, 64, 7)), "та же точка в другом мире — чужая постройка");
        after(b, 120);
        assertEquals(Material.AIR, world.type(5, 64, 5), "стример в другом мире — блок всё равно возвращается");
        assertEquals(Material.COBBLESTONE, nether.type(5, 64, 5), "булыжник другого мира не тронут");
    }

    @Test
    void cleanRunRevertsEverythingAtOnceButNotForeignBlocks() {
        StageBlocks b = blocks();
        for (int x = 0; x < 4; x++) assertTrue(b.place(world.block(x + 5, 64, 5), tick));
        world.put(6, 64, 5, Material.STONE); // кто-то заменил наш булыжник, событие мы не видели
        assertEquals(3, b.revertAll());
        assertEquals(Material.AIR, world.type(5, 64, 5));
        assertEquals(Material.STONE, world.type(6, 64, 5), "чужой блок на месте нашего не трогаем");
        assertEquals(0, b.revertAll());
    }

    private void placedBy(StageBlocks b, Player who, int x, int y, int z) {
        world.put(x, y, z, Material.OAK_PLANKS);
        Block at = world.block(x, y, z);
        b.onPlace(new BlockPlaceEvent(at, null, at, null, who, true, EquipmentSlot.HAND));
    }

    @Test
    void mobsMayBreakOnlyBlocksTheStreamerPlacedDuringTheShow() {
        StageBlocks b = blocks();
        Fakes.Body<Player> viewer = Fakes.player(world, 3.5, 64, 0.5);
        world.put(1, 64, 1, Material.OAK_PLANKS); // стоял до шоу
        placedBy(b, viewer.entity, 2, 64, 1);
        show = false;
        placedBy(b, streamer.entity, 3, 64, 1);
        show = true;
        placedBy(b, streamer.entity, 4, 64, 1);
        assertFalse(b.breakable(world.block(1, 64, 1)), "до шоу");
        assertFalse(b.breakable(world.block(2, 64, 1)), "поставил зритель");
        assertFalse(b.breakable(world.block(3, 64, 1)), "поставлен в CLEAN RUN");
        assertTrue(b.breakable(world.block(4, 64, 1)));
        b.onBlockExplode(new BlockExplodeEvent(world.block(9, 64, 9), null, List.of(world.block(4, 64, 1)), 1f, ExplosionResult.DESTROY));
        assertFalse(b.breakable(world.block(4, 64, 1)), "взорван кроватью: новый блок на этом месте — уже не стримера");
        placedBy(b, streamer.entity, 5, 64, 1);
        b.forgetStreamer();
        assertFalse(b.breakable(world.block(5, 64, 1)), "шоу кончилось");
    }

    @Test
    void mobCobblestoneIsNotLoot() {
        StageBlocks b = blocks();
        b.place(world.block(5, 64, 5), tick);
        BlockBreakEvent ours = new BlockBreakEvent(world.block(5, 64, 5), streamer.entity);
        b.onBreak(ours);
        assertFalse(ours.isDropItems());
        BlockBreakEvent own = new BlockBreakEvent(world.block(6, 64, 5), streamer.entity);
        b.onBreak(own);
        assertTrue(own.isDropItems());
        placedBy(b, streamer.entity, 5, 64, 5);
        world.put(5, 64, 5, Material.COBBLESTONE); // и это его собственный булыжник
        assertEquals(0, b.revertAll(), "чужой булыжник на месте временного не исчезнет");
    }

    @Test
    void pistonDoesNotCarryMobCobblestoneAway() {
        StageBlocks b = blocks();
        b.place(world.block(5, 64, 5), tick);
        Block piston = world.block(5, 64, 8);
        List<Block> withOurs = List.of(world.block(5, 64, 6), world.block(5, 64, 5));
        List<Block> without = List.of(world.block(5, 64, 6));
        BlockPistonExtendEvent push = new BlockPistonExtendEvent(piston, withOurs, BlockFace.NORTH);
        BlockPistonRetractEvent pull = new BlockPistonRetractEvent(piston, withOurs, BlockFace.SOUTH);
        BlockPistonExtendEvent other = new BlockPistonExtendEvent(piston, without, BlockFace.NORTH);
        b.onExtend(push);
        b.onRetract(pull);
        b.onExtend(other);
        assertTrue(push.isCancelled());
        assertTrue(pull.isCancelled());
        assertFalse(other.isCancelled(), "чужие блоки поршень двигает");
    }

    // ------------------------------------------------------------------ сцена

    @Test
    void streamerPlacementsReachTheDirectorOnlyWhileItIsConnected() {
        StageBlocks b = blocks();
        placedBy(b, streamer.entity, 1, 70, 1);
        assertEquals(0, stage.drainEvents().size(), "кадров ещё не было");
        stage.frame();
        placedBy(b, streamer.entity, 2, 70, 1);
        JsonObject e = stage.drainEvents().get(0).getAsJsonObject();
        assertEquals("bot_placed", e.get("type").getAsString());
        assertEquals(2, e.get("x").getAsInt());
        clock += 15_000;
        assertTrue(stage.directing(), "ровно orphanSeconds — ещё на связи");
        clock += 1;
        assertTrue(stage.silent());
        placedBy(b, streamer.entity, 3, 70, 1);
        assertEquals(0, stage.drainEvents().size(), "Директор пропал");
    }

    @Test
    void eventQueueKeepsTheNewestAndSplitsBetweenFrames() {
        for (int i = 0; i < DirectorStage.MAX_EVENTS + 10; i++) {
            JsonObject o = DirectorStage.event("noise");
            o.addProperty("n", i);
            stage.push(o);
        }
        assertEquals(10, stage.droppedEvents());
        var first = stage.drainEvents();
        assertEquals(DirectorStage.MAX_EVENTS_PER_ACK, first.size());
        assertEquals(10, first.get(0).getAsJsonObject().get("n").getAsInt(), "вытеснены старейшие");
        assertEquals(DirectorStage.MAX_EVENTS - DirectorStage.MAX_EVENTS_PER_ACK, stage.drainEvents().size(), "остальные — в следующем кадре");
    }

    @Test
    void sliceGoesStaleOnlyWhenItsOwnBlocksChange() {
        stage.touch(world.block(5, 64, 5));
        assertFalse(stage.dirty(), "среза ещё нет");
        stage.area(0, 0, 32, 32);
        stage.touch(world.block(32, 64, 5));
        stage.touch(new Fakes.FakeWorld().block(5, 64, 5));
        assertFalse(stage.dirty(), "за краем среза и в другом мире — не в счёт");
        stage.touch(world.block(31, 64, 0));
        assertTrue(stage.dirty());
        stage.area(0, 0, 32, 32);
        assertFalse(stage.dirty(), "новый срез свежий");
    }
}
