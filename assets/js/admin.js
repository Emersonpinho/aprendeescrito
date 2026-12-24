import { $, db, escapeHTML } from "./config.js";
import { refreshLessons } from "./learning.js";
import { getCurrentProfile, getCurrentUser } from "./account.js";

const WORDS_PAGE_SIZE = 40;

const state = {
  tab: "overview",
  words: [],
  students: [],
  progress: [],
  recentLogs: [],
  totalAttempts: 0,
  selectedStudentId: null,
  selectedStudentLogs: [],
  wordsLimit: WORDS_PAGE_SIZE,
  loading: false,
  rpcAvailable: true,
};

function normalizeSearch(value) {
  return String(value || "")
    .trim()
    .toLocaleLowerCase("pt-BR")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function formatDate(value, withTime = false) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return withTime
    ? date.toLocaleString("pt-BR", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : date.toLocaleDateString("pt-BR", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
      });
}

function formatShortDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
  });
}

function percent(part, total) {
  if (!total) return 0;
  return Math.round((part / total) * 100);
}

function setBanner(id, message, type = "info") {
  const el = $(`#${id}`);
  if (!el) return;
  if (!message) {
    el.textContent = "";
    el.className = "auth-alert hidden";
    return;
  }
  el.textContent = message;
  el.className = `auth-alert ${type}`;
}

function translateAdminError(error) {
  const raw = String(error?.message || error || "").trim();
  const code = String(error?.code || "").toLowerCase();
  const text = raw.toLowerCase();

  if (code === "42501" || text.includes("permission denied")) {
    return "Sem permissão no banco de dados (erro 42501). Execute os comandos GRANT e policies atualizados do supabase/schema.sql.";
  }
  if (code === "23505" || text.includes("duplicate key")) {
    return "Essa palavra já está cadastrada no banco.";
  }
  return raw || "Erro inesperado ao acessar o Supabase.";
}

function switchAdminTab(tabName) {
  state.tab = tabName;
  document.querySelectorAll("[data-admin-tab]").forEach((button) => {
    const active = button.dataset.adminTab === tabName;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", String(active));
  });

  ["overview", "students", "words"].forEach((name) => {
    $(`#admin-tab-${name}`).classList.toggle("hidden", name !== tabName);
  });
}

function getWordMap() {
  return new Map(state.words.map((word) => [word.id, word]));
}

function getStudentMap() {
  return new Map(state.students.map((student) => [student.id, student]));
}

function buildStudentsFallback(profiles, progressRows) {
  const progressByUser = new Map();
  progressRows.forEach((row) => {
    const list = progressByUser.get(row.user_id) || [];
    list.push(row);
    progressByUser.set(row.user_id, list);
  });

  return profiles.map((profile) => {
    const rows = progressByUser.get(profile.id) || [];
    const attempts = rows.reduce((sum, item) => sum + (item.attempts || 0), 0);
    const correct = rows.reduce((sum, item) => sum + (item.correct_count || 0), 0);
    const learned = rows.filter((item) => (item.correct_count || 0) > 0).length;
    const lastActivity = rows.reduce((latest, item) => {
      if (!item.last_seen) return latest;
      if (!latest) return item.last_seen;
      return new Date(item.last_seen) > new Date(latest) ? item.last_seen : latest;
    }, null);

    return {
      id: profile.id,
      display_name: profile.display_name || "Aluno",
      email: profile.email || "",
      created_at: profile.created_at || null,
      words_practiced: rows.length,
      words_learned: learned,
      total_attempts: attempts,
      total_correct: correct,
      accuracy: percent(correct, attempts),
      last_activity: lastActivity,
    };
  });
}

