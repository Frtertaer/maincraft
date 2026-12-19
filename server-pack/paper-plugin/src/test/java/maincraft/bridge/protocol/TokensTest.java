package maincraft.bridge.protocol;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class TokensTest {
    // тот же эталон, что в modules/bridge/test/token.test.mjs (подпись посчитана независимо: Python hmac/base64)
    static final String SECRET = "golden-secret-for-cross-language-tests-0001";
    static final String GOLDEN = "eyJyb2xlIjoib3ZlcmxheSIsImV4cCI6MTc5NjY0MzIwMH0.wjhSXAxKPhnGyXetBFy-FX4ykYXo8fnrx74VLP7QVQ4";
    // тот же вектор с jti, что GOLDEN_JTI в token.test.mjs
    static final String GOLDEN_JTI = "eyJyb2xlIjoib3ZlcmxheSIsImV4cCI6MTc5NjY0MzIwMCwianRpIjoiZ29sZGVuLWp0aS0wMDAxIn0.YXXKtxC7AJGBj-sK82JeduyQCBJvLjP42tSfftj2q8M";
    static final long NOW = 1796600000L;

    @Test
    void goldenVectorMatchesNodeImplementation() {
        assertEquals(GOLDEN, Tokens.issue(SECRET, "overlay", 1796643200L, null, NOW));
        Tokens.Result r = Tokens.verify(SECRET, GOLDEN, NOW);
        assertTrue(r.ok());
        assertEquals("overlay", r.role());
        assertEquals(1796643200L, r.exp());
        assertNull(r.sub());
    }

    @Test
    void rejectsWithSameReasonsAsNode() {
        assertEquals("bad_signature", Tokens.verify("another-secret-that-is-long-enough-0001", GOLDEN, NOW).reason());
        assertEquals("expired", Tokens.verify(SECRET, GOLDEN, 1796643200L).reason());
        assertEquals("malformed", Tokens.verify(SECRET, "abc", NOW).reason());
        assertEquals("malformed", Tokens.verify(SECRET, "a.b.c", NOW).reason());
        assertEquals("malformed", Tokens.verify(SECRET, ".abc", NOW).reason());
        assertEquals("malformed", Tokens.verify(SECRET, "ab+c.def", NOW).reason());
        assertEquals("malformed", Tokens.verify(SECRET, null, NOW).reason());
        assertEquals("malformed", Tokens.verify(SECRET, "a".repeat(1100) + ".b", NOW).reason());
        // подделанная середина: подпись уже не та
        String forged = "eyJyb2xlIjoiYXBwIiwiZXhwIjoxNzk2NjQzMjAwfQ" + GOLDEN.substring(GOLDEN.indexOf('.'));
        assertEquals("bad_signature", Tokens.verify(SECRET, forged, NOW).reason());
        // срок больше 24 ч (с запасом 60 с на расхождение часов)
        String tooLong = sign("{\"role\":\"app\",\"exp\":" + (NOW + 24 * 3600 + 61) + "}");
        assertEquals("too_long", Tokens.verify(SECRET, tooLong, NOW).reason());
        assertTrue(Tokens.verify(SECRET, sign("{\"role\":\"app\",\"exp\":" + (NOW + 24 * 3600 + 60) + "}"), NOW).ok());
        assertEquals("bad_role", Tokens.verify(SECRET, sign("{\"role\":\"admin\",\"exp\":" + (NOW + 60) + "}"), NOW).reason());
        assertEquals("bad_role", Tokens.verify(SECRET, sign("{\"exp\":" + (NOW + 60) + "}"), NOW).reason());
        assertEquals("malformed", Tokens.verify(SECRET, sign("{\"role\":\"app\",\"exp\":1.5}"), NOW).reason());
        assertEquals("malformed", Tokens.verify(SECRET, sign("{\"role\":\"app\",\"exp\":\"9999999999\"}"), NOW).reason());
        assertEquals("malformed", Tokens.verify(SECRET, sign("[1,2]"), NOW).reason());
        Tokens.Result withSub = Tokens.verify(SECRET, sign("{\"role\":\"tool\",\"exp\":" + (NOW + 60) + ",\"sub\":\"bench\"}"), NOW);
        assertTrue(withSub.ok());
        assertEquals("bench", withSub.sub());
    }

    @Test
    void jtiIsCheckedForFormatAndLongOverlayTokensStayWithTheService() {
        Tokens.Result r = Tokens.verify(SECRET, GOLDEN_JTI, NOW);
        assertTrue(r.ok(), r.reason());
        assertEquals("overlay", r.role());
        assertEquals(1796643200L, r.exp());
        for (String bad : new String[] {"\"short\"", "\"" + "x".repeat(65) + "\"", "\"с-кириллицей-1\"", "\"has space 123\"", "12345678", "null", "\"\""}) {
            assertEquals("malformed", Tokens.verify(SECRET, sign("{\"role\":\"overlay\",\"exp\":" + (NOW + 60) + ",\"jti\":" + bad + "}"), NOW).reason(), bad);
        }
        // долгий токен оверлея с jti принимает только show-сервис; мост плагина — нет
        assertEquals("too_long", Tokens.verify(SECRET, sign("{\"role\":\"overlay\",\"exp\":" + (NOW + 30 * 86400) + ",\"jti\":\"obs-main-2026\"}"), NOW).reason());
    }

    @Test
    void weakSecretIsAStartupError() {
        assertThrows(IllegalArgumentException.class, () -> Tokens.verify("short", GOLDEN, NOW));
        assertThrows(IllegalArgumentException.class, () -> Tokens.issue("x".repeat(31), "app", NOW + 60, null, NOW));
        assertThrows(IllegalArgumentException.class, () -> Tokens.issue(SECRET, "app", NOW + 24 * 3600 + 1, null, NOW));
        assertThrows(IllegalArgumentException.class, () -> Tokens.issue(SECRET, "root", NOW + 60, null, NOW));
        assertFalse(Tokens.verify(SECRET, Tokens.issue(SECRET, "app", NOW + 60, "u1", NOW), NOW + 60).ok());
    }

    private static String sign(String json) {
        String payload = java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(json.getBytes(java.nio.charset.StandardCharsets.UTF_8));
        return payload + "." + java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(Tokens.hmac(SECRET, payload));
    }
}
