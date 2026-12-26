import fs from "node:fs/promises";
import path from "node:path";

const SOURCE_URL =
  process.env.SOURCE_URL ||
  "https://satta-king-fast.com/satta-king-online-result.php#mix-chart";
const RESULTS_PATH = path.resolve("results.json");
const SYNC_AUTO_TO_RECORDS = true;
const MANUAL_KEYS = new Set(["SHALIMAR KING", "SUPER GHAZIABAD"]);

// IST draw minutes since midnight for auto-sync gating
const DRAW_TIME_MINUTES = {
  FARIDABAD: 18 * 60,        // 06:00 PM
  GHAZIABAD: 22 * 60,        // 10:00 PM
  GALI: 23 * 60 + 25,        // 11:25 PM
  DESAWAR: 5 * 60            // 05:00 AM
};

const GAME_DEFS = [
  { key: "SHALIMAR KING", name: "SHALIMAR KING", time: "05:00 PM" },
  { key: "FARIDABAD", name: "FARIDABAD", time: "06:00 PM" },
  { key: "SUPER GHAZIABAD", name: "SUPER GHAZIABAD", time: "08:10 PM" },
  { key: "GHAZIABAD", name: "GHAZIABAD", time: "10:00 PM" },
  { key: "GALI", name: "GALI", time: "11:25 PM" },
  { key: "DESAWAR", name: "DESAWAR", time: "05:00 AM" }
];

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
  const hh = Number(get("hour"));
  const mm = Number(get("minute"));
  return {
    iso: `${y}-${m}-${d}`,
    dd: d,
    dayNum: Number(d),
    minutesNow: hh * 60 + mm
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

function isDrawTimeReached(key, minutesNow) {
  const target = DRAW_TIME_MINUTES[key];
  if (typeof target !== "number") return false;
  if (key === "DESAWAR") {
    return minutesNow >= target || minutesNow >= 23 * 60 + 30;
  }
  return minutesNow >= target;
}

function cleanCell(html) {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function parseMixChartHtml(html, today) {
  const found = new Map();
  const trMatches = html.match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) || [];

  for (const tr of trMatches) {
    const tdMatches = [...tr.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(
      (m) => cleanCell(m[1])
    );
    if (tdMatches.length < 5) continue;

    const dayCell = tdMatches[0].replace(/\D/g, "");
    if (Number(dayCell) !== today.dayNum) continue;

    // Expected order in mix-chart: DATE, DSWR, FRBD, GZBD, GALI
    const dswr = normalizeToken(tdMatches[1]);
    const frbd = normalizeToken(tdMatches[2]);
    const gzbd = normalizeToken(tdMatches[3]);
    const gali = normalizeToken(tdMatches[4]);

    found.set("DESAWAR", dswr);
    found.set("FARIDABAD", frbd);
    found.set("GHAZIABAD", gzbd);
    found.set("GALI", gali);
    break;
  }

  return found;
}

async function main() {
  const today = getISTDateInfo(0);
  const prev = getISTDateInfo(-1);

  let existing = { date: today.iso, live: [], games: [], results: [], records: [] };
  try {
    const raw = await fs.readFile(RESULTS_PATH, "utf8");
    existing = JSON.parse(raw);
  } catch {
    // start fresh if missing
  }

  const prevMap = new Map();
  const todayMap = new Map();
  for (const section of [existing.games, existing.live, existing.results]) {
    if (!Array.isArray(section)) continue;
    for (const item of section) {
      const k = String(item.key || item.name || "").trim().toUpperCase();
      if (!k) continue;
      if (item.prev) prevMap.set(k, normalizeToken(item.prev));
      if (item.today) todayMap.set(k, normalizeToken(item.today));
    }
  }

  let scraped = new Map();
  try {
    const res = await fetch(SOURCE_URL, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; SattaChartSync/1.0)" }
    });
    if (res.ok) {
      const html = await res.text();
      scraped = parseMixChartHtml(html, today);
    }
  } catch (err) {
    console.warn("Source fetch warning:", err.message);
  }

  const nextGames = GAME_DEFS.map((def) => {
    const isManual = MANUAL_KEYS.has(def.key);
    const existingPrev = prevMap.get(def.key) || "XX";
    const existingToday = todayMap.get(def.key) || "XX";

    if (isManual) {
      return {
        key: def.key,
        name: def.name,
        time: def.time,
        prev: existingPrev,
        today: existingToday
      };
    }

    const scrapedToday = scraped.get(def.key) || "XX";
    const timeOk = isDrawTimeReached(def.key, today.minutesNow);
    const todayVal =
      timeOk && isValidResultToken(scrapedToday)
        ? scrapedToday
        : existingToday;

    return {
      key: def.key,
      name: def.name,
      time: def.time,
      prev: existingPrev,
      today: todayVal
    };
  });

  const records = Array.isArray(existing.records)
    ? existing.records.map((r) => (Array.isArray(r) ? [...r] : []))
    : [];

  let todayRow = records.find(
    (r) => Number(String(r[0] || "").replace(/\D/g, "")) === today.dayNum
  );
  if (!todayRow) {
    todayRow = [today.dd, "XX", "XX", "XX", "XX", "XX", "XX"];
    records.push(todayRow);
  }
  todayRow[0] = today.dd;

  if (SYNC_AUTO_TO_RECORDS) {
    nextGames.forEach((g, idx) => {
      if (!MANUAL_KEYS.has(g.key) && isValidResultToken(g.today)) {
        todayRow[idx + 1] = g.today;
      }
    });
  }

  records.sort(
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
    records,
    _meta: {
      ...(existing._meta || {}),
      lastSyncedAt: new Date().toISOString(),
      prevDate: prev.iso
    }
  };

  await fs.writeFile(RESULTS_PATH, JSON.stringify(output, null, 2) + "\n", "utf8");
  console.log("Synced results.json for", today.iso, Object.fromEntries(scraped));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
