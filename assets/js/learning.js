import { loadBundledWords } from "./words.js";
import { $, db, escapeHTML, readLocalProgress, writeLocalProgress } from "./config.js";
import { playWord, stopPlayback } from "./audio.js";

const LEVELS = [
  {
    level: 1,
    name: "Começo",
    description: "Palavras curtas do dia a dia",
    theme: "theme-level-1",
    emoji: "🌱",
    accent: "Casa, frutas e família",
  },
  {
    level: 2,
    name: "Novas palavras",
    description: "Lugares, casa e natureza",
    theme: "theme-level-2",
    emoji: "🏡",
    accent: "Cozinha, rua e animais",
  },
  {
    level: 3,
    name: "Mais desafios",
    description: "Cores, pessoas e sentimentos",
    theme: "theme-level-3",
    emoji: "⭐",
    accent: "Histórias, trabalho e rotina",
  },
  {
    level: 4,
    name: "Avançando",
    description: "Ações e verbos do cotidiano",
    theme: "theme-level-4",
    emoji: "🚀",
    accent: "Ler, escrever e conversar",
  },
  {
    level: 5,
    name: "Confiança",
    description: "Palavras maiores e expressões",
    theme: "theme-level-5",
    emoji: "🏆",
    accent: "Meses, sentimentos e leitura",
  },
];

let allWords = [];
let bundledWords = [];
let currentLevel = 1;
let currentLevelWords = [];
let wordIndex = 0;
let currentUser = null;
let learnedSet = new Set();
let hasAnswered = false;
let currentScreen = "levels"; // "levels" | "lesson" | "complete"
let completedLevel = null;
let pendingLevel = null;

function requireAccountForLevel(level) {
  if (!db || currentUser) return false;
  pendingLevel = Number(level);
  const meta = getLevelMeta(level);
  window.dispatchEvent(
    new CustomEvent("aprendeescrito:require-account", {
      detail: { level: meta.level, levelName: `Nível ${meta.level} · ${meta.name}` },
    }),
  );
  return true;
}

function saveProgress(progress) {
  writeLocalProgress(progress);
  $("#learned-count").textContent = progress.learned.length;
}

function getLevelMeta(level) {
  return LEVELS.find((item) => item.level === Number(level)) || LEVELS[0];
}

function getWordsForLevel(level) {
  return allWords.filter((word) => Number(word.level) === Number(level));
}

function getLevelStats(level) {
  const words = getWordsForLevel(level);
  const learnedCount = words.filter((word) => learnedSet.has(word.id)).length;
  const total = words.length;
  const pct = total ? Math.round((learnedCount / total) * 100) : 0;
  const completed = total > 0 && learnedCount >= total;
  const stars = total ? Math.min(5, Math.round((learnedCount / total) * 5)) : 0;
  return { words, total, learnedCount, pct, completed, stars };
}

function getAvailableLevels() {
  return LEVELS.filter((item) => getWordsForLevel(item.level).length > 0);
}

function getNextLevel(level) {
  const available = getAvailableLevels();
  const idx = available.findIndex((item) => item.level === Number(level));
  return idx >= 0 && idx + 1 < available.length ? available[idx + 1] : null;
}

function renderStars(count) {
  return Array.from({ length: 5 }, (_, index) => {
    const filled = index < count;
    return `<span class="level-star ${filled ? "filled" : ""}" aria-hidden="true">★</span>`;
  }).join("");
}

function setScreen(screen) {
  currentScreen = screen;
  if (screen !== "lesson") setSpeakingState(false);
  $("#levels-screen").classList.toggle("hidden", screen !== "levels");
  $("#lesson-screen").classList.toggle("hidden", screen !== "lesson");
  $("#level-complete-screen").classList.toggle("hidden", screen !== "complete");
}

function setSpeechBubble(html, { isSpeaking = false } = {}) {
  const stage = $("#tutor-stage");
  const text = $("#tutor-speech-text");
  if (text) text.innerHTML = html;
  if (stage) stage.classList.toggle("is-speaking", isSpeaking);
}

