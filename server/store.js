// The vector database: LanceDB, stored in a folder, no server to run.
const path = require("path");
const lancedb = require("@lancedb/lancedb");

const TABLE = "passages";
const quote = value => `'${String(value).replace(/'/g, "''")}'`;

async function createStore(folder = path.join(__dirname, "../.vectordb")) {
  const db = await lancedb.connect(folder);
  let table = (await db.tableNames()).includes(TABLE) ? await db.openTable(TABLE) : null;

  return {
    async all() {
      return table ? (await table.query().toArray()).map(r => ({ ...r, vector: undefined })) : [];
    },
    async add(rows) {
      if (table) await table.add(rows);
      else table = await db.createTable(TABLE, rows);
    },
    async remove(document) {
      if (table) await table.delete(`document = ${quote(document)}`);
    },
    // Nearest passages by cosine similarity (1 = same meaning).
    async nearest(vector, limit) {
      if (!table) return [];
      const rows = await table.vectorSearch(vector).distanceType("cosine").limit(limit).toArray();
      return rows.map(({ vector: _, _distance, ...row }) => ({ ...row, similarity: 1 - _distance }));
    }
  };
}

module.exports = { createStore };
