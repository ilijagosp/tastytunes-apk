package app.tastytunes.mobile;

import android.Manifest;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.Build;
import android.util.Base64;
import android.util.LruCache;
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
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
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
    private static final Map<String, ArtworkResult> artworkLookupCache = new HashMap<>();
    private static final LruCache<String, Bitmap> verifiedRadioCovers = new LruCache<>(4);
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
        Bitmap bitmap = url.isEmpty() ? null : MediaNotificationService.getOnlineArtworkBitmap(url);
        if (call.getBoolean("radio", false) && bitmap == null) url = "";
        result.put("url", url);
        if (!url.isEmpty()) result.put("source", onlineArtworkSource(url));
        if (bitmap != null) result.put("dataUrl", bitmapDataUrl(bitmap));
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
            try {
                Bitmap verified = getVerifiedRadioCover(address);
                JSObject result = new JSObject();
                if (verified != null) {
                    result.put("dataUrl", bitmapDataUrl(verified));
                } else {
                    ArtworkDownload downloaded = downloadArtwork(address, 7000);
                    result.put("dataUrl", "data:" + downloaded.mime + ";base64,"
                        + Base64.encodeToString(downloaded.bytes, Base64.NO_WRAP));
                }
                call.resolve(result);
            } catch (Exception error) {
                call.reject("Artwork could not be loaded", error);
            }
        }, "TastyTunes-artwork").start();
    }

    private static String bitmapDataUrl(Bitmap bitmap) {
        int longestSide = Math.max(bitmap.getWidth(), bitmap.getHeight());
        if (longestSide > 512) {
            float scale = 512f / longestSide;
            bitmap = Bitmap.createScaledBitmap(bitmap, Math.max(1, Math.round(bitmap.getWidth() * scale)),
                Math.max(1, Math.round(bitmap.getHeight() * scale)), true);
        }
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        bitmap.compress(Bitmap.CompressFormat.JPEG, 88, bytes);
        return "data:image/jpeg;base64," + Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP);
    }

    private static ArtworkDownload downloadArtwork(String address, int timeoutMs) throws IOException {
        if (!(address.startsWith("http://") || address.startsWith("https://"))) {
            throw new IOException("Artwork URL must use HTTP or HTTPS");
        }
        HttpURLConnection connection = (HttpURLConnection) new URL(address).openConnection();
        connection.setConnectTimeout(timeoutMs);
        connection.setReadTimeout(timeoutMs);
        connection.setInstanceFollowRedirects(true);
        connection.setRequestProperty("Accept", "image/*");
        try {
            int status = connection.getResponseCode();
            if (status < 200 || status >= 300) throw new IOException("Artwork request failed");
            String mime = connection.getContentType();
            if (mime == null || !mime.toLowerCase(Locale.ROOT).startsWith("image/")) mime = "image/jpeg";
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            try (InputStream input = connection.getInputStream()) {
                for (int read; (read = input.read(buffer)) != -1;) {
                    if (bytes.size() + read > 8 * 1024 * 1024) throw new IOException("Artwork is too large");
                    bytes.write(buffer, 0, read);
                }
            }
            return new ArtworkDownload(mime, bytes.toByteArray());
        } finally {
            connection.disconnect();
        }
    }

    private static final class ArtworkDownload {
        final String mime;
        final byte[] bytes;

        ArtworkDownload(String mime, byte[] bytes) {
            this.mime = mime;
            this.bytes = bytes;
        }
    }

    static Bitmap getVerifiedRadioCover(String url) {
        return verifiedRadioCovers.get(url);
    }

    private static boolean verifyRadioCover(String url, Set<String> checkedCovers) {
        if (url.isEmpty() || !checkedCovers.add(url)) return false;
        if (getVerifiedRadioCover(url) != null) return true;
        try {
            byte[] bytes = downloadArtwork(url, 3000).bytes;
            BitmapFactory.Options options = new BitmapFactory.Options();
            options.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
            int longestSide = Math.max(options.outWidth, options.outHeight);
            if (longestSide <= 0) return false;
            options.inJustDecodeBounds = false;
            options.inSampleSize = 1;
            while (longestSide / options.inSampleSize > 1024) options.inSampleSize *= 2;
            Bitmap bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
            if (bitmap == null) return false;
            verifiedRadioCovers.put(url, bitmap);
            return true;
        } catch (IOException | RuntimeException ignored) {
            return false;
        }
    }

    @PluginMethod
    public void lookupArtwork(PluginCall call) {
        String artist = call.getString("artist", "").trim();
        String album = call.getString("album", "").trim();
        String title = call.getString("title", "").trim();
        String station = call.getString("station", "").trim();
        boolean radio = call.getBoolean("radio", !station.isEmpty());
        boolean forceRefresh = call.getBoolean("forceRefresh", false);
        new Thread(() -> {
            ArtworkResult artwork = resolveArtwork(artist, album, title, station, radio, forceRefresh);
            JSObject result = new JSObject();
            result.put("url", artwork.url);
            if (!artwork.url.isEmpty()) result.put("source", onlineArtworkSource(artwork.url));
            result.put("artist", artwork.artist);
            result.put("title", artwork.title);
            result.put("album", artwork.album);
            call.resolve(result);
        }, "TastyTunes-art-lookup").start();
    }

    static ArtworkResult resolveArtwork(
        String artist, String album, String title, String station, boolean radio, boolean forceRefresh
    ) {
        String cacheKey = (artist + "\u0000" + album + "\u0000" + title + "\u0000" + station + "\u0000" + radio)
            .toLowerCase(Locale.ROOT);
        synchronized (artworkLookupCache) {
            ArtworkResult cached = forceRefresh ? artworkLookupCache.remove(cacheKey) : artworkLookupCache.get(cacheKey);
            if (!forceRefresh && cached != null && (!radio || getVerifiedRadioCover(cached.url) != null)) {
                return cached;
            }
            if (forceRefresh && cached != null && radio) verifiedRadioCovers.remove(cached.url);
        }
        ArtworkResult result = radio ? findRadioArtwork(artist, title, station) : findArtwork(artist, album, title);
        // Cache verified radio covers and successful non-radio lookups. Artist portraits
        // can be shown immediately, but a new lookup may find the actual cover later.
        if (!result.url.isEmpty() && (!radio || getVerifiedRadioCover(result.url) != null)) {
            synchronized (artworkLookupCache) {
                if (artworkLookupCache.size() >= 128) artworkLookupCache.clear();
                artworkLookupCache.put(cacheKey, result);
            }
        }
        return result;
    }

    private static ArtworkResult findArtwork(String artist, String album, String title) {
        String found = "";
        String matchedArtist = "";
        String matchedTitle = "";
        String matchedAlbum = "";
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
                found = findMusicBrainzTrackCover(artist, title, null);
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
        return new ArtworkResult(found, matchedArtist, matchedTitle, matchedAlbum);
    }

    private static ArtworkResult findRadioArtwork(String artist, String title, String station) {
        Set<String> checkedCovers = new HashSet<>();
        if (station.toLowerCase(Locale.ROOT).contains("radio paradise")) {
            try {
                JSONObject live = getJson(
                    "https://api.radioparadise.com/api/now_playing?chan=" + radioParadiseChannel(station), false
                );
                String liveArtist = live.optString("artist").trim();
                String liveTitle = live.optString("title").trim();
                boolean trackUnknown = artist.isEmpty() || title.isEmpty() || title.equalsIgnoreCase("Live radio");
                if (trackUnknown || radioTrackScore(artist, title, liveArtist, liveTitle) > 0) {
                    for (String key : new String[] { "cover", "cover_med", "cover_url" }) {
                        String url = live.optString(key);
                        if (verifyRadioCover(url, checkedCovers)) {
                            return new ArtworkResult(url, trackUnknown ? liveArtist : "",
                                trackUnknown ? liveTitle : "", live.optString("album"));
                        }
                    }
                }
            } catch (Exception ignored) {
                // Continue with the catalogue sources below.
            }
        }
        String leadArtist = RadioArtworkMatcher.leadArtist(artist);
        if (!leadArtist.isEmpty() && !title.isEmpty() && !title.equalsIgnoreCase("Live radio")) {
            String baseTitle = RadioArtworkMatcher.baseTitle(title);
            // Search both catalogues for the reported version before trying the base title.
            String[] titles = title.equals(baseTitle) ? new String[] { title } : new String[] { title, baseTitle };
            for (String searchTitle : titles) {
                try {
                    ArtworkResult result = findRadioItunesCover(artist, leadArtist, searchTitle, checkedCovers);
                    if (result != null) return result;
                } catch (Exception ignored) {
                    // A provider failure should still allow the next verified source.
                }
                try {
                    String cover = findMusicBrainzTrackCover(artist, searchTitle, checkedCovers);
                    if (!cover.isEmpty()) return new ArtworkResult(cover, "", "", "");
                } catch (Exception ignored) {
                    // Continue to the next title or the artist image.
                }
            }
        }
        String portrait = "";
        if (!leadArtist.isEmpty()) {
            try {
                portrait = artistImage(leadArtist);
            } catch (Exception ignored) {
                // Keep the station logo or vinyl placeholder.
            }
        }
        return new ArtworkResult(portrait, "", "", "");
    }

    private static ArtworkResult findRadioItunesCover(
        String artist, String leadArtist, String title, Set<String> checkedCovers
    ) throws Exception {
        JSONArray items = searchItunes(leadArtist + " " + title, "song").optJSONArray("results");
        if (items == null) return null;
        List<JSONObject> candidates = new ArrayList<>();
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item != null && !item.optString("artworkUrl100").isEmpty()
                && radioItunesScore(artist, title, item) > 0) candidates.add(item);
        }
        Collections.sort(candidates, (left, right) -> {
            int byMatch = Integer.compare(radioItunesScore(artist, title, right), radioItunesScore(artist, title, left));
            if (byMatch != 0) return byMatch;
            return Boolean.compare(left.optString("collectionArtistName").equalsIgnoreCase("Various Artists"),
                right.optString("collectionArtistName").equalsIgnoreCase("Various Artists"));
        });
        int attempts = 0;
        for (JSONObject item : candidates) {
            String small = item.optString("artworkUrl100");
            String large = largerArtwork(small);
            if (checkedCovers.contains(large) && checkedCovers.contains(small)) continue;
            if (++attempts > 3) break;
            String url = verifyRadioCover(large, checkedCovers) ? large
                : verifyRadioCover(small, checkedCovers) ? small : "";
            if (!url.isEmpty()) return new ArtworkResult(url, "", "", item.optString("collectionName"));
        }
        return null;
    }

    private static int radioItunesScore(String artist, String title, JSONObject item) {
        return radioTrackScore(artist, title, item.optString("artistName"), item.optString("trackName"));
    }

    private static int radioTrackScore(String artist, String title, String foundArtist, String foundTitle) {
        int artistScore = RadioArtworkMatcher.artistScore(artist, foundArtist);
        if (artistScore > 0 && RadioArtworkMatcher.titleMatches(title, foundTitle)) return artistScore + 2;
        // Some stations send the two fields in reverse order.
        return RadioArtworkMatcher.titleMatches(artist, foundTitle)
            ? RadioArtworkMatcher.artistScore(title, foundArtist) : 0;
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

    private static String findMusicBrainzTrackCover(String artist, String title, Set<String> checkedRadioCovers)
        throws Exception {
        boolean radio = checkedRadioCovers != null;
        String queryArtist = radio ? RadioArtworkMatcher.leadArtist(artist) : artist;
        String query = "artist:\"" + queryArtist + "\" AND recording:\"" + title + "\"";
        JSONObject response = getJson(
            "https://musicbrainz.org/ws/2/recording/?query=" + enc(query) + "&fmt=json&limit=5",
            true
        );
        JSONArray recordings = response.optJSONArray("recordings");
        if (recordings == null) return "";
        int checkedReleases = 0;

        for (int i = 0; i < recordings.length(); i++) {
            JSONObject recording = recordings.optJSONObject(i);
            if (recording == null || recording.optInt("score") < 90) continue;
            String foundTitle = recording.optString("title", "");
            JSONArray credits = recording.optJSONArray("artist-credit");
            if (credits == null) continue;
            if (radio ? !RadioArtworkMatcher.titleMatches(title, foundTitle) || !radioArtistMatches(artist, credits)
                : textScore(title, foundTitle) < 0.90 || artistCreditScore(artist, credits) < 0.84) continue;
            JSONArray releases = recording.optJSONArray("releases");
            if (releases == null) continue;

            for (int j = 0; j < releases.length(); j++) {
                JSONObject release = releases.optJSONObject(j);
                String id = release == null ? "" : release.optString("id", "");
                if (id.isEmpty()) continue;
                String cover = "https://coverartarchive.org/release/" + id + "/front-500";
                if (radio && checkedRadioCovers.contains(cover)) continue;
                if (checkedReleases++ >= (radio ? 3 : 5)) return "";
                try {
                    if (radio ? verifyRadioCover(cover, checkedRadioCovers) : isImage(cover)) return cover;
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

    private static boolean radioArtistMatches(String artist, JSONArray credits) {
        JSONObject first = credits.optJSONObject(0);
        if (first == null) return false;
        if (credits.length() == 1) {
            JSONObject creditedArtist = first.optJSONObject("artist");
            return RadioArtworkMatcher.artistScore(artist, first.optString("name")) > 0
                || (creditedArtist != null && RadioArtworkMatcher.artistScore(artist, creditedArtist.optString("name")) > 0);
        }
        StringBuilder creditedNames = new StringBuilder();
        for (int i = 0; i < credits.length(); i++) {
            JSONObject credit = credits.optJSONObject(i);
            if (credit == null) continue;
            JSONObject creditedArtist = credit.optJSONObject("artist");
            creditedNames.append(credit.optString("name", creditedArtist == null ? "" : creditedArtist.optString("name")));
            creditedNames.append(credit.optString("joinphrase"));
        }
        return RadioArtworkMatcher.artistScore(artist, creditedNames.toString()) > 0;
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
