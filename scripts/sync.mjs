import fs from "node:fs";
import * as cheerio from "cheerio";

const SOURCE_URL = "https://satta-king-fast.com/";
const FILE_PATH = "results.json";

// 4 auto-sync games; 2 manual games kept safe for admin updates
const AUTO_KEYS = ["FARIDABAD", "GHAZIABAD", "GALI", "DESAWAR"];
const MANUAL_KEYS = new Set(["SHALIMAR KING", "SUPER GHAZIABAD"]);

// Keep protected days untouched by backfill
const PROTECTED_DAYS = new Set(["22", "23", "24", "25"]);

// Set true for ONE manual run only if you want old XX in SK/SGZB filled randomly; keep false for normal auto mode
const FILL_OLD_XX_ONCE = false;

// Protected 24 Dec record
const LOCKED_RECORDS = {
  "24": ["42", "42", "68", "53", "57", "81"]
};

// Official IST release times (minutes from 00:00)
const RELEASE_MINUTES_IST = {
  SHALIMAR_KING: 17 * 60,        // 05:00 PM -> XX from 04:00 PM
  FARIDABAD: 18 * 60,            // 06:00 PM -> XX from 05:00 PM
  SUPER_GHAZIABAD: 20 * 60 + 10, // 08:10 PM -> XX from 07:10 PM
  GHAZIABAD: 22 * 60,            // 10:00 PM -> XX from 09:00 PM
  GALI: 23 * 60 + 25,            // 11:25 PM -> XX from 10:25 PM
  DESAWAR: 5 * 60                // 05:00 AM -> XX from 12:00 AM (00:00) to 05:00 AM
};

const MINUTES_PER_DAY = 24 * 60;
const XX_WINDOW_MIN = 60;

const isTwoDigit = (val) => /^\d{2}$/.test(String(val || "").trim());
const randTwoDigit = () => String(Math.floor(Math.random() * 90) + 10);

function toSlotKey(gameKey) {
  return String(gameKey || "").trim().toUpperCase().replace(/\s+/g, "_");
}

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

