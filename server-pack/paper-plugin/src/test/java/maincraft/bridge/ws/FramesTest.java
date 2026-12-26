package maincraft.bridge.ws;

import org.junit.jupiter.api.Test;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class FramesTest {
    static final byte[] MASK = {0x11, 0x22, 0x33, 0x44};

    /** Что разобрал парсер. */
    static final class Log implements Frames.Handler {
        final List<String> texts = new ArrayList<>();
        final List<String> events = new ArrayList<>();

        @Override
        public void onText(String text) {
            texts.add(text);
        }

        @Override
        public void onBinary(byte[] data) {
            events.add("binary:" + data.length);
        }

        @Override
        public void onPing(byte[] payload) {
            events.add("ping:" + new String(payload, StandardCharsets.UTF_8));
        }

        @Override
        public void onPong(byte[] payload) {
            events.add("pong");
        }

        @Override
        public void onClose(Integer code, String reason) {
            events.add("close:" + code + ":" + reason);
        }

        @Override
        public void onError(int code, String reason) {
            events.add("error:" + code);
        }
    }

    static byte[] masked(int op, byte[] p, boolean fin) {
        return Frames.encode(op, p, fin, MASK);
    }

    static byte[] masked(int op, String s) {
        return masked(op, s.getBytes(StandardCharsets.UTF_8), true);
    }

    static Log parse(int max, byte[]... frames) {
        Log log = new Log();
        Frames.Parser p = new Frames.Parser(max, true, log);
        ByteArrayOutputStream all = new ByteArrayOutputStream();
        for (byte[] f : frames) all.writeBytes(f);
        byte[] b = all.toByteArray();
        // по одному байту: разбор не зависит от того, как TCP порезал поток
        for (int i = 0; i < b.length; i++) p.push(b, i, 1);
        return log;
    }

    @Test
    void acceptKeyFromRfc6455() {
        assertEquals("s3pPLMBiTxaQ9kYGzzhZRbK+xOo=", Frames.acceptKey("dGhlIHNhbXBsZSBub25jZQ=="));
        assertTrue(Frames.validKey("dGhlIHNhbXBsZSBub25jZQ=="));
        assertFalse(Frames.validKey("dGhlIHNhbXBsZQ=="));
        assertFalse(Frames.validKey(null));
    }

    @Test
    void lengthsAndFragmentsRoundTrip() {
        String small = "привет";
        String mid = "x".repeat(300);
        String big = "ж".repeat(40000); // 80000 байт: 64-битная длина
        Log log = parse(1 << 20, masked(Frames.OP_TEXT, small), masked(Frames.OP_TEXT, mid), masked(Frames.OP_TEXT, big));
        assertEquals(List.of(small, mid, big), log.texts);
        byte[] whole = "фрагменты".getBytes(StandardCharsets.UTF_8);
        // разрез посреди символа UTF-8: текст собирается целиком, потом декодируется
        byte[] a = java.util.Arrays.copyOfRange(whole, 0, 3);
        byte[] b = java.util.Arrays.copyOfRange(whole, 3, whole.length);
        Log f = parse(1024, masked(Frames.OP_TEXT, a, false), masked(Frames.OP_PING, "p"), masked(Frames.OP_CONT, b, true));
        assertEquals(List.of("фрагменты"), f.texts);
        assertEquals(List.of("ping:p"), f.events, "управляющий кадр посреди фрагментов допустим");
        byte[] server = Frames.encode(Frames.OP_TEXT, "abc".getBytes(StandardCharsets.UTF_8));
        assertArrayEquals(new byte[]{(byte) 0x81, 3, 'a', 'b', 'c'}, server);
    }

    @Test
    void protocolViolationsCloseWithRfcCodes() {
        assertEquals(List.of("error:1002"), parse(1024, Frames.encode(Frames.OP_TEXT, "x".getBytes(StandardCharsets.UTF_8))).events, "без маски");
        byte[] rsv = masked(Frames.OP_TEXT, "x");
        rsv[0] |= 0x40;
        assertEquals(List.of("error:1002"), parse(1024, rsv).events, "RSV");
        assertEquals(List.of("error:1002"), parse(1024, masked(0x3, "x")).events, "опкод 3");
        assertEquals(List.of("error:1002"), parse(1024, masked(Frames.OP_PING, "x".repeat(126))).events, "ping длиннее 125");
        assertEquals(List.of("error:1002"), parse(1024, masked(Frames.OP_PING, "x".getBytes(StandardCharsets.UTF_8), false)).events, "фрагментированный ping");
        assertEquals(List.of("error:1002"), parse(1024, masked(Frames.OP_CONT, "x")).events, "продолжение без начала");
        assertEquals(List.of("error:1002"), parse(1024, masked(Frames.OP_TEXT, "a".getBytes(StandardCharsets.UTF_8), false), masked(Frames.OP_TEXT, "b")).events);
        assertEquals(List.of("error:1009"), parse(100, masked(Frames.OP_TEXT, "x".repeat(101))).events, "больше предела");
        assertEquals(List.of("error:1009"), parse(100, masked(Frames.OP_TEXT, "x".repeat(60).getBytes(StandardCharsets.UTF_8), false),
                masked(Frames.OP_CONT, "y".repeat(60))).events, "предел — на всё сообщение");
        assertEquals(List.of("error:1007"), parse(1024, masked(Frames.OP_TEXT, new byte[]{(byte) 0xC3, 0x28}, true)).events, "не UTF-8");
        assertEquals(List.of("error:1007"), parse(1024, masked(Frames.OP_TEXT, new byte[]{(byte) 0xED, (byte) 0xA0, (byte) 0x80}, true)).events, "суррогат в UTF-8");
        assertEquals(List.of("error:1002"), parse(1024, masked(Frames.OP_CLOSE, new byte[]{3}, true)).events, "закрытие длиной 1");
        assertEquals(List.of("error:1002"), parse(1024, masked(Frames.OP_CLOSE, Frames.closePayload(1005, ""), true)).events, "код 1005 нельзя передавать");
        assertEquals(List.of("close:4401:нет"), parse(1024, masked(Frames.OP_CLOSE, Frames.closePayload(4401, "нет"), true)).events);
        assertEquals(List.of("close:null:"), parse(1024, masked(Frames.OP_CLOSE, new byte[0], true)).events);
        Log afterError = parse(1024, masked(0x3, "x"), masked(Frames.OP_TEXT, "потом"));
        assertEquals(List.of(), afterError.texts, "после ошибки разбор остановлен");
    }

    @Test
    void closeReasonIsCutOnCharacterBoundary() {
        byte[] p = Frames.closePayload(4400, "ж".repeat(100)); // 200 байт → ≤ 123, целыми символами
        assertEquals(2 + 122, p.length);
        assertEquals("ж".repeat(61), new String(p, 2, p.length - 2, StandardCharsets.UTF_8));
        assertTrue(Frames.validCloseCode(1000) && Frames.validCloseCode(4999) && Frames.validCloseCode(1011));
        assertFalse(Frames.validCloseCode(1004) || Frames.validCloseCode(1005) || Frames.validCloseCode(1006) || Frames.validCloseCode(2000));
    }
}
