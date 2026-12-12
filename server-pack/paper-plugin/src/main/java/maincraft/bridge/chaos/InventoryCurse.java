package maincraft.bridge.chaos;

import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.PlayerInventory;
import org.bukkit.inventory.meta.ItemMeta;
import org.bukkit.persistence.PersistentDataType;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.random.RandomGenerator;

/**
 * Проклятие инвентаря (inventory_curse), как в песочнице хаоса, но на настоящем инвентаре:
 * - rotten_food — еда становится гнилой плотью; оригинал хранится в самой плоти (PDC), по окончании возвращается
 *   в том количестве, что осталось несъеденным, где бы игрок ни держал эту плоть;
 * - shuffle_hotbar — хотбар перемешивается сейчас и каждые 5 с; по окончании предметы возвращаются на свои места.
 * Предметы спасения (protectedItems) проклятие не трогает никогда: ни в еде, ни в перестановке.
 */
final class InventoryCurse {
    static final int SHUFFLE_EVERY_TICKS = 100;

    private static final class Active {
        final String variant;
        long until;
        long nextShuffle;
        ItemStack[] hotbar; // раскладка до проклятия (shuffle_hotbar)

        Active(String variant, long until) {
            this.variant = variant;
            this.until = until;
        }
    }

    private final NamespacedKey origKey;
    private final Set<Material> protectedItems;
    private final RandomGenerator rng;
    private final Map<UUID, Map<String, Active>> active = new HashMap<>();

    InventoryCurse(NamespacedKey origKey, Set<Material> protectedItems, RandomGenerator rng) {
        this.origKey = origKey;
        this.protectedItems = protectedItems;
        this.rng = rng;
    }

    boolean protectedItem(ItemStack it) {
        return it != null && protectedItems.contains(it.getType());
    }

    /** Активные проклятия игрока: вариант → до какого тика. */
    Map<String, Long> activeFor(UUID player) {
        Map<String, Long> out = new HashMap<>();
        Map<String, Active> m = active.get(player);
        if (m != null) for (Active a : m.values()) out.put(a.variant, a.until);
        return out;
    }

    /** Наложить проклятие; повтор того же варианта продлевает срок. Возвращает число затронутых слотов. */
    int apply(Player p, String variant, long now, long until) {
        Map<String, Active> m = active.computeIfAbsent(p.getUniqueId(), k -> new HashMap<>());
        Active a = m.get(variant);
        if (a != null) a.until = Math.max(a.until, until);
        else {
            a = new Active(variant, until);
            m.put(variant, a);
        }
        if (variant.equals("rotten_food")) return rot(p);
        if (a.hotbar == null) a.hotbar = hotbar(p.getInventory());
        a.nextShuffle = now + SHUFFLE_EVERY_TICKS;
        return shuffle(p.getInventory());
    }

    /** Каждый тик: перестановка каждые 5 с, конец срока. */
    void tick(long now, java.util.function.Function<UUID, Player> online, java.util.function.BiConsumer<Player, String> ended) {
        for (var it = active.entrySet().iterator(); it.hasNext(); ) {
            var e = it.next();
            Player p = online.apply(e.getKey());
            if (p == null) continue; // вне сети: снимется при выходе (quit) или при входе
            for (var ai = e.getValue().values().iterator(); ai.hasNext(); ) {
                Active a = ai.next();
                if (now >= a.until) {
                    end(p, a);
                    ai.remove();
                    ended.accept(p, a.variant);
                } else if (a.variant.equals("shuffle_hotbar") && now >= a.nextShuffle) {
                    shuffle(p.getInventory());
                    a.nextShuffle = now + SHUFFLE_EVERY_TICKS;
                }
            }
            if (e.getValue().isEmpty()) it.remove();
        }
    }

    /** Снять все проклятия игрока сейчас (выход с сервера, остановка плагина). */
    void endAll(Player p) {
        Map<String, Active> m = active.remove(p.getUniqueId());
        if (m != null) for (Active a : m.values()) end(p, a);
        restoreFood(p); // и следы прошлого запуска (сервер упал посреди проклятия)
    }

