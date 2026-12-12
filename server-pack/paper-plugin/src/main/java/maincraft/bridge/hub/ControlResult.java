package maincraft.bridge.hub;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonPrimitive;

import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;

/**
 * Итог команды control.*: {ok, reason, target?, data?, error?} — как normalizeResult в hub.js. reason у успеха
 * всегда null, у отказа — не пустой.
 */
public record ControlResult(boolean ok, String reason, JsonElement target, JsonElement data, String error) {
    public ControlResult {
        reason = ok ? null : (reason == null || reason.isEmpty() ? "failed" : reason);
    }

    public static ControlResult ok(String target) {
        return new ControlResult(true, null, target == null ? null : new JsonPrimitive(target), null, null);
    }

    public static ControlResult ok(String target, JsonElement data) {
        return new ControlResult(true, null, target == null ? null : new JsonPrimitive(target), data, null);
    }

    public static ControlResult fail(String reason) {
        return new ControlResult(false, reason, null, null, null);
    }

    public static ControlResult fail(String reason, String error) {
        return new ControlResult(false, reason, null, null, error);
    }

    /** Уже готовый итог для обработчика. */
    public CompletionStage<ControlResult> now() {
        return CompletableFuture.completedFuture(this);
    }

    /** d сообщения control.ack: {requestId, ok, reason, target?, data?, error?}. */
    public JsonObject ack(String requestId) {
        JsonObject o = new JsonObject();
        o.addProperty("requestId", requestId);
        o.addProperty("ok", ok);
        o.addProperty("reason", reason);
        if (target != null) o.add("target", target);
        if (data != null) o.add("data", data);
        if (error != null) o.addProperty("error", error);
        return o;
    }
}