async function fetchStudents() {
  const rpcResult = await db.rpc("get_admin_students");
  if (!rpcResult.error && Array.isArray(rpcResult.data)) {
    state.rpcAvailable = true;
    return {
      students: rpcResult.data.map((row) => ({
        id: row.id,
        display_name: row.display_name || "Aluno",
        email: row.email || "",
        created_at: row.created_at || null,
        words_practiced: Number(row.words_practiced || 0),
        words_learned: Number(row.words_learned || 0),
        total_attempts: Number(row.total_attempts || 0),
        total_correct: Number(row.total_correct || 0),
        accuracy: percent(Number(row.total_correct || 0), Number(row.total_attempts || 0)),
        last_activity: row.last_activity || null,
      })),
      error: null,
    };
  }

  state.rpcAvailable = false;
  let profilesResult = await db
    .from("profiles")
    .select("id,display_name,email,role,created_at")
    .eq("role", "student");

  if (profilesResult.error && String(profilesResult.error.message || "").toLowerCase().includes("email")) {
    profilesResult = await db
      .from("profiles")
      .select("id,display_name,role,created_at")
      .eq("role", "student");
  }

  if (profilesResult.error) {
    return { students: [], error: profilesResult.error };
  }

  return {
    students: buildStudentsFallback(profilesResult.data || [], state.progress),
    error: null,
  };
}

async function fetchAdminData() {
  if (!db || getCurrentProfile()?.role !== "admin" || state.loading) return;
  state.loading = true;
  $("#admin-refresh").disabled = true;
  $("#admin-refresh").textContent = "Atualizando...";
  setBanner("admin-status", "");

  try {
    const [wordsRes, progressRes, attemptsCountRes, logsRes] = await Promise.all([
      db.from("words").select("*").order("level").order("text"),
      db.from("progress").select("user_id,word_id,attempts,correct_count,last_seen"),
      db.from("activity_logs").select("id", { count: "exact", head: true }),
      db
        .from("activity_logs")
        .select("id,user_id,word_id,is_correct,answer,created_at")
        .order("created_at", { ascending: false })
        .limit(20),
    ]);

    const errors = [
      wordsRes.error,
      progressRes.error,
      attemptsCountRes.error,
      logsRes.error,
    ].filter(Boolean);

    state.words = wordsRes.data || [];
    state.progress = progressRes.data || [];
    state.totalAttempts =
      attemptsCountRes.count ??
      state.progress.reduce((sum, row) => sum + (row.attempts || 0), 0);
    state.recentLogs = logsRes.data || [];

    const studentsRes = await fetchStudents();
    if (studentsRes.error) errors.push(studentsRes.error);
    state.students = studentsRes.students;

    renderOverview();
    renderStudentsTable();
    renderWordList();

    if (state.selectedStudentId) {
      const stillExists = state.students.some((item) => item.id === state.selectedStudentId);
      if (stillExists) {
        await openStudentDetail(state.selectedStudentId, { switchTab: false });
      } else {
        closeStudentDetail();
      }
    }

    if (errors.length) {
      setBanner("admin-status", translateAdminError(errors[0]), "error");
    } else if (!state.rpcAvailable && state.students.some((student) => !student.email)) {
      setBanner(
        "admin-status",
        "Para exibir e buscar alunos por e-mail (gmail), execute o supabase/schema.sql atualizado no SQL Editor do Supabase.",
        "info",
      );
    }
  } finally {
    state.loading = false;
    $("#admin-refresh").disabled = false;
    $("#admin-refresh").textContent = "↻ Atualizar dados";
  }
}

