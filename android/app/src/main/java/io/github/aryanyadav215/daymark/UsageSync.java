package io.github.aryanyadav215.daymark;

import android.app.AppOpsManager;
import android.app.usage.UsageEvents;
import android.app.usage.UsageStatsManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.Process;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Calendar;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.function.Consumer;
import javax.net.ssl.HttpsURLConnection;

final class UsageSync {
    static final String[][] APPS = {
        {"YouTube", "com.google.android.youtube", "youtube.com"},
        {"Instagram", "com.instagram.android", "instagram.com"},
        {"Instagram Lite", "com.instagram.lite", "instagram.com"},
        {"Khan Academy", "org.khanacademy.android", "khanacademy.org"},
        {"Coursera", "org.coursera.android", "coursera.org"},
        {"Moodle", "com.moodle.moodlemobile", "moodle.org"},
        {"Udemy", "com.udemy.android", "udemy.com"},
        {"Duolingo", "com.duolingo", "duolingo.com"},
    };
    private static final ExecutorService executor = Executors.newSingleThreadExecutor();

    private UsageSync() {}

    static SharedPreferences settings(Context context) {
        return context.getSharedPreferences("daymark-app-activity",Context.MODE_PRIVATE);
    }

    static boolean isPaired(Context context) {
        return settings(context).contains("token");
    }

    static boolean hasConsent(Context context) {
        return settings(context).getBoolean("activityConsent", false);
    }

