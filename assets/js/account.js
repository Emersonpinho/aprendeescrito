import { $, db, escapeHTML, getAuthRedirectUrl } from "./config.js";
import { refreshLessons } from "./learning.js";
import { loadAdminPanel } from "./admin.js";

let activeUser = null;
let activeProfile = null;
let profileLoadError = null;
let authMode = "signin";
let isSubmitting = false;

export function getCurrentUser() {
  return activeUser;
}

export function getCurrentProfile() {
  return activeProfile;
}

function showAuthMessage(message, type = "info") {
  const box = $("#auth-message");
  if (!box) return;

  if (!message) {
    box.textContent = "";
    box.className = "auth-alert hidden";
    return;
  }

  box.textContent = message;
  box.className = `auth-alert ${type}`;
}

function clearFieldErrors() {
  ["display-name", "email", "password", "confirm-password"].forEach((id) => {
    const input = $(`#${id}`);
    if (input) input.classList.remove("input-error");
  });
}

function markFieldError(id) {
  const input = $(`#${id}`);
  if (!input) return;
  input.classList.add("input-error");
  input.focus();
}

function setSubmitting(busy) {
  isSubmitting = busy;
  const submit = $("#auth-submit");
  submit.disabled = busy;
  $("#tab-signin").disabled = busy;
  $("#tab-signup").disabled = busy;
  $("#auth-switch-btn").disabled = busy;
  submit.textContent = busy
    ? authMode === "signup"
      ? "Criando conta..."
      : "Entrando..."
    : authMode === "signup"
      ? "Criar minha conta"
      : "Entrar";
}

function setAuthMode(mode, { keepMessage = false } = {}) {
  authMode = mode === "signup" ? "signup" : "signin";
  const isSignup = authMode === "signup";

  $("#tab-signin").classList.toggle("active", !isSignup);
  $("#tab-signin").setAttribute("aria-selected", String(!isSignup));
  $("#tab-signup").classList.toggle("active", isSignup);
  $("#tab-signup").setAttribute("aria-selected", String(isSignup));

  $("#name-field").classList.toggle("hidden", !isSignup);
  $("#confirm-password-field").classList.toggle("hidden", !isSignup);
  $("#password-hint").classList.toggle("hidden", !isSignup);

  $("#password").autocomplete = isSignup ? "new-password" : "current-password";
  $("#password").placeholder = isSignup
    ? "Crie uma senha (mínimo 6 caracteres)"
    : "Digite sua senha";

  $("#auth-submit").textContent = isSignup ? "Criar minha conta" : "Entrar";
  $("#auth-switch-text").textContent = isSignup
    ? "Já tem conta?"
    : "Ainda não tem conta?";
  $("#auth-switch-btn").textContent = isSignup
    ? "Entrar na minha conta"
    : "Criar minha conta";

  clearFieldErrors();
  if (!keepMessage) showAuthMessage("");
}