function setSpeakingState(isSpeaking) {
  const stage = $("#tutor-stage");
  if (stage) stage.classList.toggle("is-speaking", isSpeaking);
}

function renderJumpSelect() {
  const select = $("#level-jump-select");
  if (!select) return;
  const available = getAvailableLevels();
  select.innerHTML = available
    .map((meta) => {
      const stats = getLevelStats(meta.level);
      const status = stats.completed ? " ✓" : ` (${stats.learnedCount}/${stats.total})`;
      return `<option value="${meta.level}">Nível ${meta.level} · ${escapeHTML(meta.name)}${status}</option>`;
    })
    .join("");
  select.value = String(currentLevel);
}

function renderLevelsScreen() {
  const available = getAvailableLevels();
  const completedCount = available.filter((meta) => getLevelStats(meta.level).completed).length;

  $("#overall-levels-done").textContent =
    `${completedCount} de ${available.length} ${available.length === 1 ? "nível completo" : "níveis completos"}`;
  $("#learned-count").textContent = learnedSet.size;

  const saved = readLocalProgress();
  const preferredLevel = available.find((m) => m.level === Number(saved.currentLevel))?.level || available[0]?.level || 1;
  const continueBtn = $("#continue-level-btn");
  if (available.length) {
    const meta = getLevelMeta(preferredLevel);
    const stats = getLevelStats(meta.level);
    if (db && !currentUser) {
      continueBtn.textContent = "Criar conta para começar →";
    } else {
      continueBtn.textContent = stats.learnedCount > 0 && !stats.completed
        ? `Continuar Nível ${meta.level} · ${meta.name} →`
        : `Começar Nível ${meta.level} · ${meta.name} →`;
    }
    continueBtn.dataset.level = String(meta.level);
    continueBtn.classList.remove("hidden");
  } else {
    continueBtn.classList.add("hidden");
  }

  $("#levels-grid").innerHTML = available
    .map((meta) => {
      const stats = getLevelStats(meta.level);
      const actionText = db && !currentUser
        ? "Criar conta e começar →"
        : stats.completed
          ? "Revisar nível ✓"
          : stats.learnedCount > 0
            ? "Continuar →"
            : "Começar →";
      return `
      <button class="level-card ${meta.theme}" type="button" data-open-level="${meta.level}">
        <div class="level-card-content">
          <span class="level-card-kicker">Nível ${meta.level}</span>
          <h3>${escapeHTML(meta.name)}</h3>
          <p class="level-card-desc">${escapeHTML(meta.description)}</p>
          <div class="level-stars" aria-label="${stats.stars} de 5 estrelas">
            ${renderStars(stats.stars)}
            <span class="level-pct">${stats.pct}%</span>
          </div>
          <div class="level-card-progress" aria-hidden="true">
            <span style="width:${stats.pct}%"></span>
          </div>
          <div class="level-card-footer">
            <span class="level-card-cta">${actionText}</span>
            <span class="level-card-count">${stats.learnedCount} de ${stats.total} aprendidas</span>
          </div>
        </div>
        <div class="level-card-art" aria-hidden="true">
          <span class="level-card-blob"></span>
          <span class="level-card-emoji">${meta.emoji}</span>
        </div>
      </button>`;
    })
    .join("");

  $("#levels-grid").querySelectorAll("[data-open-level]").forEach((button) => {
    button.addEventListener("click", () => {
      startLevel(Number(button.dataset.openLevel));
    });
  });

  renderJumpSelect();
}

function findStartIndexForLevel(words) {
  const firstUnlearned = words.findIndex((word) => !learnedSet.has(word.id));
  return firstUnlearned >= 0 ? firstUnlearned : 0;
}

