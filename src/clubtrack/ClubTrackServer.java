package clubtrack;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.awt.Desktop;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.InvalidPathException;
import java.nio.file.Path;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class ClubTrackServer {

    private static final Object LOCK = new Object();
    private static final List<Asset> assets = new ArrayList<>();
    private static final List<Handover> handovers = new ArrayList<>();

    private static final Path PUBLIC = Path.of("public").toAbsolutePath().normalize();
    private static final int MAX_BODY_SIZE = 1024 * 1024;

    private static final String STORE = "Club Store";
    private static final List<String> CATEGORIES = List.of("Media", "Events", "Technical", "Branding", "Sports", "Other");
    private static final List<String> CONDITIONS = List.of("Excellent", "Good", "Fair", "Needs repair");

    private static final Pattern HANDOVER_ACTION = Pattern.compile("^/api/handovers/(\\d{1,15})/(approve|reject)$");
    private static final Pattern ASSET_RETURN = Pattern.compile("^/api/assets/(\\d{1,15})/return$");

    record Result(int status, String body) {}

    static class ApiException extends RuntimeException {
        final int status;
        final String allow;
        ApiException(int status, String message) { this(status, message, null); }
        ApiException(int status, String message, String allow) {
            super(message);
            this.status = status;
            this.allow = allow;
        }
    }

    public static void main(String[] args) throws IOException {
        seed();
        int port = args.length > 0 ? Integer.parseInt(args[0]) : 3000;

        HttpServer server = HttpServer.create(new InetSocketAddress(port), 0);
        server.createContext("/", ClubTrackServer::handle);
        server.setExecutor(Executors.newCachedThreadPool());
        server.start();

        System.out.println("ClubTrack is running at http://localhost:" + port);
        try {
            if (Desktop.isDesktopSupported()) Desktop.getDesktop().browse(new URI("http://localhost:" + port));
        } catch (Exception ignored) {
            System.out.println("Open http://localhost:" + port + " in a browser.");
        }
    }

    /* ---------- request handling ---------- */

    private static void handle(HttpExchange e) throws IOException {
        try {
            String path = e.getRequestURI().getPath();   // already URL-decoded – do not decode again

            if (path.startsWith("/api/")) {
                Result r = api(e, path);
                json(e, r.status(), r.body());
                return;
            }

            String method = e.getRequestMethod();
            if (!method.equals("GET") && !method.equals("HEAD")) {
                throw new ApiException(405, "Method not allowed.", "GET, HEAD");
            }
            serveStatic(e, path);
        } catch (ApiException ex) {
            if (ex.allow != null) e.getResponseHeaders().set("Allow", ex.allow);
            json(e, ex.status, errorJson(ex.getMessage()));
        } catch (Exception ex) {
            System.err.println("Server error: " + ex);
            json(e, 500, "{\"error\":\"An internal server error occurred.\"}");
        }
    }

    private static void only(String method, String allowed) {
        if (!method.equals(allowed)) throw new ApiException(405, "Method not allowed.", allowed);
    }

    private static Result api(HttpExchange e, String path) throws IOException {
        String method = e.getRequestMethod();
        Matcher m;

        if (path.equals("/api/dashboard")) {
            only(method, "GET");
            synchronized (LOCK) { return dashboard(); }
        }

        if (path.equals("/api/assets")) {
            if (method.equals("GET")) synchronized (LOCK) { return new Result(200, assetsJson()); }
            if (method.equals("POST")) {
                Map<String, String> f = readFields(e);
                synchronized (LOCK) { return addAsset(f); }
            }
            throw new ApiException(405, "Method not allowed.", "GET, POST");
        }

        if (path.equals("/api/handovers")) {
            if (method.equals("GET")) synchronized (LOCK) { return new Result(200, jsonHandovers(handovers)); }
            if (method.equals("POST")) {
                Map<String, String> f = readFields(e);
                synchronized (LOCK) { return addHandover(f); }
            }
            throw new ApiException(405, "Method not allowed.", "GET, POST");
        }

        if ((m = HANDOVER_ACTION.matcher(path)).matches()) {
            only(method, "PATCH");
            long id = Long.parseLong(m.group(1));
            synchronized (LOCK) {
                return m.group(2).equals("approve") ? approve(id) : reject(id);
            }
        }

        if ((m = ASSET_RETURN.matcher(path)).matches()) {
            only(method, "PATCH");
            synchronized (LOCK) { return returnAsset(Long.parseLong(m.group(1))); }
        }

        throw new ApiException(404, "API endpoint not found.");
    }

    /* ---------- business logic ---------- */

    private static Result dashboard() {
        long available = assets.stream().filter(a -> a.status.equals("Available")).count();
        long pending = handovers.stream().filter(h -> h.status.equals("Pending approval")).count();
        List<Handover> recent = handovers.stream()
                .sorted(Comparator.comparingLong((Handover h) -> h.id).reversed())
                .limit(5).toList();

        return new Result(200, "{\"total\":" + assets.size()
                + ",\"available\":" + available
                + ",\"assigned\":" + (assets.size() - available)
                + ",\"pending\":" + pending
                + ",\"recent\":" + jsonHandovers(recent) + "}");
    }

    private static Result addAsset(Map<String, String> f) {
        String name = text(f, "name", "Asset name", 100, true);
        String code = text(f, "code", "Asset ID", 30, true);

        if (assets.stream().anyMatch(a -> a.code.equalsIgnoreCase(code))) {
            throw new ApiException(400, "That asset ID already exists.");
        }

        String location = text(f, "location", "Storage location", 100, false);
        Asset asset = new Asset(
                nextAssetId(), name,
                choice(f, "category", "Category", CATEGORIES, "Other"),
                code,
                choice(f, "condition", "Condition", CONDITIONS, "Good"),
                location.isEmpty() ? "Not specified" : location,
                "Unassigned", "Available");

        assets.add(asset);
        return new Result(201, asset.json());
    }

    private static Result addHandover(Map<String, String> f) {
        Asset asset = findAsset(number(f.get("assetId")));
        if (asset == null) throw new ApiException(400, "Choose a valid asset.");

        String to = text(f, "to", "Incoming member", 80, true);
        String dueDate = text(f, "dueDate", "Return date", 10, true);
        String requestedFrom = text(f, "from", "Outgoing member", 80, false);

        if (!validDate(dueDate)) throw new ApiException(400, "Enter a valid return date.");
        if (LocalDate.parse(dueDate).isBefore(LocalDate.now())) {
            throw new ApiException(400, "Return date cannot be in the past.");
        }

        String from;
        if (asset.status.equals("Available")) {
            from = STORE;
        } else {
            if (!requestedFrom.isEmpty() && !requestedFrom.equalsIgnoreCase(asset.holder)) {
                throw new ApiException(400, "The chosen asset is not held by the stated outgoing member.");
            }
            from = asset.holder;
        }

        if (from.equalsIgnoreCase(to)) {
            throw new ApiException(400, "Outgoing and incoming members cannot be the same.");
        }
        if (hasPending(asset.id, -1)) {
            throw new ApiException(400, "This asset already has a pending handover request.");
        }

        String club = text(f, "club", "Club", 80, false);
        Handover h = new Handover(
                nextHandoverId(), asset.id, from, to,
                club.isEmpty() ? "General" : club,
                dueDate,
                text(f, "notes", "Notes", 500, false),
                choice(f, "condition", "Condition", CONDITIONS, asset.condition),
                "Pending approval", LocalDate.now().toString());

        handovers.add(h);
        return new Result(201, h.json());
    }

    private static Result approve(long id) {
        Handover h = findPending(id);
        Asset asset = findAsset(h.assetId);
        if (asset == null) throw new ApiException(400, "The asset linked to this handover no longer exists.");
        if (hasPending(h.assetId, h.id)) throw new ApiException(409, "Another pending handover exists for this asset.");
        if (!asset.status.equals("Available") && !asset.holder.equalsIgnoreCase(h.from)) {
            throw new ApiException(409, "The asset holder has changed. This handover cannot be approved.");
        }

        h.status = "Completed";
        asset.holder = h.to;
        asset.status = "Assigned";
        asset.condition = h.condition;
        return new Result(200, h.json());
    }

    private static Result reject(long id) {
        Handover h = findPending(id);
        h.status = "Rejected";
        return new Result(200, h.json());
    }

    private static Result returnAsset(long id) {
        Asset asset = findAsset(id);
        if (asset == null) throw new ApiException(404, "Asset not found.");
        if (asset.status.equals("Available")) throw new ApiException(409, "This asset is already in the store.");
        if (hasPending(asset.id, -1)) {
            throw new ApiException(409, "Approve or reject the pending handover for this asset first.");
        }

        String today = LocalDate.now().toString();
        handovers.add(new Handover(nextHandoverId(), asset.id, asset.holder, STORE, "General",
                today, "Returned to store.", asset.condition, "Completed", today));

        asset.holder = "Unassigned";
        asset.status = "Available";
        return new Result(200, asset.json());
    }

    private static Handover findPending(long id) {
        return handovers.stream()
                .filter(h -> h.id == id && h.status.equals("Pending approval"))
                .findFirst()
                .orElseThrow(() -> new ApiException(404, "Pending handover not found."));
    }

    private static boolean hasPending(long assetId, long exceptId) {
        return handovers.stream().anyMatch(h ->
                h.assetId == assetId && h.id != exceptId && h.status.equals("Pending approval"));
    }

    /* ---------- request parsing ---------- */

    private static Map<String, String> readFields(HttpExchange e) throws IOException {
        byte[] bytes = e.getRequestBody().readNBytes(MAX_BODY_SIZE + 1);
        if (bytes.length > MAX_BODY_SIZE) throw new ApiException(413, "Request body is too large.");
        String input = new String(bytes, StandardCharsets.UTF_8);
        return input.isBlank() ? new HashMap<>() : new FlatJson(input).parse();
    }

    /** Strict parser for a flat JSON object (string / number / boolean / null values only). */
    private static final class FlatJson {
        private final String s;
        private int i = 0;

        FlatJson(String s) { this.s = s; }

        Map<String, String> parse() {
            Map<String, String> out = new HashMap<>();
            skip();
            expect('{');
            skip();
            if (peek() == '}') { i++; end(); return out; }
            while (true) {
                skip();
                String key = string();
                skip();
                expect(':');
                skip();
                out.put(key, value());
                skip();
                char c = next();
                if (c == ',') continue;
                if (c == '}') break;
                throw bad();
            }
            end();
            return out;
        }

        private String value() {
            if (peek() == '"') return string();
            int start = i;
            while (i < s.length() && ",}".indexOf(s.charAt(i)) < 0 && !Character.isWhitespace(s.charAt(i))) i++;
            String t = s.substring(start, i);
            if (t.equals("null")) return "";
            if (t.equals("true") || t.equals("false") || t.matches("-?\\d+(\\.\\d+)?")) return t;
            throw bad();   // nested objects / arrays are not supported
        }

        private String string() {
            expect('"');
            StringBuilder sb = new StringBuilder();
            while (true) {
                if (i >= s.length()) throw bad();
                char c = s.charAt(i++);
                if (c == '"') return sb.toString();
                if (c < 0x20) throw bad();
                if (c != '\\') { sb.append(c); continue; }
                if (i >= s.length()) throw bad();
                char n = s.charAt(i++);
                switch (n) {
                    case '"' -> sb.append('"');
                    case '\\' -> sb.append('\\');
                    case '/' -> sb.append('/');
                    case 'b' -> sb.append('\b');
                    case 'f' -> sb.append('\f');
                    case 'n' -> sb.append('\n');
                    case 'r' -> sb.append('\r');
                    case 't' -> sb.append('\t');
                    case 'u' -> {
                        if (i + 4 > s.length()) throw bad();
                        try { sb.append((char) Integer.parseInt(s.substring(i, i + 4), 16)); }
                        catch (NumberFormatException ex) { throw bad(); }
                        i += 4;
                    }
                    default -> throw bad();
                }
            }
        }

        private void skip() { while (i < s.length() && Character.isWhitespace(s.charAt(i))) i++; }
        private char peek() { return i < s.length() ? s.charAt(i) : '\0'; }
        private char next() { if (i >= s.length()) throw bad(); return s.charAt(i++); }
        private void expect(char c) { if (next() != c) throw bad(); }
        private void end() { skip(); if (i != s.length()) throw bad(); }
        private ApiException bad() { return new ApiException(400, "Invalid JSON in request body."); }
    }

    /* ---------- validation helpers ---------- */

    private static String text(Map<String, String> f, String key, String label, int max, boolean required) {
        String v = clean(f.get(key));
        if (required && v.isEmpty()) throw new ApiException(400, label + " is required.");
        if (v.length() > max) throw new ApiException(400, label + " must be " + max + " characters or fewer.");
        return v;
    }

    private static String choice(Map<String, String> f, String key, String label, List<String> allowed, String fallback) {
        String v = clean(f.get(key));
        if (v.isEmpty()) return fallback;
        for (String a : allowed) if (a.equalsIgnoreCase(v)) return a;
        throw new ApiException(400, label + " is not valid.");
    }

    private static boolean validDate(String value) {
        try { return value.length() == 10 && LocalDate.parse(value).toString().equals(value); }
        catch (DateTimeParseException ex) { return false; }
    }

    private static String clean(String value) { return value == null ? "" : value.trim(); }
    private static long number(String value) { try { return Long.parseLong(value); } catch (Exception ex) { return -1; } }
    private static Asset findAsset(long id) { return assets.stream().filter(a -> a.id == id).findFirst().orElse(null); }
    private static long nextAssetId() { return assets.stream().mapToLong(a -> a.id).max().orElse(0) + 1; }
    private static long nextHandoverId() { return handovers.stream().mapToLong(h -> h.id).max().orElse(0) + 1; }

    /* ---------- static files ---------- */

    private static void serveStatic(HttpExchange e, String requested) throws IOException {
        String relative = requested.equals("/") ? "index.html" : requested.replaceFirst("^/+", "");
        Path file;
        try {
            if (relative.indexOf('\0') >= 0) throw new InvalidPathException(relative, "NUL");
            file = PUBLIC.resolve(relative).normalize();
        } catch (InvalidPathException ex) {
            e.sendResponseHeaders(404, -1);
            e.close();
            return;
        }

        if (!file.startsWith(PUBLIC) || !Files.isRegularFile(file)) {
            e.sendResponseHeaders(404, -1);
            e.close();
            return;
        }

        String name = file.getFileName().toString().toLowerCase();
        String type =
                name.endsWith(".html") ? "text/html; charset=utf-8" :
                name.endsWith(".css") ? "text/css; charset=utf-8" :
                name.endsWith(".js") ? "application/javascript; charset=utf-8" :
                name.endsWith(".json") ? "application/json; charset=utf-8" :
                name.endsWith(".svg") ? "image/svg+xml" :
                name.endsWith(".png") ? "image/png" :
                name.endsWith(".jpg") || name.endsWith(".jpeg") ? "image/jpeg" :
                name.endsWith(".webp") ? "image/webp" :
                name.endsWith(".ico") ? "image/x-icon" : "application/octet-stream";

        byte[] bytes = Files.readAllBytes(file);
        e.getResponseHeaders().set("Content-Type", type);
        e.getResponseHeaders().set("Cache-Control", "no-cache");
        e.getResponseHeaders().set("X-Content-Type-Options", "nosniff");

        if (e.getRequestMethod().equals("HEAD")) {
            e.getResponseHeaders().set("Content-Length", String.valueOf(bytes.length));
            e.sendResponseHeaders(200, -1);
            e.close();
            return;
        }
        e.sendResponseHeaders(200, bytes.length);
        e.getResponseBody().write(bytes);
        e.close();
    }

    /* ---------- JSON output ---------- */

    private static void json(HttpExchange e, int status, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        e.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
        e.getResponseHeaders().set("Cache-Control", "no-store");
        e.getResponseHeaders().set("X-Content-Type-Options", "nosniff");
        e.sendResponseHeaders(status, bytes.length);
        e.getResponseBody().write(bytes);
        e.close();
    }

    private static String errorJson(String message) { return "{\"error\":\"" + escape(message) + "\"}"; }
    private static String assetsJson() { return "[" + String.join(",", assets.stream().map(Asset::json).toList()) + "]"; }
    private static String jsonHandovers(List<Handover> list) { return "[" + String.join(",", list.stream().map(Handover::json).toList()) + "]"; }

    private static String escape(String value) {
        if (value == null) return "";
        StringBuilder r = new StringBuilder();
        for (char c : value.toCharArray()) {
            switch (c) {
                case '"' -> r.append("\\\"");
                case '\\' -> r.append("\\\\");
                case '\b' -> r.append("\\b");
                case '\f' -> r.append("\\f");
                case '\n' -> r.append("\\n");
                case '\r' -> r.append("\\r");
                case '\t' -> r.append("\\t");
                default -> { if (c < 32) r.append(String.format("\\u%04x", (int) c)); else r.append(c); }
            }
        }
        return r.toString();
    }

    /* ---------- seed + models ---------- */

    private static void seed() {
        assets.clear();
        handovers.clear();
        LocalDate today = LocalDate.now();

        assets.add(new Asset(1, "Canon EOS 200D Camera", "Media", "MDC-014", "Good", "Media Room", "Aarav Mehta", "Assigned"));
        assets.add(new Asset(2, "JBL PartyBox Speaker", "Events", "EVT-008", "Excellent", "Store Room A", "Unassigned", "Available"));
        assets.add(new Asset(3, "Robotics Toolkit", "Technical", "TEC-021", "Fair", "Innovation Lab", "Kabir Shah", "Assigned"));
        assets.add(new Asset(4, "Club Banner Set", "Branding", "BRD-003", "Good", "Store Room B", "Unassigned", "Available"));

        handovers.add(new Handover(1, 1, "Aarav Mehta", "Diya Nair", "Photography Club", today.plusDays(7).toString(),
                "Return with charged battery and SD card.", "Good", "Pending approval", today.minusDays(1).toString()));
        handovers.add(new Handover(2, 3, "Ishita Rao", "Kabir Shah", "Robotics Club", today.plusDays(3).toString(),
                "Kit is complete except one Allen key.", "Fair", "Completed", today.minusDays(6).toString()));
    }

    static class Asset {
        long id;
        String name, category, code, condition, location, holder, status;

        Asset(long id, String name, String category, String code, String condition, String location, String holder, String status) {
            this.id = id; this.name = name; this.category = category; this.code = code;
            this.condition = condition; this.location = location; this.holder = holder; this.status = status;
        }

        String json() {
            return "{\"id\":" + id + ",\"name\":\"" + escape(name) + "\",\"category\":\"" + escape(category)
                    + "\",\"code\":\"" + escape(code) + "\",\"condition\":\"" + escape(condition)
                    + "\",\"location\":\"" + escape(location) + "\",\"holder\":\"" + escape(holder)
                    + "\",\"status\":\"" + escape(status) + "\"}";
        }
    }

    static class Handover {
        long id, assetId;
        String from, to, club, dueDate, notes, condition, status, createdAt;

        Handover(long id, long assetId, String from, String to, String club, String dueDate,
                 String notes, String condition, String status, String createdAt) {
            this.id = id; this.assetId = assetId; this.from = from; this.to = to; this.club = club;
            this.dueDate = dueDate; this.notes = notes; this.condition = condition;
            this.status = status; this.createdAt = createdAt;
        }

        String json() {
            return "{\"id\":" + id + ",\"assetId\":" + assetId + ",\"from\":\"" + escape(from)
                    + "\",\"to\":\"" + escape(to) + "\",\"club\":\"" + escape(club)
                    + "\",\"dueDate\":\"" + escape(dueDate) + "\",\"notes\":\"" + escape(notes)
                    + "\",\"condition\":\"" + escape(condition) + "\",\"status\":\"" + escape(status)
                    + "\",\"createdAt\":\"" + escape(createdAt) + "\"}";
        }
    }
}
