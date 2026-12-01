package ai.harness.remote;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.Executor;
import java.util.concurrent.RejectedExecutionException;

/** LK only: reads the same Tailnet identity-gated summary as the Home dashboard. */
final class CompanyApprovalMonitor {
    private static final String SUMMARY_URL = "https://ax42.tail833b45.ts.net:8445/lk/summary";
    private static final String TAG = "lk-company-approvals";
    private static final int ID = 7414;
    private static final long POLL_MS = 30_000;

    private final Context context;
    private final Handler handler;
    private final Executor executor;
    private final NotificationManager notifications;
    private final Runnable schedule = this::refresh;
    private boolean running;
    private Snapshot previous;

    CompanyApprovalMonitor(Context context, Handler handler, Executor executor) {
        this.context = context;
        this.handler = handler;
        this.executor = executor;
        notifications = context.getSystemService(NotificationManager.class);
    }

    void start() {
        if (notifications == null) return;
        running = true;
        refresh();
    }

    void stop() {
        running = false;
        handler.removeCallbacks(schedule);
        if (notifications != null) notifications.cancel(TAG, ID);
    }

    private void refresh() {
        if (!running) return;
        try {
            executor.execute(() -> {
                Snapshot snapshot = readSummary();
                handler.post(() -> {
                    if (!running) return;
                    if (snapshot != null) observe(snapshot);
                    handler.postDelayed(schedule, POLL_MS);
                });
            });
        } catch (RejectedExecutionException ignored) {
            // The background service is stopping.
        }
    }

    private static Snapshot readSummary() {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(SUMMARY_URL).openConnection();
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(8_000);
            connection.setReadTimeout(8_000);
            connection.setUseCaches(false);
            connection.setRequestProperty("Origin", "http://localhost");
            connection.setRequestProperty("Accept", "application/json");
            if (connection.getResponseCode() != HttpURLConnection.HTTP_OK) return null;
            return Snapshot.parse(new JSONObject(BackgroundAttentionService.readBody(connection.getInputStream(), 1_000_000)));
        } catch (IOException | org.json.JSONException ignored) {
            return null;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private void observe(Snapshot next) {
        boolean alert = next.hasNewApproval(previous);
        previous = next;
        if (next.count == 0 || !BackgroundAttentionConfig.notificationKindEnabled(context, BackgroundAttentionConfig.KEY_NOTIFY_ATTENTION)) {
            notifications.cancel(TAG, ID);
        } else if (alert && notifications.areNotificationsEnabled()) {
            post(next.count);
        }
    }

    private void post(int count) {
        Intent intent = new Intent(context, MainActivity.class)
            .setAction(Intent.ACTION_VIEW)
            .setData(Uri.parse("harnessremote://company-approvals?event=" + System.currentTimeMillis()))
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent open = PendingIntent.getActivity(context, ID, intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(context, AttentionNotificationCenter.ATTENTION_CHANNEL_ID)
            : new Notification.Builder(context).setDefaults(Notification.DEFAULT_SOUND);
        try {
            notifications.notify(TAG, ID, builder.setSmallIcon(R.drawable.ic_stat_harness)
                .setContentTitle(context.getString(R.string.lk_company_approval_title))
                .setContentText(context.getResources().getQuantityString(R.plurals.lk_company_approval_body, count, count))
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .setCategory(Notification.CATEGORY_MESSAGE)
                .setAutoCancel(true)
                .setContentIntent(open)
                .build());
        } catch (SecurityException ignored) {
            // Android permission was revoked while this snapshot was being applied.
        }
    }

    static final class Snapshot {
        final int count;
        final Set<String> ids;

        Snapshot(int count, Set<String> ids) {
            this.count = count;
            this.ids = ids;
        }

        static Snapshot parse(JSONObject summary) {
            JSONObject approvals = summary.optJSONObject("approvals");
            Object value = approvals == null ? null : approvals.opt("pending");
            if (!(value instanceof Integer) || (Integer) value < 0) return null;
            Set<String> ids = new HashSet<>();
            JSONObject inbox = summary.optJSONObject("inbox");
            JSONArray items = inbox == null ? null : inbox.optJSONArray("items");
            if (items != null) for (int index = 0; index < items.length(); index++) {
                JSONObject item = items.optJSONObject(index);
                if (item == null || !"approval".equals(item.optString("kind"))) continue;
                String id = item.optString("id", "");
                if (AttentionDeepLink.validID(id)) ids.add(id);
            }
            int count = (Integer) value;
            return ids.size() > count ? null : new Snapshot(count, ids);
        }

        boolean hasNewApproval(Snapshot previous) {
            if (count == 0) return false;
            if (previous == null || count > previous.count) return true;
            // Inbox is capped; when either list is partial, an ID newly visible in the list may
            // be an older approval that moved into view. Count increases are still reliable.
            return count == ids.size() && previous.count == previous.ids.size() && !previous.ids.containsAll(ids);
        }
    }
}
