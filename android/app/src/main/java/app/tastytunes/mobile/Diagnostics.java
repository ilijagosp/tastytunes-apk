package app.tastytunes.mobile;

import android.content.Context;
import android.content.pm.PackageManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.os.Build;
import android.util.AtomicFile;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayDeque;
import java.util.Date;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TimeZone;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** A local log of fixed event codes. No frame payloads, exception text or artwork URLs. */
final class Diagnostics {
    private static final long RETENTION_MS = 7L * 24 * 60 * 60 * 1000;
    private static final int MAX_EVENTS = 50;
    private static final String PLAY_STATE =
        "(?:play|pause|stop|ready|not_ready|no_signal|buffering|connecting|unknown)";
    private static final String PLAYBACK =
        "(?:radio|tidal-connect|usb-library|other|unknown) / " + PLAY_STATE;
    private static final String CONNECTION =
        "connecting|connected|disconnected|reconnecting|error|off|expired|permission-denied";
    private static final String ARTWORK =
        "(?:station-logo|streamer-art|online-cover|online-artist|online-search|background-cache|vinyl) / "
            + "(?:found|loaded|cached|missing|failed|shown)";
    private static final Pattern FIRMWARE_VERSION = Pattern.compile(
        "(?:v?[0-9]{1,5}(?:\\.[0-9]{1,6}){1,3}(?:[a-z][0-9]{0,5})?"
            + "|v[0-9]{1,5}-[a-z]-[0-9]{1,6})",
        Pattern.CASE_INSENSITIVE
    );
    private static Diagnostics instance;

    private final Context context;
    private final AtomicFile file;
    private final ExecutorService disk = Executors.newSingleThreadExecutor();
    private final ArrayDeque<JSONObject> entries = new ArrayDeque<>();
    private final Map<String, String> current = new HashMap<>();
    private final Set<Network> wifiNetworks = new HashSet<>();

    static synchronized Diagnostics get(Context context) {
        if (instance == null) instance = new Diagnostics(context.getApplicationContext());
        return instance;
    }

    private Diagnostics(Context context) {
        this.context = context;
        file = new AtomicFile(new File(context.getNoBackupFilesDir(), "diagnostics.json"));
        disk.execute(this::restore);
        monitorWifi();
    }