    void endEveryone(java.util.function.Function<UUID, Player> online) {
        endEveryone(online, (p, variant) -> {});
    }

    /** Снять все проклятия у всех; ended — о каждом снятом (игрок, вариант). */
    void endEveryone(java.util.function.Function<UUID, Player> online, java.util.function.BiConsumer<Player, String> ended) {
        for (UUID id : new ArrayList<>(active.keySet())) {
            Player p = online.apply(id);
            if (p == null) continue;
            Map<String, Active> m = active.get(id);
            List<String> variants = m == null ? List.of() : new ArrayList<>(m.keySet());
            endAll(p);
            for (String v : variants) ended.accept(p, v);
        }
        active.clear();
    }

    private void end(Player p, Active a) {
        if (a.variant.equals("rotten_food")) restoreFood(p);
        else if (a.hotbar != null) restoreHotbar(p.getInventory(), a.hotbar);
    }

    // ------------------------------------------------------------------ rotten_food

    private int rot(Player p) {
        PlayerInventory inv = p.getInventory();
        ItemStack[] slots = inv.getStorageContents();
        int n = 0;
        for (int i = 0; i < slots.length; i++) {
            ItemStack r = rotten(slots[i]);
            if (r != null) {
                slots[i] = r;
                n++;
            }
        }
        inv.setStorageContents(slots);
        ItemStack off = rotten(inv.getItemInOffHand());
        if (off != null) {
            inv.setItemInOffHand(off);
            n++;
        }
        return n;
    }

    /** Гнилая плоть вместо съедобного предмета (оригинал — внутри) или null, если предмет не трогаем. */
    private ItemStack rotten(ItemStack it) {
        if (it == null || it.getType().isAir()) return null;
        Material m = it.getType();
        if (!m.isEdible() || m == Material.ROTTEN_FLESH || protectedItems.contains(m)) return null;
        ItemStack r = new ItemStack(Material.ROTTEN_FLESH, it.getAmount());
        ItemMeta meta = r.getItemMeta();
        meta.getPersistentDataContainer().set(origKey, PersistentDataType.BYTE_ARRAY, it.asOne().serializeAsBytes());
        meta.displayName(Component.text("Проклятая еда", NamedTextColor.DARK_GREEN));
        r.setItemMeta(meta);
        return r;
    }

    /** Прогрев: те же превращение и возврат на отдельном предмете (первая сериализация предмета и PDC — десятки мс). */
    void warmup() {
        ItemStack r = rotten(new ItemStack(Material.BREAD, 2));
        if (r == null || restored(r, new ArrayList<>()) == null) throw new IllegalStateException("прогрев проклятия: хлеб не превратился и не вернулся");
    }

    /** Вернуть еду из проклятой плоти: столько, сколько плоти осталось; лишнее — в инвентарь или под ноги. */
    void restoreFood(Player p) {
        PlayerInventory inv = p.getInventory();
        ItemStack[] slots = inv.getStorageContents();
        List<ItemStack> overflow = new ArrayList<>();
        boolean changed = false;
        for (int i = 0; i < slots.length; i++) {
            ItemStack back = restored(slots[i], overflow);
            if (back != null) {
                slots[i] = back;
                changed = true;
            }
        }
        if (changed) inv.setStorageContents(slots);
        ItemStack off = restored(inv.getItemInOffHand(), overflow);
        if (off != null) inv.setItemInOffHand(off);
        for (ItemStack extra : overflow) {
            for (ItemStack left : inv.addItem(extra).values()) p.getWorld().dropItemNaturally(p.getLocation(), left);
        }
    }

    private ItemStack restored(ItemStack it, List<ItemStack> overflow) {
        if (it == null || it.getType() != Material.ROTTEN_FLESH || !it.hasItemMeta()) return null;
        byte[] orig = it.getItemMeta().getPersistentDataContainer().get(origKey, PersistentDataType.BYTE_ARRAY);
        if (orig == null) return null;
        ItemStack back = ItemStack.deserializeBytes(orig);
        int amount = it.getAmount();
        int max = Math.max(1, back.getMaxStackSize());
        back.setAmount(Math.min(amount, max));
        for (int left = amount - max; left > 0; left -= max) {
            ItemStack more = back.clone();
            more.setAmount(Math.min(left, max));
            overflow.add(more);
        }
        return back;
    }

