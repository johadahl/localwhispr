const { cosine, scorePersonVoice } = require("./voiceMatcher");

const MIN_USEFUL_WORDS = 6;
const MIN_USEFUL_MS = 3000;
const MISMATCH_MARGIN = 0.05;
const CLOSE_MARGIN = 0.05;
const CHECK_BELOW = 0.6;
const HINT_MARGIN = 0.08;
const GROUP_MIN_LINES = 10;
const MOVE_AFTER_YES = 3;
const MAX_SAME_GROUP_RUN = 2;
const MAX_FILLER_RUN = 3;

const FILLER_WORDS = new Set([
  "mm",
  "mhm",
  "hm",
  "uh",
  "um",
  "yeah",
  "yes",
  "ok",
  "okay",
  "right",
  "sure",
  "so",
  "ja",
  "nej",
  "precis",
  "exakt",
  "okej",
  "jaha",
  "aa",
  "japp",
  "äh",
  "ähm",
  "genau",
  "jo",
  "klar",
  "vale",
  "bueno",
  "sí",
  "si",
  "claro",
  "euh",
  "ouais",
  "oui",
  "non",
  "voilà",
  "bon",
  "ben",
  "allora",
  "sì",
  "certo",
  "esatto",
  "pois",
  "sim",
  "né",
  "pronto",
  "nå",
  "nee",
  "oké",
  "inderdaad",
  "nei",
  "akkurat",
  "ну",
  "так",
  "ага",
  "угу",
  "да",
  "нет",
  "ладно",
  "ок",
  "добре",
  "ні",
  "ґаразд",
]);

function isFillerOnly(text) {
  const tokens = String(text ?? "")
    .toLowerCase()
    .replace(/[\p{P}\p{S}]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return true;
  return tokens.every((token) => FILLER_WORDS.has(token));
}

function isUseful({ words, speechMs, text }) {
  return words >= MIN_USEFUL_WORDS && speechMs >= MIN_USEFUL_MS && !isFillerOnly(text);
}

function scoreLines(voiceprints, voices, similarity = cosine) {
  const scorable = (voices || []).filter(
    (voice) => Array.isArray(voice.clipEmbeddings) && voice.clipEmbeddings.length > 0
  );
  const result = new Map();
  for (const voiceprint of voiceprints || []) {
    const picks = scorable.map((voice) => ({
      key: voice.key,
      profileId: voice.profileId,
      name: voice.name,
      score: scorePersonVoice(voiceprint.embedding, voice, similarity),
    }));
    let best = null;
    let runnerUp = null;
    for (const pick of picks) {
      if (!best || pick.score > best.score) {
        runnerUp = best;
        best = pick;
      } else if (!runnerUp || pick.score > runnerUp.score) {
        runnerUp = pick;
      }
    }
    result.set(`${voiceprint.noteId}|${voiceprint.lineKey}`, {
      best,
      runnerUp,
      margin: best && runnerUp ? best.score - runnerUp.score : null,
    });
  }
  return result;
}

module.exports = {
  CHECK_BELOW,
  CLOSE_MARGIN,
  GROUP_MIN_LINES,
  HINT_MARGIN,
  MAX_FILLER_RUN,
  MAX_SAME_GROUP_RUN,
  MIN_USEFUL_MS,
  MIN_USEFUL_WORDS,
  MISMATCH_MARGIN,
  MOVE_AFTER_YES,
  isFillerOnly,
  isUseful,
  scoreLines,
};
