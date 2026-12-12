package maincraft.bridge.chaos;

import java.util.regex.Pattern;

/**
 * Текст от зрителей на сервере — те же правила, что sanitizeText/isSafeText/sanitizeName в
 * modules/character-engine/src/lines.js. Приложение уже чистит текст, сервер проверяет ещё раз: в чат и над мобом
 * попадает только то, что прошло фильтр (без ссылок, упоминаний, мата и разметки). Компоненты Adventure строятся
 * из обычного текста, без разбора MiniMessage и кодов §, так что форматирование подсунуть нельзя.
 */
public final class Names {
    private Names() {}

    private static final Pattern CONTROL = Pattern.compile("[\\x00-\\x1f\\x7f-\\x9f\\u2028\\u2029]");
    /** Устаревшие коды форматирования Minecraft («§c»): клиент рисует их даже в обычном тексте — убираются с буквой кода. */
    private static final Pattern LEGACY = Pattern.compile("§.?", Pattern.DOTALL);
    private static final Pattern INVISIBLE = Pattern.compile("[\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u206f\\ufeff]");
    private static final Pattern MARKUP = Pattern.compile("[*_`#~|<>\\[\\]{}\\\\]");
    private static final Pattern EDGES = Pattern.compile("^[\\s\"'«»„“”‘’—–-]+|[\\s\"'«»„“”‘’]+$");
    private static final Pattern SPACES = Pattern.compile("\\s+");
    private static final Pattern URL = Pattern.compile("(https?://|www\\.|\\b[a-z0-9-]+\\.(com|ru|net|org|io|gg|tv|me|shop|xyz)\\b)", Pattern.CASE_INSENSITIVE);
    private static final Pattern MENTION = Pattern.compile("(^|\\s)@\\w");
    private static final Pattern PROFANITY = Pattern.compile(
            "(?<!\\p{L})(?:(?:за|вы|на|у|по|от|до|про|раз|въ|съ|при)?[её]б[аеиоуыёл]|х[уy][йеёияю]|п[иi]зд|бл[яa]д|бля(?!\\p{L})|сук[аи]|муда[кч]|мудил|пид[оа]р|шлюх|залуп|д[оа]лб[оа][её]б)"
                    + "|\\b(?:fuck|shit|bitch|cunt|nigg|fag)",
            Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);
    private static final Pattern OUT_OF_ROLE = Pattern.compile(
            "(?<!\\p{L})ии(?!\\p{L})|нейросет|языков\\p{L}* модел|искусственн\\p{L}* интеллект"
                    + "|\\b(?:as an ai|language model|i am an ai|chatgpt|openai|claude|anthropic)\\b",
            Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);
    private static final Pattern NOT_NAME = Pattern.compile("[^\\p{L}\\p{N} _-]");

    /** Чистый текст не длиннее max (может быть пустым); небезопасный — пустая строка. */
    public static String clean(String text, int max) {
        String s = sanitize(text, max);
        return safe(s) ? s : "";
    }

    static String sanitize(String text, int max) {
        if (text == null) return "";
        String s = LEGACY.matcher(text).replaceAll("");
        s = INVISIBLE.matcher(s).replaceAll("");
        s = CONTROL.matcher(s).replaceAll(" ");
        s = MARKUP.matcher(s).replaceAll("");
        s = EDGES.matcher(s).replaceAll("");
        s = SPACES.matcher(s).replaceAll(" ").trim();
        return s.isEmpty() ? "" : clip(s, max);
    }

    static String clip(String s, int max) {
        if (s.length() <= max) return s;
        String cut = s.substring(0, max - 1);
        int sp = cut.lastIndexOf(' ');
        return (sp > max * 0.6 ? cut.substring(0, sp) : cut) + "…";
    }

    /** Можно ли показать на стриме: без ссылок, упоминаний, мата и выхода из роли. */
    public static boolean safe(String text) {
        if (text == null || text.isBlank()) return false;
        return !URL.matcher(text).find() && !MENTION.matcher(text).find() && !PROFANITY.matcher(text).find() && !OUT_OF_ROLE.matcher(text).find();
    }

    /**
     * Имя: буквы, цифры, пробел, дефис, подчёркивание; до 24 символов; null — нельзя. Ссылка или упоминание
     * в исходном тексте — сразу null: иначе «vk.com/x» после чистки точек и слэшей стал бы именем «vkcomx».
     */
    public static String sanitizeName(String name) {
        if (name == null) return null;
        if (URL.matcher(name).find() || MENTION.matcher(name).find()) return null;
        String s = LEGACY.matcher(name).replaceAll("");
        s = INVISIBLE.matcher(s).replaceAll("");
        s = CONTROL.matcher(s).replaceAll("");
        s = NOT_NAME.matcher(s).replaceAll("");
        s = SPACES.matcher(s).replaceAll(" ").trim();
        if (s.length() > 24) s = s.substring(0, 24).trim();
        return !s.isEmpty() && safe(s) ? s : null;
    }

    /** Имя немезиды: от зрителя, иначе ник донатера, иначе «Немезида» (как resolveArgs у режиссёра). */
    public static String name(String name, String donor) {
        String s = sanitizeName(name);
        if (s == null) s = sanitizeName(donor);
        return s == null ? "Немезида" : s;
    }
}
