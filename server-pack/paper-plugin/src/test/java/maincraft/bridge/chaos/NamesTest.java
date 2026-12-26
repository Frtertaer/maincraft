package maincraft.bridge.chaos;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** Те же правила, что sanitizeText/isSafeText/sanitizeName в character-engine/src/lines.js. */
class NamesTest {
    @Test
    void textIsCleanedLikeCharacterEngine() {
        assertEquals("привет, бот", Names.clean("  «привет,\u200b   бот»  ", 90));
        assertEquals("жирный текст", Names.clean("**жирный** <текст>", 90));
        assertEquals("a b", Names.clean("a\u0000b", 90));
        assertEquals("цвет и ссылка", Names.clean("§cцвет и ссылка", 90), "коды § Minecraft не проходят");
        assertEquals("", Names.clean("заходи на www.example.com", 90));
        assertEquals("", Names.clean("эй @streamer", 90));
        assertEquals("", Names.clean("ты сука", 90));
        assertEquals("", Names.clean("я нейросеть", 90));
        assertEquals("слово слово…", Names.clean("слово слово слово", 14));
        assertTrue(Names.safe("Ну держись, бот!"));
        assertFalse(Names.safe("   "));
    }

    @Test
    void namesLikeSanitizeName() {
        assertEquals("Вася_Пупкин-2", Names.sanitizeName(" Вася_Пупкин-2!! "));
        assertEquals("a".repeat(24), Names.sanitizeName("a".repeat(30)));
        assertNull(Names.sanitizeName("!!!"));
        assertNull(Names.sanitizeName("blyad сука"));
        assertNull(Names.sanitizeName("vk.com/spam"), "ссылка не становится именем после чистки точек");
        assertNull(Names.sanitizeName("@streamer"), "упоминание — тоже");
        assertEquals("Гроза", Names.name("Гроза", "donor"));
        assertEquals("donor", Names.name("@@@", "donor"));
        assertEquals("Немезида", Names.name(null, null));
    }
}