function findNextIndexInLevel(words, fromIndex) {
  // Primeiro procura a próxima palavra ainda não aprendida depois da atual.
  for (let offset = 1; offset <= words.length; offset += 1) {
    const candidate = (fromIndex + offset) % words.length;
    if (!learnedSet.has(words[candidate].id)) return candidate;
  }
  return null;
}

function startLevel(level, { fromBeginning = false, showScreen = true } = {}) {
  if (requireAccountForLevel(level)) return;
  const words = getWordsForLevel(level);
  if (!words.length) return;

  currentLevel = Number(level);
  currentLevelWords = words;
  wordIndex = fromBeginning ? 0 : findStartIndexForLevel(words);

  const saved = readLocalProgress();
  saveProgress({
    ...saved,
    currentLevel,
    position: wordIndex,
    learned: [...learnedSet],
  });

  renderJumpSelect();
  renderLesson();
  if (showScreen) setScreen("lesson");
}

function renderLesson() {
  if (!currentLevelWords.length) return;

  const word = currentLevelWords[wordIndex];
  const meta = getLevelMeta(currentLevel);
  const stats = getLevelStats(currentLevel);

  const card = $("#lesson-card");
  LEVELS.forEach((item) => card.classList.remove(item.theme));
  card.classList.add(meta.theme);

  $("#level-label").textContent = `NÍVEL ${meta.level} · ${meta.name.toUpperCase()}`;
  $("#level-learned-pill").textContent = `${stats.learnedCount} / ${stats.total} aprendidas`;
  $("#step-label").textContent = `Palavra ${wordIndex + 1} de ${currentLevelWords.length}`;
  $("#progress-bar").style.width = `${stats.pct}%`;
  $("#answer").value = "";
  $("#answer").disabled = false;
  $("#feedback").textContent = "";
  $("#feedback").className = "feedback";
  $("#check-button").classList.remove("hidden");
  $("#retry-button").classList.add("hidden");
  $("#show-answer-button").classList.add("hidden");
  $("#next-button").classList.add("hidden");
  $("#skip-word-button").classList.remove("hidden");
  hasAnswered = false;
  $("#learned-count").textContent = learnedSet.size;

  setSpeechBubble("Clique em <strong>Ouvir palavra</strong> e escreva o que eu disser!");
  renderJumpSelect();
}

function showLevelComplete(level) {
  completedLevel = Number(level);
  const meta = getLevelMeta(completedLevel);
  const stats = getLevelStats(completedLevel);
  const next = getNextLevel(completedLevel);

  $("#complete-title").textContent = `Você completou o Nível ${meta.level}: ${meta.name}!`;
  $("#complete-subtitle").textContent = next
    ? `Parabéns! Você aprendeu todas as ${stats.total} palavras deste nível. Que tal avançar para o Nível ${next.level} (${next.name})?`
    : `Parabéns! Você aprendeu todas as ${stats.total} palavras e concluiu o último nível!`;

  const nextBtn = $("#complete-next-level-btn");
  if (next) {
    nextBtn.textContent = `Ir para o Nível ${next.level} · ${next.name} →`;
    nextBtn.classList.remove("hidden");
  } else {
    nextBtn.classList.add("hidden");
  }

  celebrateCorrectAnswer();
  setScreen("complete");
}

async function loadLessonWords() {
  if (!bundledWords.length) bundledWords = await loadBundledWords();

  const localFallback = () =>
    bundledWords.map((text, index) => ({
      id: `local-${index}`,
      text,
      level: Math.min(5, Math.floor(index / 90) + 1),
      hint: `A palavra “${text}” tem ${Array.from(text).length} letras. Leia devagar e observe cada parte.`,
      audio_url: null,
    }));

  if (!db) return localFallback();

  const { data, error } = await db
    .from("words")
    .select("*")
    .eq("active", true)
    .order("level")
    .order("text");

  if (error) {
    console.warn("Não foi possível carregar palavras do Supabase; usando lista local.", error);
    return localFallback();
  }

  return data?.length ? data : localFallback();
}

