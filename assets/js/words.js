export async function loadBundledWords() {
  const response = await fetch("../../data/words.json");
  if (!response.ok) {
    throw new Error("Não foi possível carregar a lista local de palavras.");
  }
  return response.json();
}
