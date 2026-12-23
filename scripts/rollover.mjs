import fs from "node:fs";

const FILE_PATH = "results.json";
const AUTO_KEYS = new Set(["FARIDABAD", "GHAZIABAD", "GALI", "DESAWAR"]);
const BLOCKED_KEYS = new Set(["SUPER GHAZIABAD", "SHALIMAR KING"]);

const todayIST = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kolkata",
  year: "numeric",
  month: "2-digit",
  day: "2-digit"
}).format(new Date());

const raw = JSON.parse(fs.readFileSync(FILE_PATH, "utf8"));
let changed = false;

const shiftList = (arr) => {
  if (!Array.isArray(arr)) return;
  for (const item of arr) {
    const key = String(item.key || item.name || "").trim().toUpperCase();
    if (BLOCKED_KEYS.has(key)) continue;
    if (!AUTO_KEYS.has(key)) continue;

    if (item.today && item.today !== "--" && item.yesterday !== item.today) {
      item.yesterday = item.today;
      changed = true;
    }
    if (item.today !== "--") {
      item.today = "--";
      changed = true;
    }
  }
};

if (Array.isArray(raw)) shiftList(raw);
else {
  raw.date = todayIST;
  shiftList(raw.live);
  shiftList(raw.games);
  shiftList(raw.results);
}

if (changed) {
  fs.writeFileSync(FILE_PATH, JSON.stringify(raw, null, 2) + "\n", "utf8");
  console.log("Rolled over for", todayIST);
} else {
  console.log("Already up to date for", todayIST);
}
