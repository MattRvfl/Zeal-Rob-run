// translator.js
// lang: JS, file: src/services/translator.js
// rôle: traduit un texte EN → FR via Google Translate gratuit

import { translate } from "@vitalets/google-translate-api";

const MAX_LENGTH = 4500; // limite google translate gratuit

export async function translateText(text) {
  if (!text) return "";

  // tronque si trop long
  const chunk = text.length > MAX_LENGTH ? text.slice(0, MAX_LENGTH) : text;

  try {
    const result = await translate(chunk, { from: "en", to: "fr" });
    return result.text;
  } catch (err) {
    console.warn("[translator] échec traduction, texte original gardé:", err.message);
    return text; // fallback : texte original
  }
}

export async function translateMany(fields) {
  // traduit plusieurs champs en parallèle
  // fields = { title: "...", body: "..." }
  const [title, body] = await Promise.all([
    translateText(fields.title),
    translateText(fields.body),
  ]);
  return { title, body };
}