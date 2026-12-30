package io.github.aryanyadav215.daymark;

import android.content.SharedPreferences;
import org.json.JSONArray;
import org.json.JSONException;
import java.util.ArrayList;
import java.util.List;

final class UsageSelection {
    private UsageSelection() {}

    static boolean enabled(SharedPreferences preferences, String app) {
        return preferences.getBoolean("enabled:" + app,false);
    }

    static void setEnabled(SharedPreferences preferences, String app, boolean enabled) {
        long now = System.currentTimeMillis();
        List<long[]> periods = periods(preferences,app,now - 5 * 86400000L);
        if (enabled) periods.add(new long[]{now,Long.MAX_VALUE});
        else if (!periods.isEmpty()) periods.get(periods.size() - 1)[1] = now;
        JSONArray saved = new JSONArray();
        for (long[] period : periods) saved.put(new JSONArray().put(period[0]).put(period[1]));
        preferences.edit().putBoolean("enabled:" + app,enabled).putString("periods:" + app,saved.toString()).apply();
    }

    static List<long[]> periods(SharedPreferences preferences, String app, long earliest) {
        List<long[]> result = new ArrayList<>();
        try {
            JSONArray history = new JSONArray(preferences.getString("periods:" + app,"[]"));
            for (int index = 0; index < history.length(); index++) {
                JSONArray period = history.getJSONArray(index);
                long start = Math.max(earliest,period.getLong(0)), end = period.getLong(1);
                if (start < end) result.add(new long[]{start,end});
            }
        } catch (JSONException ignored) {
            result.clear();
        }
        return result;
    }
}
