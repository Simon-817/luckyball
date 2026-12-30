const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const INDEX_HTML = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");

test("draw refresh scripts use the current cache-busting version", () => {
  assert.match(INDEX_HTML, /history-utils\.js\?v=20260929-live-draw-v11/);
  assert.match(INDEX_HTML, /restored-history\.js\?v=20260929-live-draw-v11/);
  const archive = INDEX_HTML.indexOf('src="./data/ssq-strategy-history.js?v=2026145"');
  const app = INDEX_HTML.indexOf('src="./app.js?v=20261230-joint-v4"');
  const strategy = INDEX_HTML.indexOf('src="./pick-strategy.js?v=20261230-joint-v4"');
  assert.ok(archive >= 0 && archive < strategy && strategy < app);
  assert.match(INDEX_HTML, /styles\.css\?v=20261230-joint-v4/);
  assert.ok(fs.existsSync(path.join(__dirname, "..", "pick-strategy.js")));
  assert.ok(fs.existsSync(path.join(__dirname, "..", "data", "ssq-strategy-history.js")));
});
