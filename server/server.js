const path = require("path");
const express = require("express");

const { createKnowledge } = require("./knowledge");
const { MODEL: EMBEDDING_MODEL } = require("./embeddings");
const llm = require("./llm");

try {
  process.loadEnvFile(path.join(__dirname, "../.env"));
} catch { /* no .env file: run without AI */ }

const MAX_QUESTION = 300;
const FOLLOW_UP = /\b(it|its|that|those|them|they|this|these|one|ones|also|more)\b|^(and|what about|how about|why)\b/i;

async function createApp({
  knowledge,
  key = process.env.GEMINI_API_KEY,
  model = process.env.GEMINI_MODEL || "gemini-flash-latest",
  stream = llm.streamAnswer,
  rewrite = llm.rewriteQuestion
} = {}) {
  knowledge ||= await createKnowledge();
  const app = express();
  app.use(express.json({ limit: "300kb" }));
  app.use(express.static(path.join(__dirname, "../client")));

  app.get("/status", (req, res) => res.json({
    ai: Boolean(key), model: key ? model : null,
    embeddingModel: EMBEDDING_MODEL.split("/")[1], database: "LanceDB",
    documents: knowledge.documents()
  }));

  app.post("/documents", async (req, res) => {
    const name = typeof req.body?.name === "string" ? path.basename(req.body.name).slice(0, 80) : "";
    const text = typeof req.body?.text === "string" ? req.body.text : "";
    if (!/\.(txt|md)$/i.test(name) || !text.trim() || text.length > 200000 || text.includes("\u0000")) {
      return res.status(400).json({ error: "Add a .txt or .md file of up to 200,000 characters." });
    }
    try {
      const passages = await knowledge.addDocument(name, text);
      res.json({ passages, documents: knowledge.documents() });
    } catch (error) {
      res.status(400).json({ error: error.message });
    }
  });

  app.delete("/documents/:name", async (req, res) => {
    const removed = await knowledge.removeDocument(req.params.name);
    res.status(removed ? 200 : 400).json({ documents: knowledge.documents() });
  });

  // The reply is a stream of events: retrieval, then the answer in pieces, then done.
  app.post("/ask", async (req, res) => {
    const question = typeof req.body?.question === "string" ? req.body.question.trim() : "";
    if (!question || question.length > MAX_QUESTION) {
      return res.status(400).json({ error: `Ask a question of up to ${MAX_QUESTION} characters.` });
    }
    const previous = (Array.isArray(req.body.history) ? req.body.history : [])
      .filter(q => typeof q === "string").slice(-3).map(q => q.slice(0, MAX_QUESTION));

    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

    try {
      let query = question;
      if (previous.length && FOLLOW_UP.test(question)) {
        // Without a model, searching with the earlier question keeps the topic.
        query = `${previous.at(-1)} ${question}`;
        if (key) query = await rewrite(question, previous, { key, model }).catch(() => query);
      }

      const { covered, results, trace } = await knowledge.search(query);
      const sources = results.map(r => ({
        document: r.document, section: r.section, title: r.title, text: r.text,
        matched: r.matched, meaningRank: r.meaningRank, wordRank: r.wordRank,
        similarity: r.similarity === undefined ? null : Number(r.similarity.toFixed(3))
      }));
      send("retrieval", { covered, query: query === question ? null : query, sources, trace });
      if (!covered) return send("done", { mode: "none" });

      const fromSources = async () => send("done", { mode: "extract", highlights: await knowledge.keySentences(query, results) });
      if (!key) return await fromSources();

      try {
        for await (const text of stream(llm.buildPrompt(query, results), { key, model })) {
          send("token", { text });
        }
        send("done", { mode: "ai" });
      } catch (error) {
        console.error("Gemini request failed:", error.message);
        send("notice", { text: error.status === 429
          ? "Gemini is rate limiting requests, so here is what the sources say."
          : "The AI service is unavailable, so here is what the sources say." });
        await fromSources();
      }
    } catch (error) {
      console.error(error);
      send("failed", { text: "Something went wrong while searching." });
    } finally {
      res.end();
    }
  });

  return app;
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  console.log("Preparing the knowledge base (the first run downloads a 23 MB model)...");
  createApp().then(app => app.listen(port, "127.0.0.1", () => {
    console.log(`FitGuide running on http://localhost:${port}`);
    if (!process.env.GEMINI_API_KEY) console.log("No GEMINI_API_KEY set: showing passages without AI answers.");
  }));
}

module.exports = createApp;
