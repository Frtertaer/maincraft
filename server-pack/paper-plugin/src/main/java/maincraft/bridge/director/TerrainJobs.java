package maincraft.bridge.director;

import com.google.gson.JsonObject;
import maincraft.bridge.hub.ControlResult;
import maincraft.bridge.protocol.Json;
import maincraft.bridge.world.TickStats;
import org.bukkit.ChunkSnapshot;
import org.bukkit.Location;
import org.bukkit.World;
import org.bukkit.entity.Player;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.Executor;

/**
 * Срез рельефа вокруг стримера (op "terrain" {x0, z0, w, d}): снимки чанков — в главном потоке, не больше chunksPerTick
 * за тик, обход (TerrainSlice) — в фоновом; ack приходит, когда срез готов. Задание — одно за раз (busy).
 */
final class TerrainJobs {
    private static final class Job {
        final World world;
        final int x0;
        final int z0;
        final int w;
        final int d;
        final int sx;
        final int sy;
        final int sz;
        final List<int[]> chunks = new ArrayList<>();
        final Map<Long, ChunkSnapshot> snaps = new HashMap<>();
        final CompletableFuture<ControlResult> future = new CompletableFuture<>();
        int next;
        boolean submitted;
        double mainMs;

        Job(Location at, int x0, int z0, int w, int d) {
            this.world = at.getWorld();
            this.x0 = x0;
            this.z0 = z0;
            this.w = w;
            this.d = d;
            this.sx = at.getBlockX();
            this.sy = at.getBlockY();
            this.sz = at.getBlockZ();
            for (int cx = x0 >> 4; cx <= (x0 + w - 1) >> 4; cx++)
                for (int cz = z0 >> 4; cz <= (z0 + d - 1) >> 4; cz++) chunks.add(new int[] {cx, cz});
        }
    }

    private final DirectorStage stage;
    private final int chunksPerTick;
    private final Executor async;
    private final byte[] table = SnapshotVoxels.table();
    private Job job;
    private int started;
    private double mainMaxMs;
    private volatile double asyncLastMs; // пишет фоновый поток

    /** @param async где считать срез (фоновый поток планировщика) */
    TerrainJobs(DirectorStage stage, int chunksPerTick, Executor async) {
        this.stage = stage;
        this.chunksPerTick = chunksPerTick;
        this.async = async;
    }

    CompletionStage<ControlResult> start(JsonObject d, Player p) {
        if (job != null) return ControlResult.fail("busy").now();
        Long x0 = Json.integer(d.get("x0"));
        Long z0 = Json.integer(d.get("z0"));
        Long w = Json.integer(d.get("w"));
        Long dd = Json.integer(d.get("d"));
        if (x0 == null || z0 == null || w == null || dd == null) return ControlResult.fail("bad_request").now();
        if (w < TerrainSlice.MIN_SIDE || dd < TerrainSlice.MIN_SIDE || w > TerrainSlice.MAX_SIDE || dd > TerrainSlice.MAX_SIDE) return ControlResult.fail("bad_size").now();
        Location l = p.getLocation();
        if (l.getBlockX() < x0 || l.getBlockZ() < z0 || l.getBlockX() >= x0 + w || l.getBlockZ() >= z0 + dd) return ControlResult.fail("out_of_area").now();
        job = new Job(l, x0.intValue(), z0.intValue(), w.intValue(), dd.intValue());
        stage.area(job.x0, job.z0, job.w, job.d);
        started++;
        capture(job); // первые чанки — сразу, остальные — в следующих тиках
        return job.future;
    }

    void tick() {
        if (job != null && job.future.isDone()) job = null;
        if (job != null && !job.submitted) capture(job);
    }

    /** Снимки следующих чанков задания (не больше chunksPerTick за тик); все сняты — расчёт в фоне. */
    private void capture(Job j) {
        long t0 = System.nanoTime();
        int n = 0;
        while (j.next < j.chunks.size() && n < chunksPerTick) {
            int[] c = j.chunks.get(j.next++);
            if (!j.world.isChunkLoaded(c[0], c[1])) continue; // незагруженный чанк не грузим: клетки будут UNKNOWN
            j.snaps.put(SnapshotVoxels.key(c[0], c[1]), j.world.getChunkAt(c[0], c[1]).getChunkSnapshot(false, false, false));
            n++;
        }
        j.mainMs += (System.nanoTime() - t0) / 1e6;
        if (j.next < j.chunks.size()) return;
        j.submitted = true;
        mainMaxMs = Math.max(mainMaxMs, j.mainMs);
        int minY = j.world.getMinHeight();
        int maxY = j.world.getMaxHeight();
        async.execute(() -> compute(j, minY, maxY));
    }

    /** Фоновый поток: только снимки, живой мир не трогаем. */
    private void compute(Job j, int minY, int maxY) {
        long t0 = System.nanoTime();
        try {
            TerrainSlice s = TerrainSlice.compute(new SnapshotVoxels(j.snaps, table, minY, maxY), j.x0, j.z0, j.w, j.d, j.sx, j.sy, j.sz, minY, maxY);
            double ms = (System.nanoTime() - t0) / 1e6;
            asyncLastMs = ms;
            JsonObject o = s.toJson();
            o.addProperty("chunks", j.snaps.size());
            o.add("mainMs", Json.num(TickStats.round3(j.mainMs)));
            o.add("asyncMs", Json.num(TickStats.round3(ms)));
            j.future.complete(ControlResult.ok("terrain", o));
        } catch (RuntimeException e) {
            j.future.complete(ControlResult.fail("host_error", e.toString()));
        }
    }

    /** Срез больше не нужен: ждущему — отказ с причиной. */
    void cancel(String reason) {
        if (job != null) job.future.complete(ControlResult.fail(reason));
        job = null;
    }

    /**
     * Прогрев при включении плагина: снимок чанка и срез 16 × 16 у точки появления мира загружают классы — платим здесь,
     * а не на первом запросе среза. Возвращает время, мс.
     */
    double warmup(World w) {
        long t0 = System.nanoTime();
        Location at = w.getSpawnLocation();
        int cx = at.getBlockX() >> 4;
        int cz = at.getBlockZ() >> 4;
        if (!w.isChunkLoaded(cx, cz)) return 0;
        Map<Long, ChunkSnapshot> snaps = new HashMap<>();
        snaps.put(SnapshotVoxels.key(cx, cz), w.getChunkAt(cx, cz).getChunkSnapshot(false, false, false));
        TerrainSlice.compute(new SnapshotVoxels(snaps, table, w.getMinHeight(), w.getMaxHeight()), cx << 4, cz << 4, 16, 16, at.getBlockX(), at.getBlockY(), at.getBlockZ(),
                w.getMinHeight(), w.getMaxHeight()).toJson();
        return (System.nanoTime() - t0) / 1e6;
    }

    void stats(JsonObject o) {
        o.addProperty("terrainJobs", started);
        o.add("terrainMainMaxMs", Json.num(TickStats.round3(mainMaxMs)));
        o.add("terrainAsyncLastMs", Json.num(TickStats.round3(asyncLastMs)));
    }
}
