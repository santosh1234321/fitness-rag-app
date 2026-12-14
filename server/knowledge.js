// The knowledge base: the manual plus any documents you add, searchable by
// meaning (vectors) and by words (BM25), with the two rankings combined.
const crypto = require("crypto");
const { loadData, parseDocument } = require("./data-loader");
const { createIndex } = require("./rag");
const { embed: defaultEmbed, MODEL } = require("./embeddings");
const { createStore } = require("./store");

const MANUAL = "Training manual";
const CANDIDATES = 8;
// Below this similarity a passage is not really about the question (see eval/).
const MIN_SIMILARITY = 0.3;

const fingerprint = passages =>
  crypto.createHash("sha1").update(MODEL + JSON.stringify(passages)).digest("hex");

async function createKnowledge({ folder, embed = defaultEmbed, minSimilarity = MIN_SIMILARITY } = {}) {
  const store = await createStore(folder);
  let rows = [];
  let keywords;

  async function refresh() {
    rows = await store.all();
    keywords = createIndex(rows);
  }

  async function addPassages(document, passages, version) {
    const vectors = await embed(passages.map(p => `${p.title}\n${p.text}`));
    await store.add(passages.map((p, i) => ({
      key: `${document}#${i + 1}`, document, version,
      section: p.section, title: p.title, text: p.text, vector: vectors[i]
    })));
  }

  async function syncManual() {
    const passages = loadData();
    const version = fingerprint(passages);
    await refresh();
    const stored = rows.filter(r => r.document === MANUAL);
    if (stored.length === passages.length && stored.every(r => r.version === version)) return;
    await store.remove(MANUAL);
    await addPassages(MANUAL, passages, version);
    await refresh();
  }

  await syncManual();

  return {
    documents() {
      const counts = new Map();
      rows.forEach(r => counts.set(r.document, (counts.get(r.document) || 0) + 1));
      return [...counts].map(([name, passages]) => ({ name, passages, removable: name !== MANUAL }))
        .sort((a, b) => Number(a.removable) - Number(b.removable) || a.name.localeCompare(b.name));
    },

    async addDocument(name, text) {
      if (name === MANUAL) throw new Error("That name is reserved for the built-in manual.");
      const passages = parseDocument(name, text);
      if (!passages.length) throw new Error("That file has no readable text.");
      await store.remove(name);
      await addPassages(name, passages, fingerprint(passages));
      await refresh();
      return passages.length;
    },

    async removeDocument(name) {
      if (name === MANUAL) return false;
      await store.remove(name);
      await refresh();
      return true;
    },

    // Without a language model, quote the sentences closest in meaning.
    async keySentences(question, results, limit = 3) {
      // "How much" questions want a sentence with a figure in it.
      const wantsNumber = /\bhow (much|many|long|often)\b/i.test(question);
      const hasNumber = s => /\d|\b(one|two|three|four|five|six|seven|eight|nine)\b/i.test(s);
      const sentences = results.flatMap((r, i) => r.text.split(/\n|(?<=[.!?])\s+/)
        .filter(s => s.length > 40)
        .map((sentence, order) => ({ sentence, source: i + 1, order })));
      if (!sentences.length) return [];
      const [asked, ...vectors] = await embed([question, ...sentences.map(s => s.sentence)]);
      return sentences
        .map((s, i) => ({
          ...s,
          score: vectors[i].reduce((sum, v, j) => sum + v * asked[j], 0)
            + (wantsNumber && hasNumber(s.sentence) ? 0.15 : 0)
            - (/^(It|This|These|They)\b/.test(s.sentence) ? 0.1 : 0) // unclear on its own
        }))
        .sort((a, b) => b.score - a.score)
        .slice(0, limit)
        .sort((a, b) => a.source - b.source || a.order - b.order)
        .map(({ sentence, source }) => ({ sentence, source }));
    },

    async search(question, limit = 4) {
      const started = performance.now();
      const [vector] = await embed([question]);
      const embedded = performance.now();
      const byMeaning = await store.nearest(vector, CANDIDATES);
      const byWords = keywords.search(question, CANDIDATES);

      // Reciprocal rank fusion: a passage high in either list scores well,
      // high in both scores best.
      const fused = new Map();
      const place = (list, field) => list.forEach((r, i) => {
        const entry = fused.get(r.key) || { ...rows.find(row => row.key === r.key), score: 0, matched: [] };
        entry.score += 1 / (60 + i + 1);
        entry[field] = i + 1;
        if (r.similarity !== undefined) entry.similarity = r.similarity;
        if (r.matched) entry.matched = r.matched;
        fused.set(r.key, entry);
      });
      place(byMeaning, "meaningRank");
      place(byWords.results, "wordRank");

      const best = byMeaning[0]?.similarity || 0;
      // Answer if the meaning is close, or the words clearly match and the
      // meaning is not far off.
      const covered = best >= minSimilarity || (byWords.covered && best >= minSimilarity - 0.1);
      const results = covered ? [...fused.values()].sort((a, b) => b.score - a.score).slice(0, limit) : [];

      return {
        covered,
        results,
        trace: {
          passages: rows.length,
          embedMs: Math.round(embedded - started),
          searchMs: Math.round(performance.now() - embedded),
          bestSimilarity: Number(best.toFixed(3))
        }
      };
    }
  };
}

module.exports = { createKnowledge, MANUAL };
