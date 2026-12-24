import { loadBundledWords } from "./words.js";
import { $, db, escapeHTML, readLocalProgress, writeLocalProgress } from "./config.js";
import { playWord } from "./audio.js";

const LEVEL_NAMES = {
  1: "COMEÇO",
  2: "NOVAS PALAVRAS",
  3: "MAIS DESAFIOS",
  4: "AVANÇANDO",
  5: "CONFIANÇA",
};

let lessonWords = [];
let bundledWords = [];
let lessonIndex = 0;
let currentUser = null;
let hasAnswered = false;

function saveProgress(progress) {
  writeLocalProgress(progress);
  $("#learned-count").textContent = progress.learned.length;
}

async function loadLessonWords() {
  if (!bundledWords.length) bundledWords = await loadBundledWords();

  if (!db) {
    return bundledWords.map((text, index) => ({
      id: `local-${index}`,
      text,
      level: Math.min(5, Math.floor(index / 104) + 1),
      hint: "Leia devagar e observe cada letra.",
      audio_url: null,
    }));
  }

  const { data, error } = await db
    .from("words")
    .select("*")
    .eq("active", true)
    .order("level")
    .order("text");

  if (!error && data?.length) return data;

  return bundledWords.map((text, index) => ({
    id: `local-${index}`,
    text,
    level: Math.min(5, Math.floor(index / 104) + 1),
    hint: "Leia devagar e observe cada letra.",
    audio_url: null,
  }));
}

function renderLesson() {
  if (!lessonWords.length) return;

  const word = lessonWords[lessonIndex];
  $("#level-label").textContent =
    `NÍVEL ${word.level} · ${LEVEL_NAMES[word.level] || "PRÁTICA"}`;
  $("#step-label").textContent =
    `Palavra ${lessonIndex + 1} de ${lessonWords.length}`;
  $("#progress-bar").style.width =
    `${Math.min(100, ((lessonIndex % 104) + 1) / 104 * 100)}%`;
  $("#answer").value = "";
  $("#answer").disabled = false;
  $("#feedback").textContent = "";
  $("#feedback").className = "feedback";
  $("#check-button").classList.remove("hidden");
  $("#retry-button").classList.add("hidden");
  $("#show-answer-button").classList.add("hidden");
  $("#next-button").classList.add("hidden");
  hasAnswered = false;
  $("#learned-count").textContent = readLocalProgress().learned.length;
}

async function restoreProgress() {
  const saved = readLocalProgress();
  lessonIndex = Math.min(saved.position || 0, lessonWords.length - 1);

  if (db && currentUser) {
    const { data } = await db
      .from("progress")
      .select("word_id,last_seen")
      .eq("user_id", currentUser.id)
      .order("last_seen", { ascending: false })
      .limit(1);

    if (data?.length) {
      const lastIndex = lessonWords.findIndex(
        (word) => word.id === data[0].word_id,
      );
      if (lastIndex >= 0) lessonIndex = (lastIndex + 1) % lessonWords.length;
    }

    const { data: learnedRows } = await db
      .from("progress")
      .select("word_id")
      .eq("user_id", currentUser.id)
      .gt("correct_count", 0);

    if (learnedRows) {
      saveProgress({
        ...saved,
        position: lessonIndex,
        learned: [...new Set(learnedRows.map((row) => row.word_id))],
      });
    }
  }

  renderLesson();
}

export async function refreshLessons(user = null) {
  currentUser = user;
  lessonWords = await loadLessonWords();
  if (lessonWords.length) await restoreProgress();
}

async function recordAnswer(isCorrect) {
  const word = lessonWords[lessonIndex];
  if (db && currentUser) {
    await db.rpc("record_attempt", {
      p_word_id: word.id,
      p_answer: $("#answer").value.trim(),
      p_is_correct: isCorrect,
    });
  }

  const saved = readLocalProgress();
  const learned = isCorrect
    ? [...new Set([...saved.learned, word.id])]
    : saved.learned;
  saveProgress({ ...saved, learned });
}

function normalizeAnswer(value) {
  return value.trim().toLocaleLowerCase("pt-BR").normalize("NFC");
}

function compareLetters(answer, guess) {
  const targetLetters = Array.from(normalizeAnswer(answer));
  const guessLetters = Array.from(normalizeAnswer(guess));
  const results = guessLetters.map((letter, index) => ({
    letter,
    state: letter === targetLetters[index] ? "correct" : "absent",
  }));
  const remaining = new Map();

  targetLetters.forEach((letter, index) => {
    if (results[index]?.state !== "correct") {
      remaining.set(letter, (remaining.get(letter) || 0) + 1);
    }
  });

  results.forEach((result) => {
    if (result.state === "correct") return;
    const matches = remaining.get(result.letter) || 0;
    if (matches > 0) {
      result.state = "misplaced";
      remaining.set(result.letter, matches - 1);
    }
  });

  const missingCount = Math.max(targetLetters.length - guessLetters.length, 0);
  return [
    ...results,
    ...Array.from({ length: missingCount }, () => ({ letter: "", state: "missing" })),
  ];
}

