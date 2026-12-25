name: Backfill Monthly Charts (2015-2026)

on:
  workflow_dispatch:

permissions:
  contents: write

jobs:
  backfill:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '20'
      - run: |
          if [ -f package.json ]; then
            npm install
          else
            npm install --no-save cheerio
          fi
      - run: node scripts/backfill-months.mjs
      - run: |
          if [ -n "$(git status --porcelain data/charts)" ]; then
            git config user.name "github-actions[bot]"
            git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
            git add data/charts
            git commit -m "Backfill monthly charts 2015-2026"
            git pull --rebase origin main
            git push
          fi
