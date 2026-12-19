package app.tastytunes.mobile;

import java.text.Normalizer;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class RadioArtworkMatcher {
    private static final Pattern BRACKETED_LABEL = Pattern.compile(
        "^(.+?)\\s*(?:\\(([^()]*)\\)|\\[([^\\[\\]]*)\\])$"
    );
    private static final Pattern SEPARATED_LABEL = Pattern.compile("^(.+)\\s+[-–—]\\s+([^()\\[\\]]+)$");
    private static final Pattern VERSION_LABEL = Pattern.compile(
        "(?:(?:new|original|extended|club|radio|single|album|clean|explicit|digital|stereo|mono|\\d{4}) )*"
            + "(?:re ?mix(?:ed)?|re ?master(?:ed)?|edit|(?:club|radio|extended) mix)(?: \\d{4})?"
    );
    private static final Pattern FEATURE_CREDIT = Pattern.compile(
        "(?iu)(?:\\s+|\\s*[\\[(]\\s*)(?:feat\\.?|featuring|ft\\.?)\\s+(?=\\S)"
    );

    private RadioArtworkMatcher() {}

    static String baseTitle(String title) {
        String result = title.trim();
        while (!result.isEmpty()) {
            Matcher bracketed = BRACKETED_LABEL.matcher(result);
            Matcher separated = SEPARATED_LABEL.matcher(result);
            String prefix;
            String label;
            if (bracketed.matches()) {
                prefix = bracketed.group(1);
                label = bracketed.group(2) != null ? bracketed.group(2) : bracketed.group(3);
            } else if (separated.matches()) {
                prefix = separated.group(1);
                label = separated.group(2);
            } else {
                break;
            }
            if (!VERSION_LABEL.matcher(normalize(label)).matches() || normalize(prefix).isEmpty()) break;
            result = prefix.trim();
        }
        return result;
    }

    static String leadArtist(String artist) {
        Matcher featured = FEATURE_CREDIT.matcher(artist);
        return featured.find() ? artist.substring(0, featured.start()).trim() : artist.trim();
    }

    static boolean titleMatches(String expected, String actual) {
        String title = normalize(expected);
        return !title.isEmpty() && title.equals(normalize(actual));
    }

    // Full credits outrank a match where only one side names a featured artist.
    static int artistScore(String expected, String actual) {
        String expectedCredit = normalizeArtist(expected);
        String actualCredit = normalizeArtist(actual);
        if (expectedCredit.isEmpty() || actualCredit.isEmpty()) return 0;
        if (expectedCredit.equals(actualCredit)) return 2;
        String expectedLead = normalizeArtist(leadArtist(expected));
        String actualLead = normalizeArtist(leadArtist(actual));
        if (!expectedLead.equals(actualLead)) return 0;
        return expectedCredit.equals(expectedLead) || actualCredit.equals(actualLead) ? 1 : 0;
    }

    private static String normalizeArtist(String value) {
        return normalize(FEATURE_CREDIT.matcher(value).replaceAll(" featuring ").replace("&", " and "));
    }

    private static String normalize(String value) {
        String decomposed = Normalizer.normalize(value, Normalizer.Form.NFD);
        String latinFolded = decomposed.replaceAll("(?<=\\p{sc=Latin})\\p{M}+", "");
        return Normalizer.normalize(latinFolded, Normalizer.Form.NFC)
            .toLowerCase(Locale.ROOT)
            .replaceAll("['’ʼ]", "")
            .replaceAll("[^\\p{L}\\p{M}\\p{N}]+", " ")
            .trim();
    }
}
