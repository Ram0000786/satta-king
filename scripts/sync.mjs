const BLOCKED_KEYS = new Set(["SUPER GHAZIABAD", "SHALIMAR KING"]);

const updateList = (arr) => {
  if (!Array.isArray(arr)) return;
  for (const item of arr) {
    const rawKey = String(item.key || item.name || "").trim().toUpperCase();
    if (BLOCKED_KEYS.has(rawKey)) continue; // kabhi touch mat karo

    if (AUTO_KEYS.includes(rawKey) && fetched.has(rawKey)) {
      const val = fetched.get(rawKey);
      if (item.today !== val) {
        item.today = val;
        changed = true;
      }
    }
  }
};

fs.writeFileSync(FILE_PATH, JSON.stringify(raw, null, 2) + "\n", "utf8");
console.log("Updated results.json");
