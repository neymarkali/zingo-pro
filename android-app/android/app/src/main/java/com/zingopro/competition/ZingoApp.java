package com.zingopro.competition;

import android.app.Application;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.media.AudioAttributes;
import android.net.Uri;
import android.os.Build;

import com.onesignal.OneSignal;
import com.onesignal.debug.LogLevel;

/**
 * ZINGO Application class.
 * OneSignal starts here so it works for every entry point (launcher, notification tap, deep link).
 * The notification permission is NOT requested here: the app asks later from the
 * in-app explanation screen (OneSignalPushPlugin.requestPermission).
 * Live match channels are created here (goal / card / corner), each with its own sound.
 */
public class ZingoApp extends Application {

    public static final String ONESIGNAL_APP_ID = "45e9a6a7-e00a-4033-964f-ff2d62bed99a";

    // channel ids are used by the Worker when it sends a live match notification
    public static final String CH_GOAL = "zingo_goal_v1";
    public static final String CH_CARD = "zingo_card_v1";
    public static final String CH_CORNER = "zingo_corner_v1";

    @Override
    public void onCreate() {
        super.onCreate();
        createLiveChannels();
        OneSignal.getDebug().setLogLevel(LogLevel.WARN);
        OneSignal.initWithContext(this, ONESIGNAL_APP_ID);
    }

    private void createLiveChannels() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm == null) return;
        makeChannel(nm, CH_GOAL, "أهداف المباريات ⚽", "إشعار هدف مع صوت خاص", R.raw.goal, new long[]{0, 300, 120, 300});
        makeChannel(nm, CH_CARD, "بطاقات المباريات 🟨", "إشعار بطاقة صفراء أو حمراء مع صوت خاص", R.raw.card, new long[]{0, 180, 100, 180});
        makeChannel(nm, CH_CORNER, "ركنيات المباريات 🚩", "إشعار ركنية مع صوت خاص", R.raw.corner, new long[]{0, 120});
    }

    private void makeChannel(NotificationManager nm, String id, String name, String desc, int soundRes, long[] pattern) {
        NotificationChannel ch = new NotificationChannel(id, name, NotificationManager.IMPORTANCE_HIGH);
        ch.setDescription(desc);
        ch.enableVibration(true);
        ch.setVibrationPattern(pattern);
        ch.enableLights(true);
        ch.setLightColor(0xFFE6BF4D);
        ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        ch.setShowBadge(true);
        AudioAttributes attrs = new AudioAttributes.Builder()
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .setUsage(AudioAttributes.USAGE_NOTIFICATION_EVENT)
                .build();
        ch.setSound(Uri.parse("android.resource://" + getPackageName() + "/" + soundRes), attrs);
        nm.createNotificationChannel(ch);
    }
}