function renderOverview() {
  const activeWords = state.words.filter((word) => word.active);
  const totalStudents = state.students.length;
  const totalLearned = state.students.reduce((sum, s) => sum + s.words_learned, 0);
  const totalProgressAttempts = state.progress.reduce((sum, row) => sum + (row.attempts || 0), 0);
  const totalProgressCorrect = state.progress.reduce((sum, row) => sum + (row.correct_count || 0), 0);
  const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const activeLast7Days = state.students.filter(
    (s) => s.last_activity && new Date(s.last_activity).getTime() >= sevenDaysAgo,
  ).length;

  $("#stat-students").textContent = totalStudents;
  $("#stat-active-students").textContent = activeLast7Days;
  $("#stat-learned-total").textContent = totalLearned;
  $("#stat-attempts").textContent = state.totalAttempts;
  $("#stat-accuracy").textContent = `${percent(totalProgressCorrect, totalProgressAttempts)}%`;
  $("#stat-words").textContent = activeWords.length;

  const topStudents = [...state.students]
    .sort((a, b) => b.words_learned - a.words_learned || b.total_correct - a.total_correct)
    .slice(0, 5);

  $("#overview-top-students").innerHTML = topStudents.length
    ? topStudents
        .map(
          (student) => `
      <div class="mini-row">
        <div>
          <strong>${escapeHTML(student.display_name)}</strong>
          <small>${escapeHTML(student.email || "E-mail não disponível")}</small>
        </div>
        <div class="mini-right">
          <span class="badge good">${student.words_learned} aprendidas</span>
          <button class="small-btn" type="button" data-open-student="${escapeHTML(student.id)}">Ver</button>
        </div>
      </div>`,
        )
        .join("")
    : '<p class="muted">Ainda não há alunos cadastrados.</p>';

  $("#overview-top-students").querySelectorAll("[data-open-student]").forEach((button) => {
    button.addEventListener("click", () => openStudentDetail(button.dataset.openStudent));
  });

  const wordMap = getWordMap();
  const wordStats = new Map();
  state.progress.forEach((row) => {
    const current = wordStats.get(row.word_id) || { attempts: 0, correct: 0 };
    current.attempts += row.attempts || 0;
    current.correct += row.correct_count || 0;
    wordStats.set(row.word_id, current);
  });

  const hardWords = [...wordStats.entries()]
    .map(([wordId, stats]) => ({
      word: wordMap.get(wordId),
      attempts: stats.attempts,
      correct: stats.correct,
      errors: Math.max(stats.attempts - stats.correct, 0),
    }))
    .filter((item) => item.word && item.errors > 0)
    .sort((a, b) => b.errors - a.errors || b.attempts - a.attempts)
    .slice(0, 5);

  $("#overview-hard-words").innerHTML = hardWords.length
    ? hardWords
        .map(
          (item) => `
      <div class="mini-row">
        <div>
          <strong>${escapeHTML(item.word.text)}</strong>
          <small>Nível ${item.word.level}</small>
        </div>
        <span class="badge warn">${item.errors} ${item.errors === 1 ? "erro" : "erros"} de ${item.attempts}</span>
      </div>`,
        )
        .join("")
    : '<p class="muted">Ainda não há erros registrados para destacar.</p>';

  const studentMap = getStudentMap();
  const recentRows = state.recentLogs
    .map((log) => {
      const student = studentMap.get(log.user_id);
      const word = wordMap.get(log.word_id);
      return `<tr>
        <td>${formatDate(log.created_at, true)}</td>
        <td><strong>${escapeHTML(student?.display_name || "Aluno")}</strong></td>
        <td>${escapeHTML(word?.text || "—")}</td>
        <td>${escapeHTML(log.answer || "—")}</td>
        <td><span class="badge ${log.is_correct ? "good" : "bad"}">${log.is_correct ? "Acertou" : "Errou"}</span></td>
      </tr>`;
    })
    .join("");

  $("#overview-recent-logs").innerHTML = `<table>
    <thead><tr><th>Quando</th><th>Aluno</th><th>Palavra</th><th>Resposta digitada</th><th>Resultado</th></tr></thead>
    <tbody>${recentRows || '<tr><td colspan="5" class="empty-cell">Nenhuma tentativa registrada ainda.</td></tr>'}</tbody>
  </table>`;
}

function getFilteredStudents() {
  const query = normalizeSearch($("#student-search").value);
  const sortBy = $("#student-sort").value;

  const filtered = state.students.filter((student) => {
    if (!query) return true;
    const nameMatch = normalizeSearch(student.display_name).includes(query);
    const emailMatch = normalizeSearch(student.email).includes(query);
    return nameMatch || emailMatch;
  });

  filtered.sort((a, b) => {
    if (sortBy === "name") {
      return a.display_name.localeCompare(b.display_name, "pt-BR");
    }
    if (sortBy === "recent") {
      const aTime = a.last_activity ? new Date(a.last_activity).getTime() : 0;
      const bTime = b.last_activity ? new Date(b.last_activity).getTime() : 0;
      return bTime - aTime;
    }
    if (sortBy === "attempts") {
      return b.total_attempts - a.total_attempts;
    }
    if (sortBy === "accuracy") {
      return b.accuracy - a.accuracy || b.words_learned - a.words_learned;
    }
    return b.words_learned - a.words_learned || b.words_practiced - a.words_practiced;
  });

  return filtered;
}

