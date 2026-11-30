package com.screenforge.mobile;

import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.view.View;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.Spinner;
import android.widget.TextView;
import android.widget.Toast;

import java.io.File;

/**
 * ScreenForge Mobile — tiny main screen.
 * Pure android.* framework, no dependencies.
 */
public class MainActivity extends Activity {

    private static final int REQ_CAPTURE = 1001;
    private static final int REQ_PERMISSIONS = 1002;

    private Spinner spResolution, spFps, spAudio, spCountdown;
    private Button btnRecord, btnOpen, btnPause;
    private TextView tvStatus;

    private SharedPreferences prefs;
    private boolean isRecording = false;
    private boolean isPaused = false;

    private final BroadcastReceiver receiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (intent == null) return;
            String state = intent.getStringExtra("state");
            String message = intent.getStringExtra("message");
            if (message != null) tvStatus.setText(message);
            if ("recording".equals(state)) {
                isRecording = true;
                isPaused = false;
            } else if ("paused".equals(state)) {
                isRecording = true;
                isPaused = true;
            } else if ("stopped".equals(state)) {
                isRecording = false;
                isPaused = false;
                if (message == null) tvStatus.setText("Ready");
            }
            updateButton();
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);
        prefs = getSharedPreferences("screenforge", MODE_PRIVATE);

        spResolution = findViewById(R.id.sp_resolution);
        spFps = findViewById(R.id.sp_fps);
        spAudio = findViewById(R.id.sp_audio);
        spCountdown = findViewById(R.id.sp_countdown);
        btnRecord = findViewById(R.id.btn_record);
        btnOpen = findViewById(R.id.btn_open);
        btnPause = findViewById(R.id.btn_pause);
        tvStatus = findViewById(R.id.tv_status);

        setupSpinner(spResolution, R.array.resolutions);
        setupSpinner(spFps, R.array.fps_options);
        setupSpinner(spAudio, R.array.audio_options);
        setupSpinner(spCountdown, R.array.countdown_options);

        spResolution.setSelection(prefs.getInt("resolution", 1));
        spFps.setSelection(prefs.getInt("fps", 1));
        spAudio.setSelection(prefs.getInt("audio", 0));
        spCountdown.setSelection(prefs.getInt("countdown", 1));

        isRecording = RecordService.active;
        updateButton();
        if (isRecording) tvStatus.setText("Recording in progress");

        btnRecord.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                if (isRecording) {
                    sendAction(RecordService.ACTION_STOP);
                } else {
                    savePrefs();
                    ensurePermissionsThenCapture();
                }
            }
        });

        btnOpen.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                openRecordings();
            }
        });

        btnPause.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                sendAction(RecordService.ACTION_PAUSE);
            }
        });
    }

    @Override
    protected void onResume() {
        super.onResume();
        IntentFilter filter = new IntentFilter(RecordService.ACTION_STATUS);
        if (Build.VERSION.SDK_INT >= 33) {
            registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            registerReceiver(receiver, filter);
        }
        isRecording = RecordService.active;
        updateButton();
    }

    @Override
    protected void onPause() {
        super.onPause();
        try {
            unregisterReceiver(receiver);
        } catch (Exception ignored) {
        }
    }

    private void setupSpinner(Spinner spinner, int arrayRes) {
        ArrayAdapter<CharSequence> adapter =
                ArrayAdapter.createFromResource(this, arrayRes, android.R.layout.simple_spinner_item);
        adapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
        spinner.setAdapter(adapter);
    }

    private void updateButton() {
        btnRecord.setText(isRecording ? "Stop recording" : "Start recording");
        btnPause.setVisibility(isRecording ? View.VISIBLE : View.GONE);
        btnPause.setText(isPaused ? "Resume" : "Pause");
    }

    private void savePrefs() {
        prefs.edit()
                .putInt("resolution", spResolution.getSelectedItemPosition())
                .putInt("fps", spFps.getSelectedItemPosition())
                .putInt("audio", spAudio.getSelectedItemPosition())
                .putInt("countdown", spCountdown.getSelectedItemPosition())
                .apply();
    }

    private void ensurePermissionsThenCapture() {
        java.util.ArrayList<String> needed = new java.util.ArrayList<>();
        if (Build.VERSION.SDK_INT >= 23 && Build.VERSION.SDK_INT <= 28) {
            if (checkSelfPermission("android.permission.WRITE_EXTERNAL_STORAGE")
                    != PackageManager.PERMISSION_GRANTED) {
                needed.add("android.permission.WRITE_EXTERNAL_STORAGE");
            }
        }
        if (Build.VERSION.SDK_INT >= 33) {
            if (checkSelfPermission("android.permission.POST_NOTIFICATIONS")
                    != PackageManager.PERMISSION_GRANTED) {
                needed.add("android.permission.POST_NOTIFICATIONS");
            }
        }
        // Microphone needs the RECORD_AUDIO runtime permission (Android 6+).
        if (spAudio.getSelectedItemPosition() == 0 && Build.VERSION.SDK_INT >= 23) {
            if (checkSelfPermission("android.permission.RECORD_AUDIO")
                    != PackageManager.PERMISSION_GRANTED) {
                needed.add("android.permission.RECORD_AUDIO");
            }
        }
        if (!needed.isEmpty()) {
            requestPermissions(needed.toArray(new String[0]), REQ_PERMISSIONS);
            return;
        }
        startCapture();
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        if (requestCode == REQ_PERMISSIONS) {
            startCapture();
        }
    }

    private void startCapture() {
        MediaProjectionManager mpm =
                (MediaProjectionManager) getSystemService(MEDIA_PROJECTION_SERVICE);
        startActivityForResult(mpm.createScreenCaptureIntent(), REQ_CAPTURE);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_CAPTURE && resultCode == RESULT_OK && data != null) {
            Intent intent = new Intent(this, RecordService.class)
                    .setAction(RecordService.ACTION_START)
                    .putExtra(RecordService.EXTRA_RESULT_CODE, resultCode)
                    .putExtra(RecordService.EXTRA_RESULT_DATA, data)
                    .putExtra(RecordService.EXTRA_RESOLUTION_INDEX, spResolution.getSelectedItemPosition())
                    .putExtra(RecordService.EXTRA_FPS_INDEX, spFps.getSelectedItemPosition())
                    .putExtra(RecordService.EXTRA_AUDIO_INDEX, spAudio.getSelectedItemPosition())
                    .putExtra(RecordService.EXTRA_COUNTDOWN_INDEX, spCountdown.getSelectedItemPosition());
            if (Build.VERSION.SDK_INT >= 26) {
                startForegroundService(intent);
            } else {
                startService(intent);
            }
            isRecording = true;
            tvStatus.setText("Preparing recording…");
            updateButton();
        } else if (requestCode == REQ_CAPTURE) {
            tvStatus.setText("Screen capture permission denied");
        }
    }

    private void sendAction(String action) {
        Intent intent = new Intent(this, RecordService.class).setAction(action);
        startService(intent);
    }

    private void openRecordings() {
        try {
            Intent intent;
            if (Build.VERSION.SDK_INT >= 29) {
                intent = new Intent(Intent.ACTION_VIEW);
                intent.setDataAndType(MediaStore.Video.Media.EXTERNAL_CONTENT_URI,
                        "vnd.android.cursor.dir/video");
            } else {
                File dir = new File(
                        Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MOVIES),
                        "ScreenForge");
                intent = new Intent(Intent.ACTION_VIEW);
                intent.setDataAndType(Uri.fromFile(dir), "resource/folder");
            }
            startActivity(intent);
        } catch (Exception e) {
            Toast.makeText(this, "No recordings yet", Toast.LENGTH_SHORT).show();
        }
    }
}