function showLetterFeedback(answer, guess) {
  const labels = {
    correct: "Letra certa na posição certa",
    misplaced: "Letra certa em outra posição",
    absent: "Esta letra não aparece na palavra",
    missing: "Está faltando uma letra",
  };
  const tiles = compareLetters(answer, guess)
    .map(({ letter, state }) => {
      const visibleLetter = letter ? escapeHTML(letter) : "&nbsp;";
      return `<span class="letter-tile ${state}" aria-label="${labels[state]}">${visibleLetter}</span>`;
    })
    .join("");

  return `<p class="feedback-message">A cor ajuda a encontrar as letras. Tente descobrir!</p>
    <div class="letter-feedback" aria-label="Comparação das letras">${tiles}</div>
    <p class="letter-legend"><span>Verde: posição certa</span><span>Amarelo: existe em outro lugar</span><span>Vermelho: não aparece</span><span>Azul: letra faltando</span></p>`;
}

const correctSound = new Audio("assets/audio/correct.mp3");

function celebrateCorrectAnswer() {
  correctSound.currentTime = 0;
  correctSound.play().catch(() => {});

  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  const burst = document.createElement("div");
  burst.className = "confetti-burst";
  burst.setAttribute("aria-hidden", "true");

  const colors = ["#24765e", "#f1a65c", "#e07c79", "#e8c94a", "#82b7d3"];
  for (let index = 0; index < 24; index += 1) {
    const piece = document.createElement("span");
    piece.className = "confetti-piece";
    piece.style.setProperty("--x", `${10 + Math.random() * 80}vw`);
    piece.style.setProperty("--delay", `${Math.random() * 180}ms`);
    piece.style.setProperty("--spin", `${Math.random() * 500 - 250}deg`);
    piece.style.setProperty("--color", colors[index % colors.length]);
    burst.append(piece);
  }

  document.body.append(burst);
  window.setTimeout(() => burst.remove(), 1500);
}

$("#play-audio").addEventListener("click", () => {
  if (lessonWords.length) playWord(lessonWords[lessonIndex]);
});
$("#replay").addEventListener("click", () => {
  if (lessonWords.length) playWord(lessonWords[lessonIndex]);
});

$("#answer-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (hasAnswered || !lessonWords.length) return;

  const word = lessonWords[lessonIndex];
  const isCorrect =
    normalizeAnswer($("#answer").value) ===
    normalizeAnswer(word.text);

  if (isCorrect) celebrateCorrectAnswer();
  await recordAnswer(isCorrect);
  hasAnswered = true;
  $("#answer").disabled = true;
  $("#check-button").classList.add("hidden");
  $("#feedback").className = `feedback ${isCorrect ? "good" : "try"}`;

  if (isCorrect) {
    $("#feedback").innerHTML = "Muito bem! Resposta correta. 🌟";
    $("#next-button").textContent = "Continuar →";
    $("#next-button").classList.remove("hidden");
    return;
  }

  $("#feedback").innerHTML = showLetterFeedback(word.text, $("#answer").value);
  $("#retry-button").classList.remove("hidden");
  $("#show-answer-button").classList.remove("hidden");
});

$("#retry-button").addEventListener("click", () => {
  hasAnswered = false;
  $("#answer").disabled = false;
  $("#answer").value = "";
  $("#answer").focus();
  $("#feedback").textContent = "Tudo bem. Ouça novamente e tente escrever outra vez.";
  $("#feedback").className = "feedback";
  $("#check-button").classList.remove("hidden");
  $("#retry-button").classList.add("hidden");
  $("#show-answer-button").classList.add("hidden");
  $("#next-button").classList.add("hidden");
});

$("#show-answer-button").addEventListener("click", () => {
  const correctWord = lessonWords[lessonIndex].text;
  $("#feedback").innerHTML +=
    `<p class="revealed-answer">A palavra correta é: <strong>${escapeHTML(correctWord)}</strong></p>`;
  $("#show-answer-button").classList.add("hidden");
  $("#next-button").textContent = "Pular para o próximo exercício →";
  $("#next-button").classList.remove("hidden");
});

$("#next-button").addEventListener("click", () => {
  lessonIndex = (lessonIndex + 1) % lessonWords.length;
  const saved = readLocalProgress();
  saveProgress({ ...saved, position: lessonIndex });
  renderLesson();
});
