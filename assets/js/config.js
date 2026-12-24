// Configure these values with the public API credentials from your Supabase project.
export const SUPABASE_URL = "https://mylygnuivknmyilbuuxa.supabase.co";
export const SUPABASE_ANON_KEY = "sb_publishable_q-s6eUZoyk9S7ph3ECxd7g_U9iqGXQ2";

export function getAuthRedirectUrl() {
  const url = new URL(window.location.href);
  url.search = "";
  url.hash = "";
  return url.toString();
}

const configured =
  SUPABASE_URL.includes(".supabase.co") &&
  !SUPABASE_URL.includes("SEU-PROJETO") &&
  !SUPABASE_ANON_KEY.includes("SUA_CHAVE");

export const db =
  configured && window.supabase
    ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY)
    : null;

export const $ = (selector) => document.querySelector(selector);

export function escapeHTML(value) {
  const entities = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  };

  return String(value ?? "").replace(/[&<>"']/g, (character) => entities[character]);
}

export function readLocalProgress() {
  try {
    return JSON.parse(
      localStorage.getItem("aprendeescrito_progress") ||
        '{"position":0,"learned":[]}',
    );
  } catch {
    return { position: 0, learned: [] };
  }
}

export function writeLocalProgress(progress) {
  localStorage.setItem("aprendeescrito_progress", JSON.stringify(progress));
}


