import fs from "node:fs/promises";
import path from "node:path";

const SOURCE_URL =
  process.env.SOURCE_URL ||
  "https://satta-king-fast.com/satta-king-online-result.php#mix-chart";
const RESULTS_PATH = path.resolve("results.json");
const SYNC_AUTO_TO_RECORDS = true;
const MANUAL_KEYS = new Set(["SHALIMAR KING", "SUPER GHAZIABAD"]);
const RESET_BEFORE_MINUTES = 60; // रिज़ल्ट टाइम से 1 घंटा पहले लाइव बोर्ड XX

// 26 Dec fallback (satta-king-fast.com chart alignment)
const DATE_OVERRIDES = {
  "2026-12-26": {
    SHALIMAR_KING: "52",
    FARIDABAD: "65",
    SUPER_GHAZIABAD: "69",
    GHAZIABAD: "30",
    GALI: "42",
    DESAWAR: "91"
  }
};

const GAME_DEFS = [
  { key: "SHALIMAR KING", name: "SHALIMAR KING", minutes: 17 * 60 },           // 05:00 PM
  { key: "FARIDABAD", name: "FARIDABAD", minutes: 18 * 60 },                 // 06:00 PM
  { key: "SUPER GHAZIABAD", name: "SUPER GHAZIABAD", minutes: 20 * 60 + 10 }, // 08:10 PM
  { key: "GHAZIABAD", name: "GHAZIABAD", minutes: 22 * 60 },                 // 10:00 PM
  { key: "GALI", name: "GALI", minutes: 23 * 60 + 25 },                      // 11:25 PM
  { key: "DESAWAR", name: "DESAWAR", minutes: 5 * 60 }                       // 05:00 AM
];

function formatTime(mins) {
  const m = ((mins % 1440) + 1440) % 1440;
  const h24 = Math.floor(m / 60);
  const mm = String(m % 60).padStart(2, "0");
  const ampm = h24 >= 12 ? "PM" : "AM";
  const h12 = String(h24 % 12 || 12).padStart(2, "0");
  return `${h12}:${mm} ${ampm}`;
}

function getISTDateInfo(offsetDays = 0) {
  const now = new Date(Date.now() + offsetDays * 86400000);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).formatToParts(now);

  const get = (type) => parts.find((p) => p.type === type)?.value || "00";
  const y = get("year");
  const m = get("month");
  const d = get("day");
  const hour = Number(get("hour")) % 24;
  const minute = Number(get("minute"));
  return {
    iso: `${y}-${m}-${d}`,
    dd: d,
    dayNum: Number(d),
    minsNow: hour * 60 + minute
  };
}

function normalizeToken(raw) {
  const s = String(raw ?? "").trim().toUpperCase();
  if (!s) return "XX";
  if (s === "100") return "100";
  if (/^-{2,}$/.test(s)) return "--";
  if (/^X{1,2}$/.test(s)) return "XX";
  if (/^\d{1,2}$/.test(s)) {
    const padded = s.padStart(2, "0");
    return padded === "00" ? "XX" : padded;
  }
  return "XX";
}

function isValidResultToken(tok) {
  return tok === "100" || /^\d{2}$/.test(tok);
}

