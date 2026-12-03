package ai.harness.remote;

import java.net.MalformedURLException;
import java.net.URL;
import java.util.Locale;
import java.util.regex.Pattern;

/** Native counterpart of src/lk/cto-notifications.ts; the WebView may be suspended. */
final class CtoSessionNotifications {
    enum Source { APPROVALS, CTO, ORDINARY }

    private static final Pattern JOB_ID = Pattern.compile("^job-[a-z0-9]", Pattern.CASE_INSENSITIVE);
    private static final Pattern CTO_TITLE = Pattern.compile("(?:^|[\\s·])cto\\s*·", Pattern.CASE_INSENSITIVE);
    private static final Pattern JOB_TITLE = Pattern.compile("(?:^|[\\s·])job-[a-f0-9]{8,}(?:$|[\\s·])", Pattern.CASE_INSENSITIVE);

    private CtoSessionNotifications() {}

    static Source source(String baseUrl, String id, String name, String savedName) {
        try {
            URL url = new URL(baseUrl);
            String host = url.getHost().toLowerCase(Locale.ROOT);
            if (host.endsWith(".")) host = host.substring(0, host.length() - 1);
            if ("100.113.127.95".equals(host) || "ax42".equals(host) || "ax42.tail833b45.ts.net".equals(host)) {
                switch (url.getPort()) {
                    case 5905: return Source.APPROVALS;
                    case 4903: case 5903: case 4904: case 5904: return Source.CTO;
                    case 4900: case 5900: case 4901: case 5901: case 4902: case 5902: case 4906: case 5906:
                        return Source.ORDINARY;
                    default: break;
                }
            }
        } catch (MalformedURLException ignored) {
            // An established machine may still identify its lane by name.
        }
        Source first = namedSource(id);
        if (first == null) first = namedSource(name);
        if (first == null) first = namedSource(savedName);
        return first == null ? Source.ORDINARY : first;
    }

    private static Source namedSource(String name) {
        if (name == null) return null;
        switch (name.trim().toLowerCase(Locale.ROOT)) {
            case "fleet": case "ops": return Source.CTO;
            case "server": case "server-account2": case "server-timed": case "company": return Source.ORDINARY;
            default: return null;
        }
    }

    static boolean mute(boolean notifyForCto, Source source, String id, String title, String origin, String directory) {
        if (notifyForCto || source == Source.APPROVALS) return false;
        if (source == Source.CTO || JOB_ID.matcher(id).find()) return true;
        if (title != null && (CTO_TITLE.matcher(title).find() || JOB_TITLE.matcher(title).find())) return true;
        if (directory != null && (directory.startsWith("/home/fleet/work/") || directory.startsWith("/home/opsbot/work/"))) return true;
        return namedSource(origin) == Source.CTO || origin != null && "cto".equalsIgnoreCase(origin.trim());
    }
}
