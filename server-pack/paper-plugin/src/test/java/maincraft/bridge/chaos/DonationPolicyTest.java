package maincraft.bridge.chaos;

import com.google.gson.JsonObject;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertSame;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** Флаги donations.triggerGameplay и donations.showTextInWorld — второй рубеж после show-сервиса. */
class DonationPolicyTest {
    private static JsonObject params() {
        JsonObject p = new JsonObject();
        p.addProperty("text", "привет от зрителя");
        p.addProperty("name", "Гриша");
        p.addProperty("donor", "Вася");
        p.addProperty("kind", "zombie");
        p.addProperty("hpMul", 1.5);
        return p;
    }

    @Test
    void ownerWhitelistEverythingElseIsViewers() {
        assertTrue(DonationPolicy.fromViewers("donation"));
        assertTrue(DonationPolicy.fromViewers("chat"));
        assertTrue(DonationPolicy.fromViewers("vote"));
        assertFalse(DonationPolicy.fromViewers("app"));
        assertFalse(DonationPolicy.fromViewers("site"));
        assertFalse(DonationPolicy.fromViewers("director"));
        // внешний критик, раунд 0: пустой, незнакомый и иначе написанный источник проходили как команда владельца
        for (String s : new String[] {null, "", " ", "Donation", "APP", "Site", "app ", " site", "director\u0000", "owner",
                "admin", "console", "webhook", "unknown", "аpp" /* кириллическая «а» */}) {
            assertTrue(DonationPolicy.fromViewers(s), "не владелец: " + s);
        }
    }

    @Test
    void gameplayOffRefusesViewersButNotOwner() {
        DonationPolicy off = new DonationPolicy(false, false);
        assertEquals("donations_off", off.refuse("donation"));
        assertEquals("donations_off", off.refuse("chat"));
        assertEquals("donations_off", off.refuse(null), "пустой источник — зрители");
        assertEquals("donations_off", off.refuse("Donation"), "регистр не спасает");
        assertEquals("donations_off", off.refuse("bogus"));
        assertNull(off.refuse("app"), "консоль владельца не трогается");
        assertNull(off.refuse("site"));
        assertNull(off.refuse("director"));
        DonationPolicy on = new DonationPolicy(true, false);
        assertNull(on.refuse("donation"));
        assertNull(on.refuse(null));
        off.setTriggerGameplay(true);
        assertNull(off.refuse("donation"), "переключение командой");
    }

    @Test
    void textOffStripsViewerTextAndNamesWithoutTouchingOriginal() {
        DonationPolicy p = new DonationPolicy(true, false);
        JsonObject in = params();
        JsonObject world = p.worldParams("donation", in);
        assertFalse(world.has("text"));
        assertFalse(world.has("name"));
        assertFalse(world.has("donor"));
        assertEquals("zombie", world.get("kind").getAsString(), "остальное не трогается");
        assertEquals(1.5, world.get("hpMul").getAsDouble());
        assertTrue(in.has("text") && in.has("donor"), "исходные параметры целы: ник нужен оверлею");
        assertSame(in, p.worldParams("app", in), "команды владельца — как есть");
        assertFalse(p.worldParams(null, in).has("donor"), "пустой источник — без ников зрителей");
        assertFalse(p.worldParams("Site", in).has("text"), "иначе написанный источник — тоже");
        p.setShowTextInWorld(true);
        assertSame(in, p.worldParams("donation", in), "текст в мире разрешён");
    }

    @Test
    void jsonAndFlags() {
        assertEquals("{\"triggerGameplay\":true,\"showTextInWorld\":false}", new DonationPolicy(true, false).toJson().toString());
        assertTrue(DonationPolicy.parseFlag("ON", false));
        assertTrue(DonationPolicy.parseFlag(" 1 ", false));
        assertFalse(DonationPolicy.parseFlag("no", true));
        assertTrue(DonationPolicy.parseFlag("", true), "пусто — значение по умолчанию");
        assertFalse(DonationPolicy.parseFlag("может быть", false));
        assertTrue(DonationPolicy.parseFlag(null, true));
    }
}
