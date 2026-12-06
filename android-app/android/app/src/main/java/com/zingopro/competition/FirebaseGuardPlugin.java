package com.zingopro.competition;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "FirebaseGuard")
public class FirebaseGuardPlugin extends Plugin {

    @PluginMethod
    public void available(PluginCall call) {
        boolean ok = false;
        try {
            Class<?> firebaseApp = Class.forName("com.google.firebase.FirebaseApp");
            Object ctx = getContext();
            java.lang.reflect.Method getApps = firebaseApp.getMethod("getApps");
            Object apps = getApps.invoke(null);
            ok = (apps instanceof java.util.List) && ((java.util.List<?>) apps).size() > 0;
        } catch (Throwable t) {
            ok = false;
        }
        JSObject res = new JSObject();
        res.put("value", ok);
        call.resolve(res);
    }
}
