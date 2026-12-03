package xyz.machax.app;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.os.Build;
import android.service.notification.StatusBarNotification;
import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.firebase.messaging.FirebaseMessaging;

@CapacitorPlugin(name = "Day2Notifications")
public class Day2NotificationsPlugin extends Plugin {

    static final String TAG = "day2";

    static void ensureChannel(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel(
            context.getString(R.string.day2_channel_id),
            context.getString(R.string.day2_channel_name),
            NotificationManager.IMPORTANCE_DEFAULT
        ));
    }

    static boolean areEnabled(Context context) {
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return false;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true;
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        NotificationChannel channel = manager.getNotificationChannel(context.getString(R.string.day2_channel_id));
        return channel == null || channel.getImportance() != NotificationManager.IMPORTANCE_NONE;
    }

    @PluginMethod
    public void getEnabled(PluginCall call) {
        JSObject result = new JSObject();
        result.put("enabled", areEnabled(getContext()));
        call.resolve(result);
    }

    @PluginMethod
    public void clearRegistration(PluginCall call) {
        FirebaseMessaging messaging = FirebaseMessaging.getInstance();
        messaging.setAutoInitEnabled(false);
        messaging.deleteToken();

        Context context = getContext();
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        String channelId = context.getString(R.string.day2_channel_id);
        for (StatusBarNotification item : manager.getActiveNotifications()) {
            if (TAG.equals(item.getTag()) || (
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && channelId.equals(item.getNotification().getChannelId())
            )) {
                manager.cancel(item.getTag(), item.getId());
            }
        }
        call.resolve();
    }
}
