package io.github.aryanyadav215.daymark;

import java.text.SimpleDateFormat;
import java.util.Calendar;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

final class ForegroundUsage {
    private final Map<String, List<long[]>> selection;
    private final long earliest;
    private final long latest;
    private final Map<String, Map<String, Long>> days = new LinkedHashMap<>();
    private final SimpleDateFormat dayFormat = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
    private String app = "";
    private long since;
    private boolean visible = true;

    ForegroundUsage(Map<String, List<long[]>> selection, long earliest, long latest) {
        this.selection = selection;
        this.earliest = earliest;
        this.latest = latest;
    }

    void resume(String packageName, long time) {
        accumulate(time);
        app = packageName == null ? "" : packageName;
        since = time;
    }

    void pause(String packageName, long time) {
        if (app.equals(packageName)) resume("",time);
    }

    void screen(boolean interactive, long time) {
        accumulate(time);
        visible = interactive;
        since = time;
    }

    void stop(long time) {
        resume("",time);
        visible = false;
    }

    Map<String, Map<String, Long>> finish() {
        accumulate(latest);
        since = latest;
        return days;
    }

    private void accumulate(long until) {
        List<long[]> periods = selection.get(app);
        if (!visible || periods == null) return;
        for (long[] period : periods) {
            add(Math.max(earliest,Math.max(since,period[0])),Math.min(latest,Math.min(until,period[1])));
        }
    }

    private void add(long start, long end) {
        while (start < end) {
            Calendar midnight = Calendar.getInstance();
            midnight.setTimeInMillis(start);
            String day = dayFormat.format(midnight.getTime());
            midnight.add(Calendar.DAY_OF_MONTH,1);
            midnight.set(Calendar.HOUR_OF_DAY,0);
            midnight.set(Calendar.MINUTE,0);
            midnight.set(Calendar.SECOND,0);
            midnight.set(Calendar.MILLISECOND,0);
            long boundary = Math.min(end,midnight.getTimeInMillis());
            Map<String, Long> apps = days.computeIfAbsent(day, ignored -> new LinkedHashMap<>());
            apps.put(app,apps.getOrDefault(app,0L) + boundary - start);
            start = boundary;
        }
    }
}
