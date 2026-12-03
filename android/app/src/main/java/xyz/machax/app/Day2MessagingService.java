package xyz.machax.app;

import android.annotation.SuppressLint;
import android.app.PendingIntent;
import android.content.Intent;
import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import com.google.firebase.messaging.RemoteMessage;
import io.capawesome.capacitorjs.plugins.firebase.messaging.MessagingService;
import java.util.Map;

public class Day2MessagingService extends MessagingService {

    // FCM handles display in the background. In the foreground it calls the
    // service instead, so post the same notification with the same tap data.
    @Override
    @SuppressLint("MissingPermission")
    public void onMessageReceived(@NonNull RemoteMessage message) {
        Map<String, String> data = message.getData();
        if (!"day2".equals(data.get("kind"))) {
            super.onMessageReceived(message);
            return;
        }

        RemoteMessage.Notification display = message.getNotification();
        String pushId = data.get("pushId");
        String conversationId = data.get("conversationId");
        if (display == null || pushId == null || conversationId == null ||
            message.getMessageId() == null || !Day2NotificationsPlugin.areEnabled(this)) return;
        Day2NotificationsPlugin.ensureChannel(this);

        Intent intent = new Intent(this, MainActivity.class);
        intent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        intent.putExtra("google.message_id", message.getMessageId());
        intent.putExtra("kind", "day2");
        intent.putExtra("pushId", pushId);
        intent.putExtra("conversationId", conversationId);
        PendingIntent tap = PendingIntent.getActivity(
            this, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        NotificationCompat.Builder notification = new NotificationCompat.Builder(this, getString(R.string.day2_channel_id))
            .setSmallIcon(R.drawable.ic_chat_notification)
            .setContentTitle(display.getTitle())
            .setContentText(display.getBody())
            .setContentIntent(tap)
            .setAutoCancel(true);
        NotificationManagerCompat.from(this).notify(Day2NotificationsPlugin.TAG, 0, notification.build());
    }
}
