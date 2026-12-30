package io.github.aryanyadav215.daymark;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import com.google.androidbrowserhelper.trusted.LauncherActivity;

public final class DaymarkLauncher extends LauncherActivity {
    @Override public void onCreate(Bundle instance) {
        super.onCreate(instance);
        if (UsageSync.hasConsent(this) && UsageSync.isPaired(this)) {
            UsageSyncJob.schedule(this);
            UsageSync.submit(this, false, null);
        }
    }

    @Override protected Uri getLaunchingUrl() {
        if (Intent.ACTION_MAIN.equals(getIntent().getAction()) && UsageSync.isPaired(this)) {
            String server = UsageSync.settings(this).getString("origin",null);
            if (server != null) return Uri.parse(server + "/#progress");
        }
        return super.getLaunchingUrl();
    }
}
