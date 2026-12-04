# KrishiLens Nepal

KrishiLens Nepal is an agriculture market intelligence and decision-support platform for farmers, traders, and agricultural planners.

It combines daily wholesale market prices from AMPIS with historical market analysis, crop recommendations, market comparison tools, and Nepali/English localization.

## Features

- Daily wholesale prices across Nepal's major agricultural markets
- AMPIS live price ingestion
- Market and commodity comparison
- Commodity detail pages with recent price trends
- Crop recommendations based on:
  - District
  - Irrigation status
  - Nepali planting month
  - Historical market trends
- Nepali and English language switching
- Admin dashboard for:
  - Commodity image management
  - Manual reference price benchmarks
  - Daily price overrides
- Protected admin routes with HTTP-only session authentication
- Responsive mobile and desktop interface

## Technology

- Next.js App Router
- React and TypeScript
- Drizzle ORM
- Neon PostgreSQL
- Tailwind CSS
- Recharts
- GitHub Actions
- AMPIS data source

## Requirements

- Node.js 20 or newer
- npm
- Neon PostgreSQL database

## Local setup

1. Clone the repository:

   ```bash
   git clone https://github.com/Anuj-Dhungana/krishilense.git
   cd krishilense
   ```

2. Install dependencies:

   ```bash
   npm install
   ```

3. Create a local environment file:

   ```bash
   copy .env.example .env.local
   ```

   On macOS or Linux:

   ```bash
   cp .env.example .env.local
   ```

4. Configure the values in `.env.local`.

5. Start the development server:

   ```bash
   npm run dev
   ```

   Open [http://localhost:3000](http://localhost:3000).

## Environment variables

See [.env.example](./.env.example) for the complete list.

Required database variables:

```env
DATABASE_URL=your_neon_pooler_connection_string
DATABASE_URL_UNPOOLED=your_neon_direct_connection_string
```

Admin authentication variables:

```env
ADMIN_USERNAME=admin
ADMIN_PASSWORD=your-strong-admin-password
ADMIN_SESSION_SECRET=your-random-32-character-secret-key
```

Never commit `.env`, `.env.local`, database URLs, passwords, or session secrets.

## Application routes

| Route | Purpose |
|---|---|
| `/` | Daily market prices |
| `/plan` | Crop recommendation planner |
| `/compare` | Market price comparison |
| `/commodity/[code]` | Commodity details and price trends |
| `/methodology` | Methodology and data sources |
| `/admin/login` | Admin login |
| `/admin` | Protected admin dashboard |

## Admin API routes

| Endpoint | Purpose |
|---|---|
| `POST /api/admin/login` | Create an admin session |
| `POST /api/admin/logout` | Clear the admin session |
| `GET /api/admin/commodities` | List commodities |
| `PATCH /api/admin/commodities` | Update a commodity image URL |
| `GET /api/admin/prices` | Load markets, commodities, and today's prices |
| `POST /api/admin/prices` | Post or update a reference benchmark |

Admin API routes are protected by [src/proxy.ts](./src/proxy.ts) and route-level session/origin guards.

## Price ingestion

The active live ingestion script is:

```bash
npm run ingest:live
```

It fetches date-filtered prices from AMPIS and upserts market/commodity/date records without deleting unrelated benchmark prices.

The legacy ingestion command is:

```bash
npm run ingest:daily
```

Use the live AMPIS command for current government market prices.

## Automated updates

[.github/workflows/daily-update.yml](./.github/workflows/daily-update.yml) runs automatically twice each day:

- 10:00 AM Nepal time — `04:15 UTC`
- 1:00 PM Nepal time — `07:15 UTC`

It can also be started manually with GitHub Actions.

Configure these GitHub repository secrets:

- `DATABASE_URL`
- `DATABASE_URL_UNPOOLED`

## Database migrations

The Drizzle schema is defined in [src/db/schema.ts](./src/db/schema.ts). SQL migrations are stored in [drizzle/](./drizzle/).

After changing the schema, review the generated migration before applying it to production.

## Validation commands & local testing

Run the full quality gate locally before opening a pull request:

```bash
npm run lint
npx tsc --noEmit
npm test
npm run build
```

All tests in [tests/](./tests/) run offline using isolated test data and in-memory doubles—they do not require production secrets, live AMPIS access, or a connection to Neon PostgreSQL.

- [tests/ingestion.test.ts](./tests/ingestion.test.ts): AMPIS HTML parser edge cases, sanitizer validation, source-observation linkage, quarantine behavior, idempotency, partial/complete failures, and historical price preservation.
- [tests/recommendations.test.ts](./tests/recommendations.test.ts): Regional market selection, fallback transparency, multi-calendar/cultivation-system evaluation, Zod input validation, and missing baseline handling.
- [tests/admin-security.test.ts](./tests/admin-security.test.ts): Route-level/proxy authorization, HMAC session expiration & logout revocation, brute-force login rate limiting, URL/price Zod validation, and cross-origin blocking.

## Continuous Integration (CI)

Every pull request targeting `main` and every push to `main` runs [.github/workflows/ci.yml](./.github/workflows/ci.yml) on Ubuntu with Node.js 20, npm dependency caching, Next.js build caching, minimal `contents: read` permissions, and isolated CI-only environment variables (no production secrets or database migrations).

### CI checks

1. `npm ci` — Reproducible dependency install from `package-lock.json`.
2. `npm run lint` — ESLint checks (`eslint-config-next` + TypeScript rules).
3. `npx tsc --noEmit` — Strict TypeScript type checking across `src/`, `scripts/`, and `tests/`.
4. `npm test` — Offline automated test suite (`tests/*.test.ts`).
5. `npm run build` — Full Next.js production compilation.

### Understanding a failed CI run

Open the failed job in the **Actions** tab on GitHub and expand the failing step:

- **Run ESLint (`npm run lint`)**: Fix unused variables, React hook lint errors, or Next.js lint violations reported with file and line numbers. Run `npm run lint` locally to reproduce.
- **Run TypeScript typecheck (`npx tsc --noEmit`)**: Fix type mismatches or missing properties in the reported `.ts`/`.tsx` files.
- **Run automated tests (`npm test`)**: Review the failing assertion name in `tests/*.test.ts`; run `npm test` locally (or `npx tsx --test tests/<file>.test.ts` for a single file).
- **Run Next.js production build (`npm run build`)**: Indicates a bundling, Server/Client boundary, or static-generation error. Note that on Windows, if Turbopack hits a local CSS worker spawn issue, `npx next build --webpack` can be used as a local fallback check, while CI verifies the default `npm run build` on Linux.

## Project structure

```text
src/
  app/              Next.js pages and API route handlers
  components/       Shared navigation and site components
  db/               Drizzle database client and schema
  lib/              Translations, authentication, icons, and ingestion helpers
scripts/            Data ingestion and database utilities
drizzle/            Database migration files
public/             Static images and assets
.github/workflows/  Automated AMPIS ingestion workflow
```

## Data sources

Market prices are sourced from the Agriculture Market Price Information System (AMPIS). The application also references historical market data, the Kalimati Board, and Agriculture Information and Training Centre (AITC) methodology where applicable.
