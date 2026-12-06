package com.donutconvert.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.SharedPreferences;
import android.webkit.JavascriptInterface;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import java.util.UUID;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONObject;

public final class DonutUsage {
    private static final String ENDPOINT =
        "https://qigzqfntaokxnsfcejiy.supabase.co/rest/v1/rpc/record_donut_analytics";
    private static final String PUBLIC_KEY = "sb_publishable_e4pO853gqnhrfzYp19XCNQ_h6DLr3a0";
    private final Activity activity;
    private final SharedPreferences preferences;
    private boolean sending;
    private long retryAfter;

    DonutUsage(Activity activity) {
        this.activity = activity;
        preferences = activity.getSharedPreferences("donut-usage", Activity.MODE_PRIVATE);
    }

    @JavascriptInterface
    public void showSettings() {
        activity.runOnUiThread(() -> {
            if (activity.isFinishing()) return;
            new AlertDialog.Builder(activity)
                .setTitle("Share Donut usage statistics?")
                .setMessage("Send an optional check-in when you convert a file, at most once per day. It contains a random installation ID, app name, platform and version.")
                .setPositiveButton("Share statistics", (dialog, which) -> {
                    if (!preferences.contains("id")) {
                        preferences.edit().putString("id", UUID.randomUUID().toString()).apply();
                    }
                })
                .setNegativeButton("Turn off", (dialog, which) -> preferences.edit().clear().apply())
                .setNeutralButton("Cancel", null)
                .show();
        });
    }

    @JavascriptInterface
    public synchronized void recordActivity() {
        final String id = preferences.getString("id", "");
        long now = System.currentTimeMillis();
        if (id.isEmpty() || sending || now < retryAfter) return;
        SimpleDateFormat formatter = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
        formatter.setTimeZone(TimeZone.getTimeZone("UTC"));
        final String day = formatter.format(new Date(now));
        if (day.equals(preferences.getString("lastDay", ""))) return;
        sending = true;
        retryAfter = now + 120000;
        new Thread(() -> send(id, day), "donut-usage").start();
    }

    private void send(String id, String day) {
        HttpsURLConnection connection = null;
        try {
            if (!id.equals(preferences.getString("id", ""))) return;
            String version = activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0).versionName;
            byte[] body = new JSONObject()
                .put("p_kind", "active").put("p_product", "convert").put("p_platform", "android")
                .put("p_version", version).put("p_event_id", id).toString().getBytes(StandardCharsets.UTF_8);
            connection = (HttpsURLConnection) new URL(ENDPOINT).openConnection();
            connection.setConnectTimeout(8000);
            connection.setReadTimeout(8000);
            connection.setInstanceFollowRedirects(false);
            connection.setRequestMethod("POST");
            connection.setRequestProperty("apikey", PUBLIC_KEY);
            connection.setRequestProperty("Content-Type", "application/json");
            connection.setFixedLengthStreamingMode(body.length);
            connection.setDoOutput(true);
            try (OutputStream stream = connection.getOutputStream()) { stream.write(body); }
            int status = connection.getResponseCode();
            if (status >= 200 && status < 300 && id.equals(preferences.getString("id", ""))) {
                preferences.edit().putString("lastDay", day).apply();
            }
        } catch (Exception ignored) {
        } finally {
            if (connection != null) connection.disconnect();
            synchronized (this) { sending = false; }
        }
    }
}
