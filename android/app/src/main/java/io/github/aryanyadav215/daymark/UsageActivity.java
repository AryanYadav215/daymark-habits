package io.github.aryanyadav215.daymark;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.os.Build;
import android.provider.Settings;
import android.text.InputType;
import android.view.View;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

public final class UsageActivity extends Activity {
    private SharedPreferences preferences;
    private LinearLayout stack;
    private TextView permissionStatus;
    private TextView status;
    private EditText server;
    private EditText code;
    private Button pair;
    private Button sync;
    private Button stop;
    private boolean busy;

    @Override public void onCreate(Bundle savedState) {
        super.onCreate(savedState);
        preferences = UsageSync.settings(this);
        ScrollView scroll = new ScrollView(this);
        stack = new LinearLayout(this);
        stack.setOrientation(LinearLayout.VERTICAL);
        int margin = (int) (20 * getResources().getDisplayMetrics().density);
        stack.setPadding(margin,margin,margin,margin);
        scroll.addView(stack);
        setContentView(scroll);

        TextView heading = text("Daymark app activity",26);
        if (Build.VERSION.SDK_INT >= 28) heading.setAccessibilityHeading(true);
        text("Share daily foreground time for the apps you choose with your Daymark account.",16);
        permissionStatus = text("",14);
        button("Open Usage Access settings", () -> {
            try { startActivity(new Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS)); }
            catch (ActivityNotFoundException error) { status.setText("Open Usage Access from Android Settings."); }
        });
        text("Choose apps",19);
        for (String[] app : UsageSync.APPS) {
            CheckBox box = new CheckBox(this);
            box.setText(app[0]);
            box.setChecked(UsageSelection.enabled(preferences,app[1]));
            box.setOnCheckedChangeListener((view,enabled) -> UsageSelection.setEnabled(preferences,app[1],enabled));
            stack.addView(box);
        }
        text("In Daymark, open Progress → Manage trackers → Pair Android.",16);
        server = new EditText(this);
        server.setHint("Daymark server address");
        server.setSingleLine(true);
        server.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        server.setText(preferences.getString("origin","https://aryanyadav215.pythonanywhere.com"));
        stack.addView(server);
        code = new EditText(this);
        code.setHint("Pairing code");
        code.setSingleLine(true);
        code.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS);
        stack.addView(code);
        pair = button("Pair Daymark account", () -> {
            busy = true;
            update();
            UsageSync.pair(getApplicationContext(),server.getText().toString().trim(),code.getText().toString().trim(),result ->
                runOnUiThread(() -> {
                    busy = false;
                    if (isFinishing() || isDestroyed()) return;
                    if (UsageSync.isPaired(this)) code.setText("");
                    status.setText(result);
                    update();
                    if (UsageSync.isPaired(this) && UsageSync.hasAccess(this)) sync();
                }));
        });
        sync = button("Sync app time now",this::sync);
        stop = button("Stop account sync", () -> {
            UsageSyncJob.cancel(this);
            preferences.edit().remove("token").remove("device").remove("pairedAt").remove("synced").apply();
            status.setText("Stopped. Disconnect this tracker in Daymark to revoke its access immediately.");
            update();
        });
        button("Open Daymark", () -> startActivity(new Intent(this,DaymarkLauncher.class).setAction(Intent.ACTION_MAIN)));
        status = text("",14);
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
    }

    @Override protected void onResume() {
        super.onResume();
        update();
        if (UsageSync.isPaired(this) && UsageSync.hasAccess(this)) sync();
    }

    private void update() {
        boolean access = UsageSync.hasAccess(this);
        permissionStatus.setText(access ? "Usage Access is on." : "Usage Access is off.");
        pair.setEnabled(!busy);
        sync.setEnabled(!busy && access && UsageSync.isPaired(this));
        stop.setEnabled(!busy && UsageSync.isPaired(this));
        server.setEnabled(!busy);
        code.setEnabled(!busy);
    }

    private void sync() {
        if (busy) return;
        busy = true;
        update();
        UsageSync.submit(this,true,result -> runOnUiThread(() -> {
            busy = false;
            if (isFinishing() || isDestroyed()) return;
            if (result != null) status.setText(result);
            update();
        }));
    }

    private Button button(String label, Runnable click) {
        Button button = new Button(this);
        button.setText(label);
        button.setAllCaps(false);
        button.setOnClickListener(view -> click.run());
        stack.addView(button);
        return button;
    }

    private TextView text(String label, int size) {
        TextView text = new TextView(this);
        text.setText(label);
        text.setTextSize(size);
        stack.addView(text);
        return text;
    }
}
