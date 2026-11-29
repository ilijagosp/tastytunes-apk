package app.tastytunes.mobile;

import android.Manifest;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.os.Build;
import android.util.Base64;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.text.Normalizer;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

@CapacitorPlugin(
    name = "AxnMedia",
    permissions = {
        @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
    }
)
public class AxnMediaPlugin extends Plugin {
    private static long lastMusicBrainzRequestAt = 0;
    private static final Map<String, String[]> artworkLookupCache = new HashMap<>();
    private volatile String diagnosticsPreview;

    @PluginMethod
    public void getFormFactor(PluginCall call) {
        int uiMode = getContext().getResources().getConfiguration().uiMode
            & Configuration.UI_MODE_TYPE_MASK;
        boolean television = uiMode == Configuration.UI_MODE_TYPE_TELEVISION
            || getContext().getPackageManager().hasSystemFeature(PackageManager.FEATURE_LEANBACK);
        JSObject result = new JSObject();
        result.put("television", television);
        call.resolve(result);
    }

    @PluginMethod
    public void recordDiagnostic(PluginCall call) {
        Diagnostics.get(getContext()).recordScreen(
            call.getString("field", ""), call.getString("value", ""), call.getInt("elapsedMs")
        );
        call.resolve();
    }

    @PluginMethod
    public void noteStreamerFirmware(PluginCall call) {
        Diagnostics.get(getContext()).noteFirmware(call.getData());
        call.resolve();
    }

    @PluginMethod
    public void getDiagnostics(PluginCall call) {
        Diagnostics.get(getContext()).readReport(report -> {
            diagnosticsPreview = report;
            JSObject result = new JSObject();
            result.put("report", report);
            call.resolve(result);
        });
    }

    @PluginMethod
    public void exportDiagnostics(PluginCall call) {
        String report = diagnosticsPreview;
        if (report == null) {
            call.reject("Diagnostics preview is unavailable");
            return;
        }
        getActivity().runOnUiThread(() -> {
            try {
                if (call.getBoolean("copy", false)) {
                    ClipboardManager clipboard = getContext().getSystemService(ClipboardManager.class);
                    if (clipboard == null) {
                        call.reject("Clipboard is unavailable");
                        return;
                    }
                    clipboard.setPrimaryClip(ClipData.newPlainText("TastyTunes diagnostics", report));
                } else {
                    Intent send = new Intent(Intent.ACTION_SEND)
                        .setType("text/plain")
                        .putExtra(Intent.EXTRA_TEXT, report);
                    getActivity().startActivity(Intent.createChooser(send, "Share diagnostics"));
                }
                call.resolve();
            } catch (RuntimeException error) {
                call.reject("Couldn’t export diagnostics");
            }
        });
    }

