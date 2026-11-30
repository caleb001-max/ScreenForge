package com.screenforge.mobile;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.MediaRecorder;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.ParcelFileDescriptor;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.util.DisplayMetrics;

import java.io.File;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * ScreenForge Mobile — foreground recording service.
 * Hardware H.264/AAC via MediaRecorder: near-zero CPU, smooth on low-end devices.
 * Runs fully in the background; control it from the notification or the app.
 */
public class RecordService extends Service {

    public static final String ACTION_START = "com.screenforge.mobile.START";
    public static final String ACTION_STOP = "com.screenforge.mobile.STOP";
    public static final String ACTION_PAUSE = "com.screenforge.mobile.PAUSE";
    public static final String ACTION_STATUS = "com.screenforge.mobile.STATUS";

    public static final String EXTRA_RESULT_CODE = "resultCode";
    public static final String EXTRA_RESULT_DATA = "resultData";
    public static final String EXTRA_RESOLUTION_INDEX = "resolutionIndex";
    public static final String EXTRA_FPS_INDEX = "fpsIndex";
    public static final String EXTRA_AUDIO_INDEX = "audioIndex";
    public static final String EXTRA_COUNTDOWN_INDEX = "countdownIndex";

    public static volatile boolean active = false;

    private static final int NOTIF_ID = 4201;
    private static final String CHANNEL_ID = "screenforge_recording";

    private final Handler handler = new Handler(Looper.getMainLooper());

    private MediaProjection projection;
    private MediaRecorder recorder;
    private VirtualDisplay virtualDisplay;
    private ParcelFileDescriptor outputPfd;
    private Uri outputUri;
    private File outputFile;

    private int width, height, fpsValue, bitrate, audioMode;
    private long startedAt, pausedAccum, pausedAt;
    private boolean paused = false;
    private boolean stopping = false;

    private final MediaProjection.Callback projectionCallback = new MediaProjection.Callback() {
        @Override
        public void onStop() {
            // User revoked screen sharing from quick settings.
            stopRecording();
        }
    };

    private final Runnable ticker = new Runnable() {
        @Override
        public void run() {
            updateNotification();
            handler.postDelayed(this, 1000);
        }
    };

    private final Runnable countdownThenStart = new Runnable() {
        @Override
        public void run() {
            startProjection();
        }
    };

    private int pendingResultCode;
    private Intent pendingResultData;

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : null;