async function restoreProgress() {
  const saved = readLocalProgress();
  if (db && !currentUser) {
    learnedSet = new Set();
    renderLevelsScreen();
    setScreen("levels");
    return;
  }

  learnedSet = new Set(Array.isArray(saved.learned) ? saved.learned : []);

  if (db && currentUser) {
    const { data: learnedRows, error } = await db
      .from("progress")
      .select("word_id")
      .eq("user_id", currentUser.id)
      .gt("correct_count", 0);

    if (!error && learnedRows) {
      learnedSet = new Set(learnedRows.map((row) => row.word_id));
      saveProgress({
        ...saved,
        currentLevel: saved.currentLevel || currentLevel,
        learned: [...learnedSet],
      });
    }
  }

  renderLevelsScreen();

  if (currentScreen === "lesson") {
    const words = getWordsForLevel(currentLevel);
    if (words.length) {
      currentLevelWords = words;
      wordIndex = Math.min(wordIndex, words.length - 1);
      renderLesson();
    } else {
      setScreen("levels");
    }
  } else if (currentScreen === "levels") {
    setScreen("levels");
  }
}

export async function refreshLessons(user = null) {
  currentUser = user;
  if (!currentUser && db && currentScreen !== "levels") {
    currentScreen = "levels";
  }
  allWords = await loadLessonWords();
  if (allWords.length) await restoreProgress();
  if (currentUser && pendingLevel) {
    const levelToOpen = pendingLevel;
    pendingLevel = null;
    document.querySelector('[data-view="learn"]')?.click();
    startLevel(levelToOpen);
  }
}

async function recordAnswer(isCorrect) {
  const word = currentLevelWords[wordIndex];
  if (!word) return;

  if (db && currentUser && !String(word.id).startsWith("local-")) {
    const { error } = await db.rpc("record_attempt", {
      p_word_id: word.id,
      p_answer: $("#answer").value.trim(),
      p_is_correct: isCorrect,
    });
    if (error) console.warn("Não foi possível salvar tentativa no Supabase:", error);
  }

  if (isCorrect) learnedSet.add(word.id);

  const saved = readLocalProgress();
  saveProgress({
    ...saved,
    currentLevel,
    position: wordIndex,
    learned: [...learnedSet],
  });
}

