package app.tastytunes.mobile;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import android.text.TextUtils;
import androidx.annotation.Nullable;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import okio.ByteString;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.TimeUnit;

/** Keeps a small SMOIP client and Android media notification alive in the background. */
public final class MediaNotificationService extends Service {
    public static final String ACTION_CONNECT = "app.tastytunes.mobile.media.CONNECT";
    public static final String ACTION_PLAY = "app.tastytunes.mobile.media.PLAY";
    public static final String ACTION_PAUSE = "app.tastytunes.mobile.media.PAUSE";
    public static final String ACTION_PREVIOUS = "app.tastytunes.mobile.media.PREVIOUS";
    public static final String ACTION_NEXT = "app.tastytunes.mobile.media.NEXT";
    public static final String ACTION_UPDATE_ARTWORK = "app.tastytunes.mobile.media.UPDATE_ARTWORK";
    public static final String EXTRA_HOST = "host";
    public static final String EXTRA_ARTWORK_URL = "artwork_url";
    public static final String EXTRA_ARTWORK_ARTIST = "artwork_artist";
    public static final String EXTRA_ARTWORK_ALBUM = "artwork_album";
    public static final String EXTRA_ARTWORK_TITLE = "artwork_title";

    private static final String CHANNEL_ID = "tastytunes_now_playing";
    private static final int NOTIFICATION_ID = 3810;
    static final String PREF_ARTWORK_URL = "current_artwork_url";
    static final String PREF_ARTWORK_TRACK_KEY = "current_artwork_track_key";
    private static final long[] RECONNECT_DELAYS = {500, 1000, 2000, 4000, 8000, 15000};
    private static volatile boolean running;
    private static volatile MediaNotificationService instance;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final List<JSONObject> radioPresets = new ArrayList<>();
    private OkHttpClient client;
    private Diagnostics diagnostics;
    private volatile WebSocket socket;
    private MediaSession mediaSession;
    private Runnable reconnectTask;
    private Runnable disconnectTask;
    private Runnable artworkLookupTask;
    private Runnable notificationControlTimeout;
    private String pendingNotificationControl;
    private long notificationControlStarted;
    private String host = "";
    private String deviceName = "Cambridge Audio streamer";
    private String title = "Connecting to streamer…";
    private String artist = "";
    private String album = "";
    private String metadataTitle = "";
    private String metadataArtist = "";
    private String metadataAlbum = "";
    private String displayLine1 = "";
    private String displayLine2 = "";
    private String displayLine3 = "";
    private String station = "";
    private String artworkUrl = "";
    private volatile String onlineArtworkUrl = "";
    private volatile String onlineArtworkBitmapUrl = "";
    private String sourceTrackSignature = "";
    private String artworkLookupKey = "";
    private String state = "pause";
    private String playbackKind = "unknown";
    private String playbackSource = "";
    private String playbackMetadataSource = "";
    private boolean socketOpen;
    private int radioId = -1;
    private int artworkLookupGeneration = 0;
    private int reconnectAttempt = 0;
    private boolean foreground = false;
    private Bitmap artwork;
    private volatile Bitmap onlineArtworkBitmap;
    private volatile int artworkRequestId = 0;

    static String artworkTrackKey(String artist, String album, String title) {
        return normalizeArtworkPart(artist) + "\u0000" + normalizeArtworkPart(album)
            + "\u0000" + normalizeArtworkPart(title);
    }

    static Bitmap getOnlineArtworkBitmap(String url) {
        MediaNotificationService active = instance;
        if (active == null || !url.equals(active.onlineArtworkBitmapUrl)) return null;
        return active.onlineArtworkBitmap;
    }

    private static String normalizeArtworkPart(String value) {
        return value == null ? "" : value.trim().toLowerCase(Locale.ROOT);
    }

