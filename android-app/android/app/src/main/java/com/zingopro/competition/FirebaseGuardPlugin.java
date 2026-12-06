package com.zingopro.competition;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.firebase.FirebaseApp;

@CapacitorPlugin(name = "FirebaseGuard")
public class FirebaseGuardPlugin extends Plugin {

    @PluginMethod
    public void available(PluginCall call) {
        boolean ok = false;
        try {
            ok = FirebaseApp.getApps(getContext()).size() > 0;
        } catch (Throwable t) {
            ok = false;
        }
        JSObject res = new JSObject();
        res.put("value", ok);
        call.resolve(res);
    }
}
