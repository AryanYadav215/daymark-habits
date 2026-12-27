package io.github.aryanyadav215.daymark.watch;

import android.app.Activity;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.text.InputType;
import android.util.Base64;
import android.view.Gravity;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.InputStream;
import java.io.ByteArrayOutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

public final class DaymarkWatch extends Activity {
    private static final String ALIAS = "daymark.auth";
    private final ExecutorService network = Executors.newSingleThreadExecutor();
    private SharedPreferences storage;
    private LinearLayout list;
    private TextView status;
    private JSONObject snapshot = new JSONObject();
    private JSONArray queue = new JSONArray();
    private String origin = "";
    private String token = "";
    private String snapshotDay = "";
    private boolean sending;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        storage = getSharedPreferences("daymark", MODE_PRIVATE);
        try {
            origin = storage.getString("origin", "");
            token = readToken();
            snapshotDay = storage.getString("day", "");
            snapshot = new JSONObject(storage.getString("snapshot", "{}"));
            queue = new JSONArray(storage.getString("queue", "[]"));
        } catch (Exception ignored) { token = ""; }
        if (token.isEmpty()) showPair();
        else { showDashboard("Connecting"); sync(); }
    }

    private void screen(String title) {
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        list = new LinearLayout(this);
        list.setOrientation(LinearLayout.VERTICAL);
        list.setGravity(Gravity.CENTER_HORIZONTAL);
        int inset = (int) (getResources().getDisplayMetrics().density * 20);
        list.setPadding(inset, inset, inset, inset);
        scroll.addView(list);
        setContentView(scroll);
        TextView heading = new TextView(this);
        heading.setText(title);
        heading.setTextSize(21);
        heading.setGravity(Gravity.CENTER);
        list.addView(heading);
        status = new TextView(this);
        status.setGravity(Gravity.CENTER);
        list.addView(status);
    }

    private Button action(String text, Runnable handler) {
        Button button = new Button(this);
        button.setText(text);
        button.setAllCaps(false);
        button.setOnClickListener(view -> handler.run());
        list.addView(button, new LinearLayout.LayoutParams(-1, -2));
        return button;
    }

    private EditText input(String hint, int type) {
        EditText input = new EditText(this);
        input.setSingleLine(true);
        input.setHint(hint);
        input.setContentDescription(hint);
        input.setInputType(type);
        list.addView(input, new LinearLayout.LayoutParams(-1, -2));
        return input;
    }

    private void showPair() {
        screen("Pair Daymark");
        status.setText("Get a code in Settings on the Daymark website.");
        EditText server = input("HTTPS address", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        server.setText(origin);
        EditText code = input("Pairing code", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS);
        Button pair = action("Pair", () -> {
            String url = server.getText().toString().trim();
            String value = code.getText().toString().trim();
            String nextOrigin;
            if (sending) return;
            try { nextOrigin = serverOrigin(url); }
            catch (Exception invalid) { status.setText("Use the server’s HTTPS address."); return; }
            sending = true;
            status.setText("Pairing…");
            network.execute(() -> {
                try {
                    JSONObject answer = request(nextOrigin, "claim", new JSONObject().put("code", value));
                    String next = answer.getString("token");
                    String nextAccount = answer.getString("account");
                    boolean same = nextAccount.equals(storage.getString("account", "")) && nextOrigin.equals(origin);
                    if (!same && queue.length() > 0) throw new IllegalStateException("Sync the previous account’s saved edits first.");
                    writeToken(next);
                    SharedPreferences.Editor preferences = storage.edit().putString("origin", nextOrigin).putString("account", nextAccount);
                    if (!same) preferences.remove("snapshot").remove("day");
                    if (!preferences.commit()) throw new IllegalStateException("Couldn’t save the watch connection.");
                    runOnUiThread(() -> {
                        origin = nextOrigin;
                        token = next;
                        if (!same) { snapshot = new JSONObject(); snapshotDay = ""; }
                        sending = false;
                        showDashboard("Paired");
                        sync();
                    });
                } catch (Exception error) {
                    runOnUiThread(() -> { sending = false; status.setText(error.getLocalizedMessage()); });
                }
            });
        });
        pair.requestFocus();
    }

    private static String serverOrigin(String raw) {
        URI uri = URI.create(raw);
        if (!"https".equals(uri.getScheme()) || uri.getHost() == null || uri.getUserInfo() != null ||
            uri.getQuery() != null || uri.getFragment() != null ||
            (uri.getPath() != null && !uri.getPath().isEmpty() && !"/".equals(uri.getPath()))) throw new IllegalArgumentException();
        return "https://" + uri.getRawAuthority();
    }

    private void showDashboard(String message) {
        screen("Daymark");
        status.setText(message);
        String day = today();
        JSONObject current = day.equals(snapshotDay) ? snapshot : new JSONObject();
        int water = current.optInt("water");
        JSONArray habits = current.optJSONArray("habits");
        for (int index = 0; index < queue.length(); index++) {
            JSONObject edit = queue.optJSONObject(index).optJSONObject("command");
            if (day.equals(edit.optString("day")) && "metric-edit".equals(edit.optString("type"))) water++;
        }
        action("+1 water · " + Math.min(water, 100), () -> append("metric-edit", "water", false));
        if (habits != null) for (int index = 0; index < habits.length(); index++) {
            JSONObject habit = habits.optJSONObject(index);
            String id = habit.optString("id");
            boolean done = habit.optBoolean("done");
            for (int pending = 0; pending < queue.length(); pending++) {
                JSONObject edit = queue.optJSONObject(pending).optJSONObject("command");
                if (day.equals(edit.optString("day")) && id.equals(edit.optString("id"))) done = edit.optBoolean("done");
            }
            boolean next = !done;
            action((done ? "✓ " : "○ ") + habit.optString("name"), () -> append("habit-check", id, next));
        }
        action("Sync now", this::sync);
    }

    private void append(String type, String id, boolean done) {
        try {
            JSONObject command = new JSONObject().put("type", type).put("day", today()).put("id", id);
            if ("metric-edit".equals(type)) command.put("amount", 1).put("relative", true);
            else command.put("done", done);
            JSONArray next = new JSONArray(queue.toString()).put(new JSONObject().put("id", UUID.randomUUID().toString()).put("command", command));
            if (!storage.edit().putString("queue", next.toString()).commit()) throw new IllegalStateException();
            queue = next;
            if (!sending) showDashboard("Saved on watch");
            sync();
        } catch (Exception ignored) { status.setText("Couldn’t save the check-in."); }
    }

    private void sync() {
        if (sending) return;
        sending = true;
        JSONObject first = queue.optJSONObject(0);
        String day = first == null ? today() : first.optJSONObject("command").optString("day");
        JSONArray batch = new JSONArray();
        for (int index = 0; index < queue.length() && index < 50; index++) {
            JSONObject edit = queue.optJSONObject(index);
            if (!day.equals(edit.optJSONObject("command").optString("day"))) break;
            batch.put(edit);
        }
        status.setText("Syncing…");
        network.execute(() -> {
            try {
                JSONObject answer = request(origin, "watch", new JSONObject().put("day", day).put("batch", batch));
                runOnUiThread(() -> {
                    sending = false;
                    JSONArray remaining = new JSONArray();
                    for (int index = batch.length(); index < queue.length(); index++) remaining.put(queue.optJSONObject(index));
                    if (!storage.edit().putString("queue", remaining.toString()).putString("snapshot", answer.toString()).putString("day", day).commit()) {
                        status.setText("Couldn’t save the sync result.");
                        return;
                    }
                    queue = remaining;
                    snapshot = answer;
                    snapshotDay = day;
                    showDashboard("Synced");
                    if (queue.length() > 0 || !day.equals(today())) sync();
                });
            } catch (Exception error) {
                runOnUiThread(() -> {
                    sending = false;
                    if (error instanceof RejectedPair) { status.setText("Pair again to sync."); action("Pair again", this::showPair); }
                    else showDashboard("Saved here · sync when online");
                });
            }
        });
    }

    private JSONObject request(String server, String endpoint, JSONObject body) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) URI.create(server + "/api/v1/" + endpoint).toURL().openConnection();
        try {
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(8_000);
            connection.setReadTimeout(8_000);
            connection.setRequestMethod("POST");
            connection.setDoOutput(true);
            connection.setRequestProperty("Content-Type", "application/json");
            if ("watch".equals(endpoint)) connection.setRequestProperty("Authorization", "Bearer " + token);
            byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
            connection.setFixedLengthStreamingMode(bytes.length);
            try (var output = connection.getOutputStream()) { output.write(bytes); }
            int code = connection.getResponseCode();
            if (code == 401 && "watch".equals(endpoint)) throw new RejectedPair();
            if (code != 200) throw new IllegalStateException("Check the server address and pairing code.");
            try (InputStream stream = connection.getInputStream()) {
                ByteArrayOutputStream output = new ByteArrayOutputStream();
                byte[] buffer = new byte[4096];
                for (int count; (count = stream.read(buffer)) != -1;) {
                    if (output.size() + count > 1_000_000) throw new IllegalStateException("Response too large.");
                    output.write(buffer, 0, count);
                }
                return new JSONObject(new String(output.toByteArray(), StandardCharsets.UTF_8));
            }
        } finally { connection.disconnect(); }
    }

    private static String today() { return new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date()); }
    private static class RejectedPair extends Exception {}

    private SecretKey key() throws Exception {
        KeyStore keys = KeyStore.getInstance("AndroidKeyStore");
        keys.load(null);
        if (keys.containsAlias(ALIAS)) return (SecretKey) keys.getKey(ALIAS, null);
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return generator.generateKey();
    }

    private void writeToken(String session) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key());
        String iv = Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP);
        String data = Base64.encodeToString(cipher.doFinal(session.getBytes(StandardCharsets.UTF_8)), Base64.NO_WRAP);
        if (!storage.edit().putString("iv", iv).putString("token", data).commit()) throw new IllegalStateException();
    }

    private String readToken() throws Exception {
        String data = storage.getString("token", "");
        if (data.isEmpty()) return "";
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, Base64.decode(storage.getString("iv", ""), Base64.NO_WRAP)));
        return new String(cipher.doFinal(Base64.decode(data, Base64.NO_WRAP)), StandardCharsets.UTF_8);
    }
}