function normalizeAnswer(value) {
  return value
    .trim()
    .toLocaleLowerCase("pt-BR")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC");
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

  const colors = ["#24765e", "#f46d86", "#f5b832", "#33a7e2", "#8f67e8"];
  for (let index = 0; index < 26; index += 1) {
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

function speakCurrentWord(rate = 0.84) {
  const word = currentLevelWords[wordIndex];
  if (!word) return;

  playWord(word, {
    rate,
    onStart: () => {
      setSpeechBubble(
        rate < 0.75 ? "Escute bem devagar..." : "Escute com atenção...",
        { isSpeaking: true },
      );
    },
    onEnd: () => {
      if (!hasAnswered) {
        setSpeechBubble("Agora escreva a palavra que você ouviu!", { isSpeaking: false });
      } else {
        setSpeakingState(false);
      }
    },
  });
}

function advanceAfterWord({ skipped = false } = {}) {
  if (!currentLevelWords.length) return;
  stopPlayback();

  const stats = getLevelStats(currentLevel);
  if (!skipped && stats.completed) {
    showLevelComplete(currentLevel);
    return;
  }

  const nextUnlearned = findNextIndexInLevel(currentLevelWords, wordIndex);
  wordIndex = skipped || nextUnlearned === null
    ? (wordIndex + 1) % currentLevelWords.length
    : nextUnlearned;

  const saved = readLocalProgress();
  saveProgress({
    ...saved,
    currentLevel,
    position: wordIndex,
    learned: [...learnedSet],
  });

  renderLesson();
  $("#answer").focus();
}

$("#continue-level-btn").addEventListener("click", (event) => {
  const level = Number(event.currentTarget.dataset.level || 1);
  startLevel(level);
});

$("#back-to-levels").addEventListener("click", () => {
  stopPlayback();
  renderLevelsScreen();
  setScreen("levels");
});

$("#level-jump-select").addEventListener("change", (event) => {
  stopPlayback();
  startLevel(Number(event.target.value));
});

$("#play-audio").addEventListener("click", () => speakCurrentWord(0.84));
$("#play-slow").addEventListener("click", () => speakCurrentWord(0.58));

$("#answer-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (requireAccountForLevel(currentLevel)) return;
  if (hasAnswered || !currentLevelWords.length) return;

  const word = currentLevelWords[wordIndex];
  const wasLevelCompleted = getLevelStats(currentLevel).completed;
  const isCorrect = normalizeAnswer($("#answer").value) === normalizeAnswer(word.text);

  if (isCorrect) celebrateCorrectAnswer();
  await recordAnswer(isCorrect);

  hasAnswered = true;
  $("#answer").disabled = true;
  $("#check-button").classList.add("hidden");
  $("#skip-word-button").classList.add("hidden");
  $("#feedback").className = `feedback ${isCorrect ? "good" : "try"}`;

  const updatedStats = getLevelStats(currentLevel);
  $("#level-learned-pill").textContent = `${updatedStats.learnedCount} / ${updatedStats.total} aprendidas`;
  $("#progress-bar").style.width = `${updatedStats.pct}%`;
  renderJumpSelect();

  if (isCorrect) {
    const justFinishedLevel = !wasLevelCompleted && updatedStats.completed;
    const next = getNextLevel(currentLevel);
    $("#feedback").innerHTML = justFinishedLevel
      ? "Muito bem! Você acabou de completar este nível! 🎉"
      : "Muito bem! Resposta correta. 🌟";
    setSpeechBubble(
      justFinishedLevel
        ? "Parabéns! Você completou todas as palavras deste nível! 🎉"
        : "Muito bem! Você acertou! 🌟",
    );
    $("#next-button").textContent = justFinishedLevel
      ? next
        ? `Ir para o Nível ${next.level} →`
        : "Concluir nível 🏆"
      : "Continuar →";
    $("#next-button").classList.remove("hidden");
    return;
  }

  setSpeechBubble("Quase lá! Veja as cores abaixo e tente novamente.");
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
  setSpeechBubble("Sem pressa! Ouça de novo e tente escrever.");
  $("#check-button").classList.remove("hidden");
  $("#retry-button").classList.add("hidden");
  $("#show-answer-button").classList.add("hidden");
  $("#next-button").classList.add("hidden");
  $("#skip-word-button").classList.remove("hidden");
});

$("#show-answer-button").addEventListener("click", () => {
  const correctWord = currentLevelWords[wordIndex].text;
  $("#feedback").innerHTML +=
    `<p class="revealed-answer">A palavra correta é: <strong>${escapeHTML(correctWord)}</strong></p>`;
  setSpeechBubble(`A palavra correta é <strong>${escapeHTML(correctWord)}</strong>. Vamos seguir!`);
  $("#show-answer-button").classList.add("hidden");
  $("#next-button").textContent = "Próxima palavra →";
  $("#next-button").classList.remove("hidden");
});

$("#next-button").addEventListener("click", () => advanceAfterWord({ skipped: false }));
$("#skip-word-button").addEventListener("click", () => advanceAfterWord({ skipped: true }));

$("#complete-next-level-btn").addEventListener("click", () => {
  const next = getNextLevel(completedLevel || currentLevel);
  if (next) {
    startLevel(next.level);
  } else {
    renderLevelsScreen();
    setScreen("levels");
  }
});

$("#complete-replay-level-btn").addEventListener("click", () => {
  startLevel(completedLevel || currentLevel, { fromBeginning: true });
});

$("#complete-all-levels-btn").addEventListener("click", () => {
  renderLevelsScreen();
  setScreen("levels");
});
