import fs from "node:fs";
import * as cheerio from "cheerio";

const URL = "https://satta-king-fast.com/";
const FILE_PATH = "results.json";
const AUTO_KEYS = new Set(["FARIDABAD", "GHAZIABAD", "GALI", "DESAWAR"]);

const res = await fetch(URL, {
  headers: { "User-Agent": "Mozilla/5.0" }
});
if (!res.ok) throw new Error(`Fetch failed: ${res.status}`);
const html = await res.text();
const $ = cheerio.load(html);

const fetched = new Map();
$("table tr, .result-row, .game-box, li, div").each((_, el) => {
  const text = $(el).text().replace(/\s+/g, " ").trim();
  for (const key of AUTO_KEYS) {
    if (text.toUpperCase().includes(key)) {
      const nums = text.match(/\b\d{2}\b/g);
      if (nums && nums.length > 0 && !fetched.has(key)) {
        fetched.set(key, nums[nums.length - 1]);
      }
    }
  }
});

if (fetched.size === 0) {
  console.log("Koi naya 2-digit result parse nahi hua; skip kar rahe hain.");
  process.exit(0);
}

const raw = JSON.parse(fs.readFileSync(FILE_PATH, "utf8"));
let changed = false;

const updateList = (arr) => {
  if (!Array.isArray(arr)) return;
  for (const item of arr) {
    const key = String(item.key || "").toUpperCase();
    if (AUTO_KEYS.has(key) && fetched.has(key)) {
      const nextVal = fetched.get(key);
      if (item.today !== nextVal) {
        item.today = nextVal;
        changed = true;
      }
    }
  }
};

if (Array.isArray(raw)) {
  updateList(raw);
} else {
  updateList(raw.live);
  updateList(raw.games);
  updateList(raw.results);
}

if (!changed) {
  console.log("Koi badlav nahi mila.");
  process.exit(0);
}

fs.writeFileSync(FILE_PATH, JSON.stringify(raw, null, 2) + "\n", "utf8");
console.log("Updated:", Object.fromEntries(fetched));
