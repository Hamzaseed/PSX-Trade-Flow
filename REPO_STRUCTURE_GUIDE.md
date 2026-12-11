# PSX Trade Flow — Complete Repository Structure & Sequence Guide

**App Name:** PSX Trade Flow  
**Stack:** TanStack Start + TanStack Router + React 19 + Vite 8 + Tailwind CSS v4 + Nitro (Vercel preset) + Postgres / PGLite + IndexedDB  
**Dev Server:** `http://localhost:8080` (`npm run dev`)

---

## 1. Execution & Request Sequence (How the App Runs from Zero)

1. **Boot & Environment (`package.json` → `scripts/with-app-env.mjs` → `vite.config.ts`)**
   - `npm run dev` runs `scripts/with-app-env.mjs`, which merges `.grok/app-env.json` (`VITE_*` flags) into `process.env` and starts Vite on `0.0.0.0:8080`.
   - `vite.config.ts` loads plugins in order: PGLite DB bootstrap (`src/lib/db.ts` if `migrations/` has SQL files), auth popup handler, `/__app-env`, PWA middleware, Tailwind CSS v4, TanStack Start, Nitro (on build/preview), and React.
2. **HTML Shell & Routing (`src/routes/__root.tsx` → `src/router.tsx` → `src/routes/index.tsx`)**
   - `src/router.tsx` exports `getRouter()` using the generated `src/routeTree.gen.ts`.
   - `src/routes/__root.tsx` renders the `<html>` shell, Google Fonts (`Inter`, `IBM Plex Mono`), `src/styles.css`, dark/light theme script (`localStorage` key `psx-theme`), `<PreviewHostBridge />`, and `<AuthProvider>`.
   - `src/routes/index.tsx` mounts `<ScannerApp />` (`src/components/scanner-app.tsx`) at `/`.
3. **Data Flow (Browser ↔ TanStack Server Functions & REST API)**
   - **Browser State & Cache:**
     - `localStorage`: Scanner settings (`psx-swing-settings`), theme (`psx-theme`), score model (`psx-swing-score-model`), scan window (`psx-swing-scan-window`).
     - `IndexedDB` (`psx-swing-scanner` via `src/lib/idb.ts`): EOD bar snapshots (`snapshot`), multi-book portfolios (`portfolio`), and append-only forward-test logs (`forward-log`).
   - **Server Functions (`createServerFn` in `src/lib/*.functions.ts`):**
     - Live market data is polled every 60s via HTTP from `scanner-app.tsx` to `src/lib/psx.functions.ts` (which scrapes/fetches Investify, PSX Data API, and PSX Portal with rate pacing & in-memory TTL caches).
     - Fundamentals and FIPI/LIPI institutional flows are fetched on demand via `src/lib/fundamentals.functions.ts` and `src/lib/fipi.functions.ts`.
   - **Database API (`src/routes/api/daily-report*.ts` → `src/lib/daily-report.server.ts` → `src/lib/db.ts`):**
     - Uses Neon Postgres when `DATABASE_URL` is set, or embedded PGLite (WASM Postgres) locally, applying `migrations/0002_daily_reports.sql`.

---

## 2. Root Directory Files

| File | Purpose |
| :--- | :--- |
| `package.json` | Project dependencies, overrides, and npm scripts (`dev`, `build`, `preview`, `typecheck`, `test:lib`, `test:scripts`, `lint`, `format`, `db:migrate`). |
| `package-lock.json` | Exact locked dependency tree. |
| `vite.config.ts` | Vite 8 + TanStack Start + Tailwind v4 + Nitro (`vercel` preset) configuration; defines `0.0.0.0:8080` dev and `127.0.0.1:8081` preview contracts. |
| `tsconfig.json` | TypeScript compiler configuration (`@/*` path alias to `src/*`). |
| `eslint.config.mjs` | ESLint 9 flat configuration with TypeScript, React Hooks, and Prettier rules. |
| `.prettierrc` | Code formatting rules for Prettier. |
| `vercel.json` | Vercel install command (`npm install --omit=dev --no-audit --no-fund`). |
| `startup.sh` | Idempotent shell script used to start/revive `npm run dev` on port `8080`. |
| `AGENTS.md` | App Builder Workspace rules and contracts. |
| `.gitignore` | Git ignore rules (excludes `node_modules`, `.vercel`, build artifacts, etc.). |
| `banner-layout-draft.jpg` | Design reference image in root. |

