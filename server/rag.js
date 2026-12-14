// Search the manual with BM25, a standard keyword-ranking formula.

const STOP_WORDS = new Set(`a about after all also am an and any are as at be been best better but by can
could day daily did do does doing each for from get give good had has have how i if in into is it its
just like long many me more most much my need not of on one or our out should so some take than that
the their them then there these they thing this to up use very was way we week what when where which
who why will with would you your improve increase help make want build`.split(/\s+/));

// Words people type that the manual spells differently.
const SYNONYMS = {
  arm: ["bicep", "tricep"], abs: ["core", "abdominal"], abdomen: ["core", "abdominal"],
  leg: ["quadricep", "hamstring", "glute"], thigh: ["quadricep", "hamstring"],
  quad: ["quadricep"], butt: ["glute"], chest: ["bench"], shoulder: ["overhead"],
  mass: ["hypertrophy", "muscle"], bigger: ["hypertrophy"], diet: ["nutrition", "calorie"],
  eat: ["nutrition", "intake"], food: ["source", "nutrition"], rest: ["recovery"],
  stretch: ["mobility"], flexibility: ["mobility", "stretch"], overtrain: ["overtraining"],
  warmup: ["warm"], split: ["split"]
};

function stem(word) {
  if (word.length > 4 && word.endsWith("ies")) return word.slice(0, -3) + "y";
  if (word.length > 5 && word.endsWith("ing")) return word.slice(0, -3);
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss") && word !== "abs") return word.slice(0, -1);
  return word;
}

const words = text => text.toLowerCase().match(/[a-z]+/g) || [];
const terms = text => words(text).filter(w => w.length > 1 && !STOP_WORDS.has(w)).map(stem);

function createIndex(passages) {
  // Heading words count three times: they say what a passage is about.
  const documents = passages.map(p => {
    const all = [...terms(p.title), ...terms(p.title), ...terms(p.title), ...terms(p.text)];
    const counts = new Map();
    all.forEach(t => counts.set(t, (counts.get(t) || 0) + 1));
    return { passage: p, counts, length: all.length };
  });
  const average = documents.reduce((sum, d) => sum + d.length, 0) / documents.length;
  const containing = new Map();
  documents.forEach(d => d.counts.forEach((_, t) => containing.set(t, (containing.get(t) || 0) + 1)));

  function score(document, term) {
    const found = document.counts.get(term);
    if (!found) return 0;
    const rarity = Math.log(1 + (documents.length - containing.get(term) + 0.5) / (containing.get(term) + 0.5));
    return rarity * (found * 2.2) / (found + 1.2 * (0.25 + 0.75 * document.length / average));
  }

  function search(question, limit = 3) {
    if (!documents.length) return { covered: false, results: [] };
    const asked = [...new Set(terms(question))];
    // Each asked word, plus its synonyms at half weight.
    const groups = asked.map(term => [term, ...(SYNONYMS[term] || []).map(stem)]);
    const known = groups.filter(g => g.some(t => containing.has(t)));

    const results = documents
      .map(d => ({
        ...d.passage,
        score: groups.reduce((sum, group) =>
          sum + Math.max(...group.map((t, i) => score(d, t) * (i ? 0.5 : 1))), 0),
        matched: groups.flat().filter(t => d.counts.has(t))
      }))
      .filter(r => r.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);

    // Say "not covered" when most of the question is missing from the manual.
    const covered = results.length > 0 && known.length * 2 > asked.length && results[0].score >= 1.5;
    return { covered, results: covered ? results : [] };
  }

  return { search };
}

module.exports = { createIndex, terms, stem };
