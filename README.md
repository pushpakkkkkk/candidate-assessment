# Candidate Assessment

A small website for running multiple-choice tests for candidates.

- **Admin**: create tests (from a built-in question set, an uploaded PDF, or by hand), edit questions and correct answers, add candidates, see results, download a CSV report (opens in Excel), and print a per-candidate answer sheet.
- **Candidate**: logs in with email + access code, takes a timed test (answers save as they click), submits. The test submits itself when time runs out.

## Deploy on Netlify

The site runs as one Netlify Function (`netlify/functions/app.mjs`, built by `npm run build`) and stores data in **Netlify Database** (Postgres). The database is created automatically on the first deploy because `@netlify/database` is a dependency; the tables come from `netlify/database/migrations/`.

1. In Netlify: **Add new project → Import an existing project → GitHub** and pick this repository. Leave the build settings as they are (they come from `netlify.toml`).
2. **Before the first deploy**, set environment variables under *Project configuration → Environment variables*:
   - `ADMIN_USER` — admin username (default `admin`)
   - `ADMIN_PASSWORD` — admin password (default `admin123` — don't leave the default on a public site)

   These are only used to create the admin account the first time; after that, change the password from the site's *Password* page.
3. Deploy. Candidates use the site's root URL; admins go to `/admin`.

Every push to the main branch redeploys the site. Netlify Database requires a credit-based Netlify plan.

## Run it locally

Needs Node.js 22.13 or newer. Locally the site uses a SQLite file (`data/assessment.db`), so there's nothing else to install.

```
npm install
npm start
```

- Candidates: http://localhost:3000/
- Admin: http://localhost:3000/admin — first login `admin` / `admin123` (or `ADMIN_USER` / `ADMIN_PASSWORD` if set before the first start).

Set `DATABASE_URL` to a Postgres connection string to use Postgres locally instead of SQLite. Use `PORT` to change the port.

## Workflow

1. Admin → **New test** → choose *India (Domestic)* or *International* (or upload a PDF) → set duration.
2. **Candidates** tab → add people (one at a time, or paste `Name, Email, Phone` lines). Each gets an access code.
3. Send each candidate the site link, their email and their code.
4. **Results** tab → scores, category breakdown (IQ / EQ / Situational / Behavioural), click a name for each answer, **Download report** for a spreadsheet.

## Question sets

`question-sets/india.json` (25 questions) and `question-sets/international.json` (28) were extracted from the two PDFs. The PDFs didn't include an answer key, so the correct answers are suggested ones — review them under the test's **Questions** tab. Changing an answer re-scores every candidate automatically.

To add another built-in set, put a JSON file of the same shape in `question-sets/` and list it in `question-sets/index.js`.

## PDF upload format

```
Section heading (optional)
Q1. Question text…
IQ                       (optional category: IQ, EQ, Situational, Behavioural)
A. option
B. option
C. option
D. option
Answer: B                (optional)
```

Questions without an answer are flagged so the admin can set them with one click. Uploads are limited to 4 MB.

## Project layout

- `src/app.js` — the Express app (shared by local server and Netlify function)
- `functions-src/server.mjs` → `build.mjs` → `dist/server.mjs` — Netlify's build (`npm run build`) bundles the app and its packages into one file, which `netlify/functions/app.mjs` serves
- `src/admin.js`, `src/candidate.js` — pages and actions
- `src/db.js`, `src/schema.js` — database (Postgres on Netlify, SQLite locally)
- `netlify/database/migrations/` — Postgres tables (keep in sync with `src/schema.js`)
- `server.js` — local server
