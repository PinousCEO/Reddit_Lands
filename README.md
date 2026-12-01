# Lands

**Every Reddit post is an island. Describe a building in one sentence, and it is built, opened and earning while you are away.**

Lands is a daily town-building and economy game for Reddit, made with Devvit Web. A post is one shared island. Anyone who opens it can claim land, have a building made from a sentence, and run it as a shop, a museum or a resort. Simulated residents live on the island around the clock: they leave their homes, walk to the places they fancy, buy, and pay. You come back the next day to see what your places earned, what kind of day it is, and who is ahead.

- App: `lands-game` (shown to players as **Lands**)
- Stack: Devvit Web, TypeScript, React, Three.js
- Data: Devvit Redis only. There is no external database and no external server.

## How a day goes

1. **Open the post.** The feed card shows the island's name, what kind of day it is, and what your places earned.
2. **Claim land.** Your first 25 tiles on an island are free.
3. **Describe something.** "A seaside café with a striped awning." The Studio designs it as a 3D model, checks its own work from four sides, and delivers it to the lot you marked. One small design a day is free.
4. **It opens by itself.** What it sells is read from your description. Its prices come from its size, its surroundings and how near a landmark stands.
5. **Residents do the rest.** They walk from their homes to the places they want, all day, whether or not you are online.
6. **Come back tomorrow.** Collect the daily gift, read the ledger, hire staff, change prices, build the next thing.

## Why it is a daily game

- **The island keeps living.** Trade is settled in 30-second steps from the last time anyone looked, so a shop earns overnight.
- **Every day is a different day.** Market day, festival, rain, holiday, ferry day: each island has its own calendar, announced a day ahead, and each changes what residents are after.
- **Yesterday matters today.** A place that drew a crowd yesterday brings new residents today. Homes bring residents too, and the shops beside them sell the most.
- **Shop grades.** Every guest served fills a shop's gauge, shown under its name with its stars. Only a full gauge lets the owner pay to move up a grade; each star draws more guests and holds more tips.
- **Tip jars.** Guests leave tips at every open shop. A coin floats over the roof; tap it to collect. A full jar takes no more, so there is something to do on the island every time you come back.
- **Three requests a day.** Every island day the residents ask each owner for three things: build something, and two targets for the day's trade (visitors, sales, profit, a busiest place, variety). They are the same three for everybody on the island, set a little above each owner's own yesterday, and paid in Coins when met, with a bonus for all three.
- **The island grows up.** Hamlet, Village, Town, Port, City, Capital: as the head count passes each mark the whole island levels up, requests pay more, and everybody who ran a place there when it happened collects a founders' grant.
- **A daily gift** that grows with consecutive days, and **one free Studio design** per player per UTC day.
- **A leaderboard that resets every day**: owners ranked by what their places cleared today, with medals on the roofs of the top three.
- **The island bulletin.** Once an island day the app rewrites one pinned comment on the post: the kind of day, the head count, the top owners and the best places, so the thread itself tells the story.

## Made for Reddit

- **One post, one island.** A moderator names a new island from the subreddit menu, and that name is the post's title.
- **Everybody builds on the same ground.** Land is owned plot by plot, and what a neighbour builds changes your trade: a landmark or a row of homes next door raises your prices and your footfall.
- **Players trade with each other**: designs in the market (the creator earns on every copy), plots of land, and whole buildings.
- **Guestbooks and mail.** Sign the guestbook of any plot or shop, or write to its owner privately.
- **Realtime.** Changes made by other players arrive as they happen.

## What the AI does, and what it does not

The model proposes; fixed rules decide.

- It turns a description into a small JSON design (volumes, roofs, details) that the game's own building kit renders. No images or meshes are downloaded.
- It looks at four renders of the finished model and sends it back for one revision if it does not match the description.
- It judges what a thing is used as (a ship-shaped resort is a resort) and reads what a business offers.
- It never sets a number. Prices, capacity, upkeep, visitors and income come from deterministic rules in `src/shared`, covered by unit tests. Paying never changes those numbers.
- Without an API key the game runs on a keyword stand-in, and says so on screen.

## Storage

All state lives in **Devvit Redis**, scoped to the subreddit where the app is installed: islands, land, businesses, wallets, designs, the market, guestbooks, mail and Studio jobs. Writes that move Coins or ownership go through compare-and-set transactions and per-island locks. The standalone development server uses the same code with an in-memory store.

## Payments

Studio designs cost **Gold**, a game currency separate from Coins. Players get some to start and one free design a day. Gold packs are sold for Reddit Gold through Devvit payments (`studio_gold_50`, `studio_gold_150`, `studio_gold_500`). Gold only pays for creating designs. It cannot be converted to Coins, traded, or cashed out, and nothing in the simulation depends on whether a design was paid for.

## Moderation

- Any player can report a design. A reported design is covered up for that player at once, and for everyone once it is hidden.
- Text typed by players is treated as data: it is length-limited, stripped of control characters, and never used as instructions.
- Island names and bulletins are plain text. The bulletin escapes Markdown in names and never writes `u/` mentions.
- Moderator menu items: **Discover a new island**, **Rename this island**, **Update island bulletin**, **Run game checks**.

## Fetch Domains

- `api.openai.com` — OpenAI Chat Completions with structured output. Used server-side for four things: turning a player's text into a building or object design (a small JSON blueprint rendered by the game's own kit), judging what kind of thing that text describes (a shop, a home, a landmark, a decoration), reviewing renders of the design against the text, and reading a player's description of their business into a list of offers. On an upgrade the app also asks the models endpoint once whether the configured model is reachable. No Reddit user data is sent: only the text the player typed for that request and renders of the model made from it.

## Run it

```bash
npm install
npm run dev          # http://127.0.0.1:5173/game.html (no Reddit account needed)
npm test             # unit and integration tests (Vitest)
npm run test:e2e     # browser tests (Playwright, Chrome)
npm run typecheck
npm run dev:reddit   # playtest on Reddit (requires `npm run login`)
npx devvit upload && npx devvit install <subreddit>
```

Requires Node 24+. The feed card is `/splash.html`. Useful queries in the standalone game: `?quality=low|medium|high`, `?post=<id>` for another island, `?user=<name>` for another player.

To use the real model on Reddit, set the key once: `npx devvit settings set openaiApiKey`.

## How it is built

| Layer | Where | What |
| --- | --- | --- |
| Rules | `src/shared` | Pure TypeScript: world editing, land, the economy simulation, pricing, design sanitizing. No DOM, no Three.js, no Devvit. |
| Server | `src/server` | Hono API on Devvit. Identity comes only from the platform context. Every request is re-validated. |
| Client | `src/client` | React HUD and a Three.js diorama renderer: blended terrain, water, wind, instanced buildings from blueprints. |

The renderer builds every model from code. The client makes no external requests.

## Testing

- 400 unit and integration tests, including a balance suite that simulates full days of trade.
- 95 browser tests that play the game in Chrome at phone, square and desktop sizes.
- On every upgrade the app runs a storage check and a two-player play check against the real Devvit Redis and logs the result. A moderator can run them from the menu too.

## More

`GAME_DESIGN.md`, `ARCHITECTURE.md`, `ART_DIRECTION.md`, `ECONOMY_RULES.md`, `AI_VALIDATION_SPEC.md`, `REDDIT_CONSTRAINTS.md`, `TASKS.md`, `TEST_REPORT.md`.
