import fs from "node:fs";
import * as cheerio from "cheerio";

const URL = "https://satta-king-fast.com/";
const FILE_PATH = "results.json";
const AUTO_KEYS = ["FARIDABAD", "GHAZIABAD", "GALI", "DESAWAR"];

const res = await fetch(URL, {
  headers: { "User-Agent": "Mozilla/5.0" }
});
if (!res.ok) throw new Error(`Fetch failed: ${res.status}`);
const html = await res.text();
const $ = cheerio.load(html);

const fetched = new Map();

// Chhote cards/rows/cells se exact game ka 2-digit number nikalo
$("tr, td, li, .game, .card, .box, .result-box, .game-box").each((_, el) => {
  const text = $(el).text().replace(/\s+/g, " ").trim();
  if (!text || text.length > 140) return;

  const upper = text.toUpperCase();
  for (const key of AUTO_KEYS) {
    if (fetched.has(key)) continue;
    if (!upper.includes(key)) continue;

    // Sirf us game ke naam ke aas-paas ka hissa lo (doosre game ka number mix na ho)
    const idx = upper.indexOf(key);
    const slice = text.slice(idx, idx + 70);
    const clean = slice.replace(/\b\d{1,2}:\d{2}\s*(AM|PM)?\b/gi, " ");
    const nums = clean.match(/\b\d{2}\b/g);
    if (nums && nums.length > 0) {
      fetched.set(key, nums[0]);
    }
  }
});

console.log("Parsed:", Object.fromEntries(fetched));
if (fetched.size === 0) process.exit(0);

// Agar teeno/chaaron games mein ek hi number aaya ho (jaise sab mein 45), to overwrite mat karo
const uniqueVals = new Set([...fetched.values()]);
if (fetched.size >= 3 && uniqueVals.size === 1) {
  console.log("Duplicate/same number across all auto games; skipping overwrite.");
  process.exit(0);
}

const raw = JSON.parse(fs.readFileSync(FILE_PATH, "utf8"));
let changed = false;

const updateList = (arr) => {
  if (!Array.isArray(arr)) return;
  for (const item of arr) {
    const key = String(item.key || item.name || "").toUpperCase();
    const matched = AUTO_KEYS.find((k) => key.includes(k));
    if (matched && fetched.has(matched)) {
      const val = fetched.get(matched);
      if (item.today !== val) {
        item.today = val;
        changed = true;
      }
    }
  }
};

if (Array.isArray(raw)) updateList(raw);
else {
  updateList(raw.live);
  updateList(raw.games);
  updateList(raw.results);
}

if (!changed) {
  console.log("No changes.");
  process.exit(0);
}

fs.writeFileSync(FILE_PATH, JSON.stringify(raw, null, 2) + "\n", "utf8");
console.log("Updated results.json");
