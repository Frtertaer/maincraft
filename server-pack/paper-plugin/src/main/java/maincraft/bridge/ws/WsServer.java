package maincraft.bridge.ws;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Supplier;

/**
 * Сервер WebSocket на ServerSocket и виртуальных потоках (Java 21): один путь WebSocket и GET /health для проверок
 * контейнера. Ответы на рукопожатие те же, что у WsServer в ws-server.js: 404 чужой путь, 400 не WebSocket или
 * плохой ключ, 426 не та версия, 403 чужой Origin (если список задан), 101 — соединение. Обычный HTTP-запрос не
 * к /health — 426. Сверх того: 503, если соединений больше maxConnections.
 *
 * Сервер ничего не знает о протоколе моста: события соединений уходят обработчику (в плагине — в очередь главного
 * потока сервера).
 */
public final class WsServer implements AutoCloseable {
    /** События сервера; зовутся из потоков соединений. */
    public interface Handler {
        void onOpen(WsConnection c);

        void onText(WsConnection c, String text);

        void onClose(WsConnection c, int code, String reason, boolean wasClean);
    }

    /**
     * @param allowOrigins пустой список — Origin не проверяется (доступ решает токен в hello, куки не используются)
     * @param health тело ответа /health (JSON); зовётся из потока соединения — только готовый снимок, не живое состояние
     */
    public record Options(String host, int port, String path, int maxMessage, List<String> allowOrigins, Supplier<String> health,
                          int maxConnections, long closeTimeoutMs, long maxBuffered, int handshakeTimeoutMs) {
        public static Options of(String host, int port, String path) {
            return new Options(host, port, path, 64 * 1024, List.of(), () -> "{\"ok\":true}", 64, 1000, 8L * 1024 * 1024, 5000);
        }

        public Options withHealth(Supplier<String> h) {
            return new Options(host, port, path, maxMessage, allowOrigins, h, maxConnections, closeTimeoutMs, maxBuffered, handshakeTimeoutMs);
        }

        public Options withOrigins(List<String> o) {
            return new Options(host, port, path, maxMessage, List.copyOf(o), health, maxConnections, closeTimeoutMs, maxBuffered, handshakeTimeoutMs);
        }

        public Options withMaxConnections(int n) {
            return new Options(host, port, path, maxMessage, allowOrigins, health, n, closeTimeoutMs, maxBuffered, handshakeTimeoutMs);
        }

        public Options withMaxBuffered(long n) {
            return new Options(host, port, path, maxMessage, allowOrigins, health, maxConnections, closeTimeoutMs, n, handshakeTimeoutMs);
        }
    }

    private static final int MAX_HEAD = 8 * 1024;

    private final Options o;
    private final Handler handler;
    private final Set<WsConnection> connections = ConcurrentHashMap.newKeySet();
    private final AtomicInteger rejected = new AtomicInteger();
    private final AtomicInteger seq = new AtomicInteger();
    private final ScheduledExecutorService timers;
    private volatile ServerSocket server;
    private volatile boolean closing;

    public WsServer(Options options, Handler handler) {
        this.o = options;
        this.handler = handler;
        this.timers = Executors.newSingleThreadScheduledExecutor(r -> {
            Thread t = new Thread(r, "maincraft-bridge-timers");
            t.setDaemon(true);
            return t;
        });
    }

    /** Слушать; возвращает фактический адрес (порт 0 — свободный). */
    public InetSocketAddress start() throws IOException {
        ServerSocket s = new ServerSocket();
        s.setReuseAddress(true);
        s.bind(new InetSocketAddress(InetAddress.getByName(o.host()), o.port()), 64);
        server = s;
        Thread.ofPlatform().daemon().name("maincraft-bridge-accept").start(this::acceptLoop);
        return (InetSocketAddress) s.getLocalSocketAddress();
    }

    public int port() {
        ServerSocket s = server;
        return s == null ? -1 : s.getLocalPort();
    }

    public int rejected() {
        return rejected.get();
    }

    public int connectionCount() {
        return connections.size();
    }

