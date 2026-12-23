import fs from "node:fs";
import * as cheerio from "cheerio";

const URL = "https://satta-king-fast.com/";
const FILE_PATH = "results.json";
const AUTO_KEYS = ["FARIDABAD", "GHAZIABAD", "GALI", "DESAWAR"];
const BLOCKED_KEYS = new Set(["SUPER GHAZIABAD", "SHALIMAR KING"]);

// Official IST release times (minutes from 00:00)
const RELEASE_MINUTES_IST = {
  FARIDABAD: 18 * 60,        // 06:00 PM
  GHAZIABAD: 22 * 60,        // 10:00 PM
  GALI: 23 * 60 + 25,        // 11:25 PM
  DESAWAR: 5 * 60            // 05:00 AM
};

// Desawar top live-box window: 05:00 AM to 12:00 PM IST, otherwise "XX"
const DESAWAR_BOX_START = 5 * 60;
const DESAWAR_BOX_END = 12 * 60;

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

function isReleasedIST(key, nowMinutes) {
  const release = RELEASE_MINUTES_IST[key];
  if (release === undefined) return false;
  return nowMinutes >= release;
}

function normalizeToken(val) {
  const t = String(val || "").trim().toUpperCase();
  if (/^\d{2}$/.test(t)) return t;
  if (t === "XX" || t === "--" || t === "-") return "XX";
  return null;
}

const istNow = getIstParts();
const prevIst = getIstParts(new Date(Date.now() - 24 * 60 * 60 * 1000));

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

  const tokens = cells
    .slice(1)
    .map(normalizeToken)
    .filter((v) => v !== null);

  if (tokens.length < 2) return;

  const prev = tokens[tokens.length - 2];
  const latest = tokens[tokens.length - 1];

  fetched.set(matchedKey, {
    prev: /^\d{2}$/.test(prev) ? prev : null,
    latest
  });
});

console.log("Parsed:", Object.fromEntries(fetched), "IST:", istNow);

const raw = JSON.parse(fs.readFileSync(FILE_PATH, "utf8"));
let changed = false;

if (!Array.isArray(raw) && raw.date !== istNow.dateStr) {
  raw.date = istNow.dateStr;
  changed = true;
}

const recordValues = new Map();
const prevValues = new Map();

const updateList = (arr, isTopBox = false) => {
  if (!Array.isArray(arr)) return;
  for (const item of arr) {
    const rawKey = String(item.key || item.name || "").trim().toUpperCase();
    if (BLOCKED_KEYS.has(rawKey)) continue;
    if (!AUTO_KEYS.includes(rawKey)) continue;

    const entry = fetched.get(rawKey);
    if (entry?.prev && item.prev !== entry.prev) {
      item.prev = entry.prev;
      changed = true;
    }
    if (entry?.prev && /^\d{2}$/.test(entry.prev)) {
      prevValues.set(rawKey, entry.prev);
    }

    const liveVal = entry?.latest;
    const validLive = liveVal && /^\d{2}$/.test(liveVal) ? liveVal : null;

    if (rawKey === "DESAWAR") {
      // Keep record value intact; only apply 05:00 AM - 12:00 PM window to top live box
      if (validLive) {
        recordValues.set("DESAWAR", validLive);
      }

      if (isTopBox) {
        const inBoxWindow =
          istNow.minutes >= DESAWAR_BOX_START && istNow.minutes < DESAWAR_BOX_END;
        const boxVal = inBoxWindow && validLive ? validLive : "XX";
        if (item.today !== boxVal) {
          item.today = boxVal;
          changed = true;
        }
      } else if (validLive && item.today !== validLive) {
        item.today = validLive;
        changed = true;
      }
      continue;
    }

    if (!isReleasedIST(rawKey, istNow.minutes)) {
      if (item.today !== "XX") {
        item.today = "XX";
        changed = true;
      }
      if (!recordValues.has(rawKey)) {
        recordValues.set(rawKey, item.today && /^\d{2}$/.test(item.today) ? item.today : "XX");
      }
      continue;
    }

    if (validLive) {
      recordValues.set(rawKey, validLive);
      if (item.today !== validLive) {
        item.today = validLive;
        changed = true;
      }
    } else if (liveVal === "XX") {
      recordValues.set(rawKey, "XX");
      if (item.today !== "XX") {
        item.today = "XX";
        changed = true;
      }
    } else if (item.today && /^\d{2}$/.test(item.today)) {
      recordValues.set(rawKey, item.today);
    } else {
      recordValues.set(rawKey, "XX");
    }
  }
};

if (Array.isArray(raw)) updateList(raw, false);
else {
  updateList(raw.live, true);
  updateList(raw.games, true);
  updateList(raw.results, false);
}

// Sync monthly records on their actual dates without wiping DESAWAR:
// [day, SHALIMAR KING, FARIDABAD, SUPER GHAZIABAD, GHAZIABAD, GALI, DESAWAR]
if (!Array.isArray(raw) && Array.isArray(raw.records) && Array.isArray(raw.games)) {
  const gameMap = new Map(
    raw.games.map((g) => [String(g.key || "").trim().toUpperCase(), g.today || "XX"])
  );

  const ensureRow = (dayStr) => {
    let idx = raw.records.findIndex((r) => Array.isArray(r) && r[0] === dayStr);
    if (idx === -1) {
      raw.records.push([dayStr, "XX", "XX", "XX", "XX", "XX", "XX"]);
      idx = raw.records.length - 1;
      changed = true;
    }
    if (!Array.isArray(raw.records[idx]) || raw.records[idx].length < 7) {
      raw.records[idx] = [dayStr, "XX", "XX", "XX", "XX", "XX", "XX"];
      changed = true;
    }
    return idx;
  };

  const todayIdx = ensureRow(istNow.dayStr);
  const todayRow = [...raw.records[todayIdx]];
  todayRow[0] = istNow.dayStr;
  todayRow[1] = gameMap.get("SHALIMAR KING") ?? todayRow[1] ?? "XX";
  todayRow[2] = recordValues.get("FARIDABAD") ?? gameMap.get("FARIDABAD") ?? todayRow[2] ?? "XX";
  todayRow[3] = gameMap.get("SUPER GHAZIABAD") ?? todayRow[3] ?? "XX";
  todayRow[4] = recordValues.get("GHAZIABAD") ?? gameMap.get("GHAZIABAD") ?? todayRow[4] ?? "XX";
  todayRow[5] = recordValues.get("GALI") ?? gameMap.get("GALI") ?? todayRow[5] ?? "XX";

  const desawarRec = recordValues.get("DESAWAR");
  if (desawarRec && /^\d{2}$/.test(desawarRec)) {
    todayRow[6] = desawarRec;
  } else if (
    todayRow[6] === "XX" &&
    fetched.get("DESAWAR")?.latest &&
    /^\d{2}$/.test(fetched.get("DESAWAR").latest)
  ) {
    todayRow[6] = fetched.get("DESAWAR").latest;
  }

  if (JSON.stringify(raw.records[todayIdx]) !== JSON.stringify(todayRow)) {
    raw.records[todayIdx] = todayRow;
    changed = true;
  }

  const prevDesawar = prevValues.get("DESAWAR");
  if (prevDesawar) {
    const prevIdx = ensureRow(prevIst.dayStr);
    const prevRow = [...raw.records[prevIdx]];
    prevRow[0] = prevIst.dayStr;
    if (prevRow[6] !== prevDesawar) {
      prevRow[6] = prevDesawar;
      raw.records[prevIdx] = prevRow;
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
