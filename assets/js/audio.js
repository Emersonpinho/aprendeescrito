import { $ } from "./config.js";

const voicePicker = $("#voice-choice");
let availableVoices = [];
let activeAudio = null;
let stopTimer = null;

function voiceQuality(voice) {
  const name = voice.name.toLowerCase();
  let score = voice.lang.toLowerCase() === "pt-br" ? 100 : 0;
  if (/natural|neural|online/.test(name)) score += 40;
  if (/google|francisca|luciana|antonio|brasil/.test(name)) score += 20;
  if (voice.localService) score += 2;
  return score;
}

function refreshVoicePicker() {
  if (!voicePicker || !("speechSynthesis" in window)) return;
  const savedVoice = voicePicker.value;
  availableVoices = window.speechSynthesis
    .getVoices()
    .filter((voice) => voice.lang.toLowerCase().startsWith("pt"))
    .sort((first, second) => voiceQuality(second) - voiceQuality(first));

  voicePicker.innerHTML = '<option value="">Melhor voz em português disponível</option>';
  availableVoices.forEach((voice, index) => {
    const option = document.createElement("option");
    option.value = String(index);
    option.textContent = `${voice.name} — ${voice.lang}`;
    voicePicker.append(option);
  });

  if (savedVoice && availableVoices[Number(savedVoice)]) {
    voicePicker.value = savedVoice;
  }
}

if ("speechSynthesis" in window) {
  refreshVoicePicker();
  window.speechSynthesis.addEventListener("voiceschanged", refreshVoicePicker);
}

function clearStopTimer() {
  if (stopTimer) {
    window.clearTimeout(stopTimer);
    stopTimer = null;
  }
}

export function stopPlayback() {
  clearStopTimer();
  if (activeAudio) {
    activeAudio.pause();
    activeAudio.currentTime = 0;
    activeAudio = null;
  }
  if ("speechSynthesis" in window) {
    window.speechSynthesis.cancel();
  }
}

export function playWord(word, { rate = 0.84, onStart, onEnd } = {}) {
  if (!word) return;
  stopPlayback();

  let ended = false;
  const finish = () => {
    if (ended) return;
    ended = true;
    clearStopTimer();
    if (onEnd) onEnd();
  };

  if (word.audio_url) {
    const audio = new Audio(word.audio_url);
    audio.playbackRate = rate < 0.75 ? 0.78 : 1;
    activeAudio = audio;
    audio.addEventListener("playing", () => {
      if (onStart) onStart();
    });
    audio.addEventListener("ended", () => {
      activeAudio = null;
      finish();
    });
    audio.addEventListener("error", () => {
      activeAudio = null;
      speakWord(word.text, { rate, onStart, onEnd: finish });
    });
    if (onStart) onStart();
    audio.play().catch(() => {
      activeAudio = null;
      speakWord(word.text, { rate, onStart, onEnd: finish });
    });
    return;
  }

  speakWord(word.text, { rate, onStart, onEnd: finish });
}

function speakWord(text, { rate = 0.84, onStart, onEnd } = {}) {
  if (!("speechSynthesis" in window)) {
    const feedback = $("#feedback");
    if (feedback) {
      feedback.textContent =
        "O áudio não está disponível neste navegador. Você pode continuar tentando.";
    }
    if (onEnd) onEnd();
    return;
  }

  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = "pt-BR";
  utterance.rate = rate;
  const selectedIndex = Number(voicePicker?.value);
  utterance.voice = availableVoices[selectedIndex] || availableVoices[0] || null;

  utterance.onstart = () => {
    if (onStart) onStart();
  };
  utterance.onend = () => {
    if (onEnd) onEnd();
  };
  utterance.onerror = () => {
    if (onEnd) onEnd();
  };

  if (onStart) onStart();
  // Garante que a animação de fala sempre encerre mesmo se o navegador mobile não disparar onend.
  clearStopTimer();
  stopTimer = window.setTimeout(() => {
    if (onEnd) onEnd();
  }, Math.max(2200, text.length * 420));

  window.speechSynthesis.speak(utterance);
}
