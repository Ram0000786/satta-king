const html = await res.text();
if (!res.ok || html.includes("__cf_chl") || html.includes("searchParams")) {
  console.log("Blocked or JS challenge received; skipping sync.");
  process.exit(0);
}
