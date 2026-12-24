import { $, db, escapeHTML } from "./config.js";
import { refreshLessons } from "./learning.js";
import { getCurrentProfile } from "./account.js";

async function fetchAdminData() {
  const [wordCount, students, attempts, words, progress] = await Promise.all([
    db.from("words").select("*", { count: "exact", head: true }),
    db.from("profiles").select("id,display_name").eq("role", "student"),
    db.from("activity_logs").select("id", { count: "exact", head: true }),
    db.from("words").select("*").order("level").order("text"),
    db.from("progress").select("user_id,attempts,correct_count"),
  ]);

  $("#stat-words").textContent = wordCount.count || 0;
  $("#stat-students").textContent = students.data?.length || 0;
  $("#stat-attempts").textContent = attempts.count || 0;
  renderWordList(words.data || []);
  renderStudents(students.data || [], progress.data || []);
}

function renderWordList(words) {
  $("#word-list").innerHTML = words.length
    ? words.map((word) => `
      <div class="word-row">
        <div><strong>${escapeHTML(word.text)}</strong>
          <small>Nível ${word.level}${word.audio_url ? " · 🔊 áudio" : ""}</small>
        </div>
        <div class="row-actions">
          ${word.audio_url ? `<button class="small-btn" data-play="${escapeHTML(word.audio_url)}">Ouvir</button>` : ""}
          <button class="small-btn" data-edit="${word.id}">Editar</button>
          <button class="small-btn delete" data-delete="${word.id}">Excluir</button>
        </div>
      </div>`).join("")
    : '<p class="muted">Nenhuma palavra ainda.</p>';

  $("#word-list").querySelectorAll("[data-play]").forEach((button) => {
    button.addEventListener("click", () => new Audio(button.dataset.play).play());
  });
  $("#word-list").querySelectorAll("[data-edit]").forEach((button) => {
    button.addEventListener("click", () => {
      startEditing(words.find((item) => item.id === button.dataset.edit));
    });
  });
  $("#word-list").querySelectorAll("[data-delete]").forEach((button) => {
    button.addEventListener("click", () => deleteWord(button.dataset.delete));
  });
}

function renderStudents(students, progress) {
  const rows = students.map((student) => {
    const records = progress.filter((item) => item.user_id === student.id);
    const attempts = records.reduce((sum, item) => sum + (item.attempts || 0), 0);
    const correct = records.reduce((sum, item) => sum + (item.correct_count || 0), 0);
    return `<tr>
      <td>${escapeHTML(student.display_name || "Aluno")}</td>
      <td>${records.length}</td><td>${attempts}</td><td>${correct}</td>
    </tr>`;
  }).join("");

  $("#student-list").innerHTML = `<table>
    <thead><tr><th>Aluno</th><th>Palavras praticadas</th><th>Tentativas</th><th>Acertos</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="4">Ainda não há alunos cadastrados.</td></tr>'}</tbody>
  </table>`;
}

function startEditing(word) {
  $("#word-id").value = word.id;
  $("#word-text").value = word.text;
  $("#word-level").value = word.level;
  $("#word-hint").value = word.hint || "";
  $("#editor-title").textContent = "Editar palavra";
  $("#cancel-edit").classList.remove("hidden");
  $("#word-text").focus();
}

function clearEditor() {
  $("#word-form").reset();
  $("#word-id").value = "";
  $("#editor-title").textContent = "Adicionar palavra";
  $("#cancel-edit").classList.add("hidden");
}

async function saveWord(event) {
  event.preventDefault();
  if (!db || getCurrentProfile()?.role !== "admin") return;

  const id = $("#word-id").value;
  const payload = {
    text: $("#word-text").value.trim(),
    level: Number($("#word-level").value),
    hint: $("#word-hint").value.trim(),
  };
  const file = $("#word-audio").files[0];

  if (file) {
    const safeName = file.name.replace(/[^\w.-]/g, "_");
    const path = `${crypto.randomUUID()}-${safeName}`;
    const { error } = await db.storage.from("word-audio").upload(path, file, {
      upsert: true,
    });
    if (error) {
      $("#admin-message").textContent = error.message;
      return;
    }
    payload.audio_url = db.storage.from("word-audio").getPublicUrl(path).data.publicUrl;
  }

  const result = id
    ? await db.from("words").update(payload).eq("id", id)
    : await db.from("words").insert(payload);
  $("#admin-message").textContent = result.error?.message || "Palavra salva.";

  if (!result.error) {
    clearEditor();
    await loadAdminPanel();
    await refreshLessons();
  }
}

async function deleteWord(id) {
  if (!db || getCurrentProfile()?.role !== "admin") return;
  const { error } = await db.from("words").delete().eq("id", id);
  $("#admin-message").textContent = error?.message || "Palavra excluída.";
  await loadAdminPanel();
  await refreshLessons();
}

$("#word-form").addEventListener("submit", saveWord);
$("#cancel-edit").addEventListener("click", clearEditor);

export async function loadAdminPanel() {
  if (!db || getCurrentProfile()?.role !== "admin") return;
  await fetchAdminData();
}