    // ------------------------------------------------------------------ shuffle_hotbar

    private static ItemStack[] hotbar(PlayerInventory inv) {
        ItemStack[] h = new ItemStack[9];
        for (int i = 0; i < 9; i++) {
            ItemStack it = inv.getItem(i);
            h[i] = it == null ? null : it.clone();
        }
        return h;
    }

    /** Перемешать хотбар, кроме слотов с предметами спасения; число переставленных слотов. */
    private int shuffle(PlayerInventory inv) {
        List<Integer> slots = new ArrayList<>();
        for (int i = 0; i < 9; i++) if (!protectedItem(inv.getItem(i))) slots.add(i);
        if (slots.size() < 2) return 0;
        ItemStack[] items = new ItemStack[slots.size()];
        for (int k = 0; k < items.length; k++) items[k] = inv.getItem(slots.get(k));
        int[] perm = new int[items.length];
        for (int k = 0; k < perm.length; k++) perm[k] = k;
        // Фишер — Йетс; без тождественной перестановки, если она не единственная возможная
        boolean distinct = false;
        for (int k = 1; k < items.length && !distinct; k++) distinct = !same(items[k], items[0]);
        for (int attempt = 0; attempt < 8; attempt++) {
            for (int k = perm.length - 1; k > 0; k--) {
                int j = rng.nextInt(k + 1);
                int t = perm[k];
                perm[k] = perm[j];
                perm[j] = t;
            }
            if (!distinct || !identity(perm, items)) break;
        }
        int moved = 0;
        for (int k = 0; k < perm.length; k++) {
            if (perm[k] != k) moved++;
            inv.setItem(slots.get(k), items[perm[k]]);
        }
        return moved;
    }

    private static boolean identity(int[] perm, ItemStack[] items) {
        for (int k = 0; k < perm.length; k++) if (!same(items[perm[k]], items[k])) return false;
        return true;
    }

    private static boolean same(ItemStack a, ItemStack b) {
        boolean ea = a == null || a.getType().isAir();
        boolean eb = b == null || b.getType().isAir();
        if (ea || eb) return ea == eb;
        return a.isSimilar(b) && a.getAmount() == b.getAmount();
    }

    /**
     * Вернуть раскладку: каждый прежний предмет — на свой слот (сопоставление по isSimilar, количество — текущее),
     * новые предметы — в оставшиеся слоты. Ничего не пропадает: это перестановка текущего хотбара.
     */
    void restoreHotbar(PlayerInventory inv, ItemStack[] before) {
        ItemStack[] cur = new ItemStack[9];
        List<Integer> movable = new ArrayList<>();
        for (int i = 0; i < 9; i++) {
            cur[i] = inv.getItem(i);
            if (!protectedItem(cur[i])) movable.add(i);
        }
        ItemStack[] target = new ItemStack[9];
        boolean[] used = new boolean[9];
        boolean[] filled = new boolean[9];
        for (int i : movable) {
            ItemStack want = before[i];
            if (want == null || want.getType().isAir()) continue;
            for (int j : movable) {
                if (used[j] || cur[j] == null || cur[j].getType().isAir() || !cur[j].isSimilar(want)) continue;
                target[i] = cur[j];
                used[j] = true;
                filled[i] = true;
                break;
            }
        }
        List<ItemStack> rest = new ArrayList<>();
        for (int j : movable) if (!used[j] && cur[j] != null && !cur[j].getType().isAir()) rest.add(cur[j]);
        for (int i : movable) {
            if (filled[i]) continue;
            if (!rest.isEmpty()) target[i] = rest.remove(0);
        }
        for (int i : movable) inv.setItem(i, target[i]);
    }
}
