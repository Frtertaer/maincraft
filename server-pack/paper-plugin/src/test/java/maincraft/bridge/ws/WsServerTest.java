package maincraft.bridge.ws;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.net.Socket;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.WebSocket;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** Сервер на настоящих сокетах: рукопожатие и отказы как у ws-server.js, обмен с клиентом WebSocket из JDK. */
class WsServerTest {
    WsServer server;
    int port;
    final List<String> events = new CopyOnWriteArrayList<>();

    @BeforeEach
    void start() throws IOException {
        server = new WsServer(WsServer.Options.of("127.0.0.1", 0, "/bridge").withHealth(() -> "{\"ok\":true,\"x\":1}").withMaxConnections(3),
                new WsServer.Handler() {
                    @Override
                    public void onOpen(WsConnection c) {
                        events.add("open");
                    }

                    @Override
                    public void onText(WsConnection c, String text) {
                        events.add("text:" + text);
                        if (text.equals("close-me")) c.close(4401, "unauthorized");
                        else if (text.startsWith("big:")) c.send("y".repeat(Integer.parseInt(text.substring(4))));
                        else c.send("echo:" + text);
                    }

                    @Override
                    public void onClose(WsConnection c, int code, String reason, boolean wasClean) {
                        events.add("close:" + code);
                    }
                });
        port = server.start().getPort();
    }

    @AfterEach
    void stop() {
        server.close();
    }

    static String raw(int port, String request) throws IOException {
        try (Socket s = new Socket("127.0.0.1", port)) {
            s.setSoTimeout(3000);
            s.getOutputStream().write(request.getBytes(StandardCharsets.ISO_8859_1));
            s.getOutputStream().flush();
            // ответ может прийти несколькими сегментами: читаем до конца заголовков и тела (Content-Length) или до EOF
            java.io.ByteArrayOutputStream acc = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            for (;;) {
                int n = s.getInputStream().read(buf);
                if (n < 0) break;
                acc.write(buf, 0, n);
                String r = acc.toString(StandardCharsets.ISO_8859_1);
                int end = r.indexOf("\r\n\r\n");
                if (end < 0) continue;
                java.util.regex.Matcher m = java.util.regex.Pattern.compile("(?im)^Content-Length: (\\d+)").matcher(r.substring(0, end));
                if (!m.find() || r.length() - end - 4 >= Integer.parseInt(m.group(1))) break;
            }
            return acc.toString(StandardCharsets.ISO_8859_1);
        }
    }

    static String upgrade(String path, String extra) {
        return "GET " + path + " HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: keep-alive, Upgrade\r\n"
                + "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" + extra + "\r\n";
    }

    @Test
    void handshakeAndRefusalsLikeNodeServer() throws IOException {
        String health = raw(port, "GET /health HTTP/1.1\r\nHost: x\r\n\r\n");
        assertTrue(health.startsWith("HTTP/1.1 200 OK"), health);
        assertTrue(health.endsWith("{\"ok\":true,\"x\":1}"), health);
        assertTrue(raw(port, "GET / HTTP/1.1\r\nHost: x\r\n\r\n").startsWith("HTTP/1.1 426"), "обычный HTTP — 426");
        assertTrue(raw(port, upgrade("/other", "Sec-WebSocket-Version: 13\r\n")).startsWith("HTTP/1.1 404"));
        assertTrue(raw(port, "GET /bridge HTTP/1.1\r\nHost: x\r\nUpgrade: h2c\r\nConnection: Upgrade\r\n\r\n").startsWith("HTTP/1.1 400"));
        String v8 = raw(port, upgrade("/bridge", "Sec-WebSocket-Version: 8\r\n"));
        assertTrue(v8.startsWith("HTTP/1.1 426") && v8.contains("Sec-WebSocket-Version: 13"), v8);
        assertTrue(raw(port, upgrade("/bridge", "Sec-WebSocket-Version: 13\r\n").replace("dGhlIHNhbXBsZSBub25jZQ==", "short")).startsWith("HTTP/1.1 400"));
        assertTrue(raw(port, "garbage\r\n\r\n").startsWith("HTTP/1.1 400"));
        assertEquals(4, server.rejected(), "отказы рукопожатия WebSocket: 404, 400, 426, 400");
        String ok = raw(port, upgrade("/bridge?x=1", "Sec-WebSocket-Version: 13\r\n"));
        assertTrue(ok.startsWith("HTTP/1.1 101 Switching Protocols"), ok);
        assertTrue(ok.contains("Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n"), ok);
    }