function renderStudentsTable() {
  const students = getFilteredStudents();
  const total = state.students.length;
  $("#students-count-label").textContent =
    students.length === total
      ? `${total} ${total === 1 ? "aluno cadastrado" : "alunos cadastrados"}`
      : `Mostrando ${students.length} de ${total} alunos`;

  const rows = students
    .map(
      (student) => `<tr>
      <td>
        <div class="student-cell">
          <strong>${escapeHTML(student.display_name)}</strong>
          <small>${escapeHTML(student.email || "E-mail indisponível")}</small>
        </div>
      </td>
      <td><span class="badge good">${student.words_learned}</span></td>
      <td>${student.words_practiced}</td>
      <td>${student.total_attempts}</td>
      <td>${student.total_correct}</td>
      <td>${student.accuracy}%</td>
      <td>${formatShortDate(student.last_activity)}</td>
      <td><button class="small-btn" type="button" data-open-student="${escapeHTML(student.id)}">Ver detalhes</button></td>
    </tr>`,
    )
    .join("");

  $("#student-list").innerHTML = `<table>
    <thead>
      <tr>
        <th>Aluno</th>
        <th>Aprendidas</th>
        <th>Praticadas</th>
        <th>Tentativas</th>
        <th>Acertos</th>
        <th>Aproveitamento</th>
        <th>Última prática</th>
        <th></th>
      </tr>
    </thead>
    <tbody>${rows || '<tr><td colspan="8" class="empty-cell">Nenhum aluno encontrado para essa busca.</td></tr>'}</tbody>
  </table>`;

  $("#student-list").querySelectorAll("[data-open-student]").forEach((button) => {
    button.addEventListener("click", () => openStudentDetail(button.dataset.openStudent));
  });
}

function closeStudentDetail() {
  state.selectedStudentId = null;
  state.selectedStudentLogs = [];
  $("#student-detail-panel").classList.add("hidden");
  $("#students-list-panel").classList.remove("hidden");
}

function renderStudentDetailWords() {
  const filter = $("#detail-word-filter").value;
  const wordMap = getWordMap();
  const records = state.progress
    .filter((row) => row.user_id === state.selectedStudentId)
    .map((row) => ({
      ...row,
      word: wordMap.get(row.word_id),
      learned: (row.correct_count || 0) > 0,
      errors: Math.max((row.attempts || 0) - (row.correct_count || 0), 0),
    }))
    .filter((row) => {
      if (filter === "learned") return row.learned;
      if (filter === "practicing") return !row.learned;
      if (filter === "errors") return row.errors > 0;
      return true;
    })
    .sort((a, b) => {
      if (filter === "errors") return b.errors - a.errors;
      const aTime = a.last_seen ? new Date(a.last_seen).getTime() : 0;
      const bTime = b.last_seen ? new Date(b.last_seen).getTime() : 0;
      return bTime - aTime;
    });

  const rows = records
    .map(
      (record) => `<tr>
      <td><strong>${escapeHTML(record.word?.text || "Palavra removida")}</strong></td>
      <td>Nível ${record.word?.level ?? "—"}</td>
      <td>${record.attempts || 0}</td>
      <td>${record.correct_count || 0}</td>
      <td><span class="badge ${record.learned ? "good" : "warn"}">${record.learned ? "Aprendida" : "Em prática"}</span></td>
      <td>${formatDate(record.last_seen, true)}</td>
    </tr>`,
    )
    .join("");

  $("#detail-words-table").innerHTML = `<table>
    <thead><tr><th>Palavra</th><th>Nível</th><th>Tentativas</th><th>Acertos</th><th>Situação</th><th>Última vez</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="6" class="empty-cell">Nenhuma palavra neste filtro.</td></tr>'}</tbody>
  </table>`;
}

