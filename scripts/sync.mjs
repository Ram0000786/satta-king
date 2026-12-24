import fs from "node:fs";
import * as cheerio from "cheerio";

const URL = "https://satta-king-fast.com/";
const FILE_PATH = "results.json";

// 4 games permanently linked to satta-king-fast.com across LIVE, GAMES/RESULTS, and CHART
const AUTO_KEYS = ["FARIDABAD", "GHAZIABAD", "GALI", "DESAWAR"];

// 2 manual games: NEVER overwritten; only time-based XX reset applies
const MANUAL_KEYS = new Set(["SHALIMAR KING", "SUPER GHAZIABAD"]);

// Keep known historical rows safe
const LOCKED_RECORDS = {
  "22": ["XX", "19", "XX", "96", "13", "10"],
  "23": ["42", "22", "68", "57", "56", "53"]
};

// Official IST release times (minutes from 00:00)
const RELEASE_MINUTES_IST = {
  SHALIMAR_KING: 17 * 60,        // 05:00 PM (manual)
  FARIDABAD: 18 * 60,            // 06:00 PM (auto)
  SUPER_GHAZIABAD: 20 * 60 + 10, // 08:10 PM (manual)
  GHAZIABAD: 22 * 60,            // 10:00 PM (auto)
  GALI: 23 * 60 + 25,            // 11:25 PM (auto)
  DESAWAR: 5 * 60                // 05:00 AM (auto)
};

// Daily reset after 01:00 AM IST
const DAILY_RESET_MINUTES = 1 * 60;

// Desawar top live-box window: 05:00 AM to 02:00 PM IST
const DESAWAR_BOX_START = 5 * 60;
const DESAWAR_BOX_END = 14 * 60;

const isTwoDigit = (val) => /^\d{2}$/.test(String(val || "").trim());

function getIstParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).formatToParts(date);

  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return {
    dateStr: `${map.year}-${map.month}-${map.day}`,
    dayStr: map.day,
    minutes: Number(map.hour) * 60 + Number(map.minute)
  };
}

function isReleasedIST(slotKey, nowMinutes) {
  const release = RELEASE_MINUTES_IST[slotKey];
  return release !== undefined && nowMinutes >= release;
}

function normalizeToken(val) {
  const t = String(val || "").trim().toUpperCase();
  if (/^\d{2}$/.test(t)) return t;
  if (t === "XX" || t === "--" || t === "-") return "XX";
  return null;
}

const istNow = getIstParts();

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