function cleanCell(html) {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function parseMixChartHtml(html, todayDayNum, prevDayNum) {
  const todayFound = new Map();
  const prevFound = new Map();
  const idx = html.search(/id=["']?mix-chart["']?|DATE[\s\S]{0,120}?DSWR/i);
  const slice = idx !== -1 ? html.slice(idx) : html;
  const trMatches = slice.match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) || [];

  for (const tr of trMatches) {
    const tdMatches = [...tr.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(
      (m) => cleanCell(m[1])
    );
    if (tdMatches.length < 5) continue;

    const dayNum = Number(tdMatches[0].replace(/\D/g, ""));
    if (dayNum === todayDayNum) {
      todayFound.set("DESAWAR", normalizeToken(tdMatches[1]));
      todayFound.set("FARIDABAD", normalizeToken(tdMatches[2]));
      todayFound.set("GHAZIABAD", normalizeToken(tdMatches[3]));
      todayFound.set("GALI", normalizeToken(tdMatches[4]));
    } else if (dayNum === prevDayNum) {
      prevFound.set("DESAWAR", normalizeToken(tdMatches[1]));
      prevFound.set("FARIDABAD", normalizeToken(tdMatches[2]));
      prevFound.set("GHAZIABAD", normalizeToken(tdMatches[3]));
      prevFound.set("GALI", normalizeToken(tdMatches[4]));
    }
  }
  return { todayFound, prevFound };
}

function pickAutoValue(key, scrapedMap, overridesMap, fallback = "XX") {
  const scraped = scrapedMap.get(key);
  if (isValidResultToken(scraped)) return scraped;
  const overrideKey = key.replace(/\s+/g, "_");
  const override = overridesMap[key] || overridesMap[overrideKey];
  if (isValidResultToken(override)) return override;
  return fallback;
}

function isPastResetOrDrawTime(minsNow, gameMinutes) {
  const resetStart = (gameMinutes - RESET_BEFORE_MINUTES + 1440) % 1440;
  if (gameMinutes < resetStart) {
    return minsNow >= resetStart || minsNow < gameMinutes;
  }
  return minsNow >= resetStart;
}

async function main() {
  const today = getISTDateInfo(0);
  const prev = getISTDateInfo(-1);

  let existing = { date: today.iso, live: [], games: [], results: [], records: [] };
  try {
    const raw = await fs.readFile(RESULTS_PATH, "utf8");
    existing = JSON.parse(raw);
  } catch {}

  const isSameDate = existing.date === today.iso;
  const prevMap = new Map();
  const todayMap = new Map();
  for (const section of [existing.games, existing.live, existing.results]) {
    if (!Array.isArray(section)) continue;
    for (const item of section) {
      const k = String(item.key || item.name || "").trim().toUpperCase();
      if (!k) continue;
      if (item.prev) prevMap.set(k, normalizeToken(item.prev));
      if (isSameDate && item.today) todayMap.set(k, normalizeToken(item.today));
    }
  }

  let todayFound = new Map();
  let prevFound = new Map();
  try {
    const res = await fetch(SOURCE_URL, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; SattaChartSync/1.0)" }
    });
    if (res.ok) {
      const html = await res.text();
      const parsed = parseMixChartHtml(html, today.dayNum, prev.dayNum);
      todayFound = parsed.todayFound;
      prevFound = parsed.prevFound;
    }
  } catch (err) {
    console.warn("Source fetch warning:", err.message);
  }

  const prevOverrides = DATE_OVERRIDES[prev.iso] || {};
  const todayOverrides = DATE_OVERRIDES[today.iso] || {};

  const records = Array.isArray(existing.records)
    ? existing.records.filter((r) => Array.isArray(r)).map((r) => [...r])
    : [];

  const prevExisting =
    records.find((r) => Number(String(r[0] || "").replace(/\D/g, "")) === prev.dayNum) || [
      prev.dd, "52", "65", "69", "30", "42", "91"
    ];

  const prevRow = [
    prev.dd,
    prevOverrides.SHALIMAR_KING || prevExisting[1] || "52",
    pickAutoValue("FARIDABAD", prevFound, prevOverrides, prevExisting[2] || "XX"),
    prevOverrides.SUPER_GHAZIABAD || prevExisting[3] || "69",
    pickAutoValue("GHAZIABAD", prevFound, prevOverrides, prevExisting[4] || "XX"),
    pickAutoValue("GALI", prevFound, prevOverrides, prevExisting[5] || "XX"),
    pickAutoValue("DESAWAR", prevFound, prevOverrides, prevExisting[6] || "XX")
  ];

  // आज की रो शुरुआत में सभी गेम्स में "XX" — सिर्फ़ नया वैध नंबर आने पर ही अपडेट होगी
  const todayRow = [today.dd, "XX", "XX", "XX", "XX", "XX", "XX"];

  const nextGames = GAME_DEFS.map((def, idx) => {
    const col = idx + 1;
    const isManual = MANUAL_KEYS.has(def.key);
    const prevVal =
      prevRow[col] && isValidResultToken(prevRow[col])
        ? prevRow[col]
        : prevMap.get(def.key) || "XX";

    if (isManual) {
      const existingManualToday = normalizeToken(todayMap.get(def.key));
      // अगर आज की तारीख़ का नया मैनुअल नंबर है और कल वाले (prev) जैसा नहीं है, तभी नया मानें
      const hasNewManualToday =
        isValidResultToken(existingManualToday) && existingManualToday !== prevVal;

      const liveToday = hasNewManualToday ? existingManualToday : "XX";
      todayRow[col] = hasNewManualToday ? existingManualToday : "XX";

      return {
        key: def.key,
        name: def.name,
        time: formatTime(def.minutes),
        prev: prevVal,
        today: liveToday
      };
    }

    const scrapedToday = pickAutoValue(def.key, todayFound, todayOverrides, "XX");
    const hasNewToday = isValidResultToken(scrapedToday);

    // लाइव बोर्ड और 27 वाली रो दोनों सीधे लिंक: नया नंबर आया तो वही, वरना "XX"
    const liveToday = hasNewToday ? scrapedToday : "XX";
    if (SYNC_AUTO_TO_RECORDS) {
      todayRow[col] = hasNewToday ? scrapedToday : "XX";
    }

    return {
      key: def.key,
      name: def.name,
      time: formatTime(def.minutes),
      prev: prevVal,
      today: liveToday
    };
  });

  const filteredRecords = records.filter(
    (r) =>
      ![today.dayNum, prev.dayNum].includes(
        Number(String(r[0] || "").replace(/\D/g, ""))
      )
  );

  if (SYNC_AUTO_TO_RECORDS) {
    filteredRecords.push(prevRow, todayRow);
  }

  filteredRecords.sort(
    (a, b) =>
      Number(String(a[0]).replace(/\D/g, "")) -
      Number(String(b[0]).replace(/\D/g, ""))
  );

  const output = {
    ...existing,
    date: today.iso,
    live: nextGames.map((g) => ({ ...g })),
    games: nextGames.map((g) => ({ ...g })),
    results: nextGames.map((g) => ({ ...g })),
    records: filteredRecords,
    _meta: {
      ...(existing._meta || {}),
      lastSyncedAt: new Date().toISOString(),
      prevDate: prev.iso,
      resetBeforeMinutes: RESET_BEFORE_MINUTES,
      recordsLinkedToLive: true
    }
  };

  await fs.writeFile(RESULTS_PATH, JSON.stringify(output, null, 2) + "\n", "utf8");
  console.log("Synced", today.iso, { prevRow, todayRow });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