    public static boolean isRunning() {
        return running;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        running = true;
        instance = this;
        diagnostics = Diagnostics.get(this);
        host = getSharedPreferences("tastytunes_media", MODE_PRIVATE).getString("host", "");
        createNotificationChannel();
        client = new OkHttpClient.Builder().pingInterval(30, TimeUnit.SECONDS).build();
        mediaSession = new MediaSession(this, "TastyTunes");
        mediaSession.setCallback(new MediaSession.Callback() {
            @Override
            public void onPlay() {
                sendControl(ACTION_PLAY);
            }

            @Override
            public void onPause() {
                sendControl(ACTION_PAUSE);
            }

            @Override
            public void onSkipToNext() {
                sendControl(ACTION_NEXT);
            }

            @Override
            public void onSkipToPrevious() {
                sendControl(ACTION_PREVIOUS);
            }
        });
        mediaSession.setFlags(
            MediaSession.FLAG_HANDLES_MEDIA_BUTTONS | MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS
        );
        mediaSession.setActive(true);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null) {
            String requestedHost = intent.getStringExtra(EXTRA_HOST);
            if (!TextUtils.isEmpty(requestedHost) && !requestedHost.equals(host)) {
                host = requestedHost.trim();
                getSharedPreferences("tastytunes_media", MODE_PRIVATE)
                    .edit().putString("host", host).apply();
                deviceName = "Cambridge Audio AXN10";
                radioPresets.clear();
                connectSocket();
            } else if (socket == null && !host.isEmpty()) {
                connectSocket();
            }
            String action = intent.getAction();
            if (ACTION_PLAY.equals(action) || ACTION_PAUSE.equals(action)
                || ACTION_PREVIOUS.equals(action) || ACTION_NEXT.equals(action)) {
                sendControl(action);
            } else if (ACTION_UPDATE_ARTWORK.equals(action)) {
                setOnlineArtworkUrl(
                    intent.getStringExtra(EXTRA_ARTWORK_URL),
                    intent.getStringExtra(EXTRA_ARTWORK_ARTIST),
                    intent.getStringExtra(EXTRA_ARTWORK_ALBUM),
                    intent.getStringExtra(EXTRA_ARTWORK_TITLE)
                );
            }
        }
        showNotification();
        return START_STICKY;
    }

    private void connectSocket() {
        socketOpen = false;
        if (socket != null) {
            socket.cancel();
            socket = null;
        }
        if (reconnectTask != null) handler.removeCallbacks(reconnectTask);
        if (host.isEmpty()) return;
        diagnostics.record("Notification connection", reconnectAttempt > 0 ? "reconnecting" : "connecting");

        Request request = new Request.Builder()
            .url("ws://" + host + ":80/smoip")
            .header("Origin", "tastytunes")
            .build();
        socket = client.newWebSocket(request, new WebSocketListener() {
            @Override
            public void onOpen(WebSocket webSocket, Response response) {
                handler.post(() -> {
                    if (socket != webSocket) {
                        webSocket.cancel();
                        return;
                    }
                    reconnectAttempt = 0;
                    socketOpen = true;
                    diagnostics.record("Notification connection", "connected");
                    if (disconnectTask != null) handler.removeCallbacks(disconnectTask);
                    disconnectTask = null;
                    sendSubscription(webSocket, "/zone/now_playing");
                    sendSubscription(webSocket, "/zone/play_state");
                    sendSubscription(webSocket, "/presets/list");
                    sendSubscription(webSocket, "/system/info");
                    fetchPresets();
                });
            }

            @Override
            public void onMessage(WebSocket webSocket, String text) {
                if (socket == webSocket) handler.post(() -> {
                    if (socket == webSocket) handleFrame(text);
                });
            }

            @Override
            public void onMessage(WebSocket webSocket, ByteString bytes) {
                if (socket != webSocket) return;
                String text = bytes.utf8();
                handler.post(() -> {
                    if (socket == webSocket) handleFrame(text);
                });
            }

            @Override
            public void onFailure(WebSocket webSocket, Throwable error, Response response) {
                handler.post(() -> {
                    if (socket == webSocket) scheduleReconnect();
                });
            }

            @Override
            public void onClosed(WebSocket webSocket, int code, String reason) {
                handler.post(() -> {
                    if (socket == webSocket) scheduleReconnect();
                });
            }
        });
    }

    private void sendSubscription(WebSocket target, String path) {
        JSONObject params = new JSONObject();
        JSONObject frame = new JSONObject();
        try {
            params.put("update", 1);
            frame.put("path", path);
            frame.put("params", params);
            target.send(frame.toString());
        } catch (JSONException ignored) {
            // Constant fields above cannot fail JSON serialization.
        }
    }

    private void scheduleReconnect() {
        if (host.isEmpty()) return;
        socketOpen = false;
        finishNotificationControl("disconnected");
        diagnostics.record("Notification connection", "disconnected");
        if (reconnectTask != null) handler.removeCallbacks(reconnectTask);
        if (disconnectTask == null) {
            disconnectTask = this::stopAfterDisconnect;
            handler.postDelayed(disconnectTask, 25000);
        }
        int delayIndex = Math.min(reconnectAttempt++, RECONNECT_DELAYS.length - 1);
        reconnectTask = this::connectSocket;
        handler.postDelayed(reconnectTask, RECONNECT_DELAYS[delayIndex]);
    }

    private void stopAfterDisconnect() {
        diagnostics.record("Notification connection", "expired");
        if (reconnectTask != null) handler.removeCallbacks(reconnectTask);
        reconnectTask = null;
        if (disconnectTask != null) handler.removeCallbacks(disconnectTask);
        disconnectTask = null;
        WebSocket active = socket;
        socket = null;
        if (active != null) active.cancel();
        if (foreground) {
            if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE);
            else stopForeground(true);
            foreground = false;
        }
        NotificationManager manager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        manager.cancel(NOTIFICATION_ID);
        stopSelf();
    }

    private void fetchPresets() {
        Request request = new Request.Builder()
            .url("http://" + host + "/smoip/presets/list")
            .get()
            .build();
        client.newCall(request).enqueue(new okhttp3.Callback() {
            @Override
            public void onFailure(okhttp3.Call call, java.io.IOException error) {
                // The WebSocket subscription remains available as a live fallback.
            }

            @Override
            public void onResponse(okhttp3.Call call, Response response) {
                try (Response result = response) {
                    if (!result.isSuccessful() || result.body() == null) return;
                    JSONObject body = new JSONObject(result.body().string());
                    JSONObject data = body.optJSONObject("data");
                    JSONArray presets = data == null ? null : data.optJSONArray("presets");
                    if (presets == null) return;
                    List<JSONObject> found = new ArrayList<>();
                    for (int index = 0; index < presets.length(); index++) {
                        JSONObject preset = presets.optJSONObject(index);
                        if (preset != null && isRadioPreset(preset)) found.add(preset);
                    }
                    handler.post(() -> {
                        radioPresets.clear();
                        radioPresets.addAll(found);
                    });
                } catch (Exception ignored) {
                    // Malformed preset data should not affect the player notification.
                }
            }
        });
    }

    private void handleFrame(String raw) {
        try {
            JSONObject frame = new JSONObject(raw);
            String path = frame.optString("path", "");
            JSONObject params = frame.optJSONObject("params");
            JSONObject data = params == null ? null : params.optJSONObject("data");
            if (data == null) return;

            if ("/zone/play_state".equals(path)) {
                state = data.optString("state", state);
                JSONObject metadata = data.optJSONObject("metadata");
                playbackMetadataSource = metadata == null ? "" :
                    metadata.optString("class") + " " + metadata.optString("source") + " "
                    + metadata.optString("playback_source")
                    + (metadata.optInt("radio_id", -1) >= 0
                        || (!metadata.isNull("station") && !metadata.optString("station").isEmpty()) ? " radio" : "");
                notePlayback();
                if ("play".equals(pendingNotificationControl) && "play".equals(state)
                    || "pause".equals(pendingNotificationControl) && ("pause".equals(state) || "stop".equals(state) || "ready".equals(state)))
                    finishNotificationControl("confirmed");
                if (metadata != null) {
                    String nextSignature = trackSignature(
                        metadata.optString("title", ""),
                        metadata.optString("artist", ""),
                        metadata.optString("album", "")
                    );
                    if (!TextUtils.isEmpty(nextSignature.replace("\u0000", ""))
                        && !nextSignature.equals(sourceTrackSignature)) {
                        sourceTrackSignature = nextSignature;
                        onlineArtworkUrl = "";
                        onlineArtworkBitmapUrl = "";
                        onlineArtworkBitmap = null;
                        artworkUrl = "";
                        artwork = null;
                        artworkRequestId++;
                        artworkLookupGeneration++;
                        artworkLookupKey = "";
                        getSharedPreferences("tastytunes_media", MODE_PRIVATE).edit()
                            .remove(PREF_ARTWORK_URL)
                            .remove(PREF_ARTWORK_TRACK_KEY)
                            .apply();
                    }
                    title = metadata.optString("title", title);
                    artist = metadata.optString("artist", artist);
                    album = metadata.optString("album", album);
                    metadataTitle = metadata.optString("title", metadataTitle);
                    metadataArtist = metadata.optString("artist", metadataArtist);
                    metadataAlbum = metadata.optString("album", metadataAlbum);
                    station = metadata.optString("station", station);
                    radioId = metadata.optInt("radio_id", radioId);
                    setArtworkUrl(metadata.optString("art_url", ""));
                    scheduleTrackArtworkLookup();
                }
            } else if ("/zone/now_playing".equals(path)) {
                JSONObject source = data.optJSONObject("source");
                playbackSource = source == null ? "" : source.optString("id") + " " + source.optString("name");
                notePlayback();
                if (source != null && station.isEmpty()) station = source.optString("name", "");
                JSONObject display = data.optJSONObject("display");
                if (display != null) {
                    displayLine1 = display.optString("line1", displayLine1);
                    displayLine2 = display.optString("line2", displayLine2);
                    displayLine3 = display.optString("line3", displayLine3);
                    title = display.optString("line1", title);
                    String lineArtist = display.optString("line2", "");
                    if (!lineArtist.isEmpty()) artist = lineArtist;
                    album = display.optString("line3", album);
                    setArtworkUrl(display.optString("art_url", ""));
                    scheduleTrackArtworkLookup();
                }
            } else if ("/presets/list".equals(path)) {
                JSONArray presets = data.optJSONArray("presets");
                if (presets != null) {
                    radioPresets.clear();
                    for (int index = 0; index < presets.length(); index++) {
                        JSONObject preset = presets.optJSONObject(index);
                        if (preset != null && isRadioPreset(preset)) radioPresets.add(preset);
                    }
                }
            } else if ("/system/info".equals(path)) {
                deviceName = data.optString("model", data.optString("name", deviceName));
                diagnostics.noteFirmware(data);
            }
            showNotification();
        } catch (JSONException ignored) {
            // Ignore an unsolicited frame that is not valid JSON.
        }
    }

    private boolean isRadioPreset(JSONObject preset) {
        return preset.has("airable_radio_id") && !preset.isNull("airable_radio_id")
            || "Radio".equalsIgnoreCase(preset.optString("type", ""))
            || preset.optString("class", "").toLowerCase(Locale.ROOT).contains("radio");
    }

    private void sendControl(String action) {
        if (ACTION_PLAY.equals(action) || ACTION_PAUSE.equals(action)) {
            // The app uses the streamer's play/pause toggle; radio firmware does
            // not consistently honor separate play and pause verbs.
            String intent = ACTION_PLAY.equals(action) ? "play" : "pause";
            if (notificationControlTimeout != null) finishNotificationControl("unconfirmed");
            pendingNotificationControl = intent;
            notificationControlStarted = SystemClock.elapsedRealtime();
            diagnostics.record("Notification control", intent + " / requested / " + Diagnostics.playerState(state));
            if (!socketOpen || !sendFrame("/zone/play_control", new JSONObjectSafe().putSafe("action", "toggle"))) {
                finishNotificationControl("disconnected");
                return;
            }
            diagnostics.record("Notification control", intent + " / sent / toggle");
            notificationControlTimeout = () -> finishNotificationControl("timed-out");
            handler.postDelayed(notificationControlTimeout, 8000);
        } else if (ACTION_NEXT.equals(action)) {
            recallAdjacentRadioPreset(1);
        } else if (ACTION_PREVIOUS.equals(action)) {
            recallAdjacentRadioPreset(-1);
        }
    }

    private void notePlayback() {
        String source = (playbackSource + " " + playbackMetadataSource).trim().toLowerCase(Locale.ROOT);
        if (source.contains("tidal")) playbackKind = "tidal-connect";
        else if (source.matches(".*\\b(usb|upnp|music library|local music|media_player)\\b.*"))
            playbackKind = "usb-library";
        else if (source.matches(".*\\b(ir|radio)\\b.*")) playbackKind = "radio";
        else playbackKind = source.isEmpty() ? "unknown" : "other";
        diagnostics.record("Notification playback", playbackKind + " / " + Diagnostics.playerState(state));
    }

    private void finishNotificationControl(String result) {
        if (pendingNotificationControl == null) return;
        if (notificationControlTimeout != null) handler.removeCallbacks(notificationControlTimeout);
        notificationControlTimeout = null;
        diagnostics.record(
            "Notification control",
            pendingNotificationControl + " / " + result + " / " + Diagnostics.playerState(state),
            (int) (SystemClock.elapsedRealtime() - notificationControlStarted)
        );
        pendingNotificationControl = null;
    }

    private void recallAdjacentRadioPreset(int direction) {
        if (radioPresets.isEmpty()) {
            JSONObjectSafe params = new JSONObjectSafe();
            params.putSafe("skip_track", direction);
            sendFrame("/zone/play_control", params);
            return;
        }
        int current = -1;
        String normalizedStation = station.trim().toLowerCase(Locale.ROOT);
        for (int index = 0; index < radioPresets.size(); index++) {
            JSONObject preset = radioPresets.get(index);
            int presetId = preset.optInt("airable_radio_id", -1);
            boolean idMatch = (radioId >= 0 && presetId == radioId)
                || preset.optInt("id", -2) == radioId;
            boolean nameMatch = !normalizedStation.isEmpty()
                && preset.optString("name", "").trim().toLowerCase(Locale.ROOT).equals(normalizedStation);
            if (idMatch || nameMatch) {
                current = index;
                break;
            }
        }
        int base = current < 0 ? (direction > 0 ? -1 : 0) : current;
        int next = Math.max(0, Math.min(radioPresets.size() - 1, base + direction));
        JSONObjectSafe params = new JSONObjectSafe();
        params.putSafe("preset", radioPresets.get(next).optInt("id", -1));
        sendFrame("/zone/recall_preset", params);
    }

    private boolean sendFrame(String path, JSONObject params) {
        WebSocket current = socket;
        if (current == null) return false;
        JSONObjectSafe frame = new JSONObjectSafe();
        frame.putSafe("path", path);
        frame.putSafe("params", params);
        return current.send(frame.toString());
    }

    private void setArtworkUrl(String url) {
        if (TextUtils.isEmpty(url) || !TextUtils.isEmpty(onlineArtworkUrl) || url.equals(artworkUrl)) return;
        loadArtworkUrl(url);
    }

    private void setOnlineArtworkUrl(String url, String artist, String album, String title) {
        if (TextUtils.isEmpty(url)) return;
        getSharedPreferences("tastytunes_media", MODE_PRIVATE).edit()
            .putString(PREF_ARTWORK_URL, url)
            .putString(PREF_ARTWORK_TRACK_KEY, artworkTrackKey(artist, album, title))
            .apply();
        if (url.equals(onlineArtworkUrl)) return;
        onlineArtworkUrl = url;
        onlineArtworkBitmapUrl = "";
        onlineArtworkBitmap = null;
        loadArtworkUrl(url);
    }

    private void loadArtworkUrl(String url) {
        artworkUrl = url;
        int requestId = ++artworkRequestId;
        final String source = url.equals(onlineArtworkUrl)
            ? AxnMediaPlugin.onlineArtworkSource(url)
            : "radio".equals(playbackKind) ? "station-logo" : "streamer-art";
        final long started = SystemClock.elapsedRealtime();
        client.dispatcher().executorService().execute(() -> {
            HttpURLConnection connection = null;
            Bitmap bitmap = AxnMediaPlugin.getVerifiedRadioCover(url);
            try {
                if (bitmap == null) {
                    connection = (HttpURLConnection) new URL(url).openConnection();
                    connection.setConnectTimeout(5000);
                    connection.setReadTimeout(5000);
                    connection.setInstanceFollowRedirects(true);
                    try (InputStream input = connection.getInputStream()) {
                        bitmap = BitmapFactory.decodeStream(input);
                    }
                }
            } catch (Exception ignored) {
                // Artwork is optional; the title and controls remain available.
            } finally {
                if (connection != null) connection.disconnect();
            }
            Bitmap loaded = bitmap;
            int elapsed = (int) (SystemClock.elapsedRealtime() - started);
            handler.post(() -> {
                if (requestId != artworkRequestId || !url.equals(artworkUrl)) return;
                diagnostics.record("Notification artwork", source + (loaded == null ? " / failed" : " / loaded"), elapsed);
                if (loaded == null) return;
                artwork = loaded;
                if (url.equals(onlineArtworkUrl)) {
                    onlineArtworkBitmap = loaded;
                    onlineArtworkBitmapUrl = url;
                }
                showNotification();
            });
        });
    }

    private String trackSignature(String trackTitle, String trackArtist, String trackAlbum) {
        return trackTitle + "\u0000" + trackArtist + "\u0000" + trackAlbum;
    }

    private void scheduleTrackArtworkLookup() {
        String queryArtist = metadataArtist.trim();
        String queryTitle = metadataTitle.trim();
        String queryAlbum = !displayLine3.trim().isEmpty() ? displayLine3.trim() : metadataAlbum.trim();
        boolean isRadio = "radio".equals(playbackKind) || ("unknown".equals(playbackKind) && radioId >= 0);
        String queryStation = isRadio ? station.trim() : "";
        if (isRadio) queryAlbum = "";
        String[] pair = splitTrackPair(displayLine2);
        if (pair == null) pair = splitTrackPair(displayLine1);
        if (pair == null) pair = splitTrackPair(queryTitle);
        if (pair == null) pair = splitTrackPair(queryArtist);
        String parsedArtist = pair == null ? "" : pair[0];
        String parsedTitle = pair == null ? "" : pair[1];
        if (isRadio) {
            boolean metadataArtistIsStation = queryArtist.equalsIgnoreCase(queryStation);
            boolean hasSeparateArtist = !queryArtist.isEmpty() && !queryArtist.contains(" - ")
                && !metadataArtistIsStation;
            String[] titlePair = splitTrackPair(queryTitle);
            String radioArtist = hasSeparateArtist ? queryArtist : parsedArtist;
            String separateTitle = !queryTitle.isEmpty() && !queryTitle.equalsIgnoreCase(queryStation)
                && (titlePair == null || (hasSeparateArtist && !titlePair[0].equalsIgnoreCase(queryArtist)))
                ? queryTitle : "";
            queryTitle = !separateTitle.isEmpty()
                ? separateTitle
                : !parsedTitle.isEmpty()
                    ? parsedTitle
                    : !displayLine2.trim().isEmpty() && parsedArtist.isEmpty()
                        ? displayLine2.trim()
                        : "";
            queryArtist = !radioArtist.isEmpty() ? radioArtist : parsedArtist;
        } else {
            queryTitle = !displayLine1.trim().isEmpty() ? displayLine1.trim() : queryTitle;
            queryArtist = !displayLine2.trim().isEmpty() ? displayLine2.trim() : queryArtist;
        }
        boolean radioParadise = queryStation.toLowerCase(Locale.ROOT).contains("radio paradise");
        if ((queryArtist.isEmpty() || queryTitle.isEmpty()) && !radioParadise) return;

        String key = (queryArtist + "\u0000" + queryAlbum + "\u0000" + queryTitle + "\u0000" + queryStation + "\u0000" + isRadio)
            .toLowerCase(Locale.ROOT);
        if (key.equals(artworkLookupKey)) return;
        artworkLookupKey = key;
        int generation = ++artworkLookupGeneration;
        if (artworkLookupTask != null) handler.removeCallbacks(artworkLookupTask);
        final String lookupArtist = queryArtist;
        final String lookupTitle = queryTitle;
        final String lookupAlbum = queryAlbum;
        final String lookupStation = queryStation;
        artworkLookupTask = () -> client.dispatcher().executorService().execute(() -> {
            long started = SystemClock.elapsedRealtime();
            try {
                AxnMediaPlugin.ArtworkResult result = AxnMediaPlugin.resolveArtwork(
                    lookupArtist, lookupAlbum, lookupTitle, lookupStation, isRadio, false
                );
                boolean found = !TextUtils.isEmpty(result.url);
                int elapsed = (int) (SystemClock.elapsedRealtime() - started);
                handler.post(() -> {
                    if (generation != artworkLookupGeneration || !key.equals(artworkLookupKey)) return;
                    diagnostics.record("Notification artwork", found
                        ? AxnMediaPlugin.onlineArtworkSource(result.url) + " / found" : "online-search / missing", elapsed);
                    if (found) setOnlineArtworkUrl(result.url, lookupArtist, lookupAlbum, lookupTitle);
                });
            } catch (Exception ignored) {
                int elapsed = (int) (SystemClock.elapsedRealtime() - started);
                handler.post(() -> {
                    if (generation == artworkLookupGeneration && key.equals(artworkLookupKey))
                        diagnostics.record("Notification artwork", "online-search / failed", elapsed);
                });
            }
        });
        handler.postDelayed(artworkLookupTask, 450);
    }

    private String[] splitTrackPair(String value) {
        String[] pair = value.split("\\s+[-–—|]\\s+", 2);
        if (pair.length != 2) return null;
        String first = pair[0].trim();
        String second = pair[1].trim();
        return first.isEmpty() || second.isEmpty() ? null : new String[] { first, second };
    }

    private void showNotification() {
        if (mediaSession == null) return;
        String visibleTitle = TextUtils.isEmpty(title) ? deviceName : title;
        MediaMetadata.Builder metadata = new MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, visibleTitle)
            .putString(MediaMetadata.METADATA_KEY_ARTIST, artist)
            .putString(MediaMetadata.METADATA_KEY_ALBUM, album);
        if (!TextUtils.isEmpty(sourceTrackSignature))
            metadata.putString(MediaMetadata.METADATA_KEY_MEDIA_ID, sourceTrackSignature);
        if (artwork != null) {
            metadata.putBitmap(MediaMetadata.METADATA_KEY_ART, artwork)
                .putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, artwork)
                .putBitmap(MediaMetadata.METADATA_KEY_DISPLAY_ICON, artwork);
        }
        mediaSession.setMetadata(metadata.build());

        long actions = PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE
            | PlaybackState.ACTION_PLAY_PAUSE | PlaybackState.ACTION_SKIP_TO_PREVIOUS
            | PlaybackState.ACTION_SKIP_TO_NEXT;
        boolean playing = "play".equalsIgnoreCase(state);
        mediaSession.setPlaybackState(new PlaybackState.Builder()
            .setActions(actions)
            .setState(playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED, -1, playing ? 1f : 0f)
            .build());

        Notification.Builder builder = Build.VERSION.SDK_INT >= 26
            ? new Notification.Builder(this, CHANNEL_ID)
            : new Notification.Builder(this);
        builder.setSmallIcon(R.drawable.tastytunes_icon)
            .setContentTitle(visibleTitle)
            .setContentText(TextUtils.isEmpty(artist) ? deviceName : artist)
            .setCategory(Notification.CATEGORY_TRANSPORT)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false);
        if (Build.VERSION.SDK_INT >= 24) {
            builder.setSubText(TextUtils.isEmpty(station) ? deviceName : station);
        } else {
            builder.setContentInfo(TextUtils.isEmpty(station) ? deviceName : station);
        }
        if (artwork != null) builder.setLargeIcon(artwork);
        Intent launch = getPackageManager().getLaunchIntentForPackage(getPackageName());
        if (launch != null) {
            PendingIntent content = PendingIntent.getActivity(
                this, 0, launch, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            );
            builder.setContentIntent(content);
        }
        builder.addAction(notificationAction(android.R.drawable.ic_media_previous, "Previous", ACTION_PREVIOUS));
        builder.addAction(notificationAction(
            playing ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play,
            playing ? "Pause" : "Play",
            playing ? ACTION_PAUSE : ACTION_PLAY
        ));
        builder.addAction(notificationAction(android.R.drawable.ic_media_next, "Next", ACTION_NEXT));
        builder.setStyle(new Notification.MediaStyle()
            .setMediaSession(mediaSession.getSessionToken())
            .setShowActionsInCompactView(0, 1, 2));

        Notification notification = builder.build();
        if (!foreground) {
            if (Build.VERSION.SDK_INT >= 34) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
            foreground = true;
        } else {
            NotificationManager manager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            manager.notify(NOTIFICATION_ID, notification);
        }
    }

    private Notification.Action notificationAction(int icon, String label, String action) {
        Intent intent = new Intent(this, MediaNotificationService.class).setAction(action);
        PendingIntent pending = PendingIntent.getService(
            this, action.hashCode(), intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        return new Notification.Action.Builder(icon, label, pending).build();
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID, "Now Playing", NotificationManager.IMPORTANCE_LOW
        );
        channel.setDescription("Playback information and controls for your Cambridge Audio streamer");
        channel.setShowBadge(false);
        NotificationManager manager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        manager.createNotificationChannel(channel);
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        running = false;
        socketOpen = false;
        finishNotificationControl("disconnected");
        diagnostics.record("Notification connection", "off");
        if (artworkLookupTask != null) handler.removeCallbacks(artworkLookupTask);
        artworkLookupGeneration++;
        artworkRequestId++;
        if (reconnectTask != null) handler.removeCallbacks(reconnectTask);
        if (disconnectTask != null) handler.removeCallbacks(disconnectTask);
        WebSocket activeSocket = socket;
        socket = null;
        if (activeSocket != null) activeSocket.cancel();
        if (mediaSession != null) {
            mediaSession.setActive(false);
            mediaSession.release();
        }
        if (instance == this) instance = null;
        onlineArtworkBitmap = null;
        onlineArtworkBitmapUrl = "";
        if (client != null) client.dispatcher().executorService().shutdown();
        super.onDestroy();
    }
}

/** Small helper because JSONObject.put declares a checked exception. */
final class JSONObjectSafe extends JSONObject {
    JSONObjectSafe putSafe(String key, Object value) {
        try {
            put(key, value);
        } catch (JSONException ignored) {
            // The fixed SMOIP keys and scalar values are serializable.
        }
        return this;
    }
}
