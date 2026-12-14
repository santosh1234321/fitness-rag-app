const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const createApp = require("../server/server");
const evaluate = require("../eval/run");
const { streamAnswer } = require("../server/llm");
const { createKnowledge, MANUAL } = require("../server/knowledge");
const { loadData, parseManual, parseDocument } = require("../server/data-loader");

const folder = fs.mkdtempSync(path.join(os.tmpdir(), "fitguide-"));
let knowledge;
test.before(async () => { knowledge = await createKnowledge({ folder }); });

async function withServer(options, run) {
  const app = await createApp({ knowledge, key: "", ...options });
  const server = app.listen(0, "127.0.0.1");
  await new Promise(done => server.once("listening", done));
  const base = `http://127.0.0.1:${server.address().port}`;
  const send = (route, body) => fetch(base + route, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  });
  // Collect the event stream into { retrieval, done, ... } plus the joined answer.
  const ask = async (question, history) => {
    const events = { text: "" };
    for (const block of (await (await send("/ask", { question, history })).text()).split("\n\n")) {
      const [, name, data] = block.match(/^event: (.*)\ndata: (.*)$/) || [];
      if (name === "token") events.text += JSON.parse(data).text;
      else if (name) events[name] = JSON.parse(data);
    }
    return events;
  };
  try { await run({ ask, send, base }); } finally { server.close(); }
}

test("every passage knows its section", () => {
  assert.ok(loadData().every(p => p.section && p.title && p.text));
});

test("Windows line endings give the same passages", () => {
  const text = "1. TRAINING\n1.1 Squats\n\nSquats work the legs.\n\n1.2 Rows\n\nRows work the back.";
  assert.deepStrictEqual(parseManual(text.replace(/\n/g, "\r\n")), parseManual(text));
  assert.strictEqual(parseManual(text).length, 2);
});

test("long documents are cut into small passages", () => {
  const passages = parseDocument("a.md", "# Grip\n\n" + "Farmer carries build grip. ".repeat(200));
  assert.ok(passages.length > 3 && passages.every(p => p.title === "Grip" && p.text.length <= 950));
});

test("search quality does not drop", async () => {
  const { report, totals } = await evaluate();
  const hybrid = report["Vectors + BM25"];
  assert.ok(hybrid.direct >= 19 && hybrid.paraphrased >= 8, JSON.stringify(hybrid));
  assert.strictEqual(hybrid.refused, totals.offTopic);
});

test("the database is reused, not rebuilt, on the next start", async () => {
  let calls = 0;
  await createKnowledge({ folder, embed: async texts => { calls++; return texts.map(() => Array(384).fill(0)); } });
  assert.strictEqual(calls, 0);
});

test("without a key it quotes the sources", () =>
  withServer({}, async ({ ask }) => {
    const reply = await ask("How much protein do I need daily?");
    assert.strictEqual(reply.done.mode, "extract");
    assert.strictEqual(reply.retrieval.sources[0].section, "2.1");
    assert.ok(reply.done.highlights.some(h => h.sentence.includes("1.2 and 2.0 grams")));
  }));

test("with a key the answer streams from the retrieved passages only", () => {
  let prompt;
  const stream = async function* (p) { prompt = p; yield "Eat "; yield "protein [1]."; };
  return withServer({ key: "k", stream }, async ({ ask }) => {
    const reply = await ask("How much protein do I need daily?");
    assert.strictEqual(reply.text, "Eat protein [1].");
    assert.match(prompt, /\[1\] Training manual - Protein Intake/);
    assert.doesNotMatch(prompt, /Arnold Split/);
  });
});

test("a follow-up is rewritten before searching", () =>
  withServer({ key: "k", rewrite: async () => "How many rest days should I take?", stream: async function* () { yield "ok"; } },
    async ({ ask }) => {
      const reply = await ask("How many of those?", ["What are rest days?"]);
      assert.strictEqual(reply.retrieval.query, "How many rest days should I take?");
    }));

test("off-topic questions never reach the AI", () =>
  withServer({ key: "k", stream: () => assert.fail("AI was called") }, async ({ ask }) => {
    assert.strictEqual((await ask("What is the capital of France?")).retrieval.covered, false);
  }));

test("an AI failure falls back to quoting, without leaking details", () =>
  withServer({ key: "k", stream: async function* () { throw new Error("secret detail"); } }, async ({ ask }) => {
    const reply = await ask("What is progressive overload?");
    assert.strictEqual(reply.done.mode, "extract");
    assert.doesNotMatch(JSON.stringify(reply), /secret detail/);
  }));

test("an added document becomes searchable and can be removed", () =>
  withServer({}, async ({ ask, send, base }) => {
    const question = "How long should I sit in a sauna?";
    const fromSauna = r => r.retrieval.sources.some(s => s.document === "sauna.md");
    assert.strictEqual(fromSauna(await ask(question)), false);
    await send("/documents", { name: "sauna.md", text: "# Sauna\n\nSit in a sauna for 10 to 15 minutes after training and drink water." });
    assert.strictEqual((await ask(question)).retrieval.sources[0].document, "sauna.md");
    const after = await (await fetch(`${base}/documents/sauna.md`, { method: "DELETE" })).json();
    assert.deepStrictEqual(after.documents.map(d => d.name), [MANUAL]);
  }));

test("bad input is rejected", () =>
  withServer({}, async ({ send, base }) => {
    for (const body of [{}, { question: 5 }, { question: " " }, { question: "a".repeat(301) }]) {
      assert.strictEqual((await send("/ask", body)).status, 400);
    }
    for (const body of [{ name: "x.exe", text: "hi" }, { name: "x.txt", text: "" }, { name: MANUAL, text: "hi" }]) {
      assert.strictEqual((await send("/documents", body)).status, 400);
    }
    assert.strictEqual((await fetch(`${base}/documents/${encodeURIComponent(MANUAL)}`, { method: "DELETE" })).status, 400);
  }));

test("the key is never sent to the browser", () =>
  withServer({ key: "topsecret" }, async ({ base }) => {
    assert.doesNotMatch(await (await fetch(`${base}/status`)).text(), /topsecret/);
    assert.strictEqual((await fetch(`${base}/.env`)).status, 404);
  }));

test("Gemini's event stream is read even when lines arrive split", async () => {
  const event = text => `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] })}\r\n\r\n`;
  const bytes = new TextEncoder().encode(event("Eat ") + event("well [1]."));
  const fetchImpl = async (url, options) => {
    assert.ok(!url.includes("topsecret"), "key must not be in the address");
    assert.strictEqual(options.headers["x-goog-api-key"], "topsecret");
    return { ok: true, status: 200, body: [bytes.slice(0, 25), bytes.slice(25, 60), bytes.slice(60)] };
  };
  let text = "";
  for await (const piece of streamAnswer("p", { key: "topsecret", model: "m", fetchImpl })) text += piece;
  assert.strictEqual(text, "Eat well [1].");
});
