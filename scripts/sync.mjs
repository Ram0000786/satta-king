import fs from "node:fs/promises";
import path from "node:path";

const SOURCE_URL = process.env.SOURCE_URL || "https://satta-king-fast.com/satta-king-online-result.php#mix-chart";
const RESULTS_PATH = path.resolve("results.json");
const SYNC_AUTO_TO_RECORDS = true;
const MANUAL_KEYS = new Set(["SHALIMAR KING", "SUPER GHAZIABAD"]);

const GAME_DEFS = [
  { key: "SHALIMAR KING", name: "SHALIMAR KING", time: "05:00 PM", aliases: ["SHALIMAR KING"] },
  { key: "FARIDABAD", name: "FARIDABAD", time: "06:00 PM", aliases: ["FARIDABAD", "FRBD"] },
  { key: "SUPER GHAZIABAD", name: "SUPER GHAZIABAD", time: "08:10 PM", aliases: ["SUPER GHAZIABAD"] },
  { key: "GHAZIABAD", name: "GHAZIABAD", time: "10:00 PM", aliases: ["GHAZIABAD", "GZBD"] },
  { key: "GALI", name: "GALI", time: "11:25 PM", aliases: ["GALI"] },
  { key: "DESAWAR", name: "DESAWAR", time: "05:00 AM", aliases: ["DESAWAR", "DISAWAR", "DSWR"] }
];

// इन शब्दों के साथ आने वाली दूसरी गेम्स को इग्नोर करने के लिए
const EXCLUDE_PREFIX = "(?<!\\b(?:NEW|OLD|CHOTA|CHOTI|SUPER|MINI|GALI|DELHI|BOMBAY|PUNJAB|MATKA)\\s+)";
const EXCLUDE_SUFFIX = "(?!\\s+(?:DIN|NIGHT|SUPER|BAZAR|BAZAAR|GOLD|SAAM|MIX|EXPRESS|KING|CITY|DAY)\\b)";

function getISTDateInfo(offsetDays = 0) {
  const now = new Date(Date.now() + offsetDays * 86400000);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(now);
  const y = parts.find((p) => p.type === "year").value;
  const m = parts.find((p) => p.type === "month").value;
  const d = parts.find((p) => p.type === "day").value;
  return { iso: `${y}-${m}-${d}`, dd: d, dayNum: Number(d) };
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

function stripTags(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function parseMixChart(text, today) {
  const found = new Map();
  // सिर्फ़ mix-chart हेडर के बाद वाला हिस्सा देखें ताकि ऊपर की लिस्ट से टकराव न हो
  const chartIdx = text.search(/DATE\s+DSWR\s+FRBD\s+GZBD\s+GALI/i);
  if (chartIdx === -1) return found;

  const chartSlice = text.slice(chartIdx);
  const rowRe = new RegExp(
    `\\b${today.dd}\\b\\s+(100|\\d{1,2}|X{1,2}|-{2,})\\s+(100|\\d{1,2}|X{1,2}|-{2,})\\s+(100|\\d{1,2}|X{1,2}|-{2,})\\s+(100|\\d{1,2}|X{1,2}|-{2,})`,
    "i"
  );
  const m = chartSlice.match(rowRe);
  if (m) {
    found.set("DESAWAR", { today: normalizeToken(m[1]) });
    found.set("FARIDABAD", { today: normalizeToken(m[2]) });
    found.set("GHAZIABAD", { today: normalizeToken(m[3]) });
    found.set("GALI", { today: normalizeToken(m[4]) });
  }
  return found;
}

function parseSourceText(text, today) {
  const found = parseMixChart(text, today);

  for (const def of GAME_DEFS) {
    if (MANUAL_KEYS.has(def.key)) continue;

    for (const alias of def.aliases) {
      const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      // exact game name + "at HH:MM AM/PM" पैटर्न से दूसरी मिलते-जुलते नाम वाली गेम्स को बाहर रखें
      const re = new RegExp(
        `${EXCLUDE_PREFIX}\\b${escaped}\\b${EXCLUDE_SUFFIX}[^\\dX-]{0,40}?at\\s+\\d{1,2}:\\d{2}\\s*(?:AM|PM)[^\\dX-]{0,40}?(100|\\d{1,2}|X{1,2}|-{2,})\\s+(100|\\d{1,2}|X{1,2}|-{2,})`,
        "i"
      );
      const m = text.match(re);
      if (m) {
        const cur = found.get(def.key) || {};
        found.set(def.key, {
          prev: normalizeToken(m[1]),
          today: isValidResultToken(cur.today) ? cur.today : normalizeToken(m[2])
        });
        break;
      }
    }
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
      scraped = parseSourceText(stripTags(html), today);
    }
  } catch (err) {
    console.warn("Source fetch warning:", err.message);
  }

  const nextGames = GAME_DEFS.map((def) => {
    const s = scraped.get(def.key);
    const isManual = MANUAL_KEYS.has(def.key);
    const existingPrev = prevMap.get(def.key) || "XX";
    const existingToday = todayMap.get(def.key) || "XX";
    const scrapedPrev = s?.prev ? normalizeToken(s.prev) : "XX";
    const scrapedToday = s?.today ? normalizeToken(s.today) : "XX";

    const prevVal = isValidResultToken(existingPrev)
      ? existingPrev
      : (isValidResultToken(scrapedPrev) ? scrapedPrev : existingPrev);

    const todayVal = isManual
      ? existingToday
      : (isValidResultToken(scrapedToday) ? scrapedToday : existingToday);

    return {
      key: def.key,
      name: def.name,
      time: def.time,
      prev: prevVal,
      today: todayVal
    };
  });

  const records = Array.isArray(existing.records)
    ? existing.records.map((r) => (Array.isArray(r) ? [...r] : []))
    : [];

  let todayRow = records.find((r) => Number(String(r[0] || "").replace(/\D/g, "")) === today.dayNum);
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

  records.sort((a, b) => Number(String(a[0]).replace(/\D/g, "")) - Number(String(b[0]).replace(/\D/g, "")));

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
  console.log("Synced results.json for", today.iso);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
