package ai.harness.remote;

import android.Manifest;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.speech.tts.Voice;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.util.ArrayList;
import java.util.Locale;
import java.util.Set;

@CapacitorPlugin(name = "LkVoice", permissions = {
    @Permission(alias = "mic", strings = { Manifest.permission.RECORD_AUDIO })
})
public final class LkVoicePlugin extends Plugin {
    private final Handler main = new Handler(Looper.getMainLooper());
    private SpeechRecognizer recognition;
    private PluginCall dictation;
    private String recordingId;
    private boolean ending;
    private TextToSpeech speaker;
    private PluginCall pendingSpeech;
    private boolean speechReady;
    private final Runnable dictationDeadline = () -> finish(null, "No speech was recognized.");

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
    public void dictate(PluginCall call) {
        final String id = call.getString("id");
        if (id == null || id.isEmpty()) { call.reject("Missing recording identifier."); return; }
        main.post(() -> {
            if (getPermissionState("mic") != PermissionState.GRANTED) { call.reject("Microphone permission is denied."); return; }
            if (Build.VERSION.SDK_INT < 31 || !SpeechRecognizer.isOnDeviceRecognitionAvailable(getContext())) {
                call.reject("On-device dictation is unavailable. Enable offline speech recognition in Android settings."); return;
            }
            if (dictation != null) { call.reject("Another dictation is active."); return; }
            dictation = call;
            recordingId = id;
            try {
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
                        if (recognition != current) return;
                        finish(null, error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS ? "Microphone permission is denied."
                            : error == SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED || error == SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE
                                ? "This speech language is not available offline. Download it or choose another language."
                                : error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT
                                    ? "No speech was recognized." : "Android could not recognize audio. Try again.");
                    }
                    @Override public void onResults(Bundle results) {
                        if (recognition != current) return;
                        final ArrayList<String> values = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                        final String text = values == null || values.isEmpty() ? "" : values.get(0);
                        finish(text, null);
                    }
                });
                final Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
                intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
                intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, language(call));
                intent.putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true);
                intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
                current.startListening(intent);
                main.postDelayed(dictationDeadline, 65_000);
            } catch (RuntimeException e) { finish(null, "Android could not start on-device dictation."); }
        });
    }

    @PluginMethod
    public void endDictation(PluginCall call) {
        main.post(() -> {
            if (recognition != null && recordingId.equals(call.getString("id"))) {
                if (Boolean.TRUE.equals(call.getBoolean("cancel"))) finish("", null);
                else if (!ending) {
                    ending = true;
                    recognition.stopListening();
                    main.removeCallbacks(dictationDeadline);
                    main.postDelayed(dictationDeadline, 8_000);
                }
            }
            call.resolve();
        });
    }

    private void finish(String text, String error) {
        main.removeCallbacks(dictationDeadline);
        final PluginCall call = dictation;
        final SpeechRecognizer current = recognition;
        recognition = null;
        dictation = null;
        recordingId = null;
        ending = false;
        if (current != null) current.destroy();
        if (call == null) return;
        if (error != null) call.reject(error);
        else call.resolve(new JSObject().put("text", text == null ? "" : text));
    }

    private String language(PluginCall call) {
        return "he-IL".equals(call.getString("language")) ? "he-IL" : "en-US";
    }

    @PluginMethod
    public void speak(PluginCall call) {
        main.post(() -> {
            if (pendingSpeech != null) pendingSpeech.reject("Speech was replaced.");
            pendingSpeech = call;
            if (speechReady) speakPending();
            else if (speaker == null) speaker = new TextToSpeech(getContext(), status -> main.post(() -> {
                if (speaker == null) return;
                if (status == TextToSpeech.SUCCESS) { speechReady = true; speakPending(); }
                else {
                    if (pendingSpeech != null) pendingSpeech.reject("Android text-to-speech is unavailable.");
                    pendingSpeech = null;
                    speaker.shutdown();
                    speaker = null;
                }
            }));
        });
    }

    private void speakPending() {
        final PluginCall call = pendingSpeech;
        pendingSpeech = null;
        if (call == null) return;
        final Locale locale = Locale.forLanguageTag(language(call));
        Voice offline = null;
        final Set<Voice> voices = speaker.getVoices();
        if (voices != null) for (Voice voice : voices) {
            if (!voice.isNetworkConnectionRequired() && !voice.getFeatures().contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED)
                && voice.getLocale().getLanguage().equals(locale.getLanguage())
                && (offline == null || voice.getLocale().equals(locale) && !offline.getLocale().equals(locale))) offline = voice;
        }
        if (offline == null || speaker.setVoice(offline) != TextToSpeech.SUCCESS) {
            call.reject("Install this language's text-to-speech voice in Android settings."); return;
        }
        final JSArray chunks = call.getArray("chunks");
        if (chunks == null || chunks.length() == 0 || chunks.length() > 40) { call.reject("No readable reply."); return; }
        for (int index = 0; index < chunks.length(); index++) {
            final String chunk = chunks.optString(index, "");
            if (chunk.isEmpty() || chunk.length() > TextToSpeech.getMaxSpeechInputLength()
                || speaker.speak(chunk, index == 0 ? TextToSpeech.QUEUE_FLUSH : TextToSpeech.QUEUE_ADD, null, "lk-voice-" + index) == TextToSpeech.ERROR) {
                speaker.stop(); call.reject("Android could not read this reply."); return;
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void stopSpeaking(PluginCall call) {
        main.post(() -> { stopSpeech(); call.resolve(); });
    }

    private void stopSpeech() {
        if (pendingSpeech != null) pendingSpeech.resolve();
        pendingSpeech = null;
        if (speaker != null) speaker.stop();
    }

    @Override protected void handleOnPause() {
        main.post(() -> { finish("", null); stopSpeech(); });
    }

    @Override protected void handleOnDestroy() {
        main.post(() -> {
            finish("", null);
            stopSpeech();
            if (speaker != null) speaker.shutdown();
            speaker = null;
            speechReady = false;
        });
    }
}