function renderStudentDetailLogs() {
  const wordMap = getWordMap();
  const rows = state.selectedStudentLogs
    .map(
      (log) => `<tr>
      <td>${formatDate(log.created_at, true)}</td>
      <td><strong>${escapeHTML(wordMap.get(log.word_id)?.text || "Palavra removida")}</strong></td>
      <td>${escapeHTML(log.answer || "—")}</td>
      <td><span class="badge ${log.is_correct ? "good" : "bad"}">${log.is_correct ? "Acertou" : "Errou"}</span></td>
    </tr>`,
    )
    .join("");

  $("#detail-logs-table").innerHTML = `<table>
    <thead><tr><th>Data e hora</th><th>Palavra</th><th>Resposta digitada</th><th>Resultado</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="4" class="empty-cell">Nenhuma tentativa registrada para este aluno.</td></tr>'}</tbody>
  </table>`;
}

async function openStudentDetail(studentId, { switchTab = true } = {}) {
  const student = state.students.find((item) => item.id === studentId);
  if (!student) return;

  state.selectedStudentId = studentId;
  if (switchTab) switchAdminTab("students");

  const activeWordCount = state.words.filter((word) => word.active).length;
  const completion = percent(student.words_learned, activeWordCount);

  $("#detail-name").textContent = student.display_name;
  $("#detail-email").textContent = student.email || "E-mail indisponível";
  $("#detail-joined").textContent = student.created_at
    ? `Cadastrado em ${formatDate(student.created_at)}`
    : "";
  $("#detail-completion-pct").textContent = `${completion}%`;
  $("#detail-progress-bar").style.width = `${Math.min(100, completion)}%`;

  $("#detail-learned").textContent = student.words_learned;
  $("#detail-practiced").textContent = student.words_practiced;
  $("#detail-attempts").textContent = student.total_attempts;
  $("#detail-correct").textContent = student.total_correct;
  $("#detail-accuracy").textContent = `${student.accuracy}%`;
  $("#detail-last-seen").textContent = formatShortDate(student.last_activity);

  $("#students-list-panel").classList.add("hidden");
  $("#student-detail-panel").classList.remove("hidden");

  renderStudentDetailWords();
  $("#detail-logs-table").innerHTML = '<p class="muted">Carregando tentativas...</p>';

  const { data, error } = await db
    .from("activity_logs")
    .select("id,word_id,answer,is_correct,created_at")
    .eq("user_id", studentId)
    .order("created_at", { ascending: false })
    .limit(40);

  if (error) {
    $("#detail-logs-table").innerHTML = `<div class="auth-alert error">${escapeHTML(translateAdminError(error))}</div>`;
    return;
  }

  state.selectedStudentLogs = data || [];
  renderStudentDetailLogs();
}

function getFilteredWords() {
  const query = normalizeSearch($("#word-search").value);
  const level = $("#word-level-filter").value;
  const status = $("#word-status-filter").value;

  return state.words.filter((word) => {
    if (level !== "all" && String(word.level) !== level) return false;
    if (status === "active" && !word.active) return false;
    if (status === "inactive" && word.active) return false;
    if (status === "audio" && !word.audio_url) return false;
    if (!query) return true;
    return (
      normalizeSearch(word.text).includes(query) ||
      normalizeSearch(word.hint).includes(query)
    );
  });
}

