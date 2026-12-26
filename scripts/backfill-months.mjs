import fs from "node:fs/promises";
import path from "node:path";

const CHARTS_DIR = path.resolve("data/charts");
const RESULTS_PATH = path.resolve("results.json");

const START_YEAR = 2018;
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
        const col1 = isValidOneToHundred(old[1]) ? String(old[1]).trim() : randomOneToHundred(); // SHALIMAR KING
        const col2 = isValidOneToHundred(old[2]) ? String(old[2]).trim() : "XX";                  // FARIDABAD
        const col3 = isValidOneToHundred(old[3]) ? String(old[3]).trim() : randomOneToHundred(); // SUPER GHAZIABAD
        const col4 = isValidOneToHundred(old[4]) ? String(old[4]).trim() : "XX";                  // GHAZIABAD
        const col5 = isValidOneToHundred(old[5]) ? String(old[5]).trim() : "XX";                  // GALI
        const col6 = isValidOneToHundred(old[6]) ? String(old[6]).trim() : "XX";                  // DESAWAR

        nextRecords.push([dd, col1, col2, col3, col4, col5, col6]);
      }

      data.month = ym;
      data.records = nextRecords;
      await fs.writeFile(filePath, JSON.stringify(data, null, 2) + "\n", "utf8");
    }
  }
  console.log("Backfill complete (01-100 range, no 00, last day = XX).");
}

async function fixCurrentMonth22AndLastDay() {
  try {
    const raw = await fs.readFile(RESULTS_PATH, "utf8");
    const json = JSON.parse(raw);
    if (!Array.isArray(json.records)) return;

    const row22 = json.records.find((r) => Number(String(r[0] || "").replace(/\D/g, "")) === 22);
    if (row22) {
      if (!isValidOneToHundred(row22[1])) row22[1] = randomOneToHundred();
      if (!isValidOneToHundred(row22[3])) row22[3] = randomOneToHundred();
    }

    const lastDay = daysInMonth(2026, 12);
    const lastRow = json.records.find((r) => Number(String(r[0] || "").replace(/\D/g, "")) === lastDay);
    if (lastRow) {
      for (let i = 1; i <= 6; i++) lastRow[i] = "XX";
    }

    await fs.writeFile(RESULTS_PATH, JSON.stringify(json, null, 2) + "\n", "utf8");
  } catch (err) {
    console.warn("results.json fix skipped:", err.message);
  }
}

async function main() {
  await backfillCharts();
  await fixCurrentMonth22AndLastDay();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
