package maincraft.bridge.director;

import com.google.gson.JsonObject;
import org.bukkit.ExplosionResult;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.damage.DamageSource;
import org.bukkit.entity.Arrow;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Zombie;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockExplodeEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent.DamageCause;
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

    @Test
    void temporaryCobblestoneReturnsWhatWasThere() {
        StageBlocks b = new StageBlocks(stage, 100);
        world.put(5, 63, 5, Material.WATER);
        assertTrue(b.place(world.block(5, 63, 5), tick));
        assertTrue(b.place(world.block(5, 64, 5), tick));
        assertEquals(Material.COBBLESTONE, world.type(5, 63, 5));
        tick += 80;
        b.tick(tick);
        assertEquals(Material.COBBLESTONE, world.type(5, 63, 5), "срок ещё не вышел");
        streamer.at.setX(5.5);
        streamer.at.setZ(5.5);
        streamer.at.setY(65);
        tick += 20;
        b.tick(tick);
        assertEquals(Material.WATER, world.type(5, 63, 5), "вода вернулась");
        assertEquals(Material.COBBLESTONE, world.type(5, 64, 5), "блок под ногами стримера не убирается");
        streamer.at.setX(9.5);
        tick += StageBlocks.UNDERFOOT_RETRY;
        b.tick(tick);
        assertEquals(Material.AIR, world.type(5, 64, 5), "сошёл — убран при следующей проверке");
    }

    @Test
    void cleanRunRevertsEverythingAtOnceButNotForeignBlocks() {
        StageBlocks b = new StageBlocks(stage, 100);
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
        StageBlocks b = new StageBlocks(stage, 100);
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
        StageBlocks b = new StageBlocks(stage, 100);
        b.place(world.block(5, 64, 5), tick);
        BlockBreakEvent ours = new BlockBreakEvent(world.block(5, 64, 5), streamer.entity);
        b.onBreak(ours);
        assertFalse(ours.isDropItems());
        BlockBreakEvent own = new BlockBreakEvent(world.block(6, 64, 5), streamer.entity);
        b.onBreak(own);
        assertTrue(own.isDropItems());
        world.put(5, 64, 5, Material.COBBLESTONE); // стример поставил свой булыжник туда же
        assertEquals(0, b.revertAll(), "сломанный временный блок забыт: чужой булыжник не исчезнет");
    }

    // ------------------------------------------------------------------ сцена

    @Test
    void streamerPlacementsReachTheDirectorOnlyWhileItIsConnected() {
        StageBlocks b = new StageBlocks(stage, 100);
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