    @Test
    void originListAndConnectionLimit() throws Exception {
        WsServer guarded = new WsServer(WsServer.Options.of("127.0.0.1", 0, "/bridge").withOrigins(List.of("https://app.example")).withMaxConnections(1),
                new WsServer.Handler() {
                    @Override
                    public void onOpen(WsConnection c) {}

                    @Override
                    public void onText(WsConnection c, String text) {}

                    @Override
                    public void onClose(WsConnection c, int code, String reason, boolean wasClean) {}
                });
        int p = guarded.start().getPort();
        try {
            assertTrue(raw(p, upgrade("/bridge", "Sec-WebSocket-Version: 13\r\nOrigin: https://evil.example\r\n")).startsWith("HTTP/1.1 403"));
            try (Socket held = new Socket("127.0.0.1", p)) {
                held.getOutputStream().write(upgrade("/bridge", "Sec-WebSocket-Version: 13\r\nOrigin: https://app.example\r\n").getBytes(StandardCharsets.ISO_8859_1));
                byte[] b = new byte[256];
                int n = held.getInputStream().read(b);
                assertTrue(new String(b, 0, n, StandardCharsets.ISO_8859_1).startsWith("HTTP/1.1 101"));
                assertTrue(raw(p, upgrade("/bridge", "Sec-WebSocket-Version: 13\r\n")).startsWith("HTTP/1.1 503"), "больше maxConnections");
            }
        } finally {
            guarded.close();
        }
    }

    /**
     * Соединённые сокеты, которые шлют рукопожатие разом; ответ — первая строка каждого. untilClosed — ждать ещё и
     * конца потока: сервер должен закрыть соединение сам.
     */
    static List<String> burst(int port, int n, boolean untilClosed, Runnable onStart) throws Exception {
        CountDownLatch go = new CountDownLatch(1);
        List<CompletableFuture<String>> answers = new ArrayList<>();
        List<Socket> sockets = new CopyOnWriteArrayList<>();
        try {
            for (int i = 0; i < n; i++) {
                Socket s = new Socket("127.0.0.1", port);
                s.setSoTimeout(5000);
                sockets.add(s);
                CompletableFuture<String> f = new CompletableFuture<>();
                answers.add(f);
                Thread.ofVirtual().start(() -> {
                    try {
                        go.await();
                        s.getOutputStream().write(upgrade("/bridge", "Sec-WebSocket-Version: 13\r\n").getBytes(StandardCharsets.ISO_8859_1));
                        byte[] b = new byte[256];
                        int k = s.getInputStream().read(b);
                        while (untilClosed && s.getInputStream().read() >= 0) Thread.onSpinWait();
                        f.complete(k < 0 ? "" : new String(b, 0, k, StandardCharsets.ISO_8859_1).split("\r\n", 2)[0]);
                    } catch (IOException | InterruptedException e) {
                        f.complete("разрыв: " + e.getMessage());
                    }
                });
            }
            go.countDown();
            onStart.run();
            List<String> out = new ArrayList<>();
            for (CompletableFuture<String> f : answers) out.add(f.get(10, TimeUnit.SECONDS));
            return out;
        } finally {
            for (Socket s : sockets) s.close();
        }
    }

    @Test
    void connectionLimitHoldsForSimultaneousHandshakes() throws Exception {
        for (int round = 0; round < 10; round++) {
            List<String> answers = burst(port, 40, false, () -> {});
            assertEquals(3, answers.stream().filter(a -> a.startsWith("HTTP/1.1 101")).count(), "раунд " + round + ": принято ровно maxConnections " + answers);
            assertEquals(37, answers.stream().filter(a -> a.startsWith("HTTP/1.1 503")).count(), "раунд " + round + ": остальным — 503 " + answers);
            waitFor(() -> server.connectionCount() == 0);
        }
    }

