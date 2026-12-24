import { $ } from "./config.js";

const voicePicker = $("#voice-choice");
let availableVoices = [];

function voiceQuality(voice) {
  const name = voice.name.toLowerCase();
  let score = voice.lang.toLowerCase() === "pt-br" ? 100 : 0;
  if (/natural|neural|online/.test(name)) score += 40;
  if (/google|francisca|luciana|antonio|brasil/.test(name)) score += 20;
  if (voice.localService) score += 2;
  return score;
}

function refreshVoicePicker() {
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

export function playWord(word) {
  if (word.audio_url) {
    const audio = new Audio(word.audio_url);
    audio.play().catch(() => speakWord(word.text));
    return;
  }

  speakWord(word.text);
}

function speakWord(text) {
  if (!("speechSynthesis" in window)) {
    $("#feedback").textContent =
      "O áudio não está disponível neste navegador. Você pode continuar tentando.";
    return;
  }

  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = "pt-BR";
  utterance.rate = 0.82;
  const selectedIndex = Number(voicePicker.value);
  utterance.voice = availableVoices[selectedIndex] || availableVoices[0] || null;
  window.speechSynthesis.speak(utterance);
}
