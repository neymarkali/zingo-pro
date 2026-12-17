package com.zingopro.competition;

import android.app.Application;

import com.onesignal.OneSignal;
import com.onesignal.debug.LogLevel;

/**
 * ZINGO Application class.
 * OneSignal starts here so it works for every entry point (launcher, notification tap, deep link).
 * The notification permission is NOT requested here: the app asks later from the
 * in-app explanation screen (OneSignalPushPlugin.requestPermission).
 */
public class ZingoApp extends Application {

    public static final String ONESIGNAL_APP_ID = "45e9a6a7-e00a-4033-964f-ff2d62bed99a";

    @Override
    public void onCreate() {
        super.onCreate();
        OneSignal.getDebug().setLogLevel(LogLevel.WARN);
        OneSignal.initWithContext(this, ONESIGNAL_APP_ID);
    }
}
