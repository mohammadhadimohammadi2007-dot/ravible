package tandem;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.Executors;

import com.sedmelluq.discord.lavaplayer.tools.io.HttpInterface;
import com.sedmelluq.discord.lavaplayer.track.AudioItem;
import com.sedmelluq.discord.lavaplayer.track.AudioPlaylist;
import com.sedmelluq.discord.lavaplayer.track.AudioReference;
import com.sedmelluq.discord.lavaplayer.track.AudioTrack;

import dev.lavalink.youtube.YoutubeAudioSourceManager;
import dev.lavalink.youtube.clients.Music;
import dev.lavalink.youtube.clients.Web;
import dev.lavalink.youtube.clients.WebEmbedded;
import dev.lavalink.youtube.clients.AndroidVr;
import dev.lavalink.youtube.clients.MWeb;
import dev.lavalink.youtube.clients.TvHtml5Simply;
import dev.lavalink.youtube.clients.Android;
import dev.lavalink.youtube.clients.Ios;
import dev.lavalink.youtube.clients.skeleton.Client;
import dev.lavalink.youtube.track.format.StreamFormat;
import dev.lavalink.youtube.track.format.TrackFormats;

/**
 * Minimal HTTP resolver around lavalink's youtube-source.
 *
 * Why this exists: on an Iranian datacenter IP, yt-dlp is refused with
 * "Sign in to confirm you're not a bot" for most tracks, while the same
 * network resolves fine through youtube-source's client rotation. Measured
 * head-to-head on the production host: youtube-source 3/3, yt-dlp 1/3.
 *
 * Lavalink itself can't help directly — it streams Opus into a Discord voice
 * connection and never exposes the CDN URL over REST. So we use the library
 * it wraps and hand the URL back over plain HTTP, which is exactly the shape
 * `/api/tracks/stream` already consumes for the yt-dlp path.
 *
 *   GET /resolve?q=<search terms>   -> {"url","mime","duration","title","identifier"}
 *   GET /healthz                    -> ok
 *
 * The URL is a short-lived googlevideo link bound to this host's IP, so the
 * caller must proxy the bytes rather than redirect the browser to it.
 */
public class Resolver {

    private static final int PORT = Integer.parseInt(System.getenv().getOrDefault("PORT", "4417"));

    // Client order matters: the ones that currently survive the bot check on a
    // blocked IP go first. Music and Web tend to hold up best; the embedded
    // and VR clients are the fallbacks that used to be enough on their own.
    // Kept as our own field: the source manager doesn't expose the client list
    // back to us, and we need to walk it by hand when one client is refused.
    // Web goes first because it is the only client that consumes the PO token
    // we inject below, and a token-backed URL is the one YouTube will actually
    // serve bytes for. The rest are fallbacks for when Web is refused.
    private static final Client[] CLIENTS = {
            new Web(), new Music(), new WebEmbedded(), new AndroidVr(),
            new MWeb(), new TvHtml5Simply(), new Android(), new Ios()
    };

    /** bgutil PO-token provider, same sidecar yt-dlp uses. */
    private static final String POT_URL =
            System.getenv().getOrDefault("YTDLP_POT_BASE_URL", "http://bgutil:4416");

    private static final YoutubeAudioSourceManager SOURCE =
            new YoutubeAudioSourceManager(true, CLIENTS);

