package maincraft.bridge.protocol;

import com.google.gson.JsonObject;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class JsonTest {
    private static String code(String text) {
        return assertThrows(ProtocolException.class, () -> Json.decode(text)).code();
    }

    @Test
    void decodeErrorsMatchProtocolJs() {
        assertEquals("bad_json", code("{oops"));
        assertEquals("bad_json", code("{\"v\":1,\"t\":\"ping\",\"d\":{}} trailing"));
        assertEquals("bad_json", code("{v:1}"));
        assertEquals("bad_json", code("{\"v\":NaN}"));
        assertEquals("bad_json", code("// x\n{}"));
        assertEquals("bad_json", code("[".repeat(40000)));
        assertEquals("bad_envelope", code("5"));
        assertEquals("bad_envelope", code("[1]"));
        assertEquals("bad_version", code("{\"t\":\"ping\",\"d\":{}}"));
        assertEquals("bad_version", code("{\"v\":\"1\",\"t\":\"ping\",\"d\":{}}"));
        assertEquals("bad_version", code("{\"v\":2,\"t\":\"ping\",\"d\":{}}"));
        assertEquals("bad_type", code("{\"v\":1,\"t\":\"Ping\",\"d\":{}}"));
        assertEquals("bad_type", code("{\"v\":1,\"t\":\"a.b.c\",\"d\":{}}"));
        assertEquals("bad_type", code("{\"v\":1,\"t\":7,\"d\":{}}"));
        assertEquals("bad_envelope", code("{\"v\":1,\"t\":\"ping\"}"));
        assertEquals("bad_envelope", code("{\"v\":1,\"t\":\"ping\",\"d\":null}"));
        assertEquals("bad_envelope", code("{\"v\":1,\"t\":\"ping\",\"d\":[]}"));
        assertEquals("bad_envelope", code("{\"v\":1,\"t\":\"batch\",\"d\":{}}"));
        Json.Message m = Json.decode("{\"v\":1.0,\"t\":\"control.chaos\",\"d\":{\"requestId\":\"r1\"}}");
        assertEquals("control.chaos", m.t());
        assertEquals("r1", m.d().get("requestId").getAsString());
        assertNull(Json.decode("{\"v\":1,\"t\":\"batch\",\"d\":[]}").d());
    }

    @Test
    void envelopeAndBatchAreByteIdenticalToNode() {
        // JSON.stringify({v:1,t:"chaos.event",seq:5,tick:7,ts:1000,d:{id:"x",n:1.5,k:2,z:null}})
        JsonObject d = new JsonObject();
        d.addProperty("id", "x");
        d.add("n", Json.num(1.5));
        d.add("k", Json.num(2.0));
        d.add("z", null);
        String env = Json.envelope("chaos.event", Json.encode(d), 5, 7, 1000);
        assertEquals("{\"v\":1,\"t\":\"chaos.event\",\"seq\":5,\"tick\":7,\"ts\":1000,\"d\":{\"id\":\"x\",\"n\":1.5,\"k\":2,\"z\":null}}", env);
        assertEquals("{\"v\":1,\"t\":\"batch\",\"seq\":9,\"tick\":3,\"ts\":4,\"d\":[{\"a\":1},{\"b\":2}]}",
                Json.batch(List.of("{\"a\":1}", "{\"b\":2}"), 9, 3, 4));
        // без HTML-экранирования Gson (<, >, &, = как есть) и с экранированием как у JSON.stringify
        JsonObject s = new JsonObject();
        s.addProperty("t", "<a&b='c'>\n\"q\"\\\u0001");
        assertEquals("{\"t\":\"<a&b='c'>\\n\\\"q\\\"\\\\\\u0001\"}", Json.encode(s));
        StringBuilder sb = new StringBuilder();
        Json.appendString(sb, "<a&b='c'>\n\"q\"\\\u0001");
        assertEquals("\"<a&b='c'>\\n\\\"q\\\"\\\\\\u0001\"", sb.toString());
        assertEquals("-3", Json.appendNum(new StringBuilder(), -3.0).toString());
        assertEquals("0.1", Json.appendNum(new StringBuilder(), 0.1).toString());
        assertEquals("null", Json.appendNum(new StringBuilder(), Double.NaN).toString());
    }

    @Test
    void protocolTablesMirrorProtocolJs() {
        assertEquals(List.of("world", "chaos"), Protocol.grantedChannels("overlay", List.of("world", "chaos", "telemetry")));
        assertEquals(List.of("world", "bot", "warden", "director", "persona", "chaos", "mode", "donation"), Protocol.grantedChannels("overlay", null));
        assertEquals(Protocol.CHANNELS, Protocol.grantedChannels("app", List.of()));
        assertEquals(List.of("telemetry"), Protocol.grantedChannels("tool", List.of("telemetry", "control")));
        java.util.ArrayList<String> odd = new java.util.ArrayList<>();
        odd.add(null); // want: [5] в JS — непустой список без строк: ни одного канала
        assertEquals(List.of(), Protocol.grantedChannels("app", odd));
        assertTrue(Protocol.canWrite("app", "control.chaos"));
        assertFalse(Protocol.canWrite("overlay", "control.chaos"));
        assertFalse(Protocol.canWrite("tool", "control.bot"));
        // внешний критик, раунд 0: токен сайта (app) не включает SHOW MODE — это право консоли владельца (operator)
        assertFalse(Protocol.canWrite("app", "control.mode"));
        assertTrue(Protocol.canWrite("operator", "control.mode"));
        for (String t : List.of("control.chaos", "control.director", "control.bot")) {
            assertEquals(Protocol.canWrite("app", t), Protocol.canWrite("operator", t), t);
        }
        assertFalse(Protocol.canWrite("operator", "control.console"));
        assertEquals(Protocol.grantedChannels("app", null), Protocol.grantedChannels("operator", null));
        assertFalse(Protocol.canWrite("overlay", "control.mode"));
        assertFalse(Protocol.canWrite("tool", "control.mode"));
        assertEquals("mode", Protocol.channelOf("mode.state"));
        assertEquals("donation", Protocol.channelOf("donation.event"));
        assertEquals("donation", Protocol.channelOf("donation.text"));
        // роль модератора текстов есть только у show-сервиса: мост плагина такой токен не пускает
        assertFalse(Protocol.ROLES.containsKey("moderator"));
        assertEquals(List.of("clean", "show"), Protocol.MODES);
        assertEquals("clean", Protocol.MODE_DEFAULT);
        assertEquals("CLEAN RUN", Protocol.modeLabel("clean"));
        assertEquals("SHOW MODE", Protocol.modeLabel("show"));
        assertEquals(java.util.Set.of("control.chaos", "control.director"), Protocol.GATED);
        assertEquals(5, Protocol.utf8Length("ab€"));
        assertEquals(6, Protocol.utf8Length("ж😀"));
        assertTrue(Protocol.validType("world.delta"));
        assertTrue(Protocol.validType("hello"));
        assertFalse(Protocol.validType("world."));
        assertFalse(Protocol.validType(".x"));
        assertFalse(Protocol.validType("x..y"));
        assertFalse(Protocol.validType("x_y"));
    }
}
