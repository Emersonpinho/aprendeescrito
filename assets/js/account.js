import { $, db, escapeHTML } from "./config.js";
import { refreshLessons } from "./learning.js";
import { loadAdminPanel } from "./admin.js";

let activeUser = null;
let activeProfile = null;

export function getCurrentUser() {
  return activeUser;
}

export function getCurrentProfile() {
  return activeProfile;
}

async function loadProfile() {
  if (!db || !activeUser) return;

  const { data } = await db
    .from("profiles")
    .select("*")
    .eq("id", activeUser.id)
    .maybeSingle();

  if (data) {
    activeProfile = data;
    return;
  }

  const { data: created } = await db
    .from("profiles")
    .insert({ id: activeUser.id, display_name: activeUser.email })
    .select()
    .single();
  activeProfile = created;
}

export function renderAccount() {
  $("#auth-button").textContent = activeUser ? "Sair" : "Entrar";
  $("#admin-gate").classList.toggle(
    "hidden",
    activeProfile?.role === "admin",
  );
  $("#admin-content").classList.toggle(
    "hidden",
    activeProfile?.role !== "admin",
  );

  if (activeUser) {
    $("#account-panel").classList.add("hidden");
    $("#profile-panel").classList.remove("hidden");
    $("#profile-panel").innerHTML =
      `<h2>Olá, ${escapeHTML(activeProfile?.display_name || activeUser.email)}!</h2>` +
      "<p>Seu progresso fica guardado na sua conta.</p>" +
      `<p><strong>${$("#learned-count").textContent}</strong> palavras aprendidas.</p>`;
  } else {
    $("#account-panel").classList.remove("hidden");
    $("#profile-panel").classList.add("hidden");
  }
}

async function signInOrSignUp(action) {
  const email = $("#email").value.trim();
  const password = $("#password").value;

  if (!db) {
    $("#auth-message").textContent =
      "Configure URL e chave do Supabase em assets/js/config.js para habilitar contas e sincronização.";
    return;
  }

  const request =
    action === "signup"
      ? db.auth.signUp({ email, password })
      : db.auth.signInWithPassword({ email, password });
  const { data, error } = await request;

  $("#auth-message").textContent = error
    ? error.message
    : action === "signup"
      ? "Conta criada. Confira seu e-mail para confirmar o cadastro."
      : "Entrada realizada.";

  if (data?.user) {
    activeUser = data.user;
    await loadProfile();
    renderAccount();
    await refreshLessons(activeUser);
    if (activeProfile?.role === "admin") await loadAdminPanel();
  }
}

$("#signin").addEventListener("click", () => signInOrSignUp("signin"));
$("#signup").addEventListener("click", () => signInOrSignUp("signup"));
$("#auth-button").addEventListener("click", async () => {
  if (activeUser && db) {
    await db.auth.signOut();
    activeUser = null;
    activeProfile = null;
    renderAccount();
    return;
  }
  document.querySelector('[data-view="account"]').click();
});

export async function initializeAccount() {
  if (db) {
    const { data } = await db.auth.getSession();
    activeUser = data.session?.user || null;
    if (activeUser) await loadProfile();

    db.auth.onAuthStateChange(async (_event, session) => {
      activeUser = session?.user || null;
      activeProfile = null;
      if (activeUser) await loadProfile();
      renderAccount();
      await refreshLessons(activeUser);
      if (activeProfile?.role === "admin") await loadAdminPanel();
    });
  }

  renderAccount();
  await refreshLessons(activeUser);

  if (!db) {
    $("#auth-message").textContent =
      "Modo de prática local. Conecte o Supabase para contas e sincronização.";
  }
}
