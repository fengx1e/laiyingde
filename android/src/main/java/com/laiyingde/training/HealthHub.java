package com.laiyingde.training;

import org.json.JSONArray;
import org.json.JSONObject;

import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.TreeMap;

/** The UI receives only today's recovery summary or one workout's samples, never the raw export. */
final class HealthHub {
    private static final ZoneId SHANGHAI = ZoneId.of("Asia/Shanghai");

    static LocalDate today() { return LocalDate.now(SHANGHAI); }

    record Query(LocalDate from, LocalDate to, long start, long end) {
        long firstSecond() { return start + 60; }
        long lastSecond() { return end - 120; }

        String path() {
            return CloudSync.HEALTH_PATH + "?from=" + from + "&to=" + to + "&include_hr=" + (end > 0);
        }

        JSONObject extract(JSONObject response) {
            JSONArray days = response == null ? null : response.optJSONArray("days");
            if (days == null) return new JSONObject();
            TreeMap<Long, Integer> samples = new TreeMap<>();
            TreeMap<String, Integer> rates = new TreeMap<>();
            JSONObject out = new JSONObject();
            // Presence (including an empty list) identifies a sport-aware hub. A
            // missing watch interval must never borrow a nearby daily observation.
            if (end > 0 && response.has("workoutHeartRate")) {
                JSONArray records = response.optJSONArray("workoutHeartRate");
                if (records == null) return out;
                for (int i = 0; i < records.length(); i++) {
                    JSONObject record = records.optJSONObject(i);
                    if (record == null) continue;
                    long a = record.optLong("startEpochSec"), b = record.optLong("endEpochSec");
                    if (a <= 0 || b <= a || b <= firstSecond() || a >= lastSecond()) continue;
                    readSamples(record.optJSONArray("samples"), Math.max(firstSecond(), a), Math.min(lastSecond(), b), samples);
                }
                return chartData(samples, true);
            }
            for (int i = 0; i < days.length(); i++) {
                JSONObject day = days.optJSONObject(i);
                if (day == null) continue;
                String date = day.optString("date");
                if (date.compareTo(from.toString()) < 0 || date.compareTo(to.toString()) > 0) continue;
                if (end > 0) {
                    JSONObject hr = day.optJSONObject("heartRate");
                    JSONArray rows = hr == null ? null : hr.optJSONArray("samples");
                    readSamples(rows, start, end, samples);
                } else {
                    int rate = day.optInt("restingHeartRateBpm");
                    if (rate >= 25 && rate <= 240) rates.put(date, rate);
                    if (!date.equals(to.toString())) continue;
                    Wire.put(out, "day", date);
                    JSONObject sleep = day.optJSONObject("sleep");
                    int minutes = sleep == null ? 0 : sleep.optInt("totalMinutes");
                    if (minutes > 0 && minutes <= 1440) Wire.put(out, "minutes", minutes);
                    double kg = day.optDouble("weightKg");
                    if (kg >= 15 && kg <= 500) Wire.put(out, "kg", BodyRecords.value("weight", kg));
                }
            }
            if (end > 0) return chartData(samples, false);
            if (rates.containsKey(to.toString())) {
                int today = rates.get(to.toString());
                Wire.put(out, "rhr", today);
                if (rates.size() > 1) {
                    int sum = 0;
                    for (int rate : rates.values()) sum += rate;
                    Wire.put(out, "delta", Math.round(today - (double) sum / rates.size()));
                }
            }
            return out;
        }
    }

    private static void readSamples(JSONArray rows, long from, long to, TreeMap<Long, Integer> samples) {
        if (rows == null) return;
        for (int r = 0; r < rows.length(); r++) {
            JSONArray row = rows.optJSONArray(r);
            if (row == null || !(row.opt(0) instanceof Number ts) || !(row.opt(1) instanceof Number rate)) continue;
            long second = ts.longValue();
            int bpm = rate.intValue();
            if (ts.doubleValue() == second && rate.doubleValue() == bpm && second >= from && second <= to &&
                    bpm >= 25 && bpm <= 240) samples.put(second, bpm);
        }
    }

    static JSONObject chartData(TreeMap<Long, Integer> samples, boolean sport) {
        JSONArray rows = new JSONArray();
        samples.forEach((ts, bpm) -> rows.put(new JSONArray().put(ts).put(bpm)));
        return Wire.object("samples", rows, "sport", sport);
    }

    static Query recovery(LocalDate today) { return new Query(today.minusDays(6), today, 0, 0); }

    static Query workout(long startedAt, long endedAt) {
        long start = startedAt / 1000 - 60, end = endedAt / 1000 + 120;
        return new Query(Instant.ofEpochSecond(start).atZone(SHANGHAI).toLocalDate(),
                Instant.ofEpochSecond(end).atZone(SHANGHAI).toLocalDate(), start, end);
    }
}
