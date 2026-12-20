import fs from "node:fs";
import * as cheerio from "cheerio";

const URL = "https://satta-king-fast.com/";
const FILE_PATH = "results.json";
const AUTO_KEYS = ["FARIDABAD", "GHAZIABAD", "GALI", "DESAWAR"];
const BLOCKED_KEYS = new Set(["SUPER GHAZIABAD", "SHALIMAR KING"]);

const res = await fetch(URL, {
  headers: {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9,hi;q=0.8",
    "Referer": "https://www.google.com/"
  }
});

const html = await res.text();
if (
  !res.ok ||
  html.includes("__cf_chl") ||
  html.includes("challenge-platform") ||
  html.includes("searchParams")
) {
  console.log("Blocked or JS challenge received; skipping sync.");
  process.exit(0);
}

const $ = cheerio.load(html);
const fetched = new Map();

$("tr, td, li, .game, .card, .box, .result-box, .game-box").each((_, el) => {
  const text = $(el).text().replace(/\s+/g, " ").trim();
  if (!text || text.length > 140) return;

  const upper = text.toUpperCase();
  for (const key of AUTO_KEYS) {
    if (fetched.has(key)) continue;
    if (!upper.includes(key)) continue;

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
    const rawKey = String(item.key || item.name || "").trim().toUpperCase();
    if (BLOCKED_KEYS.has(rawKey)) continue;

    if (AUTO_KEYS.includes(rawKey) && fetched.has(rawKey)) {
      const val = fetched.get(rawKey);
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