function renderWordList() {
  const filtered = getFilteredWords();
  const visible = filtered.slice(0, state.wordsLimit);

  $("#words-count-label").textContent =
    filtered.length === state.words.length
      ? `${state.words.length} ${state.words.length === 1 ? "palavra cadastrada" : "palavras cadastradas"}`
      : `Mostrando ${filtered.length} de ${state.words.length} palavras`;

  $("#word-list").innerHTML = visible.length
    ? visible
        .map(
          (word) => `
      <div class="word-row ${word.active ? "" : "inactive"}">
        <div class="word-info">
          <div class="word-title">
            <strong>${escapeHTML(word.text)}</strong>
            <span class="badge neutral">Nível ${word.level}</span>
            ${word.active ? '<span class="badge good">Ativa</span>' : '<span class="badge warn">Inativa</span>'}
            ${word.audio_url ? '<span class="badge info">🔊 Áudio</span>' : ""}
          </div>
          ${word.hint ? `<small class="word-hint">${escapeHTML(word.hint)}</small>` : ""}
        </div>
        <div class="row-actions">
          ${word.audio_url ? `<button class="small-btn" type="button" data-play="${escapeHTML(word.audio_url)}">Ouvir</button>` : ""}
          <button class="small-btn" type="button" data-toggle-active="${escapeHTML(word.id)}">${word.active ? "Desativar" : "Ativar"}</button>
          <button class="small-btn" type="button" data-edit="${escapeHTML(word.id)}">Editar</button>
          <button class="small-btn delete" type="button" data-delete="${escapeHTML(word.id)}">Excluir</button>
        </div>
      </div>`,
        )
        .join("")
    : '<p class="muted">Nenhuma palavra encontrada para esse filtro.</p>';

  const remaining = filtered.length - visible.length;
  const moreButton = $("#words-load-more");
  if (remaining > 0) {
    moreButton.textContent = `Mostrar mais (${remaining} restantes)`;
    moreButton.classList.remove("hidden");
  } else {
    moreButton.classList.add("hidden");
  }

  $("#word-list").querySelectorAll("[data-play]").forEach((button) => {
    button.addEventListener("click", () => new Audio(button.dataset.play).play());
  });
  $("#word-list").querySelectorAll("[data-toggle-active]").forEach((button) => {
    button.addEventListener("click", () => toggleWordActive(button.dataset.toggleActive));
  });
  $("#word-list").querySelectorAll("[data-edit]").forEach((button) => {
    button.addEventListener("click", () => {
      startEditing(state.words.find((item) => item.id === button.dataset.edit));
    });
  });
  $("#word-list").querySelectorAll("[data-delete]").forEach((button) => {
    button.addEventListener("click", () => deleteWord(button.dataset.delete));
  });
}

function startEditing(word) {
  if (!word) return;
  $("#word-id").value = word.id;
  $("#word-text").value = word.text;
  $("#word-level").value = String(word.level);
  $("#word-hint").value = word.hint || "";
  $("#word-active").value = word.active ? "true" : "false";
  $("#editor-title").textContent = `Editar palavra: ${word.text}`;
  $("#word-save-btn").textContent = "Salvar alterações";
  $("#cancel-edit").classList.remove("hidden");
  setBanner("admin-message", "");
  $("#word-text").focus();
  $("#editor-title").scrollIntoView({ behavior: "smooth", block: "center" });
}

function clearEditor() {
  $("#word-form").reset();
  $("#word-id").value = "";
  $("#word-active").value = "true";
  $("#editor-title").textContent = "Cadastrar palavra";
  $("#word-save-btn").textContent = "Cadastrar palavra";
  $("#cancel-edit").classList.add("hidden");
}

