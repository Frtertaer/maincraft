package maincraft.bridge.chaos;

import java.util.List;
import java.util.Set;

/**
 * Настройки хоста хаоса (раздел chaos в config.yml).
 * @param maxAlive сколько мобов от зрителей может быть живо одновременно (немезиды и волны)
 * @param spawnMin ближняя граница кольца появления, блоков
 * @param spawnMax дальняя граница кольца появления, блоков
 * @param spawnPrefer желаемое расстояние появления
 * @param viewHalfDeg половина обзора камеры стримера с запасом, градусов (FOV 70 при 16:9 — ±51°, берём ±60°)
 * @param protectedItems предметы спасения (ключи Material в нижнем регистре): проклятие их не трогает
 * @param surgeKinds кто приходит волной на всплеск угрозы
 * @param seed сид выбора точек
 */
public record ChaosConfig(int maxAlive, double spawnMin, double spawnMax, double spawnPrefer, double viewHalfDeg, Set<String> protectedItems,
                          List<String> surgeKinds, long seed) {
    public static final Set<String> DEFAULT_PROTECTED = Set.of("totem_of_undying", "water_bucket", "golden_apple", "enchanted_golden_apple",
            "ender_pearl", "cobblestone", "cobbled_deepslate");

    public static ChaosConfig defaults() {
        return new ChaosConfig(6, 14, 24, 18, 60, DEFAULT_PROTECTED, List.of("husk", "spider"), 0x5eed);
    }

    public double viewHalfRad() {
        return Math.toRadians(viewHalfDeg);
    }
}