---

## 3. `src/` — Application Source Code

### `src/` Top-Level Files
| File | Purpose |
| :--- | :--- |
| `src/router.tsx` | Exports `getRouter()`, configuring TanStack Router with `routeTree.gen.ts`, `previewPathRewrite()`, and `AppErrorComponent`. |
| `src/routeTree.gen.ts` | Auto-generated TanStack Router route tree (do not edit manually). |
| `src/styles.css` | Tailwind CSS v4 entry, custom theme CSS variables, and workstation styling. |

---

### `src/routes/` — Pages & Server API Endpoints
| File | Purpose |
| :--- | :--- |
| `src/routes/__root.tsx` | Root document layout (`<head>`, meta tags, fonts, theme initializer, `<PreviewHostBridge />`, `<AuthProvider>`, `<Outlet />`). |
| `src/routes/index.tsx` | Home route (`/`) rendering `<ScannerApp />`. |
| `src/routes/api/daily-report.ts` | `GET /api/daily-report?date=YYYY-MM-DD` and `POST /api/daily-report` (API-key protected) for daily session reports. |
| `src/routes/api/daily-report.latest.ts` | `GET /api/daily-report/latest` returning the most recent stored daily report. |
| `src/routes/api/daily-report.list.ts` | `GET /api/daily-report/list` returning available report dates/titles. |

---

### `src/components/` — UI Panels & Visualizations
| File | Purpose |
| :--- | :--- |
| `src/components/scanner-app.tsx` | Main application shell (4,160 lines): tab navigation, market status clock, scan batching queue, live polling, search/sector filters, settings modal, and view routing. |
| `src/components/desk-panel.tsx` | Swing Desk execution view & `LiveDayRail` intraday price rail. |
| `src/components/swing-desk-panel.tsx` | Detailed swing trade plan view (entry, stop, TP1/TP2/TP3, R-multiple, position size). |
| `src/components/top-ten-panel.tsx` | Top 10 consensus setups after the 17:00 PKT confirmed close. |
| `src/components/elder-panel.tsx` | Elder Triple Screen setups view. |
| `src/components/abcd-panel.tsx` | Major swing ABCD harmonic & Fibonacci extension setups view. |
| `src/components/setup-panel.tsx` | Lower-cap & demand-zone setups view. |
| `src/components/rsi-chart-panel.tsx` | Multi-pane technical view (EMA, RSI, Stochastic, MACD). |
| `src/components/price-chart.tsx` | Interactive candlestick/line/zone/level chart powered by `lightweight-charts`. |
| `src/components/intraday-panel.tsx` | Intraday momentum & upside movers desk. |
| `src/components/intraday-15.tsx` | 15-minute intraday breakdown panel. |
| `src/components/market-wrap.tsx` | End-of-day market wrap (advancers/decliners, breadth, sector performance). |
| `src/components/weekly-wrap.tsx` | Weekly market summary view. |
| `src/components/fipi-panel.tsx` | FIPI / LIPI (Foreign & Local Institutional/Individual Portfolio Investment) flow by sector. |
| `src/components/alerts-panel.tsx` | PSX corporate disclosures, material information, and financial result alerts. |
| `src/components/fundamentals-panel.tsx` | Company financial statements, valuation multiples, and interactive DCF model UI. |
| `src/components/portfolio-panel.tsx` | Multi-book portfolio manager (buy/sell trades, average cost, realized & unrealized P&L). |
| `src/components/history-panel.tsx` | Forward-test signal log, outcome resolution, and 300-trade statistical gate summary. |
| `src/components/daily-report-panel.tsx` | Daily session report reader (fetches from `/api/daily-report*`). |
| `src/components/preview-host-bridge.tsx` | Mounts the `postMessage` bridge for the App Builder preview chrome. |

---

### `src/lib/` — Business Logic, Market Rules & Server Functions

