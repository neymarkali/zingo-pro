package com.zingopro.competition;

import android.os.Handler;
import android.os.Looper;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import com.onesignal.Continue;
import com.onesignal.OneSignal;

/**
 * Small bridge between the ZINGO web UI and the OneSignal Android SDK.
 * Used only after the user reads the explanation screen and taps "فعّل الإشعارات".
 * Nothing here prompts for permission at app launch.
 */
@CapacitorPlugin(name = "OneSignalPush")
public class OneSignalPushPlugin extends Plugin {

    private final Handler main = new Handler(Looper.getMainLooper());

    /** Current notification permission: { granted: true/false }. */
    @PluginMethod
    public void permission(PluginCall call) {
        JSObject res = new JSObject();
        boolean granted = false;
        try {
            granted = OneSignal.getNotifications().getPermission();
        } catch (Throwable ignored) { }
        res.put("granted", granted);
        call.resolve(res);
    }

    /**
     * Shows the Android 13+ notification permission dialog.
     * fallbackToSettings = false: if the user already said no, we do not push them
     * into system settings unexpectedly; the screen tells them they can enable it there.
     */
    @PluginMethod
    public void requestPermission(PluginCall call) {
        try {
            if (OneSignal.getNotifications().getPermission()) {
                JSObject res = new JSObject();
                res.put("granted", true);
                call.resolve(res);
                return;
            }
            OneSignal.getNotifications().requestPermission(false, Continue.with(result -> {
                boolean granted = false;
                try {
                    if (result.isSuccess() && Boolean.TRUE.equals(result.getData())) granted = true;
                } catch (Throwable ignored) { }
                try {
                    granted = granted || OneSignal.getNotifications().getPermission();
                } catch (Throwable ignored) { }
                final boolean ok = granted;
                main.post(() -> {
                    JSObject res = new JSObject();
                    res.put("granted", ok);
                    call.resolve(res);
                });
            }));
        } catch (Throwable t) {
            call.reject("onesignal_unavailable", t);
        }
    }
}