    private void monitorWifi() {
        ConnectivityManager manager = context.getSystemService(ConnectivityManager.class);
        if (manager == null) return;
        try {
            synchronized (wifiNetworks) {
                for (Network network : manager.getAllNetworks()) {
                    NetworkCapabilities capabilities = manager.getNetworkCapabilities(network);
                    if (capabilities != null && capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI))
                        wifiNetworks.add(network);
                }
                recordWifi();
                manager.registerNetworkCallback(
                    new NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build(),
                    new ConnectivityManager.NetworkCallback() {
                        @Override public void onAvailable(Network network) {
                            synchronized (wifiNetworks) {
                                wifiNetworks.add(network);
                                recordWifi();
                            }
                        }

                        @Override public void onLost(Network network) {
                            synchronized (wifiNetworks) {
                                wifiNetworks.remove(network);
                                recordWifi();
                            }
                        }
                    }
                );
            }
        } catch (RuntimeException ignored) {
            record("Wi-Fi", "unavailable");
        }
    }

    private void recordWifi() {
        record("Wi-Fi", wifiNetworks.isEmpty() ? "not connected" : "connected");
    }

    static String playerState(String state) {
        return state != null && state.matches(PLAY_STATE) ? state : "unknown";
    }

    void recordScreen(String field, String value, Integer elapsedMs) {
        switch (field) {
            case "connection": record("Screen connection", value, elapsedMs); break;
            case "resync": record("Screen resync", value, elapsedMs); break;
            case "playback": record("Screen playback", value, elapsedMs); break;
            case "control": record("Screen control", value, elapsedMs); break;
            case "wake": record("Screen wake", value, elapsedMs); break;
            case "artwork": record("Screen artwork", value, elapsedMs); break;
            default: break;
        }
    }

    void record(String category, String value) {
        record(category, value, null);
    }

    void record(String category, String value, Integer elapsedMs) {
        if (value == null || !allowed(category, value)) return;
        final long at = System.currentTimeMillis();
        disk.execute(() -> {
            if (value.equals(current.put(category, value)) && isStatus(category)) return;
            JSONObjectSafe event = new JSONObjectSafe()
                .putSafe("at", at).putSafe("category", category).putSafe("value", value);
            if (elapsedMs != null && elapsedMs >= 0 && elapsedMs <= 300000)
                event.putSafe("ms", elapsedMs);
            entries.addLast(event);
            prune();
            persist();
        });
    }

    private static boolean allowed(String category, String value) {
        if (value.length() > 64) return false;
        switch (category) {
            case "Wi-Fi": return value.matches("connected|not connected|unavailable");
            case "App visibility": return value.matches("foreground|background");
            case "Screen connection":
            case "Notification connection": return value.matches(CONNECTION);
            case "Screen resync": return value.matches("started|complete|timed-out");
            case "Screen playback":
            case "Notification playback": return value.matches(PLAYBACK);
            case "Screen control":
            case "Notification control":
                return value.matches("(?:play|pause) / (?:requested|confirmed|timed-out|disconnected|unconfirmed) / "
                    + PLAY_STATE + "|(?:play|pause) / sent / (?:play|pause|toggle)");
            case "Screen wake": return value.matches("requested|confirmed|timed-out");
            case "Screen artwork":
            case "Notification artwork": return value.matches(ARTWORK);
            case "Streamer firmware/API":
                return !safeVersion(value.startsWith("SMOIP ") ? value.substring(6) : value).isEmpty();
            default: return false;
        }
    }

    private static boolean isStatus(String category) {
        return category.equals("Wi-Fi") || category.equals("App visibility")
            || category.endsWith("playback") || category.endsWith("connection")
            || category.equals("Streamer firmware/API");
    }

    void noteFirmware(JSONObject info) {
        String version = safeVersion(info.optString("firmware_version", ""));
        JSONArray versions = info.optJSONArray("versions");
        if (version.isEmpty() && versions != null) {
            for (int i = 0; i < versions.length(); i++) {
                JSONObject entry = versions.optJSONObject(i);
                if (entry == null) continue;
                String component = entry.optString("component").trim().toLowerCase(Locale.ROOT);
                if (component.matches("firmware|streammagic|stream magic|smoip")) {
                    String candidate = safeVersion(entry.optString("version"));
                    if (candidate.isEmpty()) continue;
                    version = component.equals("smoip") ? "SMOIP " + candidate : candidate;
                    if (!component.equals("smoip")) break;
                }
            }
        }
        if (version.isEmpty()) return;
        record("Streamer firmware/API", version);
    }

    private static String safeVersion(String value) {
        // A version may have numeric components. Reject anything shaped like an IPv4 address.
        return FIRMWARE_VERSION.matcher(value).matches()
            && !value.matches("[0-9]{1,3}(\\.[0-9]{1,3}){3}") ? value : "";
    }

    interface ReportCallback {
        void accept(String report);
    }

    void readReport(ReportCallback callback) {
        disk.execute(() -> {
            if (prune()) persist();
            String appVersion = "unavailable";
            try {
                appVersion = context.getPackageManager().getPackageInfo(context.getPackageName(), 0).versionName;
            } catch (PackageManager.NameNotFoundException ignored) { }
            StringBuilder report = new StringBuilder("TastyTunes diagnostics\n")
                .append("App version: ").append(appVersion).append('\n')
                .append("Android: ").append(Build.VERSION.RELEASE).append(" (SDK ")
                .append(Build.VERSION.SDK_INT).append(")\n")
                .append("Phone: ").append(Build.MANUFACTURER).append(' ').append(Build.MODEL).append('\n');
            for (String key : new String[] {
                "Streamer firmware/API", "App visibility", "Wi-Fi", "Screen connection", "Screen resync", "Screen playback",
                "Notification connection", "Notification playback", "Screen control", "Notification control",
                "Screen wake", "Screen artwork", "Notification artwork"
            }) {
                String value = isStatus(key) ? current.get(key) : null;
                if (value == null && !key.equals("Notification connection") && !key.equals("Screen connection")) {
                    Iterator<JSONObject> recent = entries.descendingIterator();
                    while (recent.hasNext()) {
                        JSONObject event = recent.next();
                        if (key.equals(event.optString("category"))) {
                            value = event.optString("value");
                            break;
                        }
                    }
                }
                if (value == null) value = key.equals("Notification connection") ? "off" : "unknown";
                report.append(key).append(": ").append(value).append('\n');
            }
            report.append("\nRecent events (UTC)\n");
            SimpleDateFormat stamp = new SimpleDateFormat("yyyy-MM-dd HH:mm:ss.SSS", Locale.ROOT);
            stamp.setTimeZone(TimeZone.getTimeZone("UTC"));
            for (JSONObject event : entries) {
                report.append(stamp.format(new Date(event.optLong("at")))).append(" | ")
                    .append(event.optString("category")).append(" | ").append(event.optString("value"));
                if (event.has("ms")) report.append(" (").append(event.optInt("ms")).append(" ms)");
                report.append('\n');
            }
            callback.accept(report.toString());
        });
    }

    private boolean prune() {
        long cutoff = System.currentTimeMillis() - RETENTION_MS;
        boolean removed = false;
        Iterator<JSONObject> events = entries.iterator();
        while (events.hasNext()) {
            if (events.next().optLong("at") < cutoff) {
                events.remove();
                removed = true;
            }
        }
        while (entries.size() > MAX_EVENTS) {
            entries.removeFirst();
            removed = true;
        }
        return removed;
    }

    private void restore() {
        try {
            JSONArray saved = new JSONArray(new String(file.readFully(), StandardCharsets.UTF_8));
            for (int i = Math.max(0, saved.length() - MAX_EVENTS); i < saved.length(); i++) {
                JSONObject event = saved.optJSONObject(i);
                if (event != null && allowed(event.optString("category"), event.optString("value")))
                    entries.addLast(event);
            }
            if (prune()) persist();
        } catch (IOException | JSONException ignored) {
            // A missing or damaged history starts empty.
        }
    }

    private void persist() {
        JSONArray saved = new JSONArray();
        for (JSONObject event : entries) saved.put(event);
        FileOutputStream stream = null;
        try {
            stream = file.startWrite();
            stream.write(saved.toString().getBytes(StandardCharsets.UTF_8));
            file.finishWrite(stream);
        } catch (IOException ignored) {
            file.failWrite(stream);
        }
    }
}
