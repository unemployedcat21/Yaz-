package az.yazi.app.bubble;

import android.content.Context;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * On-device checker for the cross-app bubble.
 *
 * Why a Java port instead of reusing the JS engine in a headless WebView:
 * ES modules do not load reliably from file:// in a service context, and
 * Capacitor's local server does not exist outside the app activity. This
 * port reads the exact same generated dictionary asset
 * (assets/public/dict/az-compact.txt, front-coded) and implements the
 * same core: known-word check, special-letter restoration (incl. sh=ş),
 * frequency-ranked edit-distance suggestions, name protection, plus a
 * small punctuation/repeated-word subset. No server, no internet; text
 * never leaves the device.
 */
public class OnDeviceChecker {

    public static class Issue {
        public final int start;
        public final int end;
        public final String original;
        public final String replacement; // may be null (warning only)
        public final String type; // spelling | punctuation | style
        public final String explanationAz;

        Issue(int start, int end, String original, String replacement,
              String type, String explanationAz) {
            this.start = start;
            this.end = end;
            this.original = original;
            this.replacement = replacement;
            this.type = type;
            this.explanationAz = explanationAz;
        }
    }

    private String[] words = new String[0];
    private byte[] buckets = new byte[0];
    private volatile boolean loaded = false;

    private static final Set<String> SUFFIXES = new HashSet<>(Arrays.asList(
        "lar", "lər", "da", "də", "dan", "dən", "a", "ə", "ı", "i", "u", "ü",
        "sı", "si", "su", "sü", "m", "n", "k", "mız", "miz", "nız", "niz",
        "ım", "im", "um", "üm", "ın", "in", "un", "ün", "dır", "dir", "dur",
        "dür", "tır", "tir", "mış", "miş", "muş", "müş", "acaq", "əcək",
        "araq", "ərək", "ıb", "ib", "ub", "üb", "anda", "əndə", "arkən",
        "ərkən", "lıq", "lik", "luq", "lük", "çı", "çi", "çu", "çü",
        "sız", "siz", "suz", "süz", "lı", "li", "lu", "lü", "laş", "ləş"
    ));

    public boolean isLoaded() {
        return loaded;
    }

    public int size() {
        return words.length;
    }

    /** Load the compact dictionary asset. Call off the main thread. */
    public synchronized void load(Context context) {
        if (loaded) return;
        List<String> list = new ArrayList<>(160000);
        List<Byte> freq = new ArrayList<>(160000);
        try (InputStream in = context.getAssets().open("public/dict/az-compact.txt");
             BufferedReader reader = new BufferedReader(
                 new InputStreamReader(in, StandardCharsets.UTF_8))) {
            String prev = "";
            String line;
            while ((line = reader.readLine()) != null) {
                if (line.isEmpty() || line.charAt(0) == '#') continue;
                int p = Character.digit(line.charAt(0), 36);
                int bucket = line.length() > 1 ? line.charAt(1) - '0' : 0;
                if (p < 0 || p > prev.length() || line.length() < 2) continue;
                String word = prev.substring(0, p) + line.substring(2);
                if (!word.isEmpty() && !word.equals(prev)) {
                    list.add(word);
                    freq.add((byte) Math.max(0, Math.min(9, bucket)));
                }
                prev = word;
            }
        } catch (Exception e) {
            // Dictionary missing: checker stays unloaded, bubble shows
            // punctuation only and the app status screen reports it.
            return;
        }
        words = list.toArray(new String[0]);
        buckets = new byte[freq.size()];
        for (int i = 0; i < freq.size(); i++) buckets[i] = freq.get(i);
        loaded = words.length > 0;
    }