$("tr").each((_, tr) => {
  const cells = $(tr)
    .find("th, td")
    .map((__, c) => $(c).text().replace(/\s+/g, " ").trim())
    .get()
    .filter(Boolean);

  if (cells.length < 3) return;

  const firstUpper = cells[0].toUpperCase();
  if (!firstUpper.includes("RECORD CHART") && !/\bAT\s+\d{1,2}:\d{2}\s*(AM|PM)\b/i.test(firstUpper)) {
    return;
  }

  const gameTitle = firstUpper
    .replace(/\bAT\s+\d{1,2}:\d{2}\s*(AM|PM)?\b/gi, " ")
    .replace(/\bRECORD\s+CHART\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

  const matchedKey = AUTO_KEYS.find((k) => gameTitle === k);
  if (!matchedKey || fetched.has(matchedKey)) return;

  const tokens = cells.slice(1).map(normalizeToken).filter((v) => v !== null);
  if (tokens.length < 2) return;

  fetched.set(matchedKey, {
    prev: isTwoDigit(tokens[tokens.length - 2]) ? tokens[tokens.length - 2] : null,
    latest: tokens[tokens.length - 1]
  });
});

const raw = JSON.parse(fs.readFileSync(FILE_PATH, "utf8"));
let changed = false;

const prevDate = !Array.isArray(raw) ? raw.date : null;
if (!Array.isArray(raw) && raw.date !== istNow.dateStr) {
  raw.date = istNow.dateStr;
  changed = true;
}

const isNewDayAfterReset =
  Boolean(prevDate && prevDate !== istNow.dateStr && istNow.minutes >= DAILY_RESET_MINUTES);

const latestByGame = new Map();
const manualTodayByGame = new Map();

function syncSection(arr, sectionType) {
  // sectionType: "live" (board), "games" (live result cards), "results" (result list)
  if (!Array.isArray(arr)) return;

  for (const item of arr) {
    const key = String(item.key || item.name || "").trim().toUpperCase();

    // Manual games: only time-based XX reset
    if (MANUAL_KEYS.has(key)) {
      const slotKey = key === "SHALIMAR KING" ? "SHALIMAR_KING" : "SUPER_GHAZIABAD";
      const shouldResetToXX =
        isNewDayAfterReset || (sectionType === "live" && !isReleasedIST(slotKey, istNow.minutes));
      if (shouldResetToXX && item.today !== "XX") {
        item.today = "XX";
        changed = true;
      }
      if (isTwoDigit(item.today)) {
        manualTodayByGame.set(key, item.today);
      }
      continue;
    }

    if (!AUTO_KEYS.includes(key)) continue;

    const entry = fetched.get(key);
    if (!entry) continue;

    // Update previous column if source has a 2-digit number
    if (entry.prev && item.prev !== entry.prev) {
      item.prev = entry.prev;
      changed = true;
    }

    const sourceLatest = entry.latest; // "XX" or 2-digit string

    if (key === "DESAWAR") {
      if (isTwoDigit(sourceLatest)) latestByGame.set("DESAWAR", sourceLatest);

      if (sectionType === "live") {
        const inWindow = istNow.minutes >= DESAWAR_BOX_START && istNow.minutes < DESAWAR_BOX_END;
        const nextToday = inWindow && isTwoDigit(sourceLatest) ? sourceLatest : "XX";
        if (item.today !== nextToday) {
          item.today = nextToday;
          changed = true;
        }
      } else {
        const nextToday = sourceLatest || "XX";
        if (item.today !== nextToday) {
          item.today = nextToday;
          changed = true;
        }
      }
      continue;
    }

    // Time-gated auto games (FARIDABAD, GHAZIABAD, GALI)
    if (!isReleasedIST(key, istNow.minutes)) {
      if (item.today !== "XX") {
        item.today = "XX";
        changed = true;
      }
      latestByGame.set(key, "XX");
      continue;
    }

    const nextToday = sourceLatest || "XX";
    if (item.today !== nextToday) {
      item.today = nextToday;
      changed = true;
    }
    latestByGame.set(key, nextToday);
  }
}

if (Array.isArray(raw)) {
  syncSection(raw, "results");
} else {
  syncSection(raw.live, "live");
  syncSection(raw.games, "games");
  syncSection(raw.results, "results");
}

// Sync Monthly Chart:
// [day, SHALIMAR KING(1), FARIDABAD(2), SUPER GHAZIABAD(3), GHAZIABAD(4), GALI(5), DESAWAR(6)]
if (!Array.isArray(raw) && Array.isArray(raw.records)) {
  // Enforce LOCKED_RECORDS first
  for (const [dayStr, lockedVals] of Object.entries(LOCKED_RECORDS)) {
    const idx = raw.records.findIndex((r) => Array.isArray(r) && r[0] === dayStr);
    const desired = [dayStr, ...lockedVals];
    if (idx === -1) {
      raw.records.push(desired);
      changed = true;
    } else if (JSON.stringify(raw.records[idx]) !== JSON.stringify(desired)) {
      raw.records[idx] = desired;
      changed = true;
    }
  }

  // Today's row: sync 4 auto columns + keep manual columns in sync if set in live/games
  if (!LOCKED_RECORDS[istNow.dayStr]) {
    let todayIdx = raw.records.findIndex((r) => Array.isArray(r) && r[0] === istNow.dayStr);
    if (todayIdx === -1) {
      raw.records.push([istNow.dayStr, "XX", "XX", "XX", "XX", "XX", "XX"]);
      todayIdx = raw.records.length - 1;
      changed = true;
    }

    const row = isNewDayAfterReset
      ? [istNow.dayStr, "XX", "XX", "XX", "XX", "XX", "XX"]
      : [...raw.records[todayIdx]];
    row[0] = istNow.dayStr;

    const manualShalimar = manualTodayByGame.get("SHALIMAR KING");
    if (manualShalimar && row[1] !== manualShalimar) {
      row[1] = manualShalimar;
      changed = true;
    }

    const manualSuperGhaziabad = manualTodayByGame.get("SUPER GHAZIABAD");
    if (manualSuperGhaziabad && row[3] !== manualSuperGhaziabad) {
      row[3] = manualSuperGhaziabad;
      changed = true;
    }

    const autoCols = [
      ["FARIDABAD", 2],
      ["GHAZIABAD", 4],
      ["GALI", 5],
      ["DESAWAR", 6]
    ];

    for (const [key, colIdx] of autoCols) {
      const val = latestByGame.get(key) ?? fetched.get(key)?.latest ?? "XX";
      if (row[colIdx] !== val) {
        row[colIdx] = val;
        changed = true;
      }
    }

    if (JSON.stringify(raw.records[todayIdx]) !== JSON.stringify(row)) {
      raw.records[todayIdx] = row;
      changed = true;
    }
  }
}

if (!changed) {
  console.log("No changes.");
  process.exit(0);
}

fs.writeFileSync(FILE_PATH, JSON.stringify(raw, null, 2) + "\n", "utf8");
console.log("Updated results.json");