    private void acceptLoop() {
        ServerSocket s = server;
        while (!closing) {
            Socket sock;
            try {
                sock = s.accept();
            } catch (IOException e) {
                if (closing || s.isClosed()) return;
                continue;
            }
            Thread.ofVirtual().name("maincraft-bridge-conn-" + seq.incrementAndGet()).start(() -> serve(sock));
        }
    }

    /** Заголовок HTTP-запроса. */
    record Request(String method, String target, Map<String, String> headers) {
        String header(String name) {
            return headers.get(name);
        }

        String path() {
            String t = target;
            if (t.startsWith("http://") || t.startsWith("https://")) {
                try {
                    String p = URI.create(t).getRawPath();
                    return p == null || p.isEmpty() ? "/" : p;
                } catch (IllegalArgumentException e) {
                    return t;
                }
            }
            int q = t.indexOf('?');
            return q >= 0 ? t.substring(0, q) : t;
        }
    }

    /** Разбор заголовка запроса (без пустой строки в конце) или null, если он испорчен. */
    static Request parseHead(String head) {
        String[] lines = head.split("\r\n", -1);
        String[] rl = lines[0].split(" ");
        if (rl.length != 3 || !rl[2].startsWith("HTTP/1.")) return null;
        Map<String, String> h = new LinkedHashMap<>();
        for (int i = 1; i < lines.length; i++) {
            String line = lines[i];
            int c = line.indexOf(':');
            if (c <= 0) return null;
            String name = line.substring(0, c).trim().toLowerCase(Locale.ROOT);
            String value = line.substring(c + 1).trim();
            h.merge(name, value, (a, b) -> a + ", " + b);
        }
        return new Request(rl[0], rl[1], h);
    }

    private void serve(Socket sock) {
        WsConnection conn = null;
        try {
            sock.setTcpNoDelay(true);
            sock.setSoTimeout(o.handshakeTimeoutMs());
            InputStream in = sock.getInputStream();
            byte[] buf = new byte[MAX_HEAD];
            int n = 0;
            int end = -1;
            while (end < 0) {
                if (n == buf.length) {
                    respond(sock, 431, "Request Header Fields Too Large", "", null, null);
                    return;
                }
                int r = in.read(buf, n, buf.length - n);
                if (r < 0) {
                    sock.close();
                    return;
                }
                n += r;
                end = indexOfBlankLine(buf, n);
            }
            Request req = parseHead(new String(buf, 0, end, StandardCharsets.ISO_8859_1));
            byte[] rest = Arrays.copyOfRange(buf, end + 4, n);
            if (req == null) {
                respond(sock, 400, "Bad Request", "", null, null);
                return;
            }
            List<String> connTokens = new ArrayList<>();
            for (String t : String.valueOf(req.header("connection")).toLowerCase(Locale.ROOT).split(",")) connTokens.add(t.trim());
            boolean upgrade = req.header("upgrade") != null && connTokens.contains("upgrade");
            if (!upgrade) {
                if (req.method().equals("GET") && req.path().equals("/health")) {
                    respond(sock, 200, "OK", o.health().get(), "application/json", null);
                } else {
                    respond(sock, 426, "Upgrade Required", "WebSocket only\n", "text/plain", "Upgrade: websocket\r\n");
                }
                return;
            }
            if (!req.path().equals(o.path())) {
                refuse(sock, 404, "Not Found", null);
                return;
            }
            if (!req.method().equals("GET") || !"websocket".equalsIgnoreCase(req.header("upgrade"))) {
                refuse(sock, 400, "Bad Request", null);
                return;
            }
            if (!"13".equals(req.header("sec-websocket-version"))) {
                refuse(sock, 426, "Upgrade Required", "Sec-WebSocket-Version: 13\r\n");
                return;
            }
            String key = req.header("sec-websocket-key");
            if (!Frames.validKey(key)) {
                refuse(sock, 400, "Bad Request", null);
                return;
            }
            String origin = req.header("origin");
            if (!o.allowOrigins().isEmpty() && origin != null && !o.allowOrigins().contains(origin)) {
                refuse(sock, 403, "Forbidden", null);
                return;
            }
            WsConnection c = new WsConnection(sock, new WsConnection.Listener() {
                @Override
                public void onText(WsConnection x, String text) {
                    handler.onText(x, text);
                }

                @Override
                public void onClose(WsConnection x, int code, String reason, boolean wasClean) {
                    connections.remove(x);
                    handler.onClose(x, code, reason, wasClean);
                }
            }, timers, o.maxMessage(), o.closeTimeoutMs(), o.maxBuffered());
            if (!admit(c)) {
                refuse(sock, 503, "Service Unavailable", null);
                return;
            }
            conn = c;
            OutputStream out = sock.getOutputStream();
            out.write(("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: "
                    + Frames.acceptKey(key) + "\r\n\r\n").getBytes(StandardCharsets.ISO_8859_1));
            out.flush();
            sock.setSoTimeout(0); // дальше живость проверяет протокол моста (ping/pong, 15 с тишины)
            handler.onOpen(c);
            c.startWriter(Thread.ofVirtual().name("maincraft-bridge-writer-" + seq.get()));
            c.readLoop(rest);
        } catch (IOException | RuntimeException e) {
            if (conn != null) connections.remove(conn); // место занято до ответа 101: сорвалось до чтения — вернуть
            try {
                sock.close();
            } catch (IOException ignored) {
                // уже закрыт
            }
        }
    }

