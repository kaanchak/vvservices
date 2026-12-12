# VVServices — Jewellery Lead Generation Marketplace

VVServices connects jewellery buyers with manufacturers. Buyers submit a design (image upload or URL) with their requirements; jewellers receive matching leads in real time and respond with itemised quotes (gold weight, diamond carats, making charges, total price) that buyers can compare, accept, or dismiss.

## Tech Stack

| Layer | Technology |
| --- | --- |
| Frontend | React 19, Tailwind CSS 4, shadcn/ui, Vite |
| Backend | Node.js, Express 4, tRPC 11 |
| Real-time | Socket.io (WebSockets, path `/api/socket.io`) |
| Database | MySQL via Drizzle ORM (portable to SQLite, see below) |
| Auth | Email/password with scrypt hashing + JWT session cookies |
| Tests | Vitest (`pnpm test` / `npm test`) |

The entire codebase is standard, transparent Node.js — no proprietary services are required at runtime beyond a SQL database and S3-compatible storage for uploaded images (image-URL requests work without any storage service).

## Running Locally

```bash
npm install          # or pnpm install
# create a .env file with DATABASE_URL and JWT_SECRET
npm run db:push      # create tables (drizzle-kit)
node seed-demo.mjs   # seed demo accounts and sample data
npm run dev          # http://localhost:3000
```

Build for production with `npm run build` and start with `npm start`.

## Product URL estimates

A signed-in buyer can open **My Requests → New request → Paste URL**. The server extracts the retailer's details locally, then asks OpenAI for an indicative INR range. Buyers see the reference amount and the range separately. A quick submission runs the same estimator in the background. The estimate is saved with the existing request metadata. No schema migration is needed. Budgets, quote calculations, credits and payments are unchanged.

### Enable on the application server

1. Create a project key with API billing enabled at [OpenAI Platform](https://platform.openai.com/api-keys). Set an appropriate project budget and monitor usage.
2. Save the key as `OPENAI_API_KEY` in the **backend host's secret settings** or a local untracked `.env`. Never put the key in GitHub source, the browser, a chat, or a `VITE_` variable. Keep `JWT_SECRET` set to a private random value.
3. Build and restart the app with the updated environment. The default model is `gpt-5.4-mini`. Optional `OPENAI_ESTIMATE_MODEL` overrides it with a model supporting the Responses API, strict JSON schemas and reasoning effort `none`.
4. Test with a public jewellery page containing an explicit INR price. Confirm the displayed listing amount, estimate, editable budget and saved request. Removing the key and restarting disables AI estimates while retaining ordinary URL extraction.

### What the estimate means

- A recognized listing price anchors the range. Foreign prices require a cached exchange rate. Otherwise the estimator can use explicit gold purity and net weight, the cached 24K rate, and diamond carats when relevant. Rate snapshots must be under 48 hours old. The illustrative ₹50,000/ct diamond assumption matches the quote forms and is shown whenever used. It does not grade diamonds.
- The model receives selected product text, specifications and the INR reference. The application omits the URL field, images, account, notes and budget. It calls OpenAI directly with `store: false`. Existing image storage and other Manus integrations remain separate.
- Missing evidence, a blocked page, a refusal, failed validation, timeout or exhausted limit leaves manual requests available. This is a budgeting aid. A jeweller must verify the materials and final price.
- Each server process permits 10 distinct AI calls per buyer and 100 total per rolling minute. Overlapping requests for the same buyer, link and reference reuse the result for one minute. Multiple replicas have separate limits.
- Tests in `server/productEstimate.test.ts` mock the provider and need no API credentials.

## Exporting to GitHub

The project is a self-contained repository. Export it from the Manus Management UI (Settings → GitHub) or push manually: `git remote add origin <your-repo-url> && git push -u origin main`. The `.gitignore` already excludes `node_modules`, build output, and `.env` files. After cloning on any machine, the standard flow applies: `npm install`, create a `.env` with `DATABASE_URL` and `JWT_SECRET`, `npm run db:push`, `node seed-demo.mjs`, then `npm run dev`. No proprietary services are required — point `DATABASE_URL` at any MySQL instance (or SQLite, see below).

## Demo Accounts

| Role | Email | Password |
| --- | --- | --- |
| Buyer | user@demo.com | demo123 |
| Jeweller | jeweller@demo.com | demo123 |
| Admin | admin@vvservices.com | admin123 |

## Database Portability (SQLite)

All queries go through Drizzle ORM, so the storage engine is swappable. To run on SQLite instead of MySQL:

1. Install the driver: `npm install better-sqlite3`.
2. In `drizzle/schema.ts`, switch imports from `drizzle-orm/mysql-core` to `drizzle-orm/sqlite-core` (`mysqlTable` → `sqliteTable`, `mysqlEnum` → `text` with a check, `timestamp` → `integer({ mode: "timestamp" })`).
3. In `server/db.ts`, replace `drizzle-orm/mysql2` with `drizzle-orm/better-sqlite3` and set `DATABASE_URL=file:./vvservices.db`.
4. Update `drizzle.config.ts` dialect to `sqlite` and re-run `npm run db:push`.

No application logic changes are required — routers, auth, and Socket.io are database-agnostic.

## Project Structure

```
client/src/pages/      Landing, Login, Signup, BuyerDashboard, BuyerQuotes,
                       JewellerDashboard, JewellerQuotes, AdminPanel
client/src/hooks/      useAccount (auth state), useSocket (realtime)
server/routers.ts      tRPC procedures (account, requests, quotes, waitlist, admin)
server/accountAuth.ts  Password hashing + JWT session cookies
server/realtime.ts     Socket.io rooms and event emitters
server/db.ts           Drizzle query helpers
drizzle/schema.ts      Database schema (accounts, requests, quotes, waitlist)
seed-demo.mjs          Demo data seeder
```

## Real-time Event Model

Socket.io rooms are joined automatically from the session cookie on connect. A new buyer request is emitted to `jewellers:{category}` rooms so only matching jewellers see the lead instantly; a new quote is emitted to the buyer's private `buyer:{id}` room; accept/dismiss decisions are emitted to the jeweller's `jeweller:{id}` room; and the `admins` room receives counter updates for the live dashboard.
