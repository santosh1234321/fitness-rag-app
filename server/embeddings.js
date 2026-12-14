// Turn text into vectors with a small model that runs on this computer.
const path = require("path");
const { pipeline, env } = require("@huggingface/transformers");

env.cacheDir = path.join(__dirname, "../.models");
const MODEL = "Xenova/all-MiniLM-L6-v2";
let loading;

async function embed(texts) {
  loading ||= pipeline("feature-extraction", MODEL, { dtype: "q8" });
  const extract = await loading;
  const vectors = [];
  // One at a time: the model is small, and padding a batch changes results slightly.
  for (const text of texts) {
    const output = await extract(text, { pooling: "mean", normalize: true });
    vectors.push(Array.from(output.data));
  }
  return vectors;
}

module.exports = { embed, MODEL };
