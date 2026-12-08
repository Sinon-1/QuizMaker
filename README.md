# Quiz Maker

A study quiz maker with AI question generation, your-own-questions mode, three study modes and live multiplayer lobbies. It runs on your computer (or a small server) and works on phones too.

## What's new in v2
- **Review before you start**: edit, replace, delete or add questions first.
- **Photos and scanned PDFs**: the AI reads them directly (no OCR step).
- **No-AI mode**: paste your own `Question / choices / Answer:` text.
- **Practice, Exam and Flashcard modes**, with spaced-repetition "Review due" for saved quizzes.
- **Smarter grading** for typed answers (typos, word order, alternate answers).
- **Corrected statement** shown when a true/false question is answered wrongly.
- **Long documents are covered end to end** (split into sections), with parallel generation, progress and cancel.
- **Resumenpm start
** an unfinished quiz after a refresh; **light and dark themes**; keyboard shortcuts (A–D, 1–4, T/F, Enter, Space) and swipe-to-next.
- **Share and back up**: print / PDF, CSV, flashcard CSV, JSON export and import.
- **Live quizzes**: pause, remove players, late join between questions, host plays along, streak bonus, answer-distribution bars, CSV results, rate limits.

## Requirements
- Node.js 18 or newer
- A Gemini API key from [Google AI Studio](https://aistudio.google.com/api-keys) (not needed for "My own Q&A" mode)

## Setup
1. Extract the project folder and open a terminal in it.
2. `npm install` (this also copies the PDF/DOCX libraries into `public/vendor` so they work offline; if that step is skipped the app loads them from a CDN instead).
3. Copy `.env.example` to `.env` and add your key:
   ```env
   GEMINI_API_KEY=your_gemini_api_key_here
   GEMINI_MODEL=gemini-3.5-flash-lite
   PORT=3000
   ```
4. `npm start`, then open `http://localhost:3000`.

> **Never share your `.env` file or zip it with the project.** If a key was ever shared, create a new one in Google AI Studio and delete the old one.

## Pasting your own questions (no AI)
```text
1. What is the powerhouse of the cell?
a) Nucleus
b) Mitochondria
c) Ribosome
d) Golgi
Answer: b
Explanation: Mitochondria make ATP.

2. True or false: The sun is a planet.
Answer: False
Explanation: It is a star.

3. Capital of France?
Answer: Paris | City of Light
```
Lettered choices make multiple choice, `True`/`False` make true or false, anything else is identification (extra accepted answers go after `|`).

## Hosting a live quiz
1. Open a quiz and tap **Host live** (from the review screen, the quiz, or the Saved list).
2. Share the room code, link or QR code. Players on the same Wi-Fi join under **Join live**.
3. Optionally tap **Play along as host**, choose the seconds per question and **Start quiz**.
4. Hosts can **Pause**, **Reveal answer now**, **Remove** a player, and download results as CSV at the end. New players can join between questions.

Scoring: 100 points for a correct answer, up to +100 for speed, plus a streak bonus (+10 per consecutive correct answer, max +50).

## Putting it online
You can deploy to Vercel with Supabase for database-backed saved quizzes and live rooms. The full step-by-step guide is in **`SUPABASE_VERCEL_SETUP.txt`**. In short:

1. Run `supabase/schema.sql` in your Supabase project's SQL Editor.
2. Add `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY` and (optionally) `LIBRARY_KEY` to your Vercel environment variables.
3. Deploy the repository; `vercel.json` and `api/index.js` are already included.
4. Open the Saved tab and use **Cloud sync** to load or share your quiz library.

Live rooms work on Vercel because the room state is stored in Supabase and the browser polls `GET /api/rooms/:code/state`. Locally, without Supabase, the app still uses in-memory rooms.

You can also run it anywhere Docker does:
```bash
docker build -t quizmaker .
docker run -p 3000:3000 -e GEMINI_API_KEY=your_key quizmaker
```
Behind a proxy or load balancer set `TRUST_PROXY=true` so rate limits see real visitor addresses. Every visitor uses *your* Gemini quota, so keep `GENERATE_PER_MINUTE` (default 30 per IP) low or put the app behind a login.

## Project structure
```text
QuizMaker/
├── public/
│   ├── index.html
│   ├── css/style.css
│   └── js/
│       ├── common.js     helpers: dialogs, toasts, lazy libraries, settings
│       ├── grade.js      typed-answer grading (shared with the server)
│       ├── parser.js     "paste your own Q&A" parser
│       ├── storage.js    saved quizzes, backups, in-progress quiz
│       ├── files.js      file / photo / scanned-PDF intake
│       ├── app.js        setup wizard, generation, library
│       ├── review.js     review & edit screen
│       ├── quiz.js       practice / exam / flashcards, results
│       ├── export.js     print sheet and CSV
│       └── live.js       live multiplayer client
├── scripts/vendor.js
├── lib/database.js   Supabase REST helpers
├── supabase/schema.sql
├── api/index.js      Vercel serverless entry point
├── vercel.json
├── server.js
├── Dockerfile
└── package.json
```

## Notes
- Saved quizzes also live in this browser's localStorage, and sync to Supabase when cloud sync is configured. Use **Export backup** for an extra copy.
- Live rooms are stored in Supabase when configured; without Supabase they are kept in server memory and restarting the server closes them.
- Free-tier limits and model names are controlled by Google and may change..
