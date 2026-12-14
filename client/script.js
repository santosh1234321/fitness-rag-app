const $ = id => document.getElementById(id);
const conversation = $("conversation");
const input = $("question");
const history = [];
let busy = false;

// Text is only ever added with textContent, so nothing typed, uploaded or
// returned by the model can run as code.
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function openPanel(id) {
  document.querySelectorAll(".panel").forEach(p => p.classList.toggle("open", p.id === id && !p.classList.contains("open")));
}
document.querySelectorAll(".toggle").forEach(b => b.addEventListener("click", () => openPanel(b.dataset.panel)));
conversation.addEventListener("click", e => { if (!e.target.closest("button, .answer")) openPanel(null); });

// ---------- knowledge base ----------
function showDocuments(documents) {
  $("documents").replaceChildren(...documents.map(d => {
    const item = el("li");
    const name = el("span", "name", d.name);
    name.title = d.name;
    item.append(name, el("small", "", `${d.passages} passages`));
    if (d.removable) {
      const remove = el("button", "", "×");
      remove.title = `Remove ${d.name}`;
      remove.addEventListener("click", async () => {
        const response = await fetch(`/documents/${encodeURIComponent(d.name)}`, { method: "DELETE" });
        showDocuments((await response.json()).documents);
      });
      item.append(remove);
    }
    return item;
  }));
}

async function upload(file) {
  if (!file) return;
  const status = $("uploadStatus");
  status.textContent = `Reading ${file.name}...`;
  try {
    const response = await fetch("/documents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: file.name, text: await file.text() })
    });
    const data = await response.json();
    if (data.error) throw new Error(data.error);
    showDocuments(data.documents);
    status.textContent = `Added ${data.passages} passages.`;
  } catch (error) {
    status.textContent = error.message || "Could not add that file.";
  }
}
$("file").addEventListener("change", e => { upload(e.target.files[0]); e.target.value = ""; });
const drop = $("drop");
["dragover", "dragleave", "drop"].forEach(type => drop.addEventListener(type, e => {
  e.preventDefault();
  drop.classList.toggle("over", type === "dragover");
  if (type === "drop") upload(e.dataTransfer.files[0]);
}));

async function loadStatus() {
  const s = await (await fetch("/status")).json();
  showDocuments(s.documents);
  $("engine").replaceChildren(...[
    ["Embeddings", s.embeddingModel], ["Vector database", s.database],
    ["Ranking", "Meaning + keywords"], ["Writer", s.ai ? s.model : "Off (no key)"]
  ].flatMap(([k, v]) => [el("dt", "", k), el("dd", "", v)]));
  const mode = $("mode");
  mode.textContent = s.ai ? "AI answers on · question and passages go to Google" : "Search only · everything stays on this computer";
  mode.classList.toggle("on", s.ai);
}

// ---------- evidence panel ----------
function highlighted(text, matched = []) {
  const box = el("div", "text");
  text.split(/([A-Za-z]+)/).forEach(part => {
    const word = part.toLowerCase();
    const hit = word.length > 2 && matched.some(term => word.startsWith(term));
    box.append(hit ? el("mark", "", part) : part);
  });
  return box;
}

function step(title, detail) {
  const item = el("li", "", title);
  item.append(el("small", "", detail));
  return item;
}

function showEvidence(turn) {
  document.querySelectorAll(".answer").forEach(a => a.classList.toggle("selected", a === turn.node));
  const { trace, sources, query, covered, mode } = turn;
  if (!trace) return;

  const list = el("ol");
  if (query) list.append(step("Follow-up rewritten", query));
  list.append(
    step("Question turned into a vector", `${trace.embedMs} ms`),
    step(`Searched ${trace.passages} passages`, `${trace.searchMs} ms, by meaning and by keywords`),
    step(covered ? "Relevant passages found" : "Nothing relevant enough", `Closest similarity ${trace.bestSimilarity}`));
  if (covered) list.append(step(mode === "ai" ? "Answer written from them" : "Key sentences quoted", `${sources.length} passages used`));
  $("trace").replaceChildren(list);

  $("sources").replaceChildren(...sources.map((source, i) => {
    const details = el("details", "source");
    details.open = i === 0;
    const summary = el("summary");
    const top = el("div", "top");
    const heading = el("div");
    heading.append(el("div", "", source.title), el("div", "doc", `${source.document} · §${source.section}`));
    top.append(el("span", "num", i + 1), heading);
    const tags = el("div", "tags");
    if (source.similarity !== null) tags.append(el("span", "tag", `similarity ${source.similarity}`));
    if (source.meaningRank) tags.append(el("span", "tag meaning", `meaning #${source.meaningRank}`));
    if (source.wordRank) tags.append(el("span", "tag words", `keywords #${source.wordRank}`));
    summary.append(top, tags);
    details.append(summary, highlighted(source.text, source.matched));
    return details;
  }));
  if (!sources.length) $("sources").append(el("p", "muted", "No passage was close enough to use."));
}

