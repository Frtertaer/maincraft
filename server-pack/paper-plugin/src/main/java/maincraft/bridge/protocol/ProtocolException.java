package maincraft.bridge.protocol;

/** Ошибка протокола с кодом, как ProtocolError в protocol.js: bad_json, bad_envelope, bad_version, bad_type, too_big… */
public final class ProtocolException extends RuntimeException {
    private static final long serialVersionUID = 1L;

    private final String code;

    public ProtocolException(String code) {
        this(code, code);
    }

    public ProtocolException(String code, String message) {
        super(message);
        this.code = code;
    }

    public String code() {
        return code;
    }
}