    static boolean hasAccess(Context context) {
        AppOpsManager operations = context.getSystemService(AppOpsManager.class);
        int mode = Build.VERSION.SDK_INT >= 29
            ? operations.unsafeCheckOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS,Process.myUid(),context.getPackageName())
            : operations.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS,Process.myUid(),context.getPackageName());
        return mode == AppOpsManager.MODE_ALLOWED;
    }

    static void pair(Context context, String address, String code, Consumer<String> done) {
        executor.execute(() -> {
            if (!hasConsent(context)) {
                done.accept("Enable app activity sync first.");
                return;
            }
            try {
                URL url = new URL(address);
                if (!"https".equals(url.getProtocol()) || url.getHost().isEmpty() || url.getUserInfo() != null ||
                        url.getQuery() != null || url.getRef() != null || !(url.getPath().isEmpty() || "/".equals(url.getPath()))) {
                    done.accept("Enter the HTTPS address of your Daymark server.");
                    return;
                }
                String origin = "https://" + url.getAuthority();
                SharedPreferences preferences = settings(context);
                boolean sameServer = origin.equals(preferences.getString("origin",""));
                String device = sameServer ? preferences.getString("device",UUID.randomUUID().toString()) : UUID.randomUUID().toString();
                JSONObject body = new JSONObject().put("source","android").put("code",code).put("device",device);
                if (sameServer) body.put("previousAccount",preferences.getString("owner",null));
                JSONObject response = request(origin,"claim",body,null);
                String owner = response.getString("account");
                String tracker = response.getString("device");
                String token = response.getString("token");
                if (!owner.matches("[a-f0-9-]{36}") || !tracker.matches("[a-f0-9-]{36}") ||
                        !token.matches("[a-zA-Z0-9_-]{43}")) throw new IllegalArgumentException();
                SharedPreferences.Editor update = preferences.edit().putString("origin",origin)
                    .putString("device",tracker).putString("owner",owner).putString("token",token).remove("attempt");
                if (!preferences.contains("pairedAt") || !sameServer || !device.equals(tracker)) {
                    update.putLong("pairedAt",System.currentTimeMillis());
                }
                if (!hasConsent(context)) {
                    done.accept("App activity sync was turned off.");
                    return;
                }
                update.apply();
                UsageSyncJob.schedule(context);
                done.accept("Paired. Choose apps and enable Usage Access.");
            } catch (ServerError error) {
                done.accept(error.getMessage());
            } catch (Exception error) {
                done.accept("Daymark couldn’t pair. Check your server address and connection.");
            }
        });
    }

    static Future<?> submit(Context context, boolean force, Consumer<String> done) {
        Context app = context.getApplicationContext();
        return executor.submit(() -> {
            String result = send(app,force);
            if (done != null) done.accept(result);
        });
    }

    private static String send(Context context, boolean force) {
        SharedPreferences preferences = settings(context);
        if (!hasConsent(context)) return "Enable app activity sync first.";
        String token = preferences.getString("token",null);
        if (token == null) return "Pair your Daymark account first.";
        if (!hasAccess(context)) return "Turn on Usage Access to sync app time.";
        long now = System.currentTimeMillis();
        if (!force && now - preferences.getLong("attempt",0) < 120000) return null;
        preferences.edit().putLong("attempt",now).apply();
        Map<String, List<long[]>> selected = new LinkedHashMap<>();
        long pairedAt = preferences.getLong("pairedAt",now);
        for (String[] app : APPS) {
            List<long[]> ranges = UsageSelection.periods(preferences,app[1],pairedAt);
            if (!ranges.isEmpty()) selected.put(app[1],ranges);
        }
        if (selected.isEmpty()) return "Choose which apps to track.";
        Calendar start = Calendar.getInstance();
        start.add(Calendar.DAY_OF_MONTH,-3);
        long earliest = start.getTimeInMillis();
        start.add(Calendar.DAY_OF_MONTH,-1);
        ForegroundUsage usage = new ForegroundUsage(selected,earliest,now);
        try {
            UsageStatsManager manager = context.getSystemService(UsageStatsManager.class);
            UsageEvents events = manager.queryEvents(start.getTimeInMillis(),now);
            if (events == null) return "App usage will sync when the phone is unlocked.";
            UsageEvents.Event event = new UsageEvents.Event();
            while (events.hasNextEvent() && events.getNextEvent(event)) {
                int type = event.getEventType();
                long time = event.getTimeStamp();
                if (type == UsageEvents.Event.ACTIVITY_RESUMED) usage.resume(event.getPackageName(),time);
                else if (type == UsageEvents.Event.ACTIVITY_PAUSED || type == UsageEvents.Event.ACTIVITY_STOPPED) {
                    usage.pause(event.getPackageName(),time);
                } else if (type == UsageEvents.Event.SCREEN_NON_INTERACTIVE) usage.screen(false,time);
                else if (type == UsageEvents.Event.SCREEN_INTERACTIVE) usage.screen(true,time);
                else if (type == UsageEvents.Event.KEYGUARD_SHOWN || type == UsageEvents.Event.DEVICE_SHUTDOWN) usage.stop(time);
            }
            JSONArray rows = new JSONArray();
            for (Map.Entry<String, Map<String, Long>> day : usage.finish().entrySet()) {
                Map<String, Long> serviceTotals = new LinkedHashMap<>();
                for (String[] app : APPS) {
                    long time = day.getValue().getOrDefault(app[1],0L);
                    if (time > 0) serviceTotals.put(app[2],serviceTotals.getOrDefault(app[2],0L) + time);
                }
                for (Map.Entry<String,Long> service : serviceTotals.entrySet()) {
                    long seconds = Math.min(86400,service.getValue() / 1000);
                    if (seconds > 0) rows.put(new JSONObject().put("day",day.getKey()).put("site",service.getKey()).put("seconds",seconds));
                }
            }
            if (!hasConsent(context) || !token.equals(preferences.getString("token",null))) return null;
            request(preferences.getString("origin",""),"upload",new JSONObject().put("rows",rows),token);
            if (hasConsent(context) && token.equals(preferences.getString("token",null))) {
                preferences.edit().putLong("synced",now).apply();
            }
            return "App activity synced.";
        } catch (ServerError error) {
            if (error.status == 401 && token.equals(preferences.getString("token",null))) preferences.edit().remove("token").apply();
            return error.getMessage();
        } catch (Exception error) {
            return "App activity is waiting to sync.";
        }
    }

    private static JSONObject request(String origin, String endpoint, JSONObject body, String token) throws Exception {
        HttpsURLConnection connection = (HttpsURLConnection) new URL(origin + "/api/v1/activity/" + endpoint).openConnection();
        try {
            connection.setRequestMethod("POST");
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(8000);
            connection.setReadTimeout(8000);
            connection.setRequestProperty("Content-Type","application/json");
            if (token != null) connection.setRequestProperty("Authorization","Bearer " + token);
            byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
            connection.setFixedLengthStreamingMode(bytes.length);
            connection.setDoOutput(true);
            try (OutputStream stream = connection.getOutputStream()) { stream.write(bytes); }
            int status = connection.getResponseCode();
            InputStream stream = status == 200 ? connection.getInputStream() : connection.getErrorStream();
            JSONObject result = new JSONObject();
            if (stream != null) {
                try (InputStream input = stream; ByteArrayOutputStream output = new ByteArrayOutputStream()) {
                    byte[] buffer = new byte[1024];
                    int read;
                    while ((read = input.read(buffer)) != -1 && output.size() + read <= 8192) output.write(buffer,0,read);
                    result = new JSONObject(new String(output.toByteArray(),StandardCharsets.UTF_8));
                }
            }
            if (status != 200) throw new ServerError(status,result.optString("error","Daymark sync server is unavailable."));
            return result;
        } finally {
            connection.disconnect();
        }
    }

    private static final class ServerError extends Exception {
        final int status;
        ServerError(int status, String message) { super(message); this.status = status; }
    }
}
