package maincraft.bridge.ws;

import java.io.BufferedOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Соединение после рукопожатия, как WsConnection в ws-server.js: send, close, bufferedAmount, ping → pong,
 * закрытие по RFC 6455 (ждём ответный кадр закрытия, потом рвём сами; не дождались за closeTimeoutMs — рвём).
 *
 * Потоки: читатель (виртуальный поток соединения) разбирает кадры и зовёт слушателя; писатель (свой виртуальный
 * поток) пишет очередь кадров в сокет. send() и close() можно звать из любого потока — в плагине это главный поток
 * сервера, который никогда не блокируется на сети. bufferedAmount — байты в очереди, ещё не отданные сокету.
 */
public final class WsConnection {
    /** События соединения; зовутся из потока-читателя. */
    public interface Listener {
        void onText(WsConnection c, String text);

        void onClose(WsConnection c, int code, String reason, boolean wasClean);
    }

    public static final int OPEN = 1;
    public static final int CLOSING = 2;
    public static final int CLOSED = 3;
    private static final byte[] STOP = new byte[0];

    private final Socket socket;
    private final Listener listener;
    private final ScheduledExecutorService timers;
    private final long closeTimeoutMs;
    private final long maxBuffered;
    private final String remoteAddress;
    private final LinkedBlockingQueue<byte[]> queue = new LinkedBlockingQueue<>();
    private final AtomicLong buffered = new AtomicLong();
    private final AtomicInteger state = new AtomicInteger(OPEN);
    private final AtomicBoolean sentClose = new AtomicBoolean();
    private final AtomicBoolean finished = new AtomicBoolean();
    private final CountDownLatch peerClose = new CountDownLatch(1);
    private final Frames.Parser parser;
    private final AtomicLong bytesOut = new AtomicLong();
    private final AtomicLong framesOut = new AtomicLong();
    private volatile Integer closeCode;
    private volatile String closeReason = "";

    WsConnection(Socket socket, Listener listener, ScheduledExecutorService timers, int maxMessage, long closeTimeoutMs, long maxBuffered) {
        this.socket = socket;
        this.listener = listener;
        this.timers = timers;
        this.closeTimeoutMs = closeTimeoutMs;
        this.maxBuffered = maxBuffered;
        this.remoteAddress = socket.getInetAddress() == null ? null : socket.getInetAddress().getHostAddress();
        this.parser = new Frames.Parser(maxMessage, true, new Frames.Handler() {
            @Override
            public void onText(String text) {
                if (state.get() == OPEN) listener.onText(WsConnection.this, text);
            }

            @Override
            public void onBinary(byte[] data) {
                close(1003, "только текст");
            }

            @Override
            public void onPing(byte[] payload) {
                if (!sentClose.get()) enqueue(Frames.encode(Frames.OP_PONG, payload));
            }

            @Override
            public void onClose(Integer code, String reason) {
                closeCode = code == null ? 1005 : code;
                closeReason = reason;
                peerClose.countDown();
                state.compareAndSet(OPEN, CLOSING);
                sendClose(code == null ? 1000 : code, "");
                scheduleForceClose();
            }

            @Override
            public void onError(int code, String reason) {
                close(code, reason);
            }
        });
    }

    public int readyState() {
        return state.get();
    }

    /** Байт в очереди на отправку (как bufferedAmount у браузерного WebSocket). */
    public long bufferedAmount() {
        return buffered.get();
    }

    public String remoteAddress() {
        return remoteAddress;
    }

    public long bytesOut() {
        return bytesOut.get();
    }

    public long framesOut() {
        return framesOut.get();
    }

    /** Текстовое сообщение; false — соединение уже закрывается. */
    public boolean send(String text) {
        if (state.get() != OPEN) return false;
        long b = enqueue(Frames.encode(Frames.OP_TEXT, text.getBytes(StandardCharsets.UTF_8)));
        // клиент не читает совсем: хаб уже не шлёт ему delta, но остальные каналы копились бы без предела
        if (b > maxBuffered) close(1008, "клиент не успевает читать");
        return true;
    }

    public void close(int code, String reason) {
        if (!state.compareAndSet(OPEN, CLOSING)) return;
        if (closeCode == null) {
            closeCode = code;
            closeReason = reason == null ? "" : reason;
        }
        sendClose(Frames.validCloseCode(code) ? code : 1000, reason);
        scheduleForceClose();
    }

    private void sendClose(int code, String reason) {
        if (!sentClose.compareAndSet(false, true)) return;
        enqueue(Frames.encode(Frames.OP_CLOSE, Frames.closePayload(code, reason)));
    }

    private long enqueue(byte[] frame) {
        long b = buffered.addAndGet(frame.length);
        queue.offer(frame);
        return b;
    }

    private void scheduleForceClose() {
        try {
            timers.schedule(this::forceClose, closeTimeoutMs, TimeUnit.MILLISECONDS);
        } catch (RuntimeException e) {
            forceClose(); // планировщик уже остановлен (сервер закрывается)
        }
    }

    /** Разорвать TCP без ожидания (истёк срок закрытия, сервер останавливается). */
    void forceClose() {
        try {
            socket.close();
        } catch (IOException e) {
            // уже закрыт
        }
    }

    /** Поток-писатель: кадры по порядку; после своего кадра закрытия ждём ответный и закрываем сокет. */
    void startWriter(Thread.Builder builder) {
        builder.start(this::writeLoop);
    }

    private void writeLoop() {
        try {
            OutputStream out = new BufferedOutputStream(socket.getOutputStream(), 64 * 1024);
            for (;;) {
                byte[] f = queue.take();
                if (f == STOP) break;
                out.write(f);
                bytesOut.addAndGet(f.length);
                framesOut.incrementAndGet();
                boolean close = (f[0] & 0x0F) == Frames.OP_CLOSE;
                if (close || queue.isEmpty()) out.flush();
                buffered.addAndGet(-f.length);
                if (close) {
                    peerClose.await(closeTimeoutMs, TimeUnit.MILLISECONDS);
                    break;
                }
            }
        } catch (IOException | InterruptedException e) {
            // собеседник пропал или сокет закрыт: читатель завершит соединение
        } finally {
            forceClose();
        }
    }

    /** Поток-читатель (вызывается в потоке соединения после рукопожатия): до конца соединения. */
    void readLoop(byte[] head) {
        try {
            if (head.length > 0) parser.push(head, 0, head.length);
            InputStream in = socket.getInputStream();
            byte[] b = new byte[16 * 1024];
            for (;;) {
                int n = in.read(b);
                if (n < 0) break;
                // после ошибки разбора читаем и выбрасываем, пока писатель закрывает соединение
                if (!parser.dead()) parser.push(b, 0, n);
            }
        } catch (IOException e) {
            // разрыв
        } finally {
            finish();
        }
    }

    private void finish() {
        if (!finished.compareAndSet(false, true)) return;
        state.set(CLOSED);
        queue.offer(STOP);
        scheduleForceClose();
        Integer code = closeCode;
        listener.onClose(this, code == null ? 1006 : code, closeReason, code != null);
    }
}