    @Test
    void stopDuringHandshakesLeavesNoOpenConnection() throws Exception {
        for (int round = 0; round < 10; round++) {
            WsServer s = new WsServer(new WsServer.Options("127.0.0.1", 0, "/bridge", 1 << 20, List.of(), () -> "{}", 100, 200, 1 << 20, 5000),
                    new WsServer.Handler() {
                        @Override
                        public void onOpen(WsConnection c) {}

                        @Override
                        public void onText(WsConnection c, String text) {}

                        @Override
                        public void onClose(WsConnection c, int code, String reason, boolean wasClean) {}
                    });
            // клиенты не отвечают на кадр закрытия: сервер рвёт их сам через closeTimeoutMs, но ни одного не забывает
            List<String> answers = burst(s.start().getPort(), 40, true, s::close);
            assertTrue(answers.stream().noneMatch(a -> a.contains("timed out")), "раунд " + round + ": все соединения закрыты сервером " + answers);
            assertEquals(0, s.connectionCount());
        }
    }

    /** Клиент JDK: сообщения, pong, закрытие с кодом. */
    static final class Client implements WebSocket.Listener {
        final LinkedBlockingQueue<String> got = new LinkedBlockingQueue<>();
        final CompletableFuture<String> closed = new CompletableFuture<>();
        final CompletableFuture<Void> pong = new CompletableFuture<>();
        private final StringBuilder part = new StringBuilder();

        @Override
        public CompletionStage<?> onText(WebSocket ws, CharSequence data, boolean last) {
            part.append(data);
            if (last) {
                got.add(part.toString());
                part.setLength(0);
            }
            ws.request(1);
            return null;
        }

        @Override
        public CompletionStage<?> onPong(WebSocket ws, ByteBuffer message) {
            pong.complete(null);
            ws.request(1);
            return null;
        }

        @Override
        public CompletionStage<?> onClose(WebSocket ws, int code, String reason) {
            closed.complete(code + ":" + reason);
            return null;
        }
    }

    WebSocket connect(Client c) throws Exception {
        return HttpClient.newHttpClient().newWebSocketBuilder().buildAsync(URI.create("ws://127.0.0.1:" + port + "/bridge"), c).get(5, TimeUnit.SECONDS);
    }

    @Test
    void textPingAndCloseWithRealClient() throws Exception {
        Client c = new Client();
        WebSocket ws = connect(c);
        ws.sendText("привет", true).get(2, TimeUnit.SECONDS);
        assertEquals("echo:привет", c.got.poll(3, TimeUnit.SECONDS));
        ws.sendText("big:200000", true).get(2, TimeUnit.SECONDS);
        String big = c.got.poll(3, TimeUnit.SECONDS);
        assertNotNull(big);
        assertEquals(200000, big.length(), "64-битная длина кадра от сервера");
        ws.sendPing(ByteBuffer.wrap(new byte[]{1, 2})).get(2, TimeUnit.SECONDS);
        c.pong.get(3, TimeUnit.SECONDS);
        ws.sendText("close-me", true).get(2, TimeUnit.SECONDS);
        assertEquals("4401:unauthorized", c.closed.get(3, TimeUnit.SECONDS));
        waitFor(() -> events.contains("close:4401"));
        assertEquals(List.of("open", "text:привет", "text:big:200000", "text:close-me", "close:4401"), events);

        Client d = new Client();
        WebSocket ws2 = connect(d);
        ws2.sendClose(1000, "bye").get(2, TimeUnit.SECONDS);
        waitFor(() -> events.contains("close:1000"));
        assertEquals("1000:", d.closed.get(3, TimeUnit.SECONDS));
        waitFor(() -> server.connectionCount() == 0);
    }

    @Test
    void serverStopClosesClientsWith1001() throws Exception {
        Client c = new Client();
        connect(c);
        waitFor(() -> server.connectionCount() == 1);
        server.close();
        assertTrue(c.closed.get(3, TimeUnit.SECONDS).startsWith("1001:"));
    }

    static void waitFor(java.util.function.BooleanSupplier cond) throws InterruptedException {
        long end = System.nanoTime() + 3_000_000_000L;
        while (!cond.getAsBoolean()) {
            if (System.nanoTime() > end) throw new AssertionError("не дождались");
            Thread.sleep(5);
        }
    }
}
