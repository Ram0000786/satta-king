import fs from "node:fs/promises";
import path from "node:path";

const CHARTS_DIR = path.resolve("data/charts");
const RESULTS_PATH = path.resolve("results.json");

const START_YEAR = 2025;
const END_YEAR = 2026;
const END_MONTH = 12;

function isTwoDigit(val) {
  return /^\d{2}$/.test(String(val ?? "").trim());
}

function daysInMonth(year, month) {
  return new Date(year, month, 0).getDate();
}

async function backfillChartsWithoutRandom() {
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
        if (parsed && Array.isArray(parsed.records)) data = parsed;
      } catch {
        // नई फ़ाइल बनेगी
      }

      const byDay = new Map();
      for (const r of data.records) {
        if (!Array.isArray(r)) continue;
        const dNum = Number(String(r[0] || "").replace(/\D/g, ""));
        if (dNum >= 1 && dNum <= totalDays) byDay.set(dNum, [...r]);
      }

      const nextRecords = [];
      for (let d = 1; d <= totalDays; d++) {
        const dd = String(d).padStart(2, "0");
        const old = byDay.get(d) || [dd, "XX", "XX", "XX", "XX", "XX", "XX"];
        nextRecords.push([
          dd,
          isTwoDigit(old[1]) ? old[1] : "XX",
          isTwoDigit(old[2]) ? old[2] : "XX",
          isTwoDigit(old[3]) ? old[3] : "XX",
          isTwoDigit(old[4]) ? old[4] : "XX",
          isTwoDigit(old[5]) ? old[5] : "XX",
          isTwoDigit(old[6]) ? old[6] : "XX"
        ]);
      }

      data.month = ym;
      data.records = nextRecords;
      await fs.writeFile(filePath, JSON.stringify(data, null, 2) + "\n", "utf8");
    }
  }
  console.log("Done: preserved real values only, no random numbers.");
}

async function main() {
  await backfillChartsWithoutRandom();
  // results.json को भी बिना random के सिर्फ़ verify करें
  try {
    await fs.access(RESULTS_PATH);
  } catch {
    // ignore
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
