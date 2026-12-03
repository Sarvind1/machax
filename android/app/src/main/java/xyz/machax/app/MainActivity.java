package xyz.machax.app;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(Day2NotificationsPlugin.class);
        super.onCreate(savedInstanceState);
        Day2NotificationsPlugin.ensureChannel(this);
    }
}
