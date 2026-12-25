package io.github.nuttakulsv.mophid;

/** Everything that can go wrong, sorted by what you would do about it. */
public class MophIDException extends RuntimeException {
    public enum Code {
        /** The user cancelled. */
        DENIED,
        /** The callback does not belong to this login. */
        STATE,
        /** The code is wrong, used or expired: start again. */
        CODE,
        /** Logged in, but not registered as a health worker. */
        NOT_PROVIDER,
        /** A client ID, secret or address is wrong. */
        CONFIG,
        /** No answer, or one that makes no sense. */
        UNAVAILABLE
    }

    private final Code code;

    public MophIDException(Code code, String message) {
        this(code, message, null);
    }

    public MophIDException(Code code, String message, Throwable cause) {
        super(message, cause);
        this.code = code;
    }

    public Code code() {
        return code;
    }
}