    @PluginMethod
    public void minimize(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            getActivity().moveTaskToBack(true);
            call.resolve();
        });
    }

    @PluginMethod
    public void updateNotificationArtwork(PluginCall call) {
        String address = call.getString("url", "");
        if (!address.isEmpty() && !(address.startsWith("http://") || address.startsWith("https://"))) {
            call.reject("Artwork URL must use HTTP or HTTPS");
            return;
        }
        Intent intent = new Intent(getContext(), MediaNotificationService.class);
        intent.setAction(MediaNotificationService.ACTION_UPDATE_ARTWORK);
        intent.putExtra(MediaNotificationService.EXTRA_ARTWORK_URL, address);
        intent.putExtra(MediaNotificationService.EXTRA_ARTWORK_ARTIST, call.getString("artist", ""));
        intent.putExtra(MediaNotificationService.EXTRA_ARTWORK_ALBUM, call.getString("album", ""));
        intent.putExtra(MediaNotificationService.EXTRA_ARTWORK_TITLE, call.getString("title", ""));
        ContextCompat.startForegroundService(getContext(), intent);
        call.resolve();
    }

    @PluginMethod
    public void getNotificationArtwork(PluginCall call) {
        String artist = call.getString("artist", "");
        String album = call.getString("album", "");
        String title = call.getString("title", "");
        String expectedKey = MediaNotificationService.artworkTrackKey(artist, album, title);
        android.content.SharedPreferences preferences = getContext().getSharedPreferences(
            "tastytunes_media", android.content.Context.MODE_PRIVATE
        );
        String currentKey = preferences.getString(MediaNotificationService.PREF_ARTWORK_TRACK_KEY, "");
        JSObject result = new JSObject();
        String url = expectedKey.equals(currentKey)
            ? preferences.getString(MediaNotificationService.PREF_ARTWORK_URL, "")
            : "";
        result.put("url", url);
        if (!url.isEmpty()) result.put("source", onlineArtworkSource(url));
        Bitmap bitmap = url.isEmpty() ? null : MediaNotificationService.getOnlineArtworkBitmap(url);
        if (bitmap != null) {
            int longestSide = Math.max(bitmap.getWidth(), bitmap.getHeight());
            Bitmap exportBitmap = bitmap;
            if (longestSide > 512) {
                float scale = 512f / longestSide;
                exportBitmap = Bitmap.createScaledBitmap(
                    bitmap,
                    Math.max(1, Math.round(bitmap.getWidth() * scale)),
                    Math.max(1, Math.round(bitmap.getHeight() * scale)),
                    true
                );
            }
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            if (exportBitmap.compress(Bitmap.CompressFormat.JPEG, 88, bytes)) {
                result.put("dataUrl", "data:image/jpeg;base64," + Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP));
            }
        }
        call.resolve(result);
    }

    @PluginMethod
    public void loadArtwork(PluginCall call) {
        String address = call.getString("url");
        if (address == null || !(address.startsWith("http://") || address.startsWith("https://"))) {
            call.reject("Artwork URL must use HTTP or HTTPS");
            return;
        }
        new Thread(() -> {
            HttpURLConnection connection = null;
            try {
                connection = (HttpURLConnection) new URL(address).openConnection();
                connection.setConnectTimeout(7000);
                connection.setReadTimeout(7000);
                connection.setInstanceFollowRedirects(true);
                connection.setRequestProperty("Accept", "image/*");
                if (connection.getResponseCode() < 200 || connection.getResponseCode() >= 300)
                    throw new java.io.IOException("Artwork request failed");
                String mime = connection.getContentType();
                if (mime == null || !mime.toLowerCase().startsWith("image/")) mime = "image/jpeg";
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                byte[] buffer = new byte[8192];
                int total = 0;
                try (InputStream input = connection.getInputStream()) {
                    int read;
                    while ((read = input.read(buffer)) != -1) {
                        total += read;
                        if (total > 8 * 1024 * 1024) throw new java.io.IOException("Artwork is too large");
                        bytes.write(buffer, 0, read);
                    }
                }
                JSObject result = new JSObject();
                result.put("dataUrl", "data:" + mime + ";base64," + Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP));
                call.resolve(result);
            } catch (Exception error) {
                call.reject("Artwork could not be loaded", error);
            } finally {
                if (connection != null) connection.disconnect();
            }
        }, "TastyTunes-artwork").start();
    }

    @PluginMethod
    public void lookupArtwork(PluginCall call) {
        String artist = call.getString("artist", "").trim();
        String album = call.getString("album", "").trim();
        String title = call.getString("title", "").trim();
        String station = call.getString("station", "").trim();
        boolean forceRefresh = call.getBoolean("forceRefresh", false);
        String cacheKey = (artist + "\u0000" + album + "\u0000" + title + "\u0000" + station).toLowerCase(Locale.ROOT);
        new Thread(() -> {
            synchronized (artworkLookupCache) {
                if (forceRefresh) artworkLookupCache.remove(cacheKey);
                String[] cached = artworkLookupCache.get(cacheKey);
                if (cached != null) {
                    JSObject result = new JSObject();
                    result.put("url", cached[0]);
                    result.put("source", onlineArtworkSource(cached[0]));
                    result.put("artist", cached[1]);
                    result.put("title", cached[2]);
                    result.put("album", cached[3]);
                    call.resolve(result);
                    return;
                }
            }
            String found = "";
            String matchedArtist = "";
            String matchedTitle = "";
            String matchedAlbum = "";
            // Run each provider independently: a timeout from one catalogue must not
            // prevent the artist-image fallback or another source from being tried.
            if (station.toLowerCase(Locale.ROOT).contains("radio paradise")) {
                try {
                    int channel = radioParadiseChannel(station);
                    JSONObject live = getJson("https://api.radioparadise.com/api/now_playing?chan=" + channel, false);
                    String liveArtist = live.optString("artist", "").trim();
                    String liveTitle = live.optString("title", "").trim();
                    if (artist.isEmpty() || title.isEmpty()
                        || trackMatchScore(artist, title, liveArtist, liveTitle) >= 1.55
                        || trackMatchScore(title, artist, liveArtist, liveTitle) >= 1.55) {
                        found = live.optString("cover", "");
                        if (found.isEmpty()) found = live.optString("cover_med", "");
                        if (found.isEmpty()) found = live.optString("cover_url", "");
                        matchedArtist = liveArtist;
                        matchedTitle = liveTitle;
                        matchedAlbum = live.optString("album", "");
                    }
                } catch (Exception ignored) {
                    // Continue with catalogue lookups if the station feed is unavailable.
                }
            }

            // Prefer a store result only when BOTH the credited artist and song title match.
            if (found.isEmpty()) {
                try {
                    JSONObject song = findItunesTrack(artist, title);
                    if (song != null) {
                        found = largerArtwork(song.optString("artworkUrl100", ""));
                        matchedArtist = song.optString("artistName", "");
                        matchedTitle = song.optString("trackName", "");
                        matchedAlbum = song.optString("collectionName", "");
                    }
                } catch (Exception ignored) {
                    // Keep trying other providers.
                }
            }

            // Album metadata is an independent exact lookup when no track result has artwork.
            if (found.isEmpty() && !artist.isEmpty() && !album.isEmpty()) {
                try {
                    JSONObject albumResult = findItunesAlbum(artist, album);
                    if (albumResult != null) {
                        found = largerArtwork(albumResult.optString("artworkUrl100", ""));
                        matchedArtist = albumResult.optString("artistName", "");
                        matchedAlbum = albumResult.optString("collectionName", "");
                    }
                } catch (Exception ignored) {
                    // Keep trying other providers.
                }
            }

            // When a radio feed has no album field, resolve the recording to an exact
            // MusicBrainz release before falling back to an artist portrait.
            if (found.isEmpty() && album.isEmpty() && !artist.isEmpty() && !title.isEmpty()) {
                try {
                    found = findMusicBrainzTrackCover(artist, title);
                } catch (Exception ignored) {
                    // Keep trying the artist-image provider.
                }
            }

            // MusicBrainz/CAA is a strict album-name fallback; never take a first fuzzy result.
            if (found.isEmpty() && !artist.isEmpty() && !album.isEmpty()) {
                try {
                    String releaseGroup = exactReleaseGroup(artist, album);
                    if (!releaseGroup.isEmpty()) {
                        String cover = "https://coverartarchive.org/release-group/" + releaseGroup + "/front-500";
                        if (isImage(cover)) found = cover;
                    }
                } catch (Exception ignored) {
                    // Keep trying the artist-image provider.
                }
            }

            // Last online fallback: a verified artist portrait, then the UI's station-logo/vinyl fallback.
            String artistForImage = matchedArtist.isEmpty() ? artist : matchedArtist;
            if (found.isEmpty() && !artistForImage.isEmpty()) {
                try {
                    found = artistImage(artistForImage);
                } catch (Exception ignored) {
                    // A missing API answer should leave the UI fallback visible.
                }
            }
            JSObject result = new JSObject();
            result.put("url", found);
            if (!found.isEmpty()) result.put("source", onlineArtworkSource(found));
            result.put("artist", matchedArtist);
            result.put("title", matchedTitle);
            result.put("album", matchedAlbum);
            // Cache successful artwork only. A temporary API outage must not poison
            // this track's result for the rest of the app process.
            if (!found.isEmpty()) {
                synchronized (artworkLookupCache) {
                    if (artworkLookupCache.size() >= 128) artworkLookupCache.clear();
                    artworkLookupCache.put(cacheKey, new String[] { found, matchedArtist, matchedTitle, matchedAlbum });
                }
            }
            call.resolve(result);
        }, "TastyTunes-art-lookup").start();
    }

    static ArtworkResult lookupArtworkForNotification(String artist, String album, String title, String station)
        throws Exception {
        String cacheKey = (artist + "\u0000" + album + "\u0000" + title + "\u0000" + station)
            .toLowerCase(Locale.ROOT);
        synchronized (artworkLookupCache) {
            String[] cached = artworkLookupCache.get(cacheKey);
            if (cached != null) return new ArtworkResult(cached[0], cached[1], cached[2], cached[3]);
        }
        String found = "";
        String matchedArtist = "";
        String matchedTitle = "";
        String matchedAlbum = "";
        if (station.toLowerCase(Locale.ROOT).contains("radio paradise")) {
            try {
                JSONObject live = getJson(
                    "https://api.radioparadise.com/api/now_playing?chan=" + radioParadiseChannel(station), false
                );
                String liveArtist = live.optString("artist", "").trim();
                String liveTitle = live.optString("title", "").trim();
                if (artist.isEmpty() || title.isEmpty()
                    || trackMatchScore(artist, title, liveArtist, liveTitle) >= 1.55
                    || trackMatchScore(title, artist, liveArtist, liveTitle) >= 1.55) {
                    found = live.optString("cover", "");
                    if (found.isEmpty()) found = live.optString("cover_med", "");
                    if (found.isEmpty()) found = live.optString("cover_url", "");
                    matchedArtist = liveArtist;
                    matchedTitle = liveTitle;
                    matchedAlbum = live.optString("album", "");
                }
            } catch (Exception ignored) {
                // Continue with the catalogue sources below.
            }
        }
        if (found.isEmpty()) {
            try {
                JSONObject song = findItunesTrack(artist, title);
                if (song != null) {
                    found = largerArtwork(song.optString("artworkUrl100", ""));
                    matchedArtist = song.optString("artistName", "");
                    matchedTitle = song.optString("trackName", "");
                    matchedAlbum = song.optString("collectionName", "");
                }
            } catch (Exception ignored) {
                // Continue with album and artist artwork providers.
            }
        }
        if (found.isEmpty() && !artist.isEmpty() && !album.isEmpty()) {
            try {
                JSONObject albumResult = findItunesAlbum(artist, album);
                if (albumResult != null) {
                    found = largerArtwork(albumResult.optString("artworkUrl100", ""));
                    matchedArtist = albumResult.optString("artistName", "");
                    matchedAlbum = albumResult.optString("collectionName", "");
                }
            } catch (Exception ignored) {
                // Continue with release and artist artwork providers.
            }
        }
        if (found.isEmpty() && album.isEmpty() && !artist.isEmpty() && !title.isEmpty()) {
            try {
                found = findMusicBrainzTrackCover(artist, title);
            } catch (Exception ignored) {
                // Continue with the artist artwork provider.
            }
        }
        if (found.isEmpty() && !artist.isEmpty() && !album.isEmpty()) {
            try {
                String releaseGroup = exactReleaseGroup(artist, album);
                if (!releaseGroup.isEmpty()) {
                    String cover = "https://coverartarchive.org/release-group/" + releaseGroup + "/front-500";
                    if (isImage(cover)) found = cover;
                }
            } catch (Exception ignored) {
                // Continue with the artist artwork provider.
            }
        }
        if (found.isEmpty() && !artist.isEmpty()) {
            try {
                found = artistImage(matchedArtist.isEmpty() ? artist : matchedArtist);
            } catch (Exception ignored) {
                // Keep the station logo as the notification fallback.
            }
        }
        ArtworkResult result = new ArtworkResult(found, matchedArtist, matchedTitle, matchedAlbum);
        if (!found.isEmpty()) {
            synchronized (artworkLookupCache) {
                if (artworkLookupCache.size() >= 128) artworkLookupCache.clear();
                artworkLookupCache.put(cacheKey, new String[] { found, matchedArtist, matchedTitle, matchedAlbum });
            }
        }
        return result;
    }

    static final class ArtworkResult {
        final String url;
        final String artist;
        final String title;
        final String album;

        ArtworkResult(String url, String artist, String title, String album) {
            this.url = url;
            this.artist = artist;
            this.title = title;
            this.album = album;
        }
    }

    static String onlineArtworkSource(String url) {
        // The artist fallback returns Wikimedia Commons pictures.
        return url.startsWith("https://commons.wikimedia.org/wiki/Special:FilePath/")
            ? "online-artist" : "online-cover";
    }

    private static int radioParadiseChannel(String station) {
        String name = station.toLowerCase(Locale.ROOT);
        if (name.contains("mellow")) return 1;
        if (name.contains("rock")) return 2;
        if (name.contains("global") || name.contains("world") || name.contains("eclectic")) return 3;
        return 0;
    }

    private static JSONObject findItunesTrack(String artist, String title) throws Exception {
        if (artist.isEmpty() || title.isEmpty()) return null;
        JSONObject direct = bestItunesTrack(searchItunes(artist + " " + title, "song"), artist, title);
        if (direct != null) return direct;
        // Some stream providers label the two display fields backwards.
        return bestItunesTrack(searchItunes(title + " " + artist, "song"), title, artist);
    }

    private static JSONObject findItunesAlbum(String artist, String album) throws Exception {
        if (artist.isEmpty() || album.isEmpty()) return null;
        JSONObject results = searchItunes(artist + " " + album, "album");
        JSONArray items = results.optJSONArray("results");
        if (items == null) return null;
        JSONObject best = null;
        double bestScore = 0;
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item == null) continue;
            double artistScore = textScore(artist, item.optString("artistName", ""));
            double albumScore = textScore(album, item.optString("collectionName", ""));
            if (artistScore >= 0.84 && albumScore >= 0.88 && artistScore + albumScore > bestScore) {
                best = item;
                bestScore = artistScore + albumScore;
            }
        }
        return best;
    }

    private static String findMusicBrainzTrackCover(String artist, String title) throws Exception {
        String query = "artist:\"" + artist + "\" AND recording:\"" + title + "\"";
        JSONObject response = getJson(
            "https://musicbrainz.org/ws/2/recording/?query=" + enc(query) + "&fmt=json&limit=5",
            true
        );
        JSONArray recordings = response.optJSONArray("recordings");
        if (recordings == null) return "";
        int checkedReleases = 0;

        for (int i = 0; i < recordings.length(); i++) {
            JSONObject recording = recordings.optJSONObject(i);
            if (recording == null || recording.optInt("score") < 90
                || textScore(title, recording.optString("title", "")) < 0.90) continue;
            JSONArray credits = recording.optJSONArray("artist-credit");
            if (credits == null || artistCreditScore(artist, credits) < 0.84) continue;
            JSONArray releases = recording.optJSONArray("releases");
            if (releases == null) continue;

            for (int j = 0; j < releases.length(); j++) {
                JSONObject release = releases.optJSONObject(j);
                String id = release == null ? "" : release.optString("id", "");
                if (id.isEmpty()) continue;
                String cover = "https://coverartarchive.org/release/" + id + "/front-500";
                if (checkedReleases++ >= 5) return "";
                try {
                    if (isImage(cover)) return cover;
                } catch (Exception ignored) {
                    // Try the next exact recording release.
                }
            }
        }
        return "";
    }

    private static JSONObject searchItunes(String term, String entity) throws Exception {
        return getJson("https://itunes.apple.com/search?term=" + enc(term) + "&entity=" + entity + "&limit=25&country=us", false);
    }

    private static JSONObject bestItunesTrack(JSONObject response, String artist, String title) {
        JSONArray items = response.optJSONArray("results");
        if (items == null) return null;
        JSONObject best = null;
        double bestScore = 0;
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item == null) continue;
            double artistScore = textScore(artist, item.optString("artistName", ""));
            double titleScore = textScore(title, item.optString("trackName", ""));
            double score = artistScore + titleScore;
            if (artistScore >= 0.84 && titleScore >= 0.90 && score > bestScore) {
                best = item;
                bestScore = score;
            }
        }
        return best;
    }

    private static String largerArtwork(String address) {
        return address.replace("100x100bb", "600x600bb").replace("100x100-75", "600x600-75");
    }

    private static String exactReleaseGroup(String artist, String album) throws Exception {
        String q = "artist:\"" + artist + "\" AND releasegroup:\"" + album + "\"";
        JSONObject result = getJson("https://musicbrainz.org/ws/2/release-group/?query=" + enc(q) + "&fmt=json&limit=5", true);
        JSONArray groups = result.optJSONArray("release-groups");
        if (groups == null) return "";
        for (int i = 0; i < groups.length(); i++) {
            JSONObject group = groups.optJSONObject(i);
            if (group == null || group.optInt("score") < 90 || textScore(album, group.optString("title", "")) < 0.82) continue;
            JSONArray credits = group.optJSONArray("artist-credit");
            if (credits != null && artistCreditScore(artist, credits) >= 0.76) return group.optString("id", "");
        }
        return "";
    }

    private static double trackMatchScore(String expectedArtist, String expectedTitle, String foundArtist, String foundTitle) {
        return textScore(expectedArtist, foundArtist) + textScore(expectedTitle, foundTitle);
    }

    private static double textScore(String expected, String actual) {
        String a = normalized(expected);
        String b = normalized(actual);
        if (a.isEmpty() || b.isEmpty()) return 0;
        if (a.equals(b)) return 1;
        if (a.contains(b) || b.contains(a)) return 0.88;
        Set<String> left = new HashSet<>();
        Set<String> right = new HashSet<>();
        for (String token : a.split(" ")) if (!token.isEmpty()) left.add(token);
        for (String token : b.split(" ")) if (!token.isEmpty()) right.add(token);
        Set<String> intersection = new HashSet<>(left);
        intersection.retainAll(right);
        return intersection.isEmpty() ? 0 : (double) intersection.size() / Math.max(left.size(), right.size());
    }

    private static String normalized(String value) {
        return Normalizer.normalize(value, Normalizer.Form.NFD)
            .replaceAll("\\p{M}+", "")
            .toLowerCase(Locale.ROOT)
            .replaceAll("[^a-z0-9]+", " ")
            .trim()
            .replaceAll("\\s+", " ");
    }

    private static double artistCreditScore(String expected, JSONArray credits) {
        double best = 0;
        for (int i = 0; i < credits.length(); i++) {
            JSONObject credit = credits.optJSONObject(i);
            if (credit == null) continue;
            JSONObject artist = credit.optJSONObject("artist");
            if (artist != null) best = Math.max(best, textScore(expected, artist.optString("name", "")));
            best = Math.max(best, textScore(expected, credit.optString("name", "")));
        }
        return best;
    }

    private static String enc(String value) throws Exception {
        return URLEncoder.encode(value, StandardCharsets.UTF_8.name());
    }

    private static JSONObject getJson(String address, boolean musicBrainz) throws Exception {
        if (musicBrainz) {
            synchronized (AxnMediaPlugin.class) {
                long wait = 1100 - (System.currentTimeMillis() - lastMusicBrainzRequestAt);
                if (wait > 0) Thread.sleep(wait);
                lastMusicBrainzRequestAt = System.currentTimeMillis();
            }
        }
        HttpURLConnection connection = (HttpURLConnection) new URL(address).openConnection();
        connection.setConnectTimeout(7000);
        connection.setReadTimeout(7000);
        connection.setRequestProperty("Accept", "application/json");
        if (musicBrainz) connection.setRequestProperty("User-Agent", "TastyTunes/0.13.12 (https://github.com/mjoblin/tastytunes)");
        try (InputStream input = connection.getInputStream(); ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[4096];
            for (int read; (read = input.read(buffer)) != -1;) {
                if (bytes.size() + read > 2 * 1024 * 1024) throw new java.io.IOException("API response too large");
                bytes.write(buffer, 0, read);
            }
            return new JSONObject(bytes.toString(StandardCharsets.UTF_8.name()));
        } finally {
            connection.disconnect();
        }
    }

    private static boolean isImage(String address) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(address).openConnection();
        connection.setConnectTimeout(7000);
        connection.setReadTimeout(7000);
        connection.setInstanceFollowRedirects(true);
        try {
            return connection.getResponseCode() >= 200 && connection.getResponseCode() < 300
                && connection.getContentType() != null && connection.getContentType().toLowerCase().startsWith("image/");
        } finally {
            connection.disconnect();
        }
    }

    private static String artistImage(String artist) throws Exception {
        String q = "artist:\"" + artist + "\"";
        JSONObject search = getJson("https://musicbrainz.org/ws/2/artist/?query=" + enc(q) + "&fmt=json&limit=1", true);
        JSONArray artists = search.optJSONArray("artists");
        if (artists == null || artists.length() == 0) return "";
        JSONObject match = artists.getJSONObject(0);
        if (match.optInt("score") < 85 || textScore(artist, match.optString("name", "")) < 0.78) return "";
        String id = match.optString("id", "");
        if (id.isEmpty()) return "";
        JSONObject info = getJson("https://musicbrainz.org/ws/2/artist/" + id + "?inc=url-rels&fmt=json", true);
        JSONArray relations = info.optJSONArray("relations");
        if (relations == null) return "";
        String qid = "";
        for (int i = 0; i < relations.length(); i++) {
            JSONObject relation = relations.optJSONObject(i);
            if (relation == null || !"wikidata".equals(relation.optString("type"))) continue;
            String resource = relation.optJSONObject("url") == null ? "" : relation.getJSONObject("url").optString("resource", "");
            int slash = resource.lastIndexOf('/');
            if (slash >= 0) qid = resource.substring(slash + 1);
            break;
        }
        if (!qid.matches("Q[0-9]+")) return "";
        JSONObject entity = getJson("https://www.wikidata.org/wiki/Special:EntityData/" + qid + ".json", false);
        JSONObject entities = entity.optJSONObject("entities");
        JSONObject item = entities == null ? null : entities.optJSONObject(qid);
        JSONObject claims = item == null ? null : item.optJSONObject("claims");
        JSONArray images = claims == null ? null : claims.optJSONArray("P18");
        if (images == null || images.length() == 0) return "";
        JSONObject mainsnak = images.getJSONObject(0).optJSONObject("mainsnak");
        JSONObject data = mainsnak == null ? null : mainsnak.optJSONObject("datavalue");
        String filename = data == null ? "" : data.optString("value", "");
        if (filename.isEmpty()) return "";
        return "https://commons.wikimedia.org/wiki/Special:FilePath/" + enc(filename) + "?width=900";
    }

    @PluginMethod
    public void connect(PluginCall call) {
        String host = call.getString("host");
        if (host == null || host.trim().isEmpty()) {
            call.reject("A streamer IP address is required");
            return;
        }

        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "notificationPermissionResult");
            return;
        }
        startService(host, call);
    }

    @PermissionCallback
    private void notificationPermissionResult(PluginCall call) {
        if (getPermissionState("notifications") != PermissionState.GRANTED) {
            Diagnostics.get(getContext()).record("Notification connection", "permission-denied");
            JSObject result = new JSObject();
            result.put("notificationPermission", false);
            call.resolve(result);
            return;
        }
        startService(call.getString("host"), call);
    }

    private void startService(String host, PluginCall call) {
        Intent intent = new Intent(getContext(), MediaNotificationService.class)
            .setAction(MediaNotificationService.ACTION_CONNECT)
            .putExtra(MediaNotificationService.EXTRA_HOST, host);
        ContextCompat.startForegroundService(getContext(), intent);
        JSObject result = new JSObject();
        result.put("notificationPermission", true);
        call.resolve(result);
    }
}
