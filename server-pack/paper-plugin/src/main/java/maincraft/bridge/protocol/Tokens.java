package maincraft.bridge.protocol;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.util.Base64;
import java.util.regex.Pattern;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * Токены моста: base64url(JSON {role, exp[, sub][, jti]}) + "." + base64url(HMAC-SHA256(секрет, первая часть)).
 * Тот же формат выпускает и проверяет modules/bridge/src/token.js; эталонные векторы — в TokensTest.
 * jti (номер токена, 8–64 символа base64url) плагин только проверяет на формат: отзыв по нему и долгие токены
 * оверлея — у show-сервиса. Плагин принимает токены не дольше 24 ч, долгий токен оверлея здесь — too_long.
 */
public final class Tokens {
    private Tokens() {}

    public static final int MIN_SECRET_BYTES = 32;
    private static final long SKEW_SEC = 60;
    private static final Pattern B64URL = Pattern.compile("^[A-Za-z0-9_-]+$");
    private static final Pattern TOKEN_ID = Pattern.compile("^[A-Za-z0-9_-]{8,64}$");

    /** Итог проверки: ok и роль, либо причина отказа (malformed, bad_signature, expired, too_long, bad_role). */
    public record Result(boolean ok, String role, long exp, String sub, String reason) {
        static Result fail(String reason) {
            return new Result(false, null, 0, null, reason);
        }
    }

    public static void checkSecret(String secret) {
        if (secret == null || secret.getBytes(StandardCharsets.UTF_8).length < MIN_SECRET_BYTES) {
            throw new IllegalArgumentException("секрет моста должен быть не короче " + MIN_SECRET_BYTES + " байт");
        }
    }

    static byte[] hmac(String secret, String payload) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            return mac.doFinal(payload.getBytes(StandardCharsets.US_ASCII));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("HmacSHA256 недоступен", e);
        }
    }

    /** Выпуск (тесты и инструменты; владелец выпускает токены scripts/bridge-token.mjs). */
    public static String issue(String secret, String role, long exp, String sub, long nowSec) {
        checkSecret(secret);
        if (!Protocol.ROLES.containsKey(role)) throw new IllegalArgumentException("неизвестная роль " + role);
        if (exp <= nowSec) throw new IllegalArgumentException("exp должен быть в будущем");
        if (exp - nowSec > Protocol.TOKEN_MAX_TTL_SEC) throw new IllegalArgumentException("срок токена больше 24 ч");
        JsonObject claims = new JsonObject();
        claims.addProperty("role", role);
        claims.addProperty("exp", exp);
        if (sub != null) claims.addProperty("sub", sub);
        String payload = Base64.getUrlEncoder().withoutPadding().encodeToString(claims.toString().getBytes(StandardCharsets.UTF_8));
        return payload + "." + Base64.getUrlEncoder().withoutPadding().encodeToString(hmac(secret, payload));
    }

    public static Result verify(String secret, String token, long nowSec) {
        checkSecret(secret);
        if (token == null || token.length() > 1024) return Result.fail("malformed");
        int dot = token.indexOf('.');
        if (dot <= 0 || dot != token.lastIndexOf('.')) return Result.fail("malformed");
        String payload = token.substring(0, dot);
        String sig = token.substring(dot + 1);
        if (!B64URL.matcher(payload).matches() || !B64URL.matcher(sig).matches()) return Result.fail("malformed");
        byte[] got;
        try {
            got = Base64.getUrlDecoder().decode(sig);
        } catch (IllegalArgumentException e) {
            return Result.fail("bad_signature"); // как в token.js: подпись не той длины — не та подпись
        }
        if (!MessageDigest.isEqual(got, hmac(secret, payload))) return Result.fail("bad_signature");
        JsonObject claims;
        try {
            JsonElement el = Json.parse(new String(Base64.getUrlDecoder().decode(payload), StandardCharsets.UTF_8));
            if (!el.isJsonObject()) return Result.fail("malformed");
            claims = el.getAsJsonObject();
        } catch (RuntimeException e) {
            return Result.fail("malformed");
        }
        Long exp = Json.integer(claims.get("exp"));
        if (exp == null) return Result.fail("malformed");
        JsonElement jtiEl = claims.get("jti");
        if (jtiEl != null && !(jtiEl.isJsonPrimitive() && jtiEl.getAsJsonPrimitive().isString() && TOKEN_ID.matcher(jtiEl.getAsString()).matches())) {
            return Result.fail("malformed");
        }
        JsonElement roleEl = claims.get("role");
        String role = roleEl != null && roleEl.isJsonPrimitive() && roleEl.getAsJsonPrimitive().isString() ? roleEl.getAsString() : null;
        if (role == null || !Protocol.ROLES.containsKey(role)) return Result.fail("bad_role");
        if (exp <= nowSec) return Result.fail("expired");
        if (exp - nowSec > Protocol.TOKEN_MAX_TTL_SEC + SKEW_SEC) return Result.fail("too_long");
        JsonElement subEl = claims.get("sub");
        String sub = subEl != null && subEl.isJsonPrimitive() ? subEl.getAsString() : null;
        return new Result(true, role, exp, sub, null);
    }
}
