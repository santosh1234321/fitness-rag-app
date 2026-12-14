// How often is the right manual section among the top 3 passages?
// Compares four search methods:  npm run eval
const fs = require("fs");
const path = require("path");
const { loadData } = require("../server/data-loader");
const { createIndex } = require("../server/rag");
const { createKnowledge } = require("../server/knowledge");
const { inScope, paraphrased, offTopic } = require("./questions.json");

// The first version: split on blank lines, count words that appear anywhere.
function firstVersion() {
  const text = fs.readFileSync(path.join(__dirname, "../data/fitness.txt"), "utf-8").replace(/\r\n/g, "\n");
  let section = "";
  const chunks = text.split("\n\n").map(chunk => {
    const heading = chunk.trim().match(/^(\d+\.\d+|\d+\.)\s/);
    if (heading) section = heading[1].replace(/\.$/, "");
    return { chunk, section };
  });
  return question => {
    const words = question.toLowerCase().split(" ");
    return chunks
      .map(c => ({ ...c, score: words.filter(w => c.chunk.toLowerCase().includes(w)).length }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 3);
  };
}

async function evaluate() {
  const folder = path.join(__dirname, "../.vectordb/eval");
  const hybrid = await createKnowledge({ folder });
  // Meaning only: the same database with the keyword ranking ignored.
  const keywords = createIndex(loadData());
  const first = firstVersion();

  const methods = {
    "First version": async q => ({ results: first(q), covered: true }),
    "Keywords (BM25)": async q => keywords.search(q),
    "Vectors + BM25": async q => hybrid.search(q, 3)
  };
  const report = {};
  for (const [name, search] of Object.entries(methods)) {
    const row = { direct: 0, paraphrased: 0, refused: 0, misses: [] };
    for (const [set, questions] of [["direct", inScope], ["paraphrased", paraphrased]]) {
      for (const [question, wanted] of questions) {
        const { results } = await search(question);
        if (results.slice(0, 3).some(r => wanted.includes(r.section))) row[set]++;
        else row.misses.push(question);
      }
    }
    for (const question of offTopic) if (!(await search(question)).covered) row.refused++;
    report[name] = row;
  }
  return { report, totals: { direct: inScope.length, paraphrased: paraphrased.length, offTopic: offTopic.length } };
}

if (require.main === module) {
  evaluate().then(({ report, totals }) => {
    console.log("Method            Direct  Paraphrased  Off-topic refused");
    for (const [name, r] of Object.entries(report)) {
      console.log(name.padEnd(18) + `${r.direct}/${totals.direct}`.padEnd(8) +
        `${r.paraphrased}/${totals.paraphrased}`.padEnd(13) + `${r.refused}/${totals.offTopic}`);
    }
    if (process.argv.includes("--misses")) {
      for (const [name, r] of Object.entries(report)) console.log(name, "missed:", r.misses);
    }
  });
}

module.exports = evaluate;