    static String azLower(String s) {
        StringBuilder out = new StringBuilder(s.length());
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == 'İ') out.append('i');
            else if (c == 'I') out.append('ı');
            else out.append(Character.toLowerCase(c));
        }
        return out.toString();
    }

    private int indexOf(String key) {
        int lo = 0;
        int hi = words.length;
        while (lo < hi) {
            int mid = (lo + hi) >>> 1;
            if (words[mid].compareTo(key) < 0) lo = mid + 1;
            else hi = mid;
        }
        return lo < words.length && words[lo].equals(key) ? lo : -1;
    }

    public boolean knows(String word) {
        return indexOf(azLower(word)) >= 0;
    }

    private boolean knowsWithSuffix(String lower) {
        if (indexOf(lower) >= 0) return true;
        for (String suffix : SUFFIXES) {
            if (lower.length() > suffix.length() + 2 && lower.endsWith(suffix)) {
                String stem = lower.substring(0, lower.length() - suffix.length());
                if (indexOf(stem) >= 0) return true;
            }
        }
        return false;
    }

    /** Special-letter restoration: mekteb -> məktəb, gorushdum -> görüşdüm. */
    private String restore(String lower) {
        String digraph = lower
            .replace("sh", "ş").replace("ch", "ç").replace("gh", "ğ");
        if (!digraph.equals(lower) && knowsWithSuffix(digraph)) return digraph;
        // Bounded variant search over plain-letter substitutions.
        char[][] subs = {
            {'e', 'ə'}, {'o', 'ö'}, {'u', 'ü'}, {'g', 'ğ'},
            {'s', 'ş'}, {'c', 'ç'}, {'i', 'ı'},
        };
        List<String> frontier = new ArrayList<>();
        frontier.add(digraph);
        Set<String> seen = new HashSet<>();
        seen.add(digraph);
        for (int depth = 0; depth < 4; depth++) {
            List<String> next = new ArrayList<>();
            for (String candidate : frontier) {
                for (int i = 0; i < candidate.length(); i++) {
                    for (char[] sub : subs) {
                        if (candidate.charAt(i) != sub[0]) continue;
                        String variant = candidate.substring(0, i) + sub[1]
                            + candidate.substring(i + 1);
                        if (!seen.add(variant)) continue;
                        if (knowsWithSuffix(variant)) return variant;
                        next.add(variant);
                        if (seen.size() > 4000) return null;
                    }
                }
            }
            frontier = next;
            if (frontier.isEmpty()) break;
        }
        return null;
    }

    private static int editDistance(String a, String b, int cap) {
        int n = a.length();
        int m = b.length();
        if (Math.abs(n - m) > cap) return cap + 1;
        int[] prev = new int[m + 1];
        int[] cur = new int[m + 1];
        for (int j = 0; j <= m; j++) prev[j] = j;
        for (int i = 1; i <= n; i++) {
            cur[0] = i;
            int best = cur[0];
            for (int j = 1; j <= m; j++) {
                int cost = a.charAt(i - 1) == b.charAt(j - 1) ? 0 : 1;
                cur[j] = Math.min(
                    Math.min(prev[j] + 1, cur[j - 1] + 1),
                    prev[j - 1] + cost);
                // Adjacent transposition (kitabxna -> kitabxana style slips).
                if (i > 1 && j > 1
                    && a.charAt(i - 1) == b.charAt(j - 2)
                    && a.charAt(i - 2) == b.charAt(j - 1)) {
                    cur[j] = Math.min(cur[j], prev[j - 2] + 1);
                }
                best = Math.min(best, cur[j]);
            }
            if (best > cap) return cap + 1;
            int[] tmp = prev; prev = cur; cur = tmp;
        }
        return prev[m];
    }

    private String suggest(String lower) {
        int cap = lower.length() <= 4 ? 1 : 2;
        String best = null;
        int bestDist = cap + 1;
        int bestBucket = -1;
        for (int i = 0; i < words.length; i++) {
            String w = words[i];
            if (Math.abs(w.length() - lower.length()) > cap) continue;
            int d = editDistance(lower, w, cap);
            if (d > cap) continue;
            int bucket = buckets[i];
            if (d < bestDist || (d == bestDist && bucket > bestBucket)) {
                best = w;
                bestDist = d;
                bestBucket = bucket;
                if (d == 1 && bucket >= 8) break;
            }
        }
        return best;
    }

    private static boolean isWordChar(char c) {
        return Character.isLetter(c);
    }

    private static String matchCase(String original, String replacement) {
        if (replacement == null || original.isEmpty()) return replacement;
        if (Character.isUpperCase(original.charAt(0))) {
            char first = replacement.charAt(0);
            char upper = first == 'i' ? 'İ' : first == 'ı' ? 'I'
                : Character.toUpperCase(first);
            return upper + replacement.substring(1);
        }
        return replacement;
    }

    /** Check a whole field text. Safe to call from a background thread. */
    public List<Issue> check(String text) {
        List<Issue> issues = new ArrayList<>();
        if (text == null || text.trim().isEmpty()) return issues;

        // Punctuation subset (same spirit as the JS rules layer).
        for (int i = 1; i < text.length(); i++) {
            char c = text.charAt(i);
            if ((c == ',' || c == '.' || c == '!' || c == '?' || c == ';' || c == ':')
                && text.charAt(i - 1) == ' ') {
                int start = i - 1;
                while (start > 0 && text.charAt(start - 1) == ' ') start--;
                issues.add(new Issue(start, i + 1, text.substring(start, i + 1),
                    String.valueOf(c), "punctuation",
                    "Durğu işarəsindən əvvəl boşluq olmamalıdır."));
            }
        }
        String trimmed = text.trim();
        if (trimmed.length() > 2) {
            char last = trimmed.charAt(trimmed.length() - 1);
            if (Character.isLetter(last)) {
                int end = text.lastIndexOf(trimmed) + trimmed.length();
                issues.add(new Issue(end, end, "", ".", "punctuation",
                    "Cümlənin sonunda nöqtə olmalıdır."));
            }
        }

        // Words: spelling + repeated word.
        String prevWord = null;
        int prevStart = -1;
        int unknowns = 0;
        int i = 0;
        while (i < text.length()) {
            if (!isWordChar(text.charAt(i))) { i++; continue; }
            int start = i;
            while (i < text.length()
                && (isWordChar(text.charAt(i))
                    || ((text.charAt(i) == '\'' || text.charAt(i) == '-')
                        && i + 1 < text.length() && isWordChar(text.charAt(i + 1))))) {
                i++;
            }
            String word = text.substring(start, i);
            String lower = azLower(word);

            if (lower.equals(prevWord) && prevStart >= 0
                && !lower.equals("yavaş") && !lower.equals("bir")) {
                issues.add(new Issue(prevStart, i, text.substring(prevStart, i),
                    word, "style", "Eyni söz iki dəfə yazılıb."));
            }
            prevWord = lower;
            prevStart = start;

            if (!loaded || word.length() < 3 || unknowns >= 20) continue;
            if (knowsWithSuffix(lower)) continue;

            String restored = restore(lower);
            if (restored != null) {
                issues.add(new Issue(start, i, word, matchCase(word, restored),
                    "spelling",
                    "Xüsusi hərflər olmadan yazılıb. Bərpa edilmiş variant təklif olunur."));
                unknowns++;
                continue;
            }
            // Capitalised unknown: probably a name — never flag it.
            if (Character.isUpperCase(word.charAt(0))) continue;
            String suggestion = suggest(lower);
            if (suggestion != null) {
                issues.add(new Issue(start, i, word, matchCase(word, suggestion),
                    "spelling",
                    "Bu söz lüğətdə yoxdur. Yaxın variant təklif olunur."));
                unknowns++;
            }
        }

        issues.sort(Comparator.comparingInt(a -> a.start));
        return issues;
    }
}