async function saveWord(event) {
  event.preventDefault();
  if (!db || getCurrentProfile()?.role !== "admin") return;

  const id = $("#word-id").value;
  const text = $("#word-text").value.trim();
  const level = Number($("#word-level").value);
  const hint = $("#word-hint").value.trim();
  const active = $("#word-active").value === "true";

  if (!text) {
    setBanner("admin-message", "Digite a palavra antes de salvar.", "error");
    $("#word-text").focus();
    return;
  }

  const payload = {
    text,
    level,
    hint: hint || `A palavra “${text}” tem ${Array.from(text).length} letras. Leia devagar e observe cada parte.`,
    active,
  };

  const saveBtn = $("#word-save-btn");
  saveBtn.disabled = true;
  saveBtn.textContent = "Salvando...";
  setBanner("admin-message", "");

  try {
    const file = $("#word-audio").files[0];
    if (file) {
      const safeName = file.name.replace(/[^\w.-]/g, "_");
      const path = `${crypto.randomUUID()}-${safeName}`;
      const { error } = await db.storage.from("word-audio").upload(path, file, {
        upsert: true,
      });
      if (error) {
        setBanner("admin-message", translateAdminError(error), "error");
        return;
      }
      payload.audio_url = db.storage.from("word-audio").getPublicUrl(path).data.publicUrl;
    }

    const result = id
      ? await db.from("words").update(payload).eq("id", id)
      : await db.from("words").insert(payload);

    if (result.error) {
      setBanner("admin-message", translateAdminError(result.error), "error");
      return;
    }

    clearEditor();
    setBanner(
      "admin-message",
      id ? `Palavra “${text}” atualizada com sucesso!` : `Palavra “${text}” cadastrada com sucesso!`,
      "success",
    );
    await fetchAdminData();
    await refreshLessons(getCurrentUser());
  } finally {
    saveBtn.disabled = false;
    saveBtn.textContent = $("#word-id").value ? "Salvar alterações" : "Cadastrar palavra";
  }
}

async function toggleWordActive(id) {
  if (!db || getCurrentProfile()?.role !== "admin") return;
  const word = state.words.find((item) => item.id === id);
  if (!word) return;

  const { error } = await db
    .from("words")
    .update({ active: !word.active })
    .eq("id", id);

  if (error) {
    setBanner("admin-message", translateAdminError(error), "error");
    return;
  }

  setBanner(
    "admin-message",
    `Palavra “${word.text}” marcada como ${!word.active ? "ativa" : "inativa"}.`,
    "success",
  );
  await fetchAdminData();
  await refreshLessons(getCurrentUser());
}

async function deleteWord(id) {
  if (!db || getCurrentProfile()?.role !== "admin") return;
  const word = state.words.find((item) => item.id === id);
  if (!word) return;

  if (!window.confirm(`Deseja realmente excluir a palavra “${word.text}”?`)) return;

  const { error } = await db.from("words").delete().eq("id", id);
  if (error) {
    setBanner("admin-message", translateAdminError(error), "error");
    return;
  }

  if ($("#word-id").value === id) clearEditor();
  setBanner("admin-message", `Palavra “${word.text}” excluída.`, "success");
  await fetchAdminData();
  await refreshLessons(getCurrentUser());
}

document.querySelectorAll("[data-admin-tab]").forEach((button) => {
  button.addEventListener("click", () => switchAdminTab(button.dataset.adminTab));
});
document.querySelectorAll("[data-admin-jump]").forEach((button) => {
  button.addEventListener("click", () => switchAdminTab(button.dataset.adminJump));
});
$("#admin-refresh").addEventListener("click", fetchAdminData);
$("#student-search").addEventListener("input", renderStudentsTable);
$("#student-sort").addEventListener("change", renderStudentsTable);
$("#student-back-btn").addEventListener("click", closeStudentDetail);
$("#detail-word-filter").addEventListener("change", renderStudentDetailWords);
$("#word-search").addEventListener("input", () => {
  state.wordsLimit = WORDS_PAGE_SIZE;
  renderWordList();
});
$("#word-level-filter").addEventListener("change", () => {
  state.wordsLimit = WORDS_PAGE_SIZE;
  renderWordList();
});
$("#word-status-filter").addEventListener("change", () => {
  state.wordsLimit = WORDS_PAGE_SIZE;
  renderWordList();
});
$("#words-load-more").addEventListener("click", () => {
  state.wordsLimit += WORDS_PAGE_SIZE;
  renderWordList();
});
$("#word-form").addEventListener("submit", saveWord);
$("#cancel-edit").addEventListener("click", () => {
  clearEditor();
  setBanner("admin-message", "");
});

export async function loadAdminPanel() {
  if (!db || getCurrentProfile()?.role !== "admin") return;
  await fetchAdminData();
}