function isInXXWindowIST(slotKey, nowMinutes) {
  if (slotKey === "DESAWAR") {
    return nowMinutes >= 0 && nowMinutes < 5 * 60;
  }

  const release = RELEASE_MINUTES_IST[slotKey];
  if (release === undefined) return false;

  const xxStart = (release - XX_WINDOW_MIN + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  if (xxStart < release) {
    return nowMinutes >= xxStart && nowMinutes < release;
  }
  return nowMinutes >= xxStart || nowMinutes < release;
}

function normalizeToken(val) {
  const t = String(val || "").trim().toUpperCase();
  if (/^\d{2}$/.test(t)) return t;
  if (t === "XX" || t === "--" || t === "-") return "XX";
  return null;
}

const istNow = getIstParts();
const prevDayStr = getPrevIstDayStr(istNow.dateStr);

const res = await fetch(SOURCE_URL, {
  headers: {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9,hi;q=0.8",
    "Referer": "https://www.google.com/"
  }
});

const html = await res.text();
const blocked =
  !res.ok ||
  html.includes("__cf_chl") ||
  html.includes("challenge-platform") ||
  html.includes("searchParams");

const $ = blocked ? null : cheerio.load(html);
const fetched = new Map();

if ($) {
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
}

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
    const slotKey = toSlotKey(key);
    const inXXWindow = isInXXWindowIST(slotKey, istNow.minutes);

    // Manual games: never overwrite admin-entered results
    if (MANUAL_KEYS.has(key)) {
      const currentToday = isTwoDigit(item.today) ? item.today : null;

      if (inXXWindow) {
        if (!currentToday || (item.prev && currentToday === item.prev)) {
          if (item.today !== "XX") {
            item.today = "XX";
            changed = true;
          }
        } else {
          manualTodayByGame.set(key, currentToday);
        }
      } else if (currentToday) {
        manualTodayByGame.set(key, currentToday);
      } else if (item.today !== "XX") {
        item.today = "XX";
        changed = true;
      }
      continue;
    }

    if (!AUTO_KEYS.includes(key)) continue;

    const entry = fetched.get(key);
    const sourceLatest = entry && isTwoDigit(entry.latest) ? entry.latest : null;
    const sourcePrev = entry && isTwoDigit(entry.prev) ? entry.prev : null;

    if (sourcePrev && item.prev !== sourcePrev) {
      item.prev = sourcePrev;
      changed = true;
    }

    if (inXXWindow) {
      if (sourceLatest && sourceLatest !== item.prev) {
        if (item.today !== sourceLatest) {
          item.today = sourceLatest;
          changed = true;
        }
        latestByGame.set(key, sourceLatest);
      } else if (item.today !== "XX") {
        item.today = "XX";
        changed = true;
      }
    } else {
      const nextToday =
        sourceLatest ??
        (isTwoDigit(item.today) ? item.today : null) ??
        sourcePrev ??
        (isTwoDigit(item.prev) ? item.prev : "XX");

      if (item.today !== nextToday) {
        item.today = nextToday;
        changed = true;
      }
      if (isTwoDigit(nextToday)) {
        latestByGame.set(key, nextToday);
      }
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

// Monthly chart: [day, SK(1), FRBD(2), SGZB(3), GZBD(4), GALI(5), DSWR(6)]
if (!Array.isArray(raw) && Array.isArray(raw.records)) {
  if (FILL_OLD_XX_ONCE) {
    for (const row of raw.records) {
      if (!Array.isArray(row) || row.length < 7) continue;
      const dayPadded = String(row[0] ?? "").padStart(2, "0");
      if (PROTECTED_DAYS.has(dayPadded)) continue;

      for (const col of [1, 3]) {
        if (!isTwoDigit(row[col])) {
          row[col] = randTwoDigit();
          changed = true;
        }
      }
    }
  }

  for (const [dayStr, lockedVals] of Object.entries(LOCKED_RECORDS)) {
    const idx = raw.records.findIndex((r) => Array.isArray(r) && String(r[0]).padStart(2, "0") === dayStr);
    const desired = [dayStr, ...lockedVals];
    if (idx === -1) {
      raw.records.push(desired);
      changed = true;
    } else if (JSON.stringify(raw.records[idx]) !== JSON.stringify(desired)) {
      raw.records[idx] = desired;
      changed = true;
    }
  }

  let todayIdx = raw.records.findIndex((r) => Array.isArray(r) && String(r[0]).padStart(2, "0") === istNow.dayStr);
  if (todayIdx === -1) {
    raw.records.push([istNow.dayStr, "XX", "XX", "XX", "XX", "XX", "XX"]);
    todayIdx = raw.records.length - 1;
    changed = true;
  }

  const todayRow = [...raw.records[todayIdx]];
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
    const val = latestByGame.get(key) ?? fetched.get(key)?.latest;
    if (isTwoDigit(val) && todayRow[colIdx] !== val) {
      todayRow[colIdx] = val;
      changed = true;
    }
  }

  const desawarVal = latestByGame.get("DESAWAR") ?? fetched.get("DESAWAR")?.latest;
  if (isTwoDigit(desawarVal)) {
    if (todayRow[6] !== desawarVal) {
      todayRow[6] = desawarVal;
      changed = true;
    }
    let prevIdx = raw.records.findIndex((r) => Array.isArray(r) && String(r[0]).padStart(2, "0") === prevDayStr);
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

  if (JSON.stringify(raw.records[todayIdx]) !== JSON.stringify(todayRow)) {
    raw.records[todayIdx] = todayRow;
    changed = true;
  }

  const sorted = [...raw.records].sort((a, b) => Number(a[0]) - Number(b[0]));
  if (JSON.stringify(raw.records) !== JSON.stringify(sorted)) {
    raw.records = sorted;
    changed = true;
  }
}

if (!changed) {
  console.log(blocked ? "Blocked; XX window / local checks complete, no changes." : "No changes.");
  process.exit(0);
}

fs.writeFileSync(FILE_PATH, JSON.stringify(raw, null, 2) + "\n", "utf8");
console.log("Updated results.json");
