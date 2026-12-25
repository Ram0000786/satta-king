import fs from "node:fs";
import * as cheerio from "cheerio";

const URL = "https://satta-king-fast.com/";
const FILE_PATH = "results.json";

// 4 games permanently linked to satta-king-fast.com across LIVE, GAMES/RESULTS, and CHART
const AUTO_KEYS = ["FARIDABAD", "GHAZIABAD", "GALI", "DESAWAR"];

// 2 manual games: NEVER auto-fetched; preserved during hold window, auto-reset to XX after hold ends
const MANUAL_KEYS = new Set(["SHALIMAR KING", "SUPER GHAZIABAD"]);

// 1-time backfill for 24 Dec (Gali = 57); remove after sync if you don't want it locked
const LOCKED_RECORDS = {
  "24": ["42", "42", "68", "53", "57", "81"]
};

// Official IST release times (minutes from 00:00)
const RELEASE_MINUTES_IST = {
  SHALIMAR_KING: 17 * 60,        // 05:00 PM (manual) -> hold till 04:00 PM next day
  FARIDABAD: 18 * 60,            // 06:00 PM (auto)   -> hold till 05:00 PM next day
  SUPER_GHAZIABAD: 20 * 60 + 10, // 08:10 PM (manual) -> hold till 07:10 PM next day
  GHAZIABAD: 22 * 60,            // 10:00 PM (auto)   -> hold till 09:00 PM next day
  GALI: 23 * 60 + 25,            // 11:25 PM (auto)   -> hold till 10:25 PM next day
  DESAWAR: 5 * 60                // 05:00 AM (auto)   -> hold till 04:00 AM next day
};

const MINUTES_PER_DAY = 24 * 60;
const HOLD_BEFORE_RELEASE_MIN = 60; // Keep previous number until 1 hour before next release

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

// True when current IST time is inside [releaseTime, nextDay(releaseTime - 60m))
function isInHoldWindowIST(slotKey, nowMinutes) {
  const release = RELEASE_MINUTES_IST[slotKey];
  if (release === undefined) return false;

  const holdEnd = (release - HOLD_BEFORE_RELEASE_MIN + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  if (release < holdEnd) {
    return nowMinutes >= release && nowMinutes < holdEnd;
  }
  return nowMinutes >= release || nowMinutes < holdEnd;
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

if (!Array.isArray(raw) && raw.date !== istNow.dateStr) {
  raw.date = istNow.dateStr;
  changed = true;
}

const latestByGame = new Map();
const manualTodayByGame = new Map();

function syncSection(arr) {
  if (!Array.isArray(arr)) return;

  for (const item of arr) {
    const key = String(item.key || item.name || "").trim().toUpperCase();

    if (MANUAL_KEYS.has(key)) {
      const slotKey = key === "SHALIMAR KING" ? "SHALIMAR_KING" : "SUPER_GHAZIABAD";
      const inHold = isInHoldWindowIST(slotKey, istNow.minutes);

      if (inHold) {
        if (!isTwoDigit(item.today) && isTwoDigit(item.prev)) {
          item.today = item.prev;
          changed = true;
        }
        if (isTwoDigit(item.today)) {
          manualTodayByGame.set(key, item.today);
        }
      } else {
        if (isTwoDigit(item.today) && item.prev !== item.today) {
          item.prev = item.today;
          changed = true;
        }
        if (item.today !== "XX") {
          item.today = "XX";
          changed = true;
        }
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

    const inHold = isInHoldWindowIST(key, istNow.minutes);
    const sourceLatest = isTwoDigit(entry.latest) ? entry.latest : null;

    if (inHold) {
      const nextToday = sourceLatest ?? (isTwoDigit(item.today) ? item.today : item.prev) ?? "XX";
      if (item.today !== nextToday) {
        item.today = nextToday;
        changed = true;
      }
      if (isTwoDigit(nextToday)) {
        latestByGame.set(key, nextToday);
      }
    } else {
      const fallbackHold = isTwoDigit(item.prev) ? item.prev : "XX";
      if (item.today !== fallbackHold) {
        item.today = fallbackHold;
        changed = true;
      }
      latestByGame.set(key, fallbackHold);
    }
  }
}

if (Array.isArray(raw)) {
  syncSection(raw);
} else {
  syncSection(raw.live);
  syncSection(raw.games);
  syncSection(raw.results);
}

// Sync Monthly Chart without wiping historical/previous days:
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

  const todayRow = [...raw.records[todayIdx]];
  todayRow[0] = istNow.dayStr;

  const manualShalimar = manualTodayByGame.get("SHALIMAR KING");
  if (isTwoDigit(manualShalimar) && todayRow[1] !== manualShalimar) {
    todayRow[1] = manualShalimar;
    changed = true;
  }

  const manualSuperGhaziabad = manualTodayByGame.get("SUPER GHAZIABAD");
  if (isTwoDigit(manualSuperGhaziabad) && todayRow[3] !== manualSuperGhaziabad) {
    todayRow[3] = manualSuperGhaziabad;
    changed = true;
  }

  for (const [key, colIdx] of [
    ["FARIDABAD", 2],
    ["GHAZIABAD", 4],
    ["GALI", 5]
  ]) {
    if (!isInHoldWindowIST(key, istNow.minutes)) continue;
    const val = latestByGame.get(key) ?? fetched.get(key)?.latest;
    if (isTwoDigit(val) && todayRow[colIdx] !== val) {
      todayRow[colIdx] = val;
      changed = true;
    }
  }

  if (todayRow[6] !== "XX") {
    todayRow[6] = "XX";
    changed = true;
  }

  if (JSON.stringify(raw.records[todayIdx]) !== JSON.stringify(todayRow)) {
    raw.records[todayIdx] = todayRow;
    changed = true;
  }

  if (isInHoldWindowIST("DESAWAR", istNow.minutes)) {
    const desawarVal = latestByGame.get("DESAWAR") ?? fetched.get("DESAWAR")?.latest;
    if (isTwoDigit(desawarVal)) {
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
    }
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
