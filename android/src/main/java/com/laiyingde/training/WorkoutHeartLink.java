package com.laiyingde.training;

import android.app.Activity;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.util.AtomicFile;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.TreeMap;

/**
 * One explicit, device-local preference. A local grant never turns on cloud sync.
 * The hub and this client have different release signers. Both check the other app.
 */
final class WorkoutHeartLink {
    static final int REQUEST = 4303;
    private static final String HUB = "com.bettermifitness.sync";
    private static final String CERT = "77bfa8d392de05f06643b045e6f9de3364269992816293efaa57fb0c20a580ab";
    private static final ComponentName GRANT = new ComponentName(HUB, HUB + ".hub.GrantWorkoutHeartRateActivity");
    private static final Uri ENDPOINT = Uri.parse("content://" + HUB + ".workout/v1/heart-rate");
    private static final int READ = Intent.FLAG_GRANT_READ_URI_PERMISSION;
    private final Context app;
    private final SharedPreferences prefs;
    private boolean installed;

    WorkoutHeartLink(Context context) {
        app = context.getApplicationContext();
        prefs = app.getSharedPreferences("workout-heart", Context.MODE_PRIVATE);
    }

    private boolean supported() {
        if (Build.VERSION.SDK_INT < 28) return false;
        PackageManager pm = app.getPackageManager();
        try {
            byte[] cert = new byte[32];
            for (int i = 0; i < cert.length; i++) cert[i] = (byte) Integer.parseInt(CERT.substring(2*i, 2*i+2), 16);
            return pm.getActivityInfo(GRANT, 0).exported &&
                    pm.hasSigningCertificate(HUB, cert, PackageManager.CERT_INPUT_SHA256);
        } catch (PackageManager.NameNotFoundException | RuntimeException absent) {
            return false;
        }
    }

    private boolean granted() {
        for (var permission : app.getContentResolver().getPersistedUriPermissions()) {
            if (permission.isReadPermission() && ENDPOINT.equals(permission.getUri())) return true;
        }
        return false;
    }

    boolean refresh() {
        installed = supported();
        if (local() && (!installed || !granted())) {
            disable();
            return true;
        }
        return false;
    }

    boolean local() { return "local".equals(prefs.getString("source", "")); }
    boolean site() { return "site".equals(prefs.getString("source", "")); }

    JSONObject snapshot() {
        return Wire.object("local", installed, "source", prefs.getString("source", ""));
    }

    boolean begin(Activity owner, boolean siteAvailable) {
        installed = supported();
        if (installed) {
            owner.startActivityForResult(new Intent().setComponent(GRANT), REQUEST);
            return true;
        }
        if (!siteAvailable) return false;
        prefs.edit().putString("source", "site").apply();
        return true;
    }

    boolean accept(Intent data) {
        if (data == null || !ENDPOINT.equals(data.getData()) || !supported()) return false;
        try {
            app.getContentResolver().takePersistableUriPermission(ENDPOINT, READ);
            if (!granted()) return false;
            prefs.edit().putString("source", "local").apply();
            return true;
        } catch (SecurityException denied) { return false; }
    }

    void disable() {
        prefs.edit().remove("source").apply();
        try {
            if (granted()) app.getContentResolver().releasePersistableUriPermission(ENDPOINT, READ);
        } catch (SecurityException ignored) { /* The grant may already have been revoked. */ }
    }

    /** Off the UI thread. The request contains only an existing session's actual time bounds. */
    JSONObject readLocal(HealthHub.Query query) {
        long first = query.firstSecond(), last = query.lastSecond();
        if (!local() || !supported() || !granted() || first <= 0 || last <= first || last - first > 86400) return null;
        String[] args = { Long.toString(first), Long.toString(last) };
        TreeMap<Long, Integer> samples = new TreeMap<>();
        try (Cursor cursor = app.getContentResolver().query(ENDPOINT, null, null, args, null)) {
            if (cursor == null) return cached(query);
            while (cursor.moveToNext()) {
                long start = cursor.getLong(0);
                if (start < first || start > last) continue;
                byte[] run = cursor.getBlob(1);
                for (int i = 0; i < run.length && start+i <= last; i++) {
                    int bpm = run[i] & 255;
                    if (bpm >= 25 && bpm <= 240) samples.put(start + i, bpm);
                }
            }
        } catch (android.database.sqlite.SQLiteException | IllegalStateException temporarilyUnavailable) {
            return cached(query);
        }
        return HealthHub.chartData(samples, true);
    }

    // Private reversible cache, never part of a v2 backup, a sync upload, or a watch frame.
    // All file operations are serialized by MainActivity.healthReads.
    private File directory() { return new File(app.getNoBackupFilesDir(), "workout-heart"); }

    private AtomicFile file(HealthHub.Query query) {
        String source = local() ? "local-" : "site-";
        return new AtomicFile(new File(directory(), source + query.firstSecond() + "-" + query.lastSecond() + ".bin"));
    }

    void clear() {
        File[] entries = directory().listFiles();
        if (entries != null) for (File entry : entries) entry.delete();
    }

    void write(HealthHub.Query query, JSONObject data) {
        var target = file(query);
        JSONArray rows = data.optJSONArray("samples");
        if (rows == null || rows.length() == 0 || !data.optBoolean("sport")) {
            target.delete();
            return;
        }
        File dir = directory();
        if (!dir.isDirectory() && !dir.mkdirs()) return;
        FileOutputStream stream = null;
        try {
            stream = target.startWrite();
            DataOutputStream out = new DataOutputStream(new java.io.BufferedOutputStream(stream));
            out.writeInt(rows.length());
            for (int i = 0; i < rows.length(); i++) {
                JSONArray r = rows.optJSONArray(i);
                out.writeInt((int) (r.optLong(0) - query.firstSecond()));
                out.writeByte(r.optInt(1));
            }
            out.flush();
            target.finishWrite(stream);
        } catch (IOException | RuntimeException ignored) {
            if (stream != null) target.failWrite(stream);
        }
    }

    JSONObject cached(HealthHub.Query query) {
        if (local() ? (!supported() || !granted()) : !site()) return null;
        var target = file(query);
        try (var input = new DataInputStream(new java.io.BufferedInputStream(target.openRead()))) {
            int count = input.readInt();
            if (count < 1 || count > 86401) return null;
            TreeMap<Long, Integer> samples = new TreeMap<>();
            for (int i = 0; i < count; i++) {
                long time = query.firstSecond() + input.readInt();
                int bpm = input.readUnsignedByte();
                if (time < query.firstSecond() || time > query.lastSecond() || bpm < 25 || bpm > 240 ||
                        (!samples.isEmpty() && time <= samples.lastKey())) return null;
                samples.put(time, bpm);
            }
            if (input.read() != -1) return null;
            JSONObject data = HealthHub.chartData(samples, true);
            Wire.put(data, "cached", true);
            return data;
        } catch (IOException | RuntimeException unavailable) {
            return null;
        }
    }
}
