package ai.harness.remote;

import android.Manifest;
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
import java.util.UUID;

@CapacitorPlugin(name = "LkVoice", permissions = {
    @Permission(alias = "mic", strings = { Manifest.permission.RECORD_AUDIO })
})
public final class LkVoicePlugin extends Plugin {
    private static final String OFFLINE_UNAVAILABLE = "OFFLINE_RECOGNITION_UNAVAILABLE";
    private final Handler main = new Handler(Looper.getMainLooper());
    private SpeechRecognizer recognition;
    private PluginCall dictation;
    private String recordingId;
    private boolean ending;
    private boolean handsFreeRecording;
    private TextToSpeech speaker;
    private PluginCall pendingSpeech;
    private PluginCall activeSpeech;
    private String speechId;
    private String finalUtterance;
    private boolean speechReady;
    private final Runnable dictationDeadline = () -> finish("", handsFreeRecording ? null : "No speech was recognized.");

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
            if (Build.VERSION.SDK_INT < 33 || !SpeechRecognizer.isOnDeviceRecognitionAvailable(getContext())) {
                call.reject("Download the offline speech language in Android settings."); return;
            }
            final SpeechRecognizer setup = SpeechRecognizer.createOnDeviceSpeechRecognizer(getContext());
            final String language = language(call);
            final Intent intent = recognitionIntent(language);
            final Runnable timeout = () -> { setup.destroy(); call.reject("The language download did not finish. Check Android speech settings."); };
            main.postDelayed(timeout, 60_000);
            final java.util.function.Consumer<String> resolveSetup = (status) -> {
                main.removeCallbacks(timeout);
                setup.destroy();
                call.resolve(new JSObject().put("status", status));
            };
            final java.util.function.IntConsumer failSetup = (error) -> {
                main.removeCallbacks(timeout);
                setup.destroy();
                call.reject(error == SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED
                    ? "Android does not offer this language offline on this device."
                    : "Android did not confirm the offline language download. Check Android speech settings.");
            };
            setup.checkRecognitionSupport(intent, getContext().getMainExecutor(), new RecognitionSupportCallback() {
                @Override public void onSupportResult(RecognitionSupport support) {
                    if (support.getInstalledOnDeviceLanguages().stream().anyMatch(language::equalsIgnoreCase)) {
                        resolveSetup.accept("ready");
                    } else {
                        download();
                    }
                }
                @Override public void onError(int error) {
                    if (error == SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED) failSetup.accept(error);
                    else download();
                }
                private void download() {
                    if (Build.VERSION.SDK_INT >= 34) {
                        setup.triggerModelDownload(intent, getContext().getMainExecutor(), new ModelDownloadListener() {
                            @Override public void onSuccess() { resolveSetup.accept("ready"); }
                            @Override public void onProgress(int percent) {}
                            @Override public void onScheduled() { resolveSetup.accept("scheduled"); }
                            @Override public void onError(int error) {
                                if (error == SpeechRecognizer.ERROR_CANNOT_LISTEN_TO_DOWNLOAD_EVENTS) {
                                    setup.triggerModelDownload(intent);
                                    resolveSetup.accept("scheduled");
                                } else failSetup.accept(error);
                            }
                        });
                    } else {
                        setup.triggerModelDownload(intent);
                        resolveSetup.accept("scheduled");
                    }
                }
            });
        });
    }

    @PluginMethod
    public void dictate(PluginCall call) {
        final String id = call.getString("id");
        final boolean handsFree = Boolean.TRUE.equals(call.getBoolean("handsFree"));
        if (id == null || id.isEmpty()) { call.reject("Missing recording identifier."); return; }
        main.post(() -> {
            if (getPermissionState("mic") != PermissionState.GRANTED) { call.reject("Microphone permission is denied."); return; }
            if (Build.VERSION.SDK_INT < 31 || !SpeechRecognizer.isOnDeviceRecognitionAvailable(getContext())) {
                call.reject("On-device recognition is unavailable.", OFFLINE_UNAVAILABLE); return;
            }
            if (dictation != null) { call.reject("Another dictation is active."); return; }
            dictation = call;
            recordingId = id;
            handsFreeRecording = handsFree;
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
                        if (handsFree && (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT)) {
                            finish("", null);
                            return;
                        }
                        if (error == SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED || error == SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE) {
                            finish(null, "This speech language is not available offline.", OFFLINE_UNAVAILABLE);
                            return;
                        }
                        finish(null, error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS ? "Microphone permission is denied."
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
                final Intent intent = recognitionIntent(language(call));
                intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
                if (handsFree) {
                    intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 1200L);
                    intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 1200L);
                }
                current.startListening(intent);
                main.postDelayed(dictationDeadline, 65_000);
            } catch (RuntimeException e) { finish(null, "Android could not start on-device dictation.", OFFLINE_UNAVAILABLE); }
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
        finish(text, error, null);
    }

    private void finish(String text, String error, String code) {
        main.removeCallbacks(dictationDeadline);
        final PluginCall call = dictation;
        final SpeechRecognizer current = recognition;
        recognition = null;
        dictation = null;
        recordingId = null;
        ending = false;
        if (current != null) current.destroy();
        if (call == null) return;
        if (error != null) call.reject(error, code);
        else call.resolve(new JSObject().put("text", text == null ? "" : text));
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
    public void speak(PluginCall call) {
        main.post(() -> {
            if (pendingSpeech != null) pendingSpeech.reject("Speech was replaced.");
            pendingSpeech = call;
            if (speechReady) speakPending();
            else if (speaker == null) speaker = new TextToSpeech(getContext(), status -> main.post(() -> {
                if (speaker == null) return;
                if (status == TextToSpeech.SUCCESS) {
                    speaker.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                        @Override public void onStart(String id) {}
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
                    speakPending();
                }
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
        if (activeSpeech != null) { speaker.stop(); finishSpeech(null); }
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
        activeSpeech = call;
        speechId = UUID.randomUUID().toString() + ":";
        finalUtterance = speechId + (chunks.length() - 1);
        for (int index = 0; index < chunks.length(); index++) {
            final String chunk = chunks.optString(index, "");
            if (chunk.isEmpty() || chunk.length() > TextToSpeech.getMaxSpeechInputLength()
                || speaker.speak(chunk, index == 0 ? TextToSpeech.QUEUE_FLUSH : TextToSpeech.QUEUE_ADD, null, speechId + index) == TextToSpeech.ERROR) {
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
        main.post(() -> { stopSpeech(); call.resolve(); });
    }

    private void stopSpeech() {
        if (pendingSpeech != null) pendingSpeech.resolve();
        pendingSpeech = null;
        if (speaker != null) speaker.stop();
        finishSpeech(null);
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