    /**
     * Занять место до ответа 101. Проверка предела и учёт — под одним замком, иначе одновременные рукопожатия проходят
     * сверх maxConnections. Под тем же замком close() поднимает closing: принятое до остановки соединение он видит и
     * закрывает, остальным — 503.
     */
    private synchronized boolean admit(WsConnection c) {
        return !closing && connections.size() < o.maxConnections() && connections.add(c);
    }

    private static int indexOfBlankLine(byte[] b, int n) {
        for (int i = 3; i < n; i++) {
            if (b[i] == '\n' && b[i - 1] == '\r' && b[i - 2] == '\n' && b[i - 3] == '\r') return i - 3;
        }
        return -1;
    }

    private void refuse(Socket sock, int status, String text, String extra) throws IOException {
        rejected.incrementAndGet();
        respond(sock, status, text, "", null, extra);
    }

    private static void respond(Socket sock, int status, String text, String body, String contentType, String extra) throws IOException {
        byte[] b = body.getBytes(StandardCharsets.UTF_8);
        StringBuilder sb = new StringBuilder("HTTP/1.1 ").append(status).append(' ').append(text).append("\r\nConnection: close\r\n");
        if (contentType != null) sb.append("Content-Type: ").append(contentType).append("\r\n");
        sb.append("Content-Length: ").append(b.length).append("\r\n");
        if (extra != null) sb.append(extra);
        sb.append("\r\n");
        byte[] head = sb.toString().getBytes(StandardCharsets.ISO_8859_1);
        byte[] all = java.util.Arrays.copyOf(head, head.length + b.length); // одной записью: заголовки и тело в одном сегменте
        System.arraycopy(b, 0, all, head.length, b.length);
        try (sock) {
            OutputStream out = sock.getOutputStream();
            out.write(all);
            out.flush();
            sock.shutdownOutput();
        }
    }

    /** Закрыть все соединения кодом 1001 и перестать слушать; через closeTimeoutMs — разорвать оставшиеся. */
    @Override
    public void close() {
        synchronized (this) {
            closing = true;
        }
        ServerSocket s = server;
        if (s != null) {
            try {
                s.close();
            } catch (IOException ignored) {
                // уже закрыт
            }
        }
        for (WsConnection c : connections) c.close(1001, "сервер останавливается");
        long deadline = System.nanoTime() + o.closeTimeoutMs() * 1_000_000L;
        while (!connections.isEmpty() && System.nanoTime() < deadline) {
            try {
                Thread.sleep(10);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                break;
            }
        }
        for (WsConnection c : connections) c.forceClose();
        timers.shutdownNow();
    }
}
