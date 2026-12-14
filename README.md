# FitGuide: a fitness assistant that shows its evidence

Ask a training, nutrition or recovery question. FitGuide searches your documents by **meaning** and by **keywords**, shows the passages it used, and can have Gemini write a cited answer from them. If your documents don't cover the question, it says so instead of guessing.

![An answer with its evidence](images/answer.jpg)

## Features

- **Retrieval-augmented generation:** answers are written only from retrieved passages, with `[1]`-style citations, streamed as they are written.
- **Local embeddings and a vector database:** `all-MiniLM-L6-v2` runs on your computer and vectors are stored in LanceDB.
- **Hybrid ranking:** meaning search and BM25 keyword search, combined with reciprocal rank fusion.
- **Add your own documents:** drop in a `.txt` or `.md` file and it is searchable at once.
- **Follow-up questions:** "how many of those?" is rewritten into a full question before searching.
- **Nothing hidden:** every answer shows the search steps, similarity scores and source text.
- **Works without an API key:** it quotes the most relevant sentences.

| Start | Off-topic question | On a phone |
|---|---|---|
| ![Start screen](images/home.jpg) | ![Refusal](images/not_covered.jpg) | ![Mobile view](images/mobile.jpg) |

## How it works

```
documents -> passages -> embeddings -> LanceDB
                                          |
question  -> (rewrite if follow-up) -> embedding -> meaning search  \
                                  -> words     -> keyword search   -> combine -> relevant enough?
                                                                                  | yes      | no
                                                                        Gemini or quotes   "not covered"
```

## Measured search quality

Share of questions where the right manual section is in the top 3 results (`npm run eval`):

| Method | Direct questions | Reworded questions | Off-topic refused |
|---|---|---|---|
| First version (substring match) | 6/20 | 3/10 | 0/8 |
| Keywords only (BM25) | 20/20 | 4/10 | 8/8 |
| **Embeddings + BM25** | **20/20** | **9/10** | **8/8** |

The questions are a small hand-written set and some settings were adjusted while looking at the direct ones, so treat these numbers as a comparison between methods, not as general accuracy.

## Run it

Needs Node.js 20.12 or newer.

```bash
npm install
npm start
```

Open http://localhost:3000. The first start downloads the embedding model (about 23 MB).

For written answers, copy `.env.example` to `.env` and add a free key from [Google AI Studio](https://aistudio.google.com). `.env` is ignored by Git. With a key, your question and the retrieved passages are sent to Google.

```bash
npm test
```

## Project structure

| Path | Purpose |
|---|---|
| `server/data-loader.js` | Splits documents into passages |
| `server/embeddings.js` | Turns text into vectors |
| `server/store.js` | LanceDB vector database |
| `server/rag.js` | BM25 keyword search |
| `server/knowledge.js` | Combines both searches, decides if a question is covered |
| `server/llm.js` | Gemini prompt, streaming and follow-up rewriting |
| `server/server.js` | Express routes |
| `client/` | Web interface |
| `data/fitness.txt` | The built-in training manual |
| `eval/`, `tests/` | Search comparison and automated tests |

## Limitations

- Questions close to fitness but missing from the manual, such as treating a torn ligament, can still return passages. With a key the model is told to say when the sources don't answer.
- The manual is short, so many topics are not covered.
- Only `.txt` and `.md` files can be added.
- Built to run on your own computer: there are no user accounts.
- General information, not medical advice.

**Built with:** Node.js, Express, Transformers.js, LanceDB, Gemini API, HTML, CSS and JavaScript.
