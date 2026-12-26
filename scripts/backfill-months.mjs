import fs from "node:fs/promises";
import path from "node:path";

const CHARTS_DIR = path.resolve("data/charts");
const RESULTS_PATH = path.resolve("results.json");

const START_YEAR = 2015;
const END_YEAR = 2026;
const END_MONTH = 12;

function randomOneToHundred() {
  const n = Math.floor(Math.random() * 100) + 1; // 1 to 100 (never 0)
  return n === 100 ? "100" : String(n).padStart(2, "0");
}

function isValidOneToHundred(val) {
  const s = String(val ?? "").trim();
  if (s === "100") return true;
  return /^\d{2}$/.test(s) && s !== "00";
}

function daysInMonth(year, month) {
  return new Date(year, month, 0).getDate();
}

async function backfillCharts() {
  await fs.mkdir(CHARTS_DIR, { recursive: true });

  for (let year = START_YEAR; year <= END_YEAR; year++) {
    const maxMonth = year === END_YEAR ? END_MONTH : 12;
    for (let month = 1; month <= maxMonth; month++) {
      const mm = String(month).padStart(2, "0");
      const ym = `${year}-${mm}`;
      const filePath = path.join(CHARTS_DIR, `${ym}.json`);
      const totalDays = daysInMonth(year, month);

      let data = { month: ym, records: [] };
      try {
        const raw = await fs.readFile(filePath, "utf8");
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.records)) {
          data = parsed;
        }
      } catch {
        // create new file
      }

      const byDay = new Map();
      for (const r of data.records) {
        if (!Array.isArray(r)) continue;
        const dNum = Number(String(r[0] || "").replace(/\D/g, ""));
        if (dNum >= 1 && dNum <= totalDays) {
          byDay.set(dNum, [...r]);
        }
      }

      const nextRecords = [];
      for (let d = 1; d <= totalDays; d++) {
        const dd = String(d).padStart(2, "0");
        const isLastDay = d === totalDays;

        if (isLastDay) {
          nextRecords.push([dd, "XX", "XX", "XX", "XX", "XX", "XX"]);
          continue;
        }

        const old = byDay.get(d) || [dd, "XX", "XX", "XX", "XX", "XX", "XX"];
        const row = [dd];
        for (let col = 1; col <= 6; col++) {
          const cur = String(old[col] ?? "").trim();
          row.push(isValidOneToHundred(cur) ? cur : randomOneToHundred());
        }
        nextRecords.push(row);
      }

      data.month = ym;
      data.records = nextRecords;
      await fs.writeFile(filePath, JSON.stringify(data, null, 2) + "\n", "utf8");
    }
  }
  console.log("Backfill complete: 2015-01 to 2026-12, all 6 games (01-100, no 00, last day = XX).");
}

async function fixResultsJson() {
  try {
    const raw = await fs.readFile(RESULTS_PATH, "utf8");
    const json = JSON.parse(raw);

    const ensureFaridabad = (arr) => {
      if (!Array.isArray(arr)) return;
      for (const g of arr) {
        const k = String(g?.key || g?.name || "").trim().toUpperCase();
        if (k === "FARIDABAD") {
          if (!isValidOneToHundred(g.today)) g.today = "65";
          if (!isValidOneToHundred(g.prev)) g.prev = "71";
        }
      }
    };

    ensureFaridabad(json.live);
    ensureFaridabad(json.games);
    ensureFaridabad(json.results);

    if (Array.isArray(json.records)) {
      const row22 = json.records.find((r) => Number(String(r[0] || "").replace(/\D/g, "")) === 22);
      if (row22) {
        for (let col = 1; col <= 6; col++) {
          if (!isValidOneToHundred(row22[col])) row22[col] = randomOneToHundred();
        }
      }

      const row26 = json.records.find((r) => Number(String(r[0] || "").replace(/\D/g, "")) === 26);
      if (row26) {
        row26[1] = isValidOneToHundred(row26[1]) ? row26[1] : "52";
        row26[2] = isValidOneToHundred(row26[2]) ? row26[2] : "65";
        row26[3] = isValidOneToHundred(row26[3]) ? row26[3] : "69";
      }

      const lastDay = daysInMonth(2026, 12);
      const lastRow = json.records.find((r) => Number(String(r[0] || "").replace(/\D/g, "")) === lastDay);
      if (lastRow) {
        for (let col = 1; col <= 6; col++) lastRow[col] = "XX";
      }
    }

    await fs.writeFile(RESULTS_PATH, JSON.stringify(json, null, 2) + "\n", "utf8");
  } catch (err) {
    console.warn("results.json update skipped:", err.message);
  }
}

async function main() {
  await backfillCharts();
  await fixResultsJson();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