function citation(turn, number) {
  const link = el("button", "cite", number);
  link.title = "Show this source";
  link.addEventListener("click", e => {
    e.stopPropagation();
    showEvidence(turn);
    const source = $("sources").children[number - 1];
    if (!source) return;
    if (matchMedia("(max-width: 1100px)").matches) $("evidence").classList.add("open");
    source.open = true;
    source.classList.add("flash");
    source.scrollIntoView({ behavior: "smooth", block: "nearest" });
    setTimeout(() => source.classList.remove("flash"), 1500);
  });
  return link;
}

// ---------- conversation ----------
// The small amount of formatting the model uses: bold, bullets and [1].
function formatted(turn, text) {
  return text.split(/\n+/).filter(line => line.trim()).map(line => {
    const bullet = /^\s*[*-]\s+/.test(line);
    const paragraph = el("p", bullet ? "bullet" : "");
    line.replace(/^\s*[*-]\s+/, "").split(/(\*\*[^*]+\*\*|\[\d+(?:,\s*\d+)*\])/).forEach(part => {
      if (/^\*\*.+\*\*$/.test(part)) paragraph.append(el("strong", "", part.slice(2, -2)));
      else if (/^\[\d/.test(part)) part.match(/\d+/g).forEach(n => paragraph.append(citation(turn, Number(n))));
      else paragraph.append(part);
    });
    return paragraph;
  });
}

function handle(turn, event, data) {
  const { badge, head, body } = turn;
  const label = (text, warn) => { badge.textContent = text; badge.classList.toggle("warn", Boolean(warn)); };

  if (event === "retrieval") {
    Object.assign(turn, data);
    if (data.query) head.append(el("span", "searched", `Searched: ${data.query}`));
    label(data.covered ? "Writing" : "Not in your documents", !data.covered);
  } else if (event === "token") {
    turn.mode = "ai";
    turn.text += data.text;
    label("AI answer");
    body.replaceChildren(...formatted(turn, turn.text));
  } else if (event === "notice") {
    turn.notice = el("p", "notice", data.text);
  } else if (event === "done" && data.mode === "extract") {
    turn.mode = "extract";
    label("Quoted from your documents");
    body.replaceChildren(...data.highlights.map(({ sentence, source }) => {
      const paragraph = el("p", "", sentence);
      paragraph.append(citation(turn, source));
      return paragraph;
    }));
    if (!data.highlights.length) body.append(el("p", "", "The closest passages are in the evidence panel."));
    if (turn.notice) body.prepend(turn.notice);
  } else if (event === "done" && data.mode === "none") {
    body.replaceChildren(el("p", "", "Your documents don't cover this, so I won't guess. Try asking about exercises, nutrition, recovery or training splits, or add a document that covers it."));
  } else if (event === "failed") {
    label("Problem", true);
    body.replaceChildren(el("p", "", data.text));
  }
  if (event !== "token") showEvidence(turn);
}

async function ask(question) {
  question = question.trim();
  if (!question || busy) return;
  busy = true;
  $("askBtn").disabled = true;
  input.value = "";
  $("welcome")?.remove();

  const node = el("article", "answer");
  const head = el("div", "answer-head");
  const badge = el("span", "badge", "Searching");
  const body = el("div", "body");
  const typing = el("span", "typing");
  typing.append(el("i"), el("i"), el("i"));
  head.append(badge);
  body.append(typing);
  node.append(head, body);
  const turn = { node, head, badge, body, text: "", sources: [] };
  node.addEventListener("click", () => showEvidence(turn));
  conversation.append(el("div", "question", question), node);
  conversation.scrollTop = conversation.scrollHeight;

  try {
    const response = await fetch("/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question, history })
    });
    if (!response.ok) throw new Error((await response.json()).error);

    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      const events = buffer.split("\n\n");
      buffer = events.pop();
      events.forEach(block => {
        const [, event, data] = block.match(/^event: (.*)\ndata: (.*)$/) || [];
        if (event) handle(turn, event, JSON.parse(data));
      });
    }
    history.push(question);
  } catch (error) {
    handle(turn, "failed", { text: error.message || "Could not reach the server. Start it with: npm start" });
  }
  busy = false;
  $("askBtn").disabled = false;
  input.focus();
}

$("composer").addEventListener("submit", e => { e.preventDefault(); ask(input.value); });
document.querySelectorAll(".suggestions button").forEach(b => b.addEventListener("click", () => ask(b.dataset.q)));
$("newChat").addEventListener("click", () => location.assign("/"));

loadStatus().catch(() => { $("mode").textContent = "Server not reachable"; });