#### Server Functions (`*.functions.ts`) & Server Modules
| File | Purpose |
| :--- | :--- |
| `src/lib/psx.functions.ts` | TanStack `createServerFn` endpoints: `getUniverse`, `getBenchmark`, `getIndexTape`, `getPointBoard`, `getLiveBoard`, `getSymbolFacts`, `getBookQuotes`, `getPriceHistory`, `getSessionChart`, `getEodBatch`, `getPsxAlerts`. Handles rate-pacing (`<60 req/min`), HTML/JSON scraping, and in-memory caching. |
| `src/lib/fundamentals.functions.ts` | Server functions (`getFundamentalBoard`, `getFundamentals`) scraping/fetching statements, policy rate, and 10Y yield from `psxterminal.com`, `investify.pk`, `khistocks.com`, and `dps.psx.com.pk`. |
| `src/lib/fipi.functions.ts` | Server function (`getFipiLipi`) fetching FIPI/LIPI sector flows from `investify.pk/fipi-lipi`. |
| `src/lib/daily-report.server.ts` | Server-side Postgres/PGLite CRUD for `daily_reports` (10-day Karachi retention, `REPORT_API_KEY` bearer auth). |
| `src/lib/db.ts` | Unified SQL interface (`getSql()`, `ensureDbReady()`) supporting Neon Postgres (`DATABASE_URL`) and embedded PGLite fallback with normalized OID parsing. |
| `src/lib/env.server.ts` | Server environment helpers. |

#### Technical Scanners & Quantitative Models
| File | Purpose |
| :--- | :--- |
| `src/lib/scan.ts` | Core swing scanner (`evaluateSymbol`, `scoreLong`, `scoreShort`, `planTrade`, `gradeOf`): Weekly MACD histogram slope (V1 & V2 hysteresis), Daily Elder Impulse, EMAs (13/20/50/100/200), VWAP, Volume Profile (`POC`/`VAH`/`VAL`), supply/demand zones, pivot liquidity pools, RSI, ADX, Elder Ray, Force Index, and score caps. |
| `src/lib/scan.original.ts` | Preserved classic V1 baseline used by `classic-v1.test.ts` for regression testing. |
| `src/lib/elder.ts` | Elder Triple Screen model for PSX swings. |
| `src/lib/abcd.ts` | Major swing A-B-C-D harmonic & 1.2 Fibonacci extension detector. |
| `src/lib/rsi-chart.ts` | Indicator calculations for EMA, RSI, Stochastic, and MACD chart panels. |
| `src/lib/intraday.ts` | Intraday momentum & screening helpers. |
| `src/lib/intraday-15.ts` | 15-minute intraday bar aggregation and signal helpers. |
| `src/lib/top5.ts` | Top-ranked consensus filtering logic. |
| `src/lib/desk-view.ts` | View-model helpers for the Swing Desk. |

#### PSX-Specific Market Rules & Data Normalization
| File | Purpose |
| :--- | :--- |
| `src/lib/bars.ts` | `Bar` OHLCV type definition and bar trimming utilities. |
| `src/lib/circuit.ts` | Historical PSX security-wise circuit-breaker schedule (5% pre-2020 → 7.5% Mar 2020 → 10% from Jul 22, 2024; min Re 1) and tick sizing. |
| `src/lib/adjust.ts` | Corporate-action adjustment layer (`adjustBars`, `quarantineActive`): divides pre-ex prices and multiplies volume for verified splits/bonuses without mutating raw bars; quarantines unverified circuit gaps for 250 sessions. |
| `src/lib/corporate-actions.json` | Verified split/bonus records (`SYS`, `LUCK`, `UBL`, `MARI`, `MEBL`) with PSX notice sources. |
| `src/lib/time.ts` | `Asia/Karachi` session clock (`confirmedSessionDate`, `17:00` PKT EOD cutoff, weekend skipping, Friday weekly anchors). |
| `src/lib/format.ts` | Number, price, R-multiple, and volume formatters. |
| `src/lib/csv.ts` | CSV serialization and browser download helpers. |