    /**
     * Mint a PO token from bgutil and hand it to the Web client.
     *
     * Without this the resolved googlevideo URL comes back with no `pot`
     * parameter and YouTube answers the actual byte fetch with 403 — the URL
     * resolves fine and is still useless. Tokens expire (bgutil reports
     * `expiresAt`), so this re-runs on a timer rather than once at boot.
     */
    private static void refreshPoToken() {
        try {
            java.net.HttpURLConnection c =
                    (java.net.HttpURLConnection) java.net.URI.create(POT_URL + "/get_pot").toURL().openConnection();
            c.setRequestMethod("POST");
            c.setRequestProperty("Content-Type", "application/json");
            c.setDoOutput(true);
            c.setConnectTimeout(8000);
            c.setReadTimeout(15000);
            try (OutputStream os = c.getOutputStream()) {
                os.write("{}".getBytes(StandardCharsets.UTF_8));
            }
            String body = new String(c.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
            String poToken = extract(body, "poToken");
            String visitorData = extract(body, "contentBinding");
            if (poToken != null && visitorData != null) {
                Web.setPoTokenAndVisitorData(poToken, visitorData);
                System.out.println("[ytresolver] PO token refreshed (" + poToken.length() + " chars)");
            } else {
                System.out.println("[ytresolver] bgutil gave no usable token");
            }
        } catch (Exception e) {
            System.out.println("[ytresolver] PO token refresh failed: " + e.getMessage());
        }
    }

    /** Pull one string field out of a flat JSON object without a JSON dep. */
    private static String extract(String json, String key) {
        String needle = "\"" + key + "\"";
        int k = json.indexOf(needle);
        if (k < 0) return null;
        int colon = json.indexOf(':', k + needle.length());
        if (colon < 0) return null;
        int start = json.indexOf('"', colon + 1);
        if (start < 0) return null;
        StringBuilder sb = new StringBuilder();
        for (int i = start + 1; i < json.length(); i++) {
            char ch = json.charAt(i);
            if (ch == '\\' && i + 1 < json.length()) { sb.append(json.charAt(++i)); continue; }
            if (ch == '"') break;
            sb.append(ch);
        }
        return sb.length() == 0 ? null : sb.toString();
    }

    public static void main(String[] args) throws IOException {
        refreshPoToken();
        // bgutil's tokens are short-lived; re-mint well inside that window.
        Executors.newSingleThreadScheduledExecutor(r -> {
            Thread t = new Thread(r, "pot-refresh");
            t.setDaemon(true);
            return t;
        }).scheduleAtFixedRate(Resolver::refreshPoToken, 30, 30, java.util.concurrent.TimeUnit.MINUTES);

        HttpServer server = HttpServer.create(new InetSocketAddress("0.0.0.0", PORT), 0);
        server.createContext("/healthz", ex -> respond(ex, 200, "ok"));
        server.createContext("/resolve", Resolver::handleResolve);
        server.setExecutor(Executors.newFixedThreadPool(4));
        server.start();
        System.out.println("[ytresolver] listening on " + PORT);
    }

    private static void handleResolve(HttpExchange ex) throws IOException {
        String query = param(ex, "q");
        if (query == null || query.isBlank()) {
            respond(ex, 400, "{\"error\":\"missing_query\"}");
            return;
        }
        try {
            AudioTrack track = firstTrack(query);
            if (track == null) {
                respond(ex, 404, "{\"error\":\"no_match\"}");
                return;
            }
            String videoId = track.getIdentifier();
            TrackFormats formats = null;
            // Walk the client list ourselves: loadFormats throws per-client when
            // that client is the one being refused, and the next may still work.
            for (Client client : CLIENTS) {
                // Each attempt gets its own interface so a client that dies
                // mid-handshake can't poison the connection the next one uses.
                try (HttpInterface http = SOURCE.getHttpInterfaceManager().getInterface()) {
                    formats = client.loadFormats(SOURCE, http, videoId);
                    if (formats != null && formats.getBestFormat() != null) break;
                    formats = null;
                } catch (Throwable t) {
                    // Deliberately Throwable, not Exception: youtube-source
                    // signals a refused client with CannotBeLoaded, which does
                    // not extend Exception. Log which client lost and why —
                    // silently falling through here hid that Web was failing
                    // and MWeb was answering with a URL YouTube then 403s.
                    String m = t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage();
                    System.out.println("[ytresolver]   " + client.getIdentifier() + " -> " + m);
                }
            }
            if (formats == null) {
                respond(ex, 502, "{\"error\":\"no_formats\"}");
                return;
            }
            StreamFormat best = formats.getBestFormat();
            String url = best.getUrl().toString();
            String mime = String.valueOf(best.getType());
            String json = "{"
                    + "\"url\":" + jsonString(url) + ","
                    + "\"mime\":" + jsonString(mime) + ","
                    + "\"duration\":" + (track.getDuration() / 1000) + ","
                    + "\"title\":" + jsonString(track.getInfo().title) + ","
                    + "\"identifier\":" + jsonString(videoId)
                    + "}";
            respond(ex, 200, json);
        } catch (Exception e) {
            String msg = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
            System.out.println("[ytresolver] failed \"" + query + "\": " + msg);
            respond(ex, 502, "{\"error\":" + jsonString(msg) + "}");
        }
    }

    /** Search YouTube and return the first playable track, or null. */
    private static AudioTrack firstTrack(String query) {
        AudioItem item = SOURCE.loadItem(null, new AudioReference("ytsearch:" + query, null));
        if (item instanceof AudioTrack) return (AudioTrack) item;
        if (item instanceof AudioPlaylist) {
            AudioPlaylist list = (AudioPlaylist) item;
            if (!list.getTracks().isEmpty()) return list.getTracks().get(0);
        }
        return null;
    }

    private static String param(HttpExchange ex, String key) {
        String raw = ex.getRequestURI().getRawQuery();
        if (raw == null) return null;
        Map<String, String> out = new HashMap<>();
        for (String pair : raw.split("&")) {
            int i = pair.indexOf('=');
            if (i <= 0) continue;
            out.put(URLDecoder.decode(pair.substring(0, i), StandardCharsets.UTF_8),
                    URLDecoder.decode(pair.substring(i + 1), StandardCharsets.UTF_8));
        }
        return out.get(key);
    }

    private static String jsonString(String s) {
        if (s == null) return "null";
        StringBuilder sb = new StringBuilder("\"");
        for (char c : s.toCharArray()) {
            switch (c) {
                case '"': sb.append("\\\""); break;
                case '\\': sb.append("\\\\"); break;
                case '\n': sb.append("\\n"); break;
                case '\r': sb.append("\\r"); break;
                case '\t': sb.append("\\t"); break;
                default:
                    if (c < 0x20) sb.append(String.format("\\u%04x", (int) c));
                    else sb.append(c);
            }
        }
        return sb.append('"').toString();
    }

    private static void respond(HttpExchange ex, int code, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        ex.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
        ex.sendResponseHeaders(code, bytes.length);
        try (OutputStream os = ex.getResponseBody()) {
            os.write(bytes);
        }
    }
}
