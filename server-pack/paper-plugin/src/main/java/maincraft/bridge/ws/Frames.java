package maincraft.bridge.ws;

import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CharsetDecoder;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Arrays;
import java.util.Base64;
import java.util.regex.Pattern;

/**
 * Кадры WebSocket (RFC 6455) — то же, что encodeFrame/FrameParser в modules/bridge/src/ws-server.js: маска у кадров
 * клиента, нулевые RSV, управляющие кадры ≤ 125 байт без фрагментации, порядок фрагментов, коды закрытия, UTF-8.
 * Нарушение — закрытие с кодом 1002 (протокол), 1007 (не UTF-8), 1009 (слишком большое).
 */
public final class Frames {
    private Frames() {}

    public static final String WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    public static final int OP_CONT = 0x0;
    public static final int OP_TEXT = 0x1;
    public static final int OP_BINARY = 0x2;
    public static final int OP_CLOSE = 0x8;
    public static final int OP_PING = 0x9;
    public static final int OP_PONG = 0xA;

    private static final Pattern KEY = Pattern.compile("^[A-Za-z0-9+/]{22}==$");

    /** Sec-WebSocket-Accept для ключа клиента. */
    public static String acceptKey(String key) {
        try {
            MessageDigest sha1 = MessageDigest.getInstance("SHA-1");
            return Base64.getEncoder().encodeToString(sha1.digest((key + WS_GUID).getBytes(StandardCharsets.US_ASCII)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-1 недоступен", e);
        }
    }

    /** Ключ клиента: base64 от 16 байт. */
    public static boolean validKey(String key) {
        if (key == null || !KEY.matcher(key).matches()) return false;
        try {
            return Base64.getDecoder().decode(key).length == 16;
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    /** Коды, которые можно передать в кадре закрытия (RFC 6455, 7.4). */
    public static boolean validCloseCode(int code) {
        return (code >= 1000 && code <= 1003) || (code >= 1007 && code <= 1011) || (code >= 3000 && code <= 4999);
    }

    /** Кадр. Сервер шлёт без маски; maskKey (4 байта) — для клиента в тестах. */
    public static byte[] encode(int opcode, byte[] payload, boolean fin, byte[] maskKey) {
        int len = payload.length;
        int ext = len < 126 ? 0 : len < 65536 ? 2 : 8;
        byte[] buf = new byte[2 + ext + (maskKey != null ? 4 : 0) + len];
        buf[0] = (byte) ((fin ? 0x80 : 0) | opcode);
        int o = 2;
        if (ext == 0) buf[1] = (byte) len;
        else if (ext == 2) {
            buf[1] = 126;
            buf[2] = (byte) (len >>> 8);
            buf[3] = (byte) len;
            o = 4;
        } else {
            buf[1] = 127;
            long l = len;
            for (int i = 0; i < 8; i++) buf[2 + i] = (byte) (l >>> (56 - 8 * i));
            o = 10;
        }
        if (maskKey != null) {
            buf[1] |= (byte) 0x80;
            System.arraycopy(maskKey, 0, buf, o, 4);
            o += 4;
            for (int i = 0; i < len; i++) buf[o + i] = (byte) (payload[i] ^ maskKey[i & 3]);
        } else System.arraycopy(payload, 0, buf, o, len);
        return buf;
    }

    public static byte[] encode(int opcode, byte[] payload) {
        return encode(opcode, payload, true, null);
    }

    /** Нагрузка кадра закрытия: код и причина не длиннее 123 байт, обрезанная по границе символа. */
    public static byte[] closePayload(int code, String reason) {
        String r = reason == null ? "" : reason;
        byte[] rb = r.getBytes(StandardCharsets.UTF_8);
        int n = Math.min(rb.length, 123);
        while (n > 0 && n < rb.length && (rb[n] & 0xC0) == 0x80) n--; // не резать посреди символа UTF-8
        byte[] p = new byte[2 + n];
        p[0] = (byte) (code >>> 8);
        p[1] = (byte) code;
        System.arraycopy(rb, 0, p, 2, n);
        return p;
    }

    /** Обработчик разобранных сообщений. После onError разбор останавливается. */
    public interface Handler {
        default void onText(String text) {}

        default void onBinary(byte[] data) {}

        default void onPing(byte[] payload) {}

        default void onPong(byte[] payload) {}

        /** code = null, если кадр закрытия пустой. */
        default void onClose(Integer code, String reason) {}

        default void onError(int code, String reason) {}
    }

    /** Разбор потока байтов в сообщения (не потокобезопасен: один читатель на соединение). */
    public static final class Parser {
        private final int maxMessage;
        private final boolean requireMask;
        private final Handler h;
        private final CharsetDecoder decoder = StandardCharsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT);
        private byte[] buf = new byte[4096];
        private int start;
        private int end;
        private int fragOpcode = -1;
        private byte[] frag;
        private int fragSize;
        private boolean dead;

        public Parser(int maxMessage, boolean requireMask, Handler handler) {
            this.maxMessage = maxMessage;
            this.requireMask = requireMask;
            this.h = handler;
        }

        public boolean dead() {
            return dead;
        }

        public void push(byte[] chunk, int off, int len) {
            if (dead || len <= 0) return;
            if (end + len > buf.length) {
                int live = end - start;
                if (live + len > buf.length) buf = Arrays.copyOfRange(buf, start, start + Math.max(buf.length * 2, live + len));
                else System.arraycopy(buf, start, buf, 0, live);
                start = 0;
                end = live;
            }
            System.arraycopy(chunk, off, buf, end, len);
            end += len;
            while (!dead) {
                int used = parseOne();
                if (used == 0) break;
                start += used;
            }
            if (start == end) start = end = 0;
        }

        private int fail(int code, String reason) {
            dead = true;
            h.onError(code, reason);
            return 0;
        }

        private int parseOne() {
            int avail = end - start;
            if (avail < 2) return 0;
            int b0 = buf[start] & 0xFF;
            int b1 = buf[start + 1] & 0xFF;
            boolean fin = (b0 & 0x80) != 0;
            int opcode = b0 & 0x0F;
            boolean masked = (b1 & 0x80) != 0;
            if ((b0 & 0x70) != 0) return fail(1002, "RSV без согласованного расширения");
            if (requireMask && !masked) return fail(1002, "кадр клиента без маски");
            boolean control = opcode >= 0x8;
            if (control && opcode != OP_CLOSE && opcode != OP_PING && opcode != OP_PONG) return fail(1002, "опкод " + opcode);
            if (!control && opcode > OP_BINARY) return fail(1002, "опкод " + opcode);
            long len = b1 & 0x7F;
            int head = 2;
            if (len == 126) {
                if (avail < 4) return 0;
                len = ((buf[start + 2] & 0xFF) << 8) | (buf[start + 3] & 0xFF);
                head = 4;
            } else if (len == 127) {
                if (avail < 10) return 0;
                long hi = ((long) (buf[start + 2] & 0xFF) << 24) | ((buf[start + 3] & 0xFF) << 16) | ((buf[start + 4] & 0xFF) << 8) | (buf[start + 5] & 0xFF);
                if (hi > 0x1FFFFF) return fail(1009, "длина кадра");
                long lo = ((long) (buf[start + 6] & 0xFF) << 24) | ((buf[start + 7] & 0xFF) << 16) | ((buf[start + 8] & 0xFF) << 8) | (buf[start + 9] & 0xFF);
                len = (hi << 32) | lo;
                head = 10;
            }
            if (control && (!fin || len > 125)) return fail(1002, "управляющий кадр фрагментирован или длиннее 125");
            if (!control && len + (opcode == OP_CONT ? fragSize : 0) > maxMessage) return fail(1009, "сообщение больше " + maxMessage + " байт");
            int maskAt = start + head;
            if (masked) head += 4;
            if (avail < head + len) return 0;
            int n = (int) len;
            byte[] payload = new byte[n];
            int from = start + head;
            if (masked) {
                for (int i = 0; i < n; i++) payload[i] = (byte) (buf[from + i] ^ buf[maskAt + (i & 3)]);
            } else System.arraycopy(buf, from, payload, 0, n);

            if (control) {
                if (opcode == OP_PING) h.onPing(payload);
                else if (opcode == OP_PONG) h.onPong(payload);
                else {
                    if (n == 1) return fail(1002, "кадр закрытия длиной 1");
                    Integer code = null;
                    String reason = "";
                    if (n >= 2) {
                        code = ((payload[0] & 0xFF) << 8) | (payload[1] & 0xFF);
                        if (!validCloseCode(code)) return fail(1002, "код закрытия " + code);
                        try {
                            reason = utf8(payload, 2, n - 2);
                        } catch (CharacterCodingException e) {
                            return fail(1007, "причина закрытия не UTF-8");
                        }
                    }
                    h.onClose(code, reason);
                }
                return head + n;
            }
            if (opcode == OP_CONT) {
                if (frag == null) return fail(1002, "продолжение без начала");
                if (fragSize + n > frag.length) frag = Arrays.copyOf(frag, Math.max(frag.length * 2, fragSize + n));
                System.arraycopy(payload, 0, frag, fragSize, n);
                fragSize += n;
                if (fin) {
                    int op = fragOpcode;
                    byte[] data = Arrays.copyOf(frag, fragSize);
                    frag = null;
                    fragSize = 0;
                    fragOpcode = -1;
                    if (!deliver(op, data)) return 0;
                }
                return head + n;
            }
            if (frag != null) return fail(1002, "новое сообщение посреди фрагментированного");
            if (!fin) {
                fragOpcode = opcode;
                frag = Arrays.copyOf(payload, Math.max(n, 256));
                fragSize = n;
                return head + n;
            }
            if (!deliver(opcode, payload)) return 0;
            return head + n;
        }

        private boolean deliver(int opcode, byte[] data) {
            if (opcode == OP_BINARY) {
                h.onBinary(data);
                return !dead;
            }
            String text;
            try {
                text = utf8(data, 0, data.length);
            } catch (CharacterCodingException e) {
                fail(1007, "текст не UTF-8");
                return false;
            }
            h.onText(text);
            return !dead;
        }

        private String utf8(byte[] data, int off, int len) throws CharacterCodingException {
            decoder.reset();
            return decoder.decode(ByteBuffer.wrap(data, off, len)).toString();
        }
    }
}
