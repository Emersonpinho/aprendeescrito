import { $, db } from "./config.js";
import { initializeAccount } from "./account.js";
import { loadAdminPanel } from "./admin.js";

function showView(viewName) {
  document.querySelectorAll(".view").forEach((view) => {
    view.classList.toggle("hidden", view.id !== `${viewName}-view`);
  });
  document.querySelectorAll(".nav-btn").forEach((button) => {
    button.classList.toggle("active", button.dataset.view === viewName);
  });
  if (viewName === "admin") loadAdminPanel();
}

document.querySelectorAll(".nav-btn").forEach((button) => {
  button.addEventListener("click", () => showView(button.dataset.view));
});
document.querySelectorAll("[data-goto]").forEach((button) => {
  button.addEventListener("click", () => showView(button.dataset.goto));
});

if (!db) {
  $("#auth-message").textContent =
    "Modo de prática local. Conecte o Supabase para contas e sincronização.";
}

initializeAccount();
