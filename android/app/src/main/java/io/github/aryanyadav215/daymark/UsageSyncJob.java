package io.github.aryanyadav215.daymark;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;

public final class UsageSyncJob extends JobService {
    private static final int JOB = 2451;

    static void schedule(Context context) {
        if (!UsageSync.hasConsent(context) || !UsageSync.isPaired(context)) return;
        JobScheduler scheduler = context.getSystemService(JobScheduler.class);
        if (scheduler.getPendingJob(JOB) != null) return;
        scheduler.schedule(new JobInfo.Builder(JOB,new ComponentName(context,UsageSyncJob.class))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setPeriodic(15 * 60 * 1000L)
            .setPersisted(true)
            .build());
    }

    static void cancel(Context context) {
        context.getSystemService(JobScheduler.class).cancel(JOB);
    }

    @Override public boolean onStartJob(JobParameters params) {
        if (!UsageSync.hasConsent(this) || !UsageSync.isPaired(this)) return false;
        UsageSync.submit(this,false, ignored -> jobFinished(params,false));
        return true;
    }

    @Override public boolean onStopJob(JobParameters params) {
        return false;
    }
}
