package app.tastytunes.mobile;

import android.content.Context;
import android.net.wifi.WifiManager;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.InputStream;
import java.net.DatagramPacket;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.MulticastSocket;
import java.net.URL;
import java.net.HttpURLConnection;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.xmlpull.v1.XmlPullParser;
import android.util.Xml;

@CapacitorPlugin(name = "AxnDiscovery")
public class AxnDiscoveryPlugin extends Plugin {
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private static final String GROUP = "239.255.255.250";
    private static final int PORT = 1900;
    private static final String SEARCH =
        "M-SEARCH * HTTP/1.1\r\n" +
        "HOST: 239.255.255.250:1900\r\n" +
        "MAN: \"ssdp:discover\"\r\n" +
        "MX: 2\r\n" +
        "ST: urn:schemas-upnp-org:device:MediaRenderer:1\r\n\r\n";

    @PluginMethod
    public void discover(PluginCall call) {
        executor.execute(() -> {
            try {
                JSArray devices = new JSArray();
                for (Device device : findDevices()) {
                    JSObject item = new JSObject();
                    item.put("host", device.host);
                    item.put("name", device.name);
                    item.put("model", device.model);
                    item.put("udn", device.udn);
                    devices.put(item);
                }
                JSObject result = new JSObject();
                result.put("devices", devices);
                call.resolve(result);
            } catch (Exception error) {
                call.reject("Streamer discovery failed", error);
            }
        });
    }

    private ArrayList<Device> findDevices() throws Exception {
        Map<String, Device> found = new LinkedHashMap<>();
        ArrayList<String> locations = new ArrayList<>();
        WifiManager wifi = (WifiManager) getContext().getApplicationContext()
            .getSystemService(Context.WIFI_SERVICE);
        WifiManager.MulticastLock lock = wifi == null ? null : wifi.createMulticastLock("TastyTunes-SSDP");
        MulticastSocket socket = null;
        try {
            if (lock != null) lock.acquire();
            socket = new MulticastSocket(null);
            socket.setReuseAddress(true);
            socket.bind(new InetSocketAddress(0));
            socket.setSoTimeout(350);
            byte[] request = SEARCH.getBytes(java.nio.charset.StandardCharsets.US_ASCII);
            InetAddress multicast = InetAddress.getByName(GROUP);
            long end = System.currentTimeMillis() + 2800;
            long nextSend = 0;
            byte[] bytes = new byte[8192];
            while (System.currentTimeMillis() < end) {
                long now = System.currentTimeMillis();
                if (now >= nextSend) {
                    socket.send(new DatagramPacket(request, request.length, multicast, PORT));
                    nextSend = now + 450;
                }
                try {
                    DatagramPacket response = new DatagramPacket(bytes, bytes.length);
                    socket.receive(response);
                    String message = new String(response.getData(), 0, response.getLength(), java.nio.charset.StandardCharsets.US_ASCII);
                    for (String line : message.split("\\r?\\n")) {
                        if (line.regionMatches(true, 0, "location:", 0, 9)) {
                            String location = line.substring(9).trim();
                            if (!locations.contains(location)) locations.add(location);
                        }
                    }
                } catch (java.net.SocketTimeoutException ignored) {
                    // Keep probing until the short discovery window closes.
                }
            }
            for (String location : locations) {
                try {
                    Device device = readDescription(location);
                    if (device != null) {
                        Device previous = found.get(device.host);
                        if (previous == null || previous.name.equals(previous.model)) {
                            found.put(device.host, device);
                        }
                    }
                } catch (Exception ignored) {
                    // A stale or non-Cambridge UPnP response is not a streamer.
                }
            }
        } finally {
            if (socket != null) socket.close();
            if (lock != null && lock.isHeld()) lock.release();
        }
        return new ArrayList<>(found.values());
    }

    private Device readDescription(String location) throws Exception {
        URL url = new URL(location);
        if (!"http".equalsIgnoreCase(url.getProtocol())) return null;
        HttpURLConnection connection = (HttpURLConnection) url.openConnection();
        connection.setConnectTimeout(2500);
        connection.setReadTimeout(2500);
        connection.setRequestMethod("GET");
        try (InputStream stream = connection.getInputStream()) {
            XmlPullParser parser = Xml.newPullParser();
            parser.setInput(stream, null);
            int depth = 0;
            int deviceDepth = -1;
            String currentTag = "";
            String manufacturer = "";
            String name = "";
            String model = "";
            String udn = "";
            int event;
            while ((event = parser.next()) != XmlPullParser.END_DOCUMENT) {
                if (event == XmlPullParser.START_TAG) {
                    depth++;
                    String tag = parser.getName();
                    if ("device".equals(tag) && deviceDepth < 0) deviceDepth = depth;
                    if (deviceDepth > 0 && depth == deviceDepth + 1) currentTag = tag;
                } else if (event == XmlPullParser.TEXT && deviceDepth > 0 && depth == deviceDepth + 1) {
                    String value = parser.getText().trim();
                    if ("manufacturer".equals(currentTag)) manufacturer = value;
                    else if ("friendlyName".equals(currentTag)) name = value;
                    else if ("modelName".equals(currentTag)) model = value;
                    else if ("UDN".equals(currentTag)) udn = value.replaceFirst("(?i)^uuid:", "");
                } else if (event == XmlPullParser.END_TAG) {
                    if (depth == deviceDepth) break;
                    if (depth == deviceDepth + 1) currentTag = "";
                    depth--;
                }
            }
            if (!manufacturer.toLowerCase(java.util.Locale.ROOT).contains("cambridge audio")) return null;
            String host = InetAddress.getByName(url.getHost()).getHostAddress();
            return new Device(host, name.isEmpty() ? model : name, model, udn);
        } finally {
            connection.disconnect();
        }
    }

    private static final class Device {
        final String host;
        final String name;
        final String model;
        final String udn;

        Device(String host, String name, String model, String udn) {
            this.host = host;
            this.name = name;
            this.model = model;
            this.udn = udn;
        }
    }
}
