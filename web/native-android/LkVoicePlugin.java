package ai.harness.remote;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.ModelDownloadListener;
import android.speech.RecognitionListener;
import android.speech.RecognitionSupport;
import android.speech.RecognitionSupportCallback;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import android.util.Log;
import android.util.Base64;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.util.ArrayList;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import java.io.OutputStream;

@CapacitorPlugin(name = "LkVoice", permissions = {
    @Permission(alias = "mic", strings = { Manifest.permission.RECORD_AUDIO })
})
public final class LkVoicePlugin extends Plugin {
    private static final String TAG = "LkVoice";
    private static final String OFFLINE_UNAVAILABLE = "OFFLINE_RECOGNITION_UNAVAILABLE";
    private static final long DICTATION_LEASE_MS = 6_000;
    private final Handler main = new Handler(Looper.getMainLooper());
    private boolean foreground;
    private SpeechRecognizer recognition;
    private PluginCall dictation;
    private String recordingId;
    private SpeechRecognizer offlineSetup;
    private PluginCall offlinePreparation;
    private TextToSpeech speaker;
    private PluginCall pendingSpeech;
    private PluginCall voiceCatalog;
    private PluginCall activeSpeech;
    private String speechId;
    private String finalUtterance;
    private boolean speechReady;
    private final Runnable dictationDeadline = () -> finishDictation(null, "Android did not finish listening. Restart Live voice to try again.", null, false);
    private final Runnable dictationLease = () -> finishDictation(null, "Live voice stopped listening. Restart the call to try again.", null, false);
    private final Runnable setupDeadline = () -> finishOfflineSetup(null, "The language download did not finish. Check Android speech settings.");

    @PluginMethod
    public void microphone(PluginCall call) {
        if (getPermissionState("mic") == PermissionState.GRANTED) call.resolve();
        else requestPermissionForAlias("mic", call, "microphoneResult");
    }

    @PermissionCallback
    private void microphoneResult(PluginCall call) {
        if (getPermissionState("mic") == PermissionState.GRANTED) call.resolve();
        else call.reject("Microphone permission is denied. You can still type your message.");
    }

    @PluginMethod
    public void prepareOfflineLanguage(PluginCall call) {
        main.post(() -> {
            if (!foreground) { call.reject("Open LK Chats to prepare offline speech."); return; }
            if (offlineSetup != null) { call.reject("An offline language is already being prepared."); return; }
            if (Build.VERSION.SDK_INT < 33 || !SpeechRecognizer.isOnDeviceRecognitionAvailable(getContext())) {
                call.reject("Download the offline speech language in Android settings."); return;
            }
            offlinePreparation = call;
            final String language = language(call);
            final Intent intent = recognitionIntent(language);
            try {
                final SpeechRecognizer setup = SpeechRecognizer.createOnDeviceSpeechRecognizer(getContext());
                offlineSetup = setup;
                main.postDelayed(setupDeadline, 60_000);
                setup.checkRecognitionSupport(intent, getContext().getMainExecutor(), new RecognitionSupportCallback() {
                    @Override public void onSupportResult(RecognitionSupport support) {
                        if (offlineSetup != setup) return;
                        if (support.getInstalledOnDeviceLanguages().stream().anyMatch(language::equalsIgnoreCase)) {
                            finishOfflineSetup("ready", null);
                        } else download();
                    }
                    @Override public void onError(int error) {
                        if (offlineSetup != setup) return;
                        if (error == SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED) {
                            finishOfflineSetup(null, "Android does not offer this language offline on this device.");
                        } else download();
                    }
                    private void download() {
                        if (Build.VERSION.SDK_INT >= 34) {
                            setup.triggerModelDownload(intent, getContext().getMainExecutor(), new ModelDownloadListener() {
                                @Override public void onSuccess() {
                                    if (offlineSetup == setup) finishOfflineSetup("ready", null);
                                }
                                @Override public void onProgress(int percent) {}
                                @Override public void onScheduled() {
                                    if (offlineSetup == setup) finishOfflineSetup("scheduled", null);
                                }
                                @Override public void onError(int error) {
                                    if (offlineSetup != setup) return;
                                    if (error == SpeechRecognizer.ERROR_CANNOT_LISTEN_TO_DOWNLOAD_EVENTS) {
                                        schedule();
                                    } else finishOfflineSetup(null, error == SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED
                                        ? "Android does not offer this language offline on this device."
                                        : "Android did not confirm the offline language download. Check Android speech settings.");
                                }
                            });
                        } else schedule();
                    }
                    private void schedule() {
                        setup.triggerModelDownload(intent);
                        finishOfflineSetup("scheduled", null);
                    }
                });
            } catch (RuntimeException error) {
                finishOfflineSetup(null, "Android could not prepare offline speech. Check Android speech settings.");
            }
        });
    }