        if (ACTION_STOP.equals(action)) {
            stopRecording();
            return START_NOT_STICKY;
        }
        if (ACTION_PAUSE.equals(action)) {
            togglePause();
            return START_NOT_STICKY;
        }
        if (ACTION_START.equals(action)) {
            if (active) return START_NOT_STICKY;

            pendingResultCode = intent.getIntExtra(EXTRA_RESULT_CODE, -1);
            pendingResultData = intent.getParcelableExtra(EXTRA_RESULT_DATA);

            int resIndex = intent.getIntExtra(EXTRA_RESOLUTION_INDEX, 1);
            int fpsIndex = intent.getIntExtra(EXTRA_FPS_INDEX, 1);
            audioMode = intent.getIntExtra(EXTRA_AUDIO_INDEX, 0);
            int countdownIndex = intent.getIntExtra(EXTRA_COUNTDOWN_INDEX, 1);

            int[] size = computeSize(resIndex);
            width = size[0];
            height = size[1];
            fpsValue = fpsIndex == 0 ? 24 : fpsIndex == 1 ? 30 : 60;
            bitrate = clampBitrate((long) width * height * fpsValue * 13 / 100);

            // Must call startForeground quickly after startForegroundService().
            startForegroundCompat("Preparing recording…");

            long countdownSec = countdownIndex == 0 ? 0 : countdownIndex == 1 ? 3 : 5;
            if (countdownSec > 0) {
                for (long i = countdownSec; i > 0; i--) {
                    final long n = i;
                    handler.postDelayed(new Runnable() {
                        @Override
                        public void run() {
                            updateNotificationText("Starting in " + n + "…");
                        }
                    }, (countdownSec - i) * 1000);
                }
                handler.postDelayed(countdownThenStart, countdownSec * 1000);
            } else {
                startProjection();
            }
        }
        return START_NOT_STICKY;
    }

    // ------------------------------------------------------------------
    private void startProjection() {
        if (stopping) return;
        try {
            MediaProjectionManager mpm =
                    (MediaProjectionManager) getSystemService(Context.MEDIA_PROJECTION_SERVICE);
            projection = mpm.getMediaProjection(pendingResultCode, pendingResultData);
            if (projection == null) {
                failAndStop("Could not obtain screen capture");
                return;
            }
            projection.registerCallback(projectionCallback, handler);

            String name = "ScreenForge "
                    + new SimpleDateFormat("yyyy-MM-dd HH.mm.ss", Locale.US).format(new Date()) + ".mp4";

            recorder = new MediaRecorder();
            if (audioMode == 0) {
                recorder.setAudioSource(MediaRecorder.AudioSource.MIC);
            }
            recorder.setVideoSource(MediaRecorder.VideoSource.SURFACE);
            recorder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4);
            recorder.setVideoEncoder(MediaRecorder.VideoEncoder.H264);
            if (audioMode == 0) {
                recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC);
                recorder.setAudioSamplingRate(44100);
                recorder.setAudioEncodingBitRate(128000);
            }
            recorder.setVideoSize(width, height);
            recorder.setVideoFrameRate(fpsValue);
            recorder.setVideoEncodingBitRate(bitrate);

            if (Build.VERSION.SDK_INT >= 29) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.Video.Media.DISPLAY_NAME, name);
                values.put(MediaStore.Video.Media.MIME_TYPE, "video/mp4");
                values.put(MediaStore.Video.Media.RELATIVE_PATH,
                        Environment.DIRECTORY_MOVIES + "/ScreenForge");
                values.put(MediaStore.Video.Media.IS_PENDING, 1);
                outputUri = getContentResolver()
                        .insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, values);
                outputPfd = getContentResolver().openFileDescriptor(outputUri, "w");
                recorder.setOutputFile(outputPfd.getFileDescriptor());
            } else {
                File dir = new File(
                        Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MOVIES),
                        "ScreenForge");
                dir.mkdirs();
                outputFile = new File(dir, name);
                recorder.setOutputFile(outputFile.getAbsolutePath());
            }

            recorder.prepare();
            virtualDisplay = projection.createVirtualDisplay(
                    "ScreenForge",
                    width, height,
                    getResources().getDisplayMetrics().densityDpi,
                    DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                    recorder.getSurface(),
                    null,
                    handler);
            recorder.start();

            active = true;
            paused = false;
            pausedAccum = 0;
            startedAt = SystemClock.elapsedRealtime();
            handler.post(ticker);
            broadcast("recording", "Recording · " + width + "×" + height + " @ " + fpsValue + "fps");
        } catch (Exception e) {
            failAndStop("Start failed: " + e.getMessage());
        }
    }

    private void togglePause() {
        if (!active || recorder == null || Build.VERSION.SDK_INT < 24) return;
        try {
            if (paused) {
                recorder.resume();
                pausedAccum += SystemClock.elapsedRealtime() - pausedAt;
                paused = false;
                broadcast("recording", "Recording resumed");
            } else {
                recorder.pause();
                pausedAt = SystemClock.elapsedRealtime();
                paused = true;
                broadcast("paused", "Paused");
            }
            updateNotification();
        } catch (Exception ignored) {
        }
    }

    private void stopRecording() {
        if (stopping) return;
        stopping = true;
        handler.removeCallbacks(ticker);
        handler.removeCallbacks(countdownThenStart);

        boolean saved = false;
        if (recorder != null) {
            try {
                recorder.stop();
                saved = true;
            } catch (Exception e) {
                saved = false;
            }
            try {
                recorder.reset();
                recorder.release();
            } catch (Exception ignored) {
            }
            recorder = null;
        }
        if (virtualDisplay != null) {
            try {
                virtualDisplay.release();
            } catch (Exception ignored) {
            }
            virtualDisplay = null;
        }
        if (projection != null) {
            try {
                projection.unregisterCallback(projectionCallback);
                projection.stop();
            } catch (Exception ignored) {
            }
            projection = null;
        }

        if (Build.VERSION.SDK_INT >= 29 && outputUri != null) {
            try {
                ContentValues values = new ContentValues();
                values.put(MediaStore.Video.Media.IS_PENDING, saved ? 0 : 1);
                if (saved) {
                    getContentResolver().update(outputUri, values, null, null);
                } else {
                    getContentResolver().delete(outputUri, null, null);
                }
            } catch (Exception ignored) {
            }
            try {
                if (outputPfd != null) outputPfd.close();
            } catch (Exception ignored) {
            }
            outputPfd = null;
            outputUri = null;
        } else if (outputFile != null && !saved) {
            outputFile.delete();
            outputFile = null;
        }

        active = false;
        broadcast("stopped", saved ? "Saved to Movies/ScreenForge" : "Nothing recorded");

        stopForeground(true);
        stopSelf();
    }

    private void failAndStop(String message) {
        broadcast("stopped", message);
        stopRecording();
    }

    // ------------------------------------------------------------------
    private int[] computeSize(int resIndex) {
        DisplayMetrics dm = getResources().getDisplayMetrics();
        int w = dm.widthPixels;
        int h = dm.heightPixels;
        int longSide = Math.max(w, h);
        int shortSide = Math.min(w, h);
        int cap = resIndex == 0 ? 854 : resIndex == 1 ? 1280 : resIndex == 2 ? 1920 : longSide;
        if (longSide > cap) {
            shortSide = (int) (shortSide * (cap / (float) longSide));
            longSide = cap;
        }
        int outW = w >= h ? longSide : shortSide;
        int outH = w >= h ? shortSide : longSide;
        outW = (outW / 2) * 2;
        outH = (outH / 2) * 2;
        return new int[]{Math.max(outW, 160), Math.max(outH, 90)};
    }

    private int clampBitrate(long bps) {
        return (int) Math.max(1_500_000L, Math.min(20_000_000L, bps));
    }

    private long elapsedMs() {
        long now = paused ? pausedAt : SystemClock.elapsedRealtime();
        return now - startedAt - pausedAccum;
    }

    private String formatTime(long ms) {
        long totalSec = ms / 1000;
        return String.format(Locale.US, "%02d:%02d",
                (totalSec / 60) % 60, totalSec % 60);
    }

    // ------------------------------------------------------------------
    private void broadcast(String state, String message) {
        Intent intent = new Intent(ACTION_STATUS).setPackage(getPackageName());
        intent.putExtra("state", state);
        if (message != null) intent.putExtra("message", message);
        sendBroadcast(intent);
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = getSystemService(NotificationManager.class);
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID, "Recording", NotificationManager.IMPORTANCE_LOW);
            channel.setShowBadge(false);
            channel.setSound(null, null);
            nm.createNotificationChannel(channel);
        }
    }

    @SuppressWarnings("deprecation")
    private Notification buildNotification(String status) {
        ensureChannel();
        Notification.Builder builder;
        if (Build.VERSION.SDK_INT >= 26) {
            builder = new Notification.Builder(this, CHANNEL_ID);
        } else {
            builder = new Notification.Builder(this);
        }
        builder.setSmallIcon(R.drawable.ic_stat_record)
                .setContentTitle("ScreenForge")
                .setContentText(status)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setShowWhen(false);

        // Pause / Resume (API 24+)
        if (Build.VERSION.SDK_INT >= 24 && active) {
            Intent pauseIntent = new Intent(this, RecordService.class).setAction(ACTION_PAUSE);
            PendingIntent pausePending = PendingIntent.getService(
                    this, 2, pauseIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            builder.addAction(new Notification.Action.Builder(
                    0, paused ? "Resume" : "Pause", pausePending).build());
        }
        // Stop — the one-tap way to end and save
        Intent stopIntent = new Intent(this, RecordService.class).setAction(ACTION_STOP);
        PendingIntent stopPending = PendingIntent.getService(
                this, 3, stopIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        builder.addAction(new Notification.Action.Builder(0, "Stop & save", stopPending).build());

        return builder.build();
    }

    private void startForegroundCompat(String status) {
        Notification notification = buildNotification(status);
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIF_ID, notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
        } else {
            startForeground(NOTIF_ID, notification);
        }
    }

    private void updateNotificationText(String status) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        nm.notify(NOTIF_ID, buildNotification(status));
    }

    private void updateNotification() {
        String status = paused
                ? "Paused · " + formatTime(elapsedMs())
                : "Recording · " + formatTime(elapsedMs());
        updateNotificationText(status);
    }

    @Override
    public void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        super.onDestroy();
    }
}
