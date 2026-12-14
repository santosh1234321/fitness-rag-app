const fs = require("fs");
const path = require("path");

const MANUAL = path.join(__dirname, "../data/fitness.txt");
const HEADING = /^(\d+\.\d+|\d+\.)\s+(\S.*)$/;
const MAX_CHARS = 900; // about what the embedding model can read at once

const titleCase = text =>
  text === text.toUpperCase()
    ? text.toLowerCase().replace(/(^|\s|-|–)\p{L}/gu, c => c.toUpperCase())
    : text;

// Split the manual into passages that each stay inside one section, so every
// answer can name where it came from.
function parseManual(text) {
  const blocks = text.split(/\r?\n\s*\r?\n/).map(b => b.trim()).filter(Boolean);
  const passages = [];
  let section = "";
  let title = "";
  let topic = "";
  let body = [];

  const flush = () => {
    if (body.length) {
      passages.push({
        id: passages.length + 1,
        section,
        title: topic ? `${title}: ${topic}` : title,
        text: body.join("\n")
      });
    }
    body = [];
  };

  blocks.forEach((block, index) => {
    const lines = block.split(/\r?\n/).map(l => l.trim());
    if (HEADING.test(lines[0])) {
      flush();
      // A chapter heading and its first subsection often share one block.
      while (lines.length && HEADING.test(lines[0])) {
        const [, number, name] = lines.shift().match(HEADING);
        section = number.replace(/\.$/, "");
        title = titleCase(name);
      }
      topic = "";
      if (!lines.length) return;
    } else if (!section) {
      return; // cover title before the first heading
    } else if (lines.length === 1 && lines[0].length < 60 && /^Structure/.test(blocks[index + 1] || "")) {
      flush(); // a named training split starts its own passage
      topic = lines[0];
      return;
    }
    const paragraph = lines.join("\n");
    if (body.length && body.join("\n").length + paragraph.length > MAX_CHARS) flush();
    body.push(paragraph);
  });
  flush();
  return passages;
}

// An added document: split on headings (Markdown or numbered) and paragraphs.
function parseDocument(name, text) {
  const passages = [];
  let title = name;
  let body = "";
  const flush = () => {
    if (body.trim()) passages.push({ id: passages.length + 1, section: String(passages.length + 1), title, text: body.trim() });
    body = "";
  };
  text.split(/\r?\n\s*\r?\n/).forEach(raw => {
    let block = raw.trim();
    const heading = block.match(/^(?:#{1,6}|\d+(?:\.\d+)*\.?)\s+([^\n]{1,80})(?:\n|$)/);
    if (heading) {
      flush();
      title = heading[1].trim();
      block = block.slice(heading[0].length).trim();
    }
    // Very long paragraphs are cut at sentence ends.
    const pieces = block.length <= MAX_CHARS ? [block]
      : block.match(new RegExp(`[\\s\\S]{1,${MAX_CHARS}}(?:[.!?](?=\\s)|$)|[\\s\\S]{1,${MAX_CHARS}}`, "g"));
    pieces.forEach(piece => {
      if (body && body.length + piece.length > MAX_CHARS) flush();
      body += (body ? "\n" : "") + piece.trim();
    });
  });
  flush();
  return passages;
}

const loadData = () => parseManual(fs.readFileSync(MANUAL, "utf-8"));

module.exports = { loadData, parseManual, parseDocument };