function translateAuthError(error) {
  const raw = String(error?.message || error || "").trim();
  const text = raw.toLowerCase();
  const code = String(error?.code || "").toLowerCase();

  if (code === "invalid_credentials" || text.includes("invalid login credentials")) {
    return "E-mail ou senha incorretos. Confira seus dados e tente novamente.";
  }
  if (code === "email_not_confirmed" || text.includes("email not confirmed")) {
    return "Seu e-mail ainda não foi confirmado. Abra sua caixa de entrada (ou o spam) e clique no link enviado antes de entrar.";
  }
  if (code === "user_already_exists" || text.includes("already registered") || text.includes("already exists")) {
    return "Este e-mail já está cadastrado. Mude para a aba Entrar para acessar sua conta.";
  }
  if (code === "weak_password" || text.includes("password should be at least")) {
    return "A senha precisa ter pelo menos 6 caracteres.";
  }
  if (code === "email_address_invalid" || text.includes("invalid format") || text.includes("valid email")) {
    return "Digite um endereço de e-mail válido (exemplo: nome@email.com).";
  }
  if (code === "over_email_send_rate_limit" || text.includes("email rate limit")) {
    return "Muitos e-mails enviados em pouco tempo. Aguarde alguns minutos e tente novamente.";
  }
  if (code === "over_request_rate_limit" || text.includes("too many requests") || text.includes("rate limit")) {
    return "Muitas tentativas seguidas. Aguarde um momento e tente de novo.";
  }
  if (text.includes("signup") && text.includes("disabled")) {
    return "O cadastro de novas contas está desativado no servidor.";
  }
  if (text.includes("failed to fetch") || text.includes("networkerror")) {
    return "Não foi possível conectar ao servidor. Verifique sua conexão com a internet e tente novamente.";
  }
  if (code === "42501" || text.includes("permission denied")) {
    return "O banco de dados recusou o acesso (erro 42501). Verifique as permissões no Supabase.";
  }

  return raw ? `Não foi possível concluir: ${raw}` : "Ocorreu um erro ao tentar acessar sua conta. Tente novamente.";
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function validateAuthForm() {
  const isSignup = authMode === "signup";
  const displayName = $("#display-name").value.trim();
  const email = $("#email").value.trim();
  const password = $("#password").value;
  const confirmPassword = $("#confirm-password").value;

  clearFieldErrors();

  if (isSignup && !displayName) {
    markFieldError("display-name");
    return { error: "Digite seu nome para criar a conta." };
  }
  if (!email) {
    markFieldError("email");
    return { error: "Digite seu e-mail." };
  }
  if (!isValidEmail(email)) {
    markFieldError("email");
    return { error: "Esse e-mail não parece válido. Confira se digitou tudo certo (exemplo: nome@email.com)." };
  }
  if (!password) {
    markFieldError("password");
    return { error: isSignup ? "Crie uma senha para sua conta." : "Digite sua senha." };
  }
  if (isSignup && password.length < 6) {
    markFieldError("password");
    return { error: "A senha precisa ter pelo menos 6 caracteres." };
  }
  if (isSignup && !confirmPassword) {
    markFieldError("confirm-password");
    return { error: "Confirme sua senha digitando ela novamente." };
  }
  if (isSignup && password !== confirmPassword) {
    markFieldError("confirm-password");
    return { error: "As senhas não estão iguais. Digite a mesma senha nos dois campos." };
  }

  return { displayName, email, password };
}

async function loadProfile() {
  if (!db || !activeUser) return;
  profileLoadError = null;

  const { data, error } = await db
    .from("profiles")
    .select("*")
    .eq("id", activeUser.id)
    .maybeSingle();

  if (error) {
    console.error("Erro ao carregar perfil:", error);
    profileLoadError = translateAuthError(error);
    return;
  }

  if (data) {
    activeProfile = data;
    return;
  }

  const fallbackName =
    activeUser.user_metadata?.display_name ||
    activeUser.email?.split("@")[0] ||
    "Aluno";

  const { data: created, error: insertError } = await db
    .from("profiles")
    .insert({ id: activeUser.id, display_name: fallbackName })
    .select()
    .single();

  if (insertError) {
    console.error("Erro ao criar perfil:", insertError);
    profileLoadError = translateAuthError(insertError);
    return;
  }

  activeProfile = created;
}

export function renderAccount() {
  $("#auth-button").textContent = activeUser ? "Sair" : "Entrar";
  const isAdmin = activeProfile?.role === "admin";
  $("#admin-gate").classList.toggle("hidden", isAdmin);
  $("#admin-content").classList.toggle("hidden", !isAdmin);
  $("#admin-refresh")?.classList.toggle("hidden", !isAdmin);

  if (!isAdmin) {
    const gateTitle = $("#admin-gate-title");
    const gateText = $("#admin-gate-text");
    const gateBtn = $("#admin-gate-btn");
    if (activeUser && gateTitle && gateText && gateBtn) {
      gateTitle.textContent = "Sua conta não é administradora";
      gateText.innerHTML =
        `Você entrou como <strong>${escapeHTML(activeUser.email || "aluno")}</strong>, ` +
        `mas o perfil está definido como <strong>${escapeHTML(activeProfile?.role || "student")}</strong>. ` +
        "Promova a conta para <strong>admin</strong> no Supabase para liberar o painel.";
      gateBtn.textContent = "Ver minha conta";
    } else if (gateTitle && gateText && gateBtn) {
      gateTitle.textContent = "Entre com uma conta administradora";
      gateText.innerHTML =
        "O acesso administrativo depende da função <strong>admin</strong> definida no perfil do Supabase.";
      gateBtn.textContent = "Ir para entrar";
    }
  }

  if (activeUser) {
    const name = activeProfile?.display_name || activeUser.user_metadata?.display_name || activeUser.email;
    const roleLabel = isAdmin ? "Administrador" : "Aluno";
    const profileWarning = profileLoadError
      ? `<div class="auth-alert error" role="alert">Não foi possível carregar seu perfil do banco. ${escapeHTML(profileLoadError)}</div>`
      : "";
    $("#account-panel").classList.add("hidden");
    $("#profile-panel").classList.remove("hidden");
    $("#profile-panel").innerHTML =
      `<span class="profile-meta">${roleLabel}</span>` +
      `<h2>Olá, ${escapeHTML(name)}!</h2>` +
      `<p class="profile-email">${escapeHTML(activeUser.email || "")}</p>` +
      profileWarning +
      "<p>Seu progresso fica guardado na sua conta.</p>" +
      `<p><strong>${escapeHTML($("#learned-count").textContent)}</strong> palavras aprendidas.</p>` +
      '<div class="button-row">' +
      '<button id="profile-learn-btn" class="primary" type="button">Voltar a aprender</button>' +
      (isAdmin ? '<button id="profile-admin-btn" class="outline" type="button">Abrir administração</button>' : "") +
      '<button id="profile-signout-btn" class="outline" type="button">Sair da conta</button>' +
      "</div>";

    $("#profile-learn-btn").addEventListener("click", () => {
      document.querySelector('[data-view="learn"]').click();
    });
    if (isAdmin) {
      $("#profile-admin-btn").addEventListener("click", () => {
        document.querySelector('[data-view="admin"]').click();
      });
    }
    $("#profile-signout-btn").addEventListener("click", handleSignOut);
  } else {
    $("#account-panel").classList.remove("hidden");
    $("#profile-panel").classList.add("hidden");
  }
}

async function handleSignOut() {
  if (!db) return;
  await db.auth.signOut();
  activeUser = null;
  activeProfile = null;
  profileLoadError = null;
  $("#password").value = "";
  $("#confirm-password").value = "";
  setAuthMode("signin");
  showAuthMessage("Você saiu da sua conta.", "info");
  renderAccount();
  await refreshLessons(null);
}

async function handleAuthSubmit(event) {
  event.preventDefault();
  if (isSubmitting) return;

  if (!db) {
    showAuthMessage(
      "Configure URL e chave do Supabase em assets/js/config.js para habilitar contas e sincronização.",
      "info",
    );
    return;
  }

  const values = validateAuthForm();
  if (values.error) {
    showAuthMessage(values.error, "error");
    return;
  }

  setSubmitting(true);
  showAuthMessage(
    authMode === "signup" ? "Criando sua conta..." : "Verificando seus dados...",
    "info",
  );

  try {
    if (authMode === "signup") {
      const { data, error } = await db.auth.signUp({
        email: values.email,
        password: values.password,
        options: {
          data: { display_name: values.displayName },
          emailRedirectTo: getAuthRedirectUrl(),
        },
      });

      if (error) {
        showAuthMessage(translateAuthError(error), "error");
        return;
      }

      // Quando a confirmação de e-mail está ativa no Supabase, um e-mail já cadastrado
      // retorna user com identities vazio em vez de erro.
      if (data?.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
        markFieldError("email");
        showAuthMessage(
          "Este e-mail já está cadastrado. Mude para a aba Entrar para acessar sua conta.",
          "error",
        );
        return;
      }

      $("#password").value = "";
      $("#confirm-password").value = "";

      if (data?.session?.user) {
        activeUser = data.session.user;
        await loadProfile();
        await refreshLessons(activeUser);
        renderAccount();
        if (activeProfile?.role === "admin") await loadAdminPanel();
        return;
      }

      showAuthMessage(
        "Conta criada! Confira seu e-mail (e a caixa de spam) para confirmar o cadastro antes de entrar.",
        "success",
      );
      return;
    }

    const { data, error } = await db.auth.signInWithPassword({
      email: values.email,
      password: values.password,
    });

    if (error) {
      if (String(error.message || "").toLowerCase().includes("invalid login credentials")) {
        markFieldError("password");
      }
      showAuthMessage(translateAuthError(error), "error");
      return;
    }

    $("#password").value = "";
    showAuthMessage("Entrada realizada com sucesso!", "success");

    if (data?.user) {
      activeUser = data.user;
      await loadProfile();
      await refreshLessons(activeUser);
      renderAccount();
      if (activeProfile?.role === "admin") await loadAdminPanel();
    }
  } catch (err) {
    showAuthMessage(translateAuthError(err), "error");
  } finally {
    setSubmitting(false);
  }
}

function setupPasswordToggles() {
  document.querySelectorAll("[data-toggle-password]").forEach((button) => {
    button.addEventListener("click", () => {
      const input = $(`#${button.dataset.togglePassword}`);
      if (!input) return;
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      button.textContent = show ? "Ocultar" : "Mostrar";
      button.setAttribute("aria-pressed", String(show));
      button.setAttribute("aria-label", show ? "Ocultar senha" : "Mostrar senha");
      input.focus();
    });
  });
}

$("#tab-signin").addEventListener("click", () => setAuthMode("signin"));
$("#tab-signup").addEventListener("click", () => setAuthMode("signup"));
$("#auth-switch-btn").addEventListener("click", () => {
  setAuthMode(authMode === "signin" ? "signup" : "signin");
});
$("#auth-form").addEventListener("submit", handleAuthSubmit);

["display-name", "email", "password", "confirm-password"].forEach((id) => {
  $(`#${id}`).addEventListener("input", () => {
    $(`#${id}`).classList.remove("input-error");
  });
});

$("#auth-button").addEventListener("click", async () => {
  if (activeUser && db) {
    await handleSignOut();
    return;
  }
  document.querySelector('[data-view="account"]').click();
});

setupPasswordToggles();

window.addEventListener("aprendeescrito:require-account", (event) => {
  const levelName = event.detail?.levelName || "este nível";
  document.querySelector('[data-view="account"]')?.click();
  setAuthMode("signup", { keepMessage: true });
  showAuthMessage(
    `Crie sua conta para começar o ${levelName} e salvar seu progresso! Se você já tem conta, clique em Entrar.`,
    "info",
  );
  $("#display-name")?.focus();
});

export async function initializeAccount() {
  if (db) {
    const { data } = await db.auth.getSession();
    activeUser = data.session?.user || null;
    if (activeUser) await loadProfile();

    db.auth.onAuthStateChange(async (event, session) => {
      const nextUser = session?.user || null;
      if (event === "INITIAL_SESSION") return;
      if (event === "SIGNED_IN" && (isSubmitting || (nextUser && nextUser.id === activeUser?.id && activeProfile))) {
        return;
      }

      activeUser = nextUser;
      activeProfile = null;
      profileLoadError = null;
      if (activeUser) await loadProfile();
      await refreshLessons(activeUser);
      renderAccount();
      if (activeProfile?.role === "admin") await loadAdminPanel();
    });
  }

  await refreshLessons(activeUser);
  renderAccount();

  if (!db) {
    showAuthMessage(
      "Modo de prática local. Conecte o Supabase para contas e sincronização.",
      "info",
    );
  }
}