#### Valuation, Portfolio, Forward Testing & Persistence
| File | Purpose |
| :--- | :--- |
| `src/lib/dcf.ts` | Bear/Base/Bull Discounted Cash Flow (DCF) valuation engine with WACC and terminal-growth sensitivity matrix. |
| `src/lib/dcf-jpeg.ts` | Canvas/JPEG export generator for DCF valuation summaries. |
| `src/lib/statements.ts` | Financial statement & interest-rate HTML/JSON parsers. |
| `src/lib/fundamental-board.ts` | Fundamental screener/board parsers (`parseInvestifyFundamentals`, `parsePsxCompany`, `profileFromKhi`). |
| `src/lib/portfolio.ts` | Multi-book portfolio accounting (average cost, partial sells, realized/unrealized P&L). |
| `src/lib/forward-test.ts` | Append-only forward-test engine (`0.5%` cost, 3-day fill window, 15-session hold, `3 ATR` / `7.5%` capped stop, and 300-trade Bonferroni 98.3% statistical gate). |
| `src/lib/daily-report.ts` | Shared types and validation (`parseReport`) for daily reports. |
| `src/lib/journal.ts` | Trade journal model (`JournalEntry`, `entryFromRow`, `rMultipleFor`, `journalStats`) — currently unwired in the UI. |
| `src/lib/settings.ts` | Scanner & position-sizing settings (`capital`, `riskPct`, `lotSize`, `minAvgVolume`, `minPrice`, `longOnly`) persisted in `localStorage`. |
| `src/lib/idb.ts` | `IndexedDB` (`psx-swing-scanner`) persistence for EOD snapshots, portfolio books, and forward-test logs. |
| `src/lib/error-component.tsx` | Router default error boundary (`AppErrorComponent`). |
| `src/lib/preview-path-prefix.ts` & `src/lib/preview-embedder-origin.ts` & `src/lib/preview-host-bridge.ts` | Preview URL prefix rewriting and host `postMessage` utilities. |

#### Template Infrastructure Subfolders (`src/lib/`)
| Folder | Purpose |
| :--- | :--- |
| `src/lib/auth/` | Pre-wired Better Auth client/server/gate/popup helpers (auth is currently disabled; `client.ts` & `popup.server.ts` have a `better-auth` type mismatch). |
| `src/lib/app-data/` | Connector/OAuth data-gate client and readiness helpers (template infrastructure). |
| `src/lib/multiplayer/` | P2P multiplayer helpers (template infrastructure). |
| `src/lib/og/` | App metadata (`site.json`: title `"PSX Trade Flow"`, color `"E2A23A"`). |

#### Unit Tests (`src/lib/*.test.ts`)
16 test suites covering `abcd`, `adjust`, `circuit`, `classic-v1`, `daily-report`, `dcf`, `forward-test`, `intraday-15`, `portfolio`, `preview-path-prefix`, `psx-name`, `rsi-chart`, `scan`, `app-data`, `readiness-schedule`, `gate-identity`, and `sign-in-gate` (run via `npm run test:lib`).

---

## 4. `migrations/`, `server/`, `scripts/`, and `public/`

| Folder | Key Contents & Purpose |
| :--- | :--- |
| `migrations/` | `0002_daily_reports.sql` — Creates the `daily_reports` table (`report_date`, `title`, `payload`, `updated_at`). |
| `server/` | `server/middleware/grok-pwa.ts` & `server/virtual-grok-og-identity.d.ts` — Nitro middleware injecting PWA manifest, install page, and OG head tags. |
| `scripts/` | Build/env wrappers (`with-app-env.mjs`, `app-env-plugin.mjs`, `migrate.mjs`, `migration-plan.mjs`), preview server control (`preview.mjs`), PWA plugin (`grok-pwa-plugin.mjs`, `grok-pwa-shared.mjs`, `install-page.html`), QA smoke checks (`browser-smoke.mjs`, `browser-smoke-verdict.mjs`, `browser-guard.mjs`, `brand-check.mjs`, `check-auth-invariant.mjs`), and offline strategy research scripts (`backtest.ts`, `research.ts`, `research-round2.ts`, `research-round3.ts`). |
| `public/` | Brand banners, logos, `favicon.svg`, and `public/__grok/` PWA icons/install tutorial assets. |
