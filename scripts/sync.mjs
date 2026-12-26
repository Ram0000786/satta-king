import fs from "node:fs/promises";
import path from "node:path";

const SOURCE_URL = process.env.SOURCE_URL || "https://satta-king-fast.com/";
const RESULTS_PATH = path.resolve("results.json");
const SYNC_AUTO_TO_RECORDS = false;
const MANUAL_KEYS = new Set(["SHALIMAR KING", "SUPER GHAZIABAD"]);

const GAME_DEFS = [
  { key: "SHALIMAR KING", name: "SHALIMAR KING", time: "05:00 PM", aliases: ["SHALIMAR KING"] },
  { key: "FARIDABAD", name: "FARIDABAD", time: "06:00 PM", aliases: ["FARIDABAD"] },
  { key: "SUPER GHAZIABAD", name: "SUPER GHAZIABAD", time: "08:10 PM", aliases: ["SUPER GHAZIABAD"] },
  { key: "GHAZIABAD", name: "GHAZIABAD", time: "10:00 PM", aliases: ["GHAZIABAD"] },
  { key: "GALI", name: "GALI", time: "11:25 PM", aliases: ["GALI"] },
  { key: "DESAWAR", name: "DESAWAR", time: "05:00 AM", aliases: ["DESAWAR", "DISAWAR"] }
];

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
  if (/^-{2,}$/.test(s)) return "--";
  if (/^X{1,2}$/.test(s)) return "XX";
  if (/^\d{1,2}$/.test(s)) return s.padStart(2, "0");
  return "XX";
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

function parseSourceText(text) {
  const found = new Map();
  for (const def of GAME_DEFS) {
    for (const alias of def.aliases) {
      const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(
        `\\b${escaped}\\b[^\\dX-]{0,60}?(\\d{1,2}|X{1,2}|-{2,})\\s+(?:at\\s+\\d{1,2}:\\d{2}\\s*(?:AM|PM)\\s*)?(\\d{1,2}|X{1,2}|-{2,})`,
        "i"
      );
      const m = text.match(re);
      if (m) {
        found.set(def.key, {
          prev: normalizeToken(m[1]),
          today: normalizeToken(m[2])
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
      scraped = parseSourceText(stripTags(html));
    }
  } catch (err) {
    console.warn("Source fetch warning:", err.message);
  }

  const nextGames = GAME_DEFS.map((def) => {
    const s = scraped.get(def.key);
    const isManual = MANUAL_KEYS.has(def.key);
    const prevVal = prevMap.get(def.key) || (s ? s.prev : "XX");
    const todayVal = isManual
      ? (todayMap.get(def.key) || "XX")
      : (s ? s.today : (todayMap.get(def.key) || "XX"));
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
      if (!MANUAL_KEYS.has(g.key)) {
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
