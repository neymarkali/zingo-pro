package com.zingopro.competition;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        try {
            Class<?> firebaseApp = Class.forName("com.google.firebase.FirebaseApp");
            java.lang.reflect.Method init = firebaseApp.getMethod("initializeApp", android.content.Context.class);
            init.invoke(null, this);
        } catch (Throwable ignored) { }
        registerPlugin(FirebaseGuardPlugin.class);
        registerPlugin(OneSignalPushPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
