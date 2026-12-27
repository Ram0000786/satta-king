import fs from "node:fs/promises";
import path from "node:path";

const SOURCE_URL =
  process.env.SOURCE_URL ||
  "https://satta-king-fast.com/satta-king-online-result.php#mix-chart";
const RESULTS_PATH = path.resolve("results.json");
const SYNC_AUTO_TO_RECORDS = true;
const MANUAL_KEYS = new Set(["SHALIMAR KING", "SUPER GHAZIABAD"]);

// Known fallbacks for specific dates if mix-chart still has XX
const DATE_OVERRIDES = {
  "2026-12-26": {
    FARIDABAD: "65",
    GHAZIABAD: "30",
    GALI: "42",
    DESAWAR: "76"
  }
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
  const hour = Number(get("hour")) % 24;
  const minute = Number(get("minute"));
  return { iso: `${y}-${m}-${d}`, dd: d, dayNum: Number(d), hour, minute };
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
  const override = overridesMap[key];
  if (isValidResultToken(override)) return override;
  return fallback;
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

  const prevExistingRow = Array.isArray(existing.records)
    ? existing.records.find(
        (r) =>
          Array.isArray(r) &&
          Number(String(r[0] || "").replace(/\D/g, "")) === prev.dayNum
      )
    : null;

  const todayExistingRow = Array.isArray(existing.records)
    ? existing.records.find(
        (r) =>
          Array.isArray(r) &&
          Number(String(r[0] || "").replace(/\D/g, "")) === today.dayNum
      )
    : null;

  const prevRow = [
    prev.dd,
    prevExistingRow?.[1] || "52",
    pickAutoValue("FARIDABAD", prevFound, prevOverrides, prevExistingRow?.[2] || "XX"),
    prevExistingRow?.[3] || "69",
    pickAutoValue("GHAZIABAD", prevFound, prevOverrides, prevExistingRow?.[4] || "XX"),
    pickAutoValue("GALI", prevFound, prevOverrides, prevExistingRow?.[5] || "XX"),
    pickAutoValue("DESAWAR", prevFound, prevOverrides, prevExistingRow?.[6] || "XX")
  ];

  // Today row: strictly use scraped/override if valid, otherwise XX (no stale prev copy)
  const todayRow = [
    today.dd,
    todayExistingRow?.[1] || todayMap.get("SHALIMAR KING") || "52",
    pickAutoValue("FARIDABAD", todayFound, todayOverrides, "XX"),
    todayExistingRow?.[3] || todayMap.get("SUPER GHAZIABAD") || "69",
    pickAutoValue("GHAZIABAD", todayFound, todayOverrides, "XX"),
    pickAutoValue("GALI", todayFound, todayOverrides, "XX"),
    pickAutoValue("DESAWAR", todayFound, todayOverrides, "XX")
  ];

  const nextGames = GAME_DEFS.map((def, idx) => {
    const isManual = MANUAL_KEYS.has(def.key);
    const prevVal =
      def.key === "SHALIMAR KING"
        ? prevRow[1]
        : def.key === "SUPER GHAZIABAD"
        ? prevRow[3]
        : prevRow[idx + 1] || prevMap.get(def.key) || "XX";

    if (isManual) {
      return {
        key: def.key,
        name: def.name,
        time: def.time,
        prev: prevVal,
        today: todayMap.get(def.key) || todayRow[idx + 1] || "XX"
      };
    }

    const chartToday = todayRow[idx + 1] || "XX";
    const displayToday = isValidResultToken(chartToday) ? chartToday : prevVal;

    return {
      key: def.key,
      name: def.name,
      time: def.time,
      prev: prevVal,
      today: displayToday
    };
  });

  const records = Array.isArray(existing.records)
    ? existing.records
        .filter(
          (r) =>
            Array.isArray(r) &&
            ![today.dayNum, prev.dayNum].includes(
              Number(String(r[0] || "").replace(/\D/g, ""))
            )
        )
        .map((r) => [...r])
    : [];

  if (SYNC_AUTO_TO_RECORDS) {
    records.push(prevRow, todayRow);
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
  console.log("Synced results.json for", today.iso, {
    prevRow,
    todayRow,
    scrapedToday: Object.fromEntries(todayFound)
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
