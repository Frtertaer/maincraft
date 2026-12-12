package maincraft.bridge.hub;

import com.google.gson.JsonObject;

import java.util.concurrent.CompletionStage;

/**
 * Обработчик control.* (белый список типов задаёт хаб). Зовётся в главном потоке; итог — сразу
 * (ControlResult.now()) или позже. Не ответил за 5 с — клиент получает {ok:false, reason:"timeout"}.
 */
@FunctionalInterface
public interface ControlHandler {
    CompletionStage<ControlResult> handle(JsonObject d, String role, String sessionId) throws Exception;
}
