# CM Outreach Insights Dashboard

A dashboard for visualizing CM Outreach Activities in Gujarat, built with Next.js, Recharts, and Leaflet maps.

## Tech Stack

- **Framework:** Next.js 15 (App Router)
- **Styling:** Tailwind CSS + shadcn/ui
- **Charts:** Recharts
- **Maps:** Leaflet + React-Leaflet
- **Data:** local Excel file (`exceljs`)
- **Deployment:** Vercel

## Getting Started

```bash
npm install
npm run dev
```

The app runs at [http://localhost:4000](http://localhost:4000).

## Environment Variables

The dashboard needs no environment variables.

## Data

The dashboard reads `data/cm_visits.xlsx` (sheet `Data`, one row per event). It previously read from Google Sheets. The workbook's historical rows cite the news reports and official releases used to compile them. See the `Notes` sheet for column conventions.

Run the updater from the project directory with Node.js 18.17 or later and the project's dependencies installed.

```bash
npm run update:data
```

The command starts one day before the latest event in the workbook. It appends new releases in the existing column format, checks for duplicates, and tries to fill empty `Image Link` cells using the cited articles and matching releases. The dashboard loads the photo URLs through its image proxy. Photos may be unavailable where a publisher removed an article, blocks requests, or has no suitable image. [Gujarat CMO news archive](https://cmogujarat.gov.in/en/news)

Event types and locations are inferred from the releases. Where available, coordinates reuse a workbook venue or an approximate district point. Fields without enough source information are left blank. The archive covers the events published by the CMO and may lag behind other reporting.

- `npm run update:data -- --dry-run` previews changes without writing the workbook.
- `npm run update:data -- --since YYYY-MM-DD` starts from an earlier date to catch late or missed releases.
- `npm run update:data -- --images-only` retries missing photos without fetching new events.

If Excel has the workbook open, close it before running the updater. Use **Refresh** in the running dashboard to reload the workbook. For a hosted Vercel instance, redeploy with the updated workbook.

## Scripts

| Command | Description |
|---------|-------------|
| `npm run dev` | Start dev server |
| `npm run build` | Production build |
| `npm run start` | Start production server |
| `npm run lint` | Run linter |
| `npm run update:data` | Append new events and fill missing photo links |