    private void finishOfflineSetup(String status, String error) {
        main.removeCallbacks(setupDeadline);
        final PluginCall call = offlinePreparation;
        final SpeechRecognizer setup = offlineSetup;
        offlinePreparation = null;
        offlineSetup = null;
        cancelAndDestroy(setup);
        if (call == null) return;
        if (error != null) call.reject(error);
        else call.resolve(new JSObject().put("status", status));
    }

    @PluginMethod
    public void dictate(PluginCall call) {
        final String id = call.getString("id");
        if (id == null || id.isEmpty()) { call.reject("Missing recording identifier."); return; }
        main.post(() -> {
            if (!foreground) { call.reject("Open LK Chats to use Live voice."); return; }
            if (getPermissionState("mic") != PermissionState.GRANTED) { call.reject("Microphone permission is denied."); return; }
            if (dictation != null) { call.reject("Another dictation is active."); return; }
            if (!id.equals(recordingId)) releaseRecognizer();
            if (recognition == null && (Build.VERSION.SDK_INT < 31 || !SpeechRecognizer.isOnDeviceRecognitionAvailable(getContext()))) {
                call.reject("On-device recognition is unavailable.", OFFLINE_UNAVAILABLE); return;
            }
            dictation = call;
            recordingId = id;
            try {
                if (recognition == null) createRecognizer();
                recognition.startListening(recognitionIntent(language(call))
                    .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
                    .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 1200L)
                    .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 1200L));
                renewLease();
                main.postDelayed(dictationDeadline, 65_000);
            } catch (RuntimeException error) {
                finishDictation(null, "Android could not start on-device dictation.", OFFLINE_UNAVAILABLE, false);
            }
        });
    }

    private void createRecognizer() {
        final SpeechRecognizer current = SpeechRecognizer.createOnDeviceSpeechRecognizer(getContext());
        recognition = current;
        current.setRecognitionListener(new RecognitionListener() {
            @Override public void onReadyForSpeech(Bundle params) {}
            @Override public void onBeginningOfSpeech() {}
            @Override public void onRmsChanged(float rmsdB) {}
            @Override public void onBufferReceived(byte[] buffer) {}
            @Override public void onEndOfSpeech() {}
            @Override public void onPartialResults(Bundle results) {}
            @Override public void onEvent(int eventType, Bundle params) {}
            @Override public void onError(int error) {
                if (recognition != current || dictation == null) return;
                if (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) {
                    finishDictation("", null, null, true);
                } else if (error == SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED || error == SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE) {
                    finishDictation(null, "This speech language is not available offline.", OFFLINE_UNAVAILABLE, false);
                } else {
                    finishDictation(null, error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS ? "Microphone permission is denied."
                        : "Android could not recognize audio. Try again.", null, false);
                }
            }
            @Override public void onResults(Bundle results) {
                if (recognition != current || dictation == null) return;
                final ArrayList<String> values = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                finishDictation(values == null || values.isEmpty() ? "" : values.get(0), null, null, true);
            }
        });
    }

    @PluginMethod
    public void endDictation(PluginCall call) {
        main.post(() -> {
            if (recordingId != null && recordingId.equals(call.getString("id"))) finishDictation("", null, null, false);
            call.resolve();
        });
    }

    @PluginMethod
    public void renewDictation(PluginCall call) {
        main.post(() -> {
            if (recordingId != null && recordingId.equals(call.getString("id"))) renewLease();
            call.resolve();
        });
    }

    private void renewLease() {
        main.removeCallbacks(dictationLease);
        main.postDelayed(dictationLease, DICTATION_LEASE_MS);
    }

    private void finishDictation(String text, String error, String code, boolean reuseRecognizer) {
        main.removeCallbacks(dictationDeadline);
        final PluginCall call = dictation;
        dictation = null;
        // Android permits another start only after onResults/onError; all other exits cancel.
        if (!reuseRecognizer) releaseRecognizer();
        if (call == null) return;
        if (error != null) call.reject(error, code);
        else call.resolve(new JSObject().put("text", text == null ? "" : text));
    }

    private void releaseRecognizer() {
        main.removeCallbacks(dictationLease);
        final SpeechRecognizer current = recognition;
        recognition = null;
        recordingId = null;
        cancelAndDestroy(current);
    }

    private static void cancelAndDestroy(SpeechRecognizer recognizer) {
        if (recognizer == null) return;
        try { recognizer.cancel(); }
        catch (RuntimeException error) { Log.w(TAG, "Could not cancel speech recognition", error); }
        try { recognizer.destroy(); }
        catch (RuntimeException error) { Log.w(TAG, "Could not destroy speech recognizer", error); }
    }

    private String language(PluginCall call) {
        return "he-IL".equals(call.getString("language")) ? "he-IL" : "en-US";
    }

    private Intent recognitionIntent(String language) {
        return new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE, language)
            .putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true);
    }

    @PluginMethod
    public void saveZoomVideo(PluginCall call) {
        final String format = call.getString("format", "");
        final String encoded = call.getString("base64", "");
        if ((!format.equals("mp4") && !format.equals("webm")) || encoded.length() < 16 || encoded.length() > 21_333_336) {
            call.reject("Invalid Zoom recording."); return;
        }
        final String mime = format.equals("mp4") ? "video/mp4" : "video/webm";
        main.post(() -> {
            if (!foreground) { call.reject("Open LK Chats to save the video."); return; }
            startActivityForResult(call, new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType(mime).putExtra(Intent.EXTRA_TITLE, "lk-zoom." + format), "zoomVideoPicked");
        });
    }

    @ActivityCallback
    private void zoomVideoPicked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        final Intent data = result.getData();
        if (result.getResultCode() != Activity.RESULT_OK || data == null || data.getData() == null) {
            call.resolve(new JSObject().put("saved", false)); return;
        }
        getBridge().execute(() -> {
            try {
                final byte[] bytes = Base64.decode(call.getString("base64", ""), Base64.DEFAULT);
                final boolean mp4 = "mp4".equals(call.getString("format"));
                if (bytes.length < 12 || bytes.length > 16_000_000 || (mp4
                    ? bytes[4] != 'f' || bytes[5] != 't' || bytes[6] != 'y' || bytes[7] != 'p'
                    : bytes[0] != 0x1a || bytes[1] != 0x45 || bytes[2] != (byte)0xdf || bytes[3] != (byte)0xa3)) {
                    call.reject("Invalid Zoom recording."); return;
                }
                try (OutputStream stream = getContext().getContentResolver().openOutputStream(data.getData(), "w")) {
                    if (stream == null) { call.reject("The selected file could not be opened."); return; }
                    stream.write(bytes);
                }
                call.resolve(new JSObject().put("saved", true));
            } catch (Exception error) { call.reject("The video could not be saved."); }
        });
    }

    @PluginMethod
    public void listVoices(PluginCall call) {
        main.post(() -> {
            if (!foreground) { call.reject("Open LK Chats to list voices."); return; }
            if (voiceCatalog != null) voiceCatalog.reject("Voice list was replaced.");
            voiceCatalog = call;
            prepareSpeaker();
        });
    }

    @PluginMethod
    public void speak(PluginCall call) {
        main.post(() -> {
            if (!foreground) { call.reject("Open LK Chats to read replies aloud."); return; }
            if (pendingSpeech != null) pendingSpeech.reject("Speech was replaced.");
            pendingSpeech = call;
            prepareSpeaker();
        });
    }

    private void prepareSpeaker() {
        if (speechReady) {
            resolveVoiceCatalog();
            speakPending();
        } else if (speaker == null) {
            speaker = new TextToSpeech(getContext(), status -> main.post(() -> {
                if (speaker == null) return;
                if (status == TextToSpeech.SUCCESS) {
                    speaker.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                        @Override public void onStart(String id) {
                            main.post(() -> {
                                if (speechId == null || !id.equals(speechId + "0") || activeSpeech == null) return;
                                final String request = activeSpeech.getString("id");
                                if (request != null) notifyListeners("speechStarted", new JSObject().put("id", request));
                            });
                        }
                        @Override public void onDone(String id) {
                            main.post(() -> { if (id.equals(finalUtterance)) finishSpeech(null); });
                        }
                        @Override public void onError(String id) {
                            main.post(() -> {
                                if (speechId != null && id.startsWith(speechId)) finishSpeech("Android could not read this reply.");
                            });
                        }
                    });
                    speechReady = true;
                    resolveVoiceCatalog();
                    speakPending();
                }
                else {
                    if (pendingSpeech != null) pendingSpeech.reject("Android text-to-speech is unavailable.");
                    if (voiceCatalog != null) voiceCatalog.reject("Android text-to-speech is unavailable.");
                    pendingSpeech = null;
                    voiceCatalog = null;
                    speaker.shutdown();
                    speaker = null;
                }
            }));
        }
    }

    private static boolean isOffline(Voice voice) {
        return !voice.isNetworkConnectionRequired()
            && (voice.getFeatures() == null || !voice.getFeatures().contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED));
    }

    private void resolveVoiceCatalog() {
        final PluginCall call = voiceCatalog;
        voiceCatalog = null;
        if (call == null) return;
        final JSArray available = new JSArray();
        final Set<Voice> voices = speaker.getVoices();
        if (voices != null) for (Voice voice : voices) {
            if (isOffline(voice)) available.put(new JSObject().put("id", voice.getName()).put("language", voice.getLocale().toLanguageTag()));
        }
        call.resolve(new JSObject().put("voices", available));
    }

    private void speakPending() {
        final PluginCall call = pendingSpeech;
        pendingSpeech = null;
        if (call == null) return;
        if (activeSpeech != null) { speaker.stop(); finishSpeech(null); }
        final Locale locale = Locale.forLanguageTag(language(call));
        final String preferred = call.getString("voice");
        Voice offline = null;
        final Set<Voice> voices = speaker.getVoices();
        if (voices != null) for (Voice voice : voices) {
            if (!isOffline(voice) || !voice.getLocale().getLanguage().equals(locale.getLanguage())) continue;
            if (preferred != null) {
                if (preferred.equals(voice.getName())) { offline = voice; break; }
            } else if (offline == null || voice.getLocale().equals(locale) && !offline.getLocale().equals(locale)) offline = voice;
        }
        if (offline == null || speaker.setVoice(offline) != TextToSpeech.SUCCESS) {
            call.reject("Install this language's text-to-speech voice in Android settings."); return;
        }
        final JSArray chunks = call.getArray("chunks");
        if (chunks == null || chunks.length() == 0 || chunks.length() > 40) { call.reject("No readable reply."); return; }
        final float rate = Math.max(0.5f, Math.min(2f, call.getFloat("rate", 1f)));
        if (speaker.setSpeechRate(rate) != TextToSpeech.SUCCESS) { call.reject("Android could not set the reading speed."); return; }
        final Bundle params = new Bundle();
        params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, Math.max(0f, Math.min(1f, call.getFloat("volume", 1f))));
        activeSpeech = call;
        speechId = UUID.randomUUID().toString() + ":";
        finalUtterance = speechId + (chunks.length() - 1);
        for (int index = 0; index < chunks.length(); index++) {
            final String chunk = chunks.optString(index, "");
            if (chunk.isEmpty() || chunk.length() > TextToSpeech.getMaxSpeechInputLength()
                || speaker.speak(chunk, index == 0 ? TextToSpeech.QUEUE_FLUSH : TextToSpeech.QUEUE_ADD, params, speechId + index) == TextToSpeech.ERROR) {
                speaker.stop(); finishSpeech("Android could not read this reply."); return;
            }
        }
    }

    private void finishSpeech(String error) {
        final PluginCall call = activeSpeech;
        activeSpeech = null;
        speechId = null;
        finalUtterance = null;
        if (call == null) return;
        if (error == null) call.resolve();
        else call.reject(error);
    }

    @PluginMethod
    public void stopSpeaking(PluginCall call) {
        main.post(() -> {
            final String id = call.getString("id");
            if (id == null) stopSpeech();
            else {
                if (pendingSpeech != null && id.equals(pendingSpeech.getString("id"))) { pendingSpeech.resolve(); pendingSpeech = null; }
                if (activeSpeech != null && id.equals(activeSpeech.getString("id"))) { speaker.stop(); finishSpeech(null); }
            }
            call.resolve();
        });
    }

    private void stopSpeech() {
        if (pendingSpeech != null) pendingSpeech.resolve();
        pendingSpeech = null;
        if (speaker != null) speaker.stop();
        finishSpeech(null);
    }

    private void stopVoice() {
        foreground = false;
        if (voiceCatalog != null) { voiceCatalog.reject("Open LK Chats to list voices."); voiceCatalog = null; }
        finishDictation("", null, null, false);
        finishOfflineSetup(null, "Reopen LK Chats to check the offline language.");
        stopSpeech();
    }

    // Capacitor dispatches these on the activity's main thread.
    @Override protected void handleOnResume() { foreground = true; }
    @Override protected void handleOnPause() { stopVoice(); }
    @Override protected void handleOnStop() { stopVoice(); }

    @Override protected void handleOnDestroy() {
        stopVoice();
        if (speaker != null) speaker.shutdown();
        speaker = null;
        speechReady = false;
    }
}
