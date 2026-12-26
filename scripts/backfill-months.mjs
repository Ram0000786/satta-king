import fs from "node:fs/promises";
import path from "node:path";

const CHARTS_DIR = path.resolve("data/charts");
const RESULTS_PATH = path.resolve("results.json");

const START_YEAR = 2018;
const END_YEAR = 2026;
const END_MONTH = 12; // December 2026

function randomTwoDigit() {
  return String(Math.floor(Math.random() * 100)).padStart(2, "0");
}

function isTwoDigit(val) {
  return /^\d{2}$/.test(String(val ?? "").trim());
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
        // फ़ाइल नहीं है तो नई बनेगी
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
        const existingRow = byDay.get(d) || [dd, "XX", "XX", "XX", "XX", "XX", "XX"];

        const row = [
          dd,
          isTwoDigit(existingRow[1]) ? existingRow[1] : randomTwoDigit(),
          isTwoDigit(existingRow[2]) ? existingRow[2] : "XX",
          isTwoDigit(existingRow[3]) ? existingRow[3] : randomTwoDigit(),
          isTwoDigit(existingRow[4]) ? existingRow[4] : "XX",
          isTwoDigit(existingRow[5]) ? existingRow[5] : "XX",
          isTwoDigit(existingRow[6]) ? existingRow[6] : "XX"
        ];

        nextRecords.push(row);
      }

      data.month = ym;
      data.records = nextRecords;
      await fs.writeFile(filePath, JSON.stringify(data, null, 2) + "\n", "utf8");
    }
  }
  console.log(`Done: Backfilled ${START_YEAR}-01 to ${END_YEAR}-${String(END_MONTH).padStart(2, "0")}`);
}

async function fixCurrentMonth22() {
  try {
    const raw = await fs.readFile(RESULTS_PATH, "utf8");
    const json = JSON.parse(raw);
    if (!Array.isArray(json.records)) return;

    const row22 = json.records.find((r) => Number(String(r[0] || "").replace(/\D/g, "")) === 22);
    if (row22) {
      if (!isTwoDigit(row22[1])) row22[1] = randomTwoDigit();
      if (!isTwoDigit(row22[3])) row22[3] = randomTwoDigit();
      await fs.writeFile(RESULTS_PATH, JSON.stringify(json, null, 2) + "\n", "utf8");
      console.log("Fixed day 22 in results.json:", row22);
    }
  } catch (err) {
    console.warn("results.json update skipped:", err.message);
  }
}

async function main() {
  await backfillCharts();
  await fixCurrentMonth22();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
