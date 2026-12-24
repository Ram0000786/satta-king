import fs from "node:fs";
import * as cheerio from "cheerio";

const URL = "https://satta-king-fast.com/";
const FILE_PATH = "results.json";

// 4 games permanently linked to satta-king-fast.com across LIVE, GAMES/RESULTS, and CHART
const AUTO_KEYS = ["FARIDABAD", "GHAZIABAD", "GALI", "DESAWAR"];

// 2 manual games: NEVER overwritten; only time-based XX reset applies
const MANUAL_KEYS = new Set(["SHALIMAR KING", "SUPER GHAZIABAD"]);

// Unlocked: historical rows are not hardcoded/locked in code
const LOCKED_RECORDS = {};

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

function getPrevIstDayStr(dateStr) {
  const istDateObj = new Date(`${dateStr}T00:00:00+05:30`);
  const prevDateObj = new Date(istDateObj.getTime() - 24 * 60 * 60 * 1000);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    day: "2-digit"
  }).formatToParts(prevDateObj);
  return Object.fromEntries(parts.map((p) => [p.type, p.value])).day;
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
const prevDayStr = getPrevIstDayStr(istNow.dateStr);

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
  if (!Array.isArray(arr)) return;

  for (const item of arr) {
    const key = String(item.key || item.name || "").trim().toUpperCase();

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

    if (entry.prev && item.prev !== entry.prev) {
      item.prev = entry.prev;
      changed = true;
    }

    const sourceLatest = entry.latest;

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

  let todayIdx = raw.records.findIndex((r) => Array.isArray(r) && r[0] === istNow.dayStr);
  if (todayIdx === -1) {
    raw.records.push([istNow.dayStr, "XX", "XX", "XX", "XX", "XX", "XX"]);
    todayIdx = raw.records.length - 1;
    changed = true;
  }

  const todayRow = isNewDayAfterReset
    ? [istNow.dayStr, "XX", "XX", "XX", "XX", "XX", "XX"]
    : [...raw.records[todayIdx]];
  todayRow[0] = istNow.dayStr;

  const manualShalimar = manualTodayByGame.get("SHALIMAR KING");
  if (manualShalimar && todayRow[1] !== manualShalimar) {
    todayRow[1] = manualShalimar;
    changed = true;
  }

  const manualSuperGhaziabad = manualTodayByGame.get("SUPER GHAZIABAD");
  if (manualSuperGhaziabad && todayRow[3] !== manualSuperGhaziabad) {
    todayRow[3] = manualSuperGhaziabad;
    changed = true;
  }

  for (const [key, colIdx] of [
    ["FARIDABAD", 2],
    ["GHAZIABAD", 4],
    ["GALI", 5]
  ]) {
    const val = latestByGame.get(key) ?? fetched.get(key)?.latest ?? "XX";
    if (todayRow[colIdx] !== val) {
      todayRow[colIdx] = val;
      changed = true;
    }
  }

  // Keep today's Desawar column (6) clean as XX because Desawar shifts to previous day's row
  if (todayRow[6] !== "XX") {
    todayRow[6] = "XX";
    changed = true;
  }

  if (JSON.stringify(raw.records[todayIdx]) !== JSON.stringify(todayRow)) {
    raw.records[todayIdx] = todayRow;
    changed = true;
  }

  // Shift DESAWAR result into previous day's row (col 6)
  const desawarVal = latestByGame.get("DESAWAR") ?? fetched.get("DESAWAR")?.latest ?? "XX";
  let prevIdx = raw.records.findIndex((r) => Array.isArray(r) && r[0] === prevDayStr);
  if (prevIdx === -1) {
    raw.records.push([prevDayStr, "XX", "XX", "XX", "XX", "XX", "XX"]);
    prevIdx = raw.records.length - 1;
    changed = true;
  }
  const prevRow = [...raw.records[prevIdx]];
  prevRow[0] = prevDayStr;
  if (prevRow[6] !== desawarVal) {
    prevRow[6] = desawarVal;
    changed = true;
  }
  if (JSON.stringify(raw.records[prevIdx]) !== JSON.stringify(prevRow)) {
    raw.records[prevIdx] = prevRow;
    changed = true;
  }

  const sorted = [...raw.records].sort((a, b) => Number(a[0]) - Number(b[0]));
  if (JSON.stringify(raw.records) !== JSON.stringify(sorted)) {
    raw.records = sorted;
    changed = true;
  }
}

if (!changed) {
  console.log("No changes.");
  process.exit(0);
}

fs.writeFileSync(FILE_PATH, JSON.stringify(raw, null, 2) + "\n", "utf8");
console.log("Updated results.json");
