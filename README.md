# Saints Service {#agent-console}

A floating AI assistant panel you can drop onto **any web page** — no extension, no install, no build step. It's one self\-contained JavaScript file you paste into the browser console (or run as a bookmarklet), plus an optional Cloudflare Worker that proxies API calls.

The panel reads the page you're on, answers questions about it, explains quiz questions, takes notes, plays music, browses, and — when you need a break — ships with seventeen playable games.

* * *

## Tour {#tour}

Every screenshot below comes from the current build on a demo page, with demo accounts and example AI answers. Click any image for full size.

|  |  |
| --- | --- |
| <img src="docs/screenshots/welcome.png" alt="Welcome" width="420"><br>**Welcome** | <img src="docs/screenshots/page-insights.png" alt="Page Insights" width="420"><br>**Page Insights** |
| <img src="docs/screenshots/ask-ai.png" alt="Ask AI" width="420"><br>**Ask AI** | <img src="docs/screenshots/chat.png" alt="Chat" width="420"><br>**Chat** |
| <img src="docs/screenshots/study.png" alt="Study" width="420"><br>**Study** | <img src="docs/screenshots/notes.png" alt="Notes" width="420"><br>**Notes** |
| <img src="docs/screenshots/humanize.png" alt="Humanize" width="420"><br>**Humanize** | <img src="docs/screenshots/grammar.png" alt="Grammar" width="420"><br>**Grammar** |
| <img src="docs/screenshots/saved.png" alt="Saved" width="420"><br>**Saved** | <img src="docs/screenshots/music.png" alt="Music" width="420"><br>**Music** |
| <img src="docs/screenshots/proxy.png" alt="Proxy" width="420"><br>**Proxy** | <img src="docs/screenshots/games.png" alt="Games" width="420"><br>**Games** |
| <img src="docs/screenshots/eaglercraft.png" alt="Eaglercraft" width="420"><br>**Eaglercraft** |  |
| <img src="docs/screenshots/selection-bubble.png" alt="Selection assistant" width="420"><br>**Selection assistant** | <img src="docs/screenshots/selection-explain.png" alt="Selection answer" width="420"><br>**Selection answer** |
| <img src="docs/screenshots/selection-more.png" alt="Selection tools menu" width="420"><br>**Selection tools menu** | <img src="docs/screenshots/settings-selection.png" alt="Selection assistant settings" width="420"><br>**Selection assistant settings** |
| <img src="docs/screenshots/settings-overview.png" alt="Settings" width="420"><br>**Settings** | <img src="docs/screenshots/settings-theme.png" alt="Themes" width="420"><br>**Themes** |
| <img src="docs/screenshots/settings-memory.png" alt="Memory" width="420"><br>**Memory** | <img src="docs/screenshots/settings-version-history.png" alt="Version history" width="420"><br>**Version history** |
| <img src="docs/screenshots/admin-overview.png" alt="Admin overview" width="420"><br>**Admin overview** | <img src="docs/screenshots/admin-users.png" alt="Admin users" width="420"><br>**Admin users** |
| <img src="docs/screenshots/admin-ai.png" alt="Admin AI & usage" width="420"><br>**Admin AI & usage** | <img src="docs/screenshots/admin-security.png" alt="Admin security" width="420"><br>**Admin security** |
| <img src="docs/screenshots/admin-danger.png" alt="Admin danger zone" width="420"><br>**Admin danger zone** | <img src="docs/screenshots/admin-palette.png" alt="Admin command palette" width="420"><br>**Admin command palette** |
| <img src="docs/screenshots/sign-in.png" alt="Sign in" width="420"><br>**Sign in** | <img src="docs/screenshots/version-history.png" alt="Per-tab version history" width="420"><br>**Per-tab version history** |

* * *

## Quick start {#quick-start}

1. Open any web page.
2. Open DevTools → Console (`F12`, or `Cmd`/`Ctrl` \+ `Shift` \+ `J`).
3. Paste and run:

```js
fetch('https://raw.githubusercontent.com/viztrrx/work-service/main/script.js')
  .then(r => r.text())
  .then(eval)
```

The panel appears in the corner. Drag it anywhere; minimize it and it flies to the bottom\-right as a small button that's still draggable. Running the snippet again toggles the panel instead of injecting a second copy.

The first time you use an AI feature it asks for an API key. Keys live in that site's `localStorage` and never leave your browser except in the request to the provider.

### Make it a bookmarklet {#make-it-a-bookmarklet}

Create a new bookmark and use this as the URL, so it's one click on any page:

```
javascript:fetch('https://raw.githubusercontent.com/viztrrx/work-service/main/script.js').then(r=>r.text()).then(eval)
```

A DevTools **Snippet** (Sources → Snippets) works too, and survives navigation better than retyping the fetch.

### As a file on your computer (offline file) {#offline-file}

Like an offline Eaglercraft file, the whole console can be one `.html` file you open from disk, with no website underneath.

**Get it:** open the Worker's address (`https://donnajbe.viztrrx.workers.dev/`). The download of `saints-service.html` starts by itself the moment the page opens (there's a link too, in case the browser holds it back). The Worker builds the file on the spot from the current `script.js` (the same one `/console/` uses, or `CONSOLE_SCRIPT_URL`), so it's always the newest version.

**Or build it yourself:**

```bash
npm run build:offline
```

That writes `build/saints-service.html` (about 6 MB, with `script.js`, the dev tools and the Proxy tab's local engine inside it). Either way, double-click it or drag it into Chrome. It opens full screen and talks to the live Worker over the internet like the injected console does: sign-in, Ask AI, chat, messages, music, games and the rest all work, and so do WebSockets. Sign-ins and settings are kept in the browser's storage for local files, so you stay signed in when you reopen it.

- **Dev tools (⋮):** the ⋮ at the top right of the console's header opens [Eruda](https://github.com/liriliri/eruda), browser dev tools like Chrome's: Console (logs from the start, and JavaScript you type, run with Execute), Elements, Network, Resources, Sources, Info and Snippets. Press ⋮ again to close it; it also works while the console is fullscreen. It's bundled in the file (no download from a CDN), only in the offline file. To update it, bump `eruda` in `package.json`, `npm install`, then `npm run build:devtools` (writes `web/devtools.generated.js`).
- **Updating:** the file knows its version, and asks the Worker (`/download/version`) 5 seconds after it opens, every 15 minutes and when you come back to it. When a newer one is out, a line under the header says so, with **Update now** (also on the sign-in screen, so an old file can be updated before signing in). That button gets the new file from the Worker with `fetch` (the Worker answers with CORS headers, since a file's origin is `null`) and saves it: Chrome and Edge ask where once (pick this file to replace it, then press **Reload**); other browsers, and computers that don't allow saving over it, download it, and you open the new one. No page opens and no link is followed. **×** puts it off until tomorrow. In the admin shell, `update` does the same. Files downloaded before this feature don't know their version: download those once by hand.

  ![The line an old file shows, with Update now](docs/screenshots/20-terminal/04-file-update.png)
- **What a file can't do:** phone-style push alerts (they need the installed app at `/console/`), and Page Insights has no website to read (paste the text into Ask AI instead).
- **If the AI refuses with an origin error:** a page opened from disk sends `Origin: null`. If you filled in the admin access controls' **Allowed Origins** field (it limits `/v1/*`), add `null` to the list; blank allows any.
- For testing against a local Worker: `node scripts/build-offline.mjs --worker http://127.0.0.1:8787 --out my.html`.

### On iPhone and iPad (Eruda) {#on-iphone-and-ipad}

iOS **Smart Punctuation** turns the `'` you type into a curly `‘`, which JavaScript can't read. The console then shows `SyntaxError: Invalid character '\u2018'` before `script.js` is even downloaded. Use this version, whose backticks iOS leaves alone:

```js
fetch(`https://raw.githubusercontent.com/viztrrx/work-service/main/script.js`).then(r=>r.text()).then(eval)
```

Pasting the command also works; the problem only happens when it's typed. You can also turn off **Settings → General → Keyboard → Smart Punctuation**.

* * *

## Music without keys {#music}

The Music tab needs no YouTube key and no sign-in:

- **Search** looks in the shared library and on [Audius](https://audius.co),
  a free music platform whose public API needs no key or account. Results
  play full songs, streamed through your Worker (`/music/...`), so listeners
  only ever talk to your Worker. Audius is mostly independent artists; big
  label releases usually aren't there.
- **Shared** is a library everyone can play. You and your admins add songs
  with **Add songs** (MP3, M4A, AAC, OGG, WAV, FLAC or WebM, up to 25 MB
  each); "Artist - Title.mp3" file names fill in the artist and title. Files
  go to the Worker's R2 bucket under `music/` (about 9.5 GB in total, inside
  R2's free tier). Only upload music you have the rights to share.
- **My music** is each person's own songs. Anyone signed in taps **Upload
  songs** and picks files from their computer (same formats, 25 MB each, up
  to 50 songs / 300 MB per person, 30 uploads a day). They're saved to the
  person's account, so they're there on any device after signing in. Play
  one and tap 💬 on the now-playing bar to share it in chat: everyone in the
  room gets a ▶ Play card that streams it from your Worker. Deleting a song
  removes it for everyone it was shared with. Shared library and personal uploads together stay
  under the same ~9.5 GB R2 limit.
- **Playlists** (everyone signed in, in the app or the console on any website):
  paste a Spotify or Apple Music playlist or album link and get every song's
  official YouTube video, in order, organized by playlist and saved to your
  account. Each song has a **YouTube ↗** link and ▶ to play it in the
  console; **Copy all links** copies the playlist as a numbered list, and
  **Play all on YouTube** opens the first 50 as a YouTube queue. Songs with
  no clear official video get a YouTube search link instead. Nothing is
  downloaded: these are links to YouTube.
  - Finding the videos uses the YouTube Data API with **your key as a
    Cloudflare secret** (never in the code or the browser): Cloudflare →
    Workers & Pages → `donnajbe` → Settings → Variables and Secrets → **Add**
    → Type **Secret**, name `YOUTUBE_API_KEY`, value your key → Deploy. Only
    the Worker uses it, only for Playlists, and it never reaches anyone's
    browser.
  - The key is used only when it has to be: a song is searched once, and the
    answer is kept for everyone (60 days; 7 for "no clear video"), so the same
    song in another playlist or for anyone else costs nothing, and opening
    saved playlists never searches. A free key covers about 100 new songs a
    day for everyone together; the rest are found the next day. So one person
    can't use it all up, each person, **admins included**, gets **10 new
    songs a day** (songs someone already found don't count), and the card
    shows "New songs left today: 7 of 10". Only you have no limit. Change the
    number in **Admin → Moderation → Playlists limit** (0–500; only you can).
    Without the key every song gets a YouTube search link.
  - Spotify playlists are read from Spotify's public embed page, which shows
    the first 100 songs. For longer playlists, add `SPOTIFY_CLIENT_ID` and
    `SPOTIFY_CLIENT_SECRET` (a free app at developer.spotify.com) as Worker
    secrets. Apple Music playlists are read from their public page.
  - Up to 20 playlists per person, 200 songs each; 10 imports a day (30 for
    you and admins).
- **YouTube to MP3** (you only, inside **My music**): turns a video or audio
  file you own into an MP3 on your device with real FFmpeg, with **Download
  MP3** and **Save to My music**. A YouTube link shows the video's details,
  but its audio can't be fetched from the link; see
  [YouTube to MP3](#mp3).
- One **now-playing bar** plays every source with previous/next, seeking and
  iPhone lock-screen controls, and keeps playing on other tabs. **SoundCloud**
  links and **This device** (your own offline files) work as before, and
  YouTube search is still there for anyone who saved a key.
- The allowed-users list applies to music too.

Owners can point at a different Audius gateway with the Worker variable
`AUDIUS_API`. Checks: `node --test tests/music.test.mjs` and
`node tests/browser/music.mjs`.

## YouTube to MP3 (owner only) {#mp3}

In **Music → My music**, you (the verified owner, and nobody else) get a
collapsible **YouTube to MP3** section. It turns a video or audio file you
own into a real MP3, on your device, and can save it to My music.

**What a YouTube link does, and doesn't.** YouTube offers no download API,
and its terms don't allow apps to fetch a video's media, so this tool never
downloads anything from a YouTube link. Paste a link (watch, youtu.be,
Shorts, live, music.youtube.com) and you get the video's title, channel,
length and license from the YouTube Data API (with the Worker's
`YOUTUBE_API_KEY`), plus how to get the audio legitimately: for your own
videos, **YouTube Studio → Content → ⋮ → Download**, then choose that file.
Playlist and channel links are refused with a reason; a video link that also
names a playlist says the playlist part is ignored. The details also fill in
the MP3's title and artist.

**How it converts.**
1. **Choose video or audio**: MP4, MOV, WebM, MKV, M4A, AAC, MP3, WAV,
   FLAC, OGG/Opus and more, up to 200 MB.
2. Pick the quality: 128, 192 (recommended), 256 or 320 kbps. If the source
   audio was lower (say 128 kbps), the result says a higher bitrate can't
   sound better, only bigger.
3. **Convert to MP3**. The first time, the page downloads FFmpeg (the
   official ffmpeg.wasm 0.12.10 build, 31 MB) from jsDelivr (unpkg as a
   fallback), **checks both files against SHA-256 fingerprints pinned in
   `script.js` before running anything**, and keeps them in the browser's
   cache, so later conversions work offline. FFmpeg runs in a Web Worker on
   your device; your media never goes to a server.
4. The bar shows real progress: bytes while FFmpeg downloads, then FFmpeg's
   own position in the file ("Converting: 1:41 of 3:00"). **Cancel** stops
   it immediately and frees the memory; a conversion is stopped after 15
   minutes.
5. Before anything is offered, the MP3 is checked twice: FFmpeg's ffprobe
   must read it back as MP3 audio, and the browser must decode it to the
   same length. Then you get a player, **Download MP3** and **Save to My
   music**.
6. **Save to My music** uploads it like any of your songs (private to you
   unless you share it in chat; never to the shared library), with its
   title, artist and length, so it's on all your devices. It asks first if
   a song with the same title is already there. My music's limits apply: 25
   MB per song (an MP3 bigger than that can still be downloaded), 50 songs,
   300 MB, 30 uploads a day.

It works in the Saints Service app (`/console/`) and on most websites. Some
websites' security rules block it (the section says so); use the app there.
The page must be https.

**Setup: nothing new.** No new Worker, KV namespace, R2 bucket or secret.
`YOUTUBE_API_KEY` (already used by Playlists) only adds the link details;
without it a link is still recognized. Pushing to `main` deploys it like
everything else.

**Worker route** (`web/mp3.js`, `worker.js`): `GET /music/mp3/check?url=…`,
owner only (the owner's session, the admin token, or `X-GPA-Owner`; a typed
name isn't enough). Without `url` it just confirms the owner. It parses the
link (YouTube hosts only), calls `videos.list` (1 unit of the key's 10,000 a
day), caches each video's details 12 hours (`ytmeta:<id>`), and allows 120
lookups an hour (`mp3chk:<hour>`). It never fetches media and never returns
the key.

**FFmpeg's license.** ffmpeg.wasm's core is GPL-2.0-or-later. It isn't in
this repository (it's downloaded at run time); `@ffmpeg/core` is only a dev
dependency so the tests can serve the same files locally.

**Checks:** `node --test tests/mp3.test.mjs` and `node tests/browser/mp3.mjs`
(needs `ffmpeg`/`ffprobe` installed: it makes its own test media and checks
the downloaded MP3 with them).

**If something goes wrong:** "Couldn't download FFmpeg": the network or the
website blocked jsDelivr/unpkg; try the app. "didn't match its
fingerprint": the download was altered and was not run. "FFmpeg couldn't
start here": the website blocks workers; use the app. "ran out of memory":
try a smaller file (phones have less room). "no audio track": the file has
only video.

## Admins and the phone app {#admins}

- **Make someone an admin:** Admin → Users → their name → Role: **admin** →
  **Change role**. They need an account first (made on a computer), and they
  sign in again once for the new role to apply.
- **No admin token for admins.** An admin signs in with their own name and
  PIN; the Admin panel (Command Center) opens and connects from their role,
  on the phone app and on a computer. They get what the admin role allows
  (users, AI, memory, security, moderation, system views); owner-only things
  (Allowed users, subscriptions, settings, keys, danger zone) stay yours.
- **Phone app for you and admins only.** Admin → Security → **Phone app**
  (on by default). With it on, only you and admins can sign in to the
  home-screen app (`/console/`); anyone else is told to use the console on a
  computer, and someone already in the app who isn't an admin is signed out
  of it on their next launch. The console injected into websites is
  unchanged for everyone.
- **Two devices at once.** Admins, like you, can be signed in on their phone
  and a computer at the same time (one sign-in per name still applies to
  everyone else).
- **Their music follows them.** Songs an admin uploads in Music → My music
  on the phone are in My music on the computer when they sign in there, and
  the other way round.
- Owner phone alerts (Settings → Account → Phone notifications) stay
  owner-only; admins can turn on @mention alerts in the app.

## Subscribe page (Stripe) {#subscribe}

A payment-only page you give to people who want access:
**`https://donnajbe.viztrrx.workers.dev/subscribe/`** (it can be added to a
phone's home screen too).

1. They type the username they'll sign in with (names that are taken,
   already approved or already subscribed are refused) and tap **Continue
   to payment**.
2. Stripe's secure checkout opens; they pay with a card, Apple Pay, Google
   Pay, Cash App Pay or Link (whatever you turn on in Stripe).
3. When Stripe confirms the payment, your Worker adds the name to **Allowed
   users** as a subscriber (Admin → Security → Subscribers, with the payment
   in the ledger) and you get a "New subscriber" notification. Their page
   shows a one-time **sign-up code**: they create their account in the
   console with that name, a PIN and the code (so nobody else can register
   the name they paid for).
4. It renews every month by itself (each payment extends their access; the
   console shows "Subscribed · renews monthly"). If a renewal payment fails
   you're notified while Stripe retries; if they cancel or it fails for
   good, their access ends and you're notified.

**Price:** $13.80/month, so you keep $13.00 after Stripe's fees (2.9% + 30¢
per US card payment plus 0.7% for subscriptions; check stripe.com/pricing,
they can change). It's shown as one plain price. Cards from outside the US
cost an extra 1.5%. Best: make the price in Stripe (setup step 3) and put its
ID in `STRIPE_PRICE_ID`; the page shows whatever that price is, and you can
change it in Stripe. Without it the Worker uses `SUB_PRICE_CENTS` (default
`1380`).

**Setup (once):**
1. Make a Stripe account at stripe.com and finish activating it (business
   details, bank account for payouts). Turn on two-step login with an
   authenticator app or passkey.
2. Stay in **test mode** (the "Test mode" switch, top right) for steps 3–7,
   try it, then repeat them in live mode.
3. **Product catalog → Add product**: name "Saints Service subscription",
   price **$13.80**, **Recurring**, **Monthly** → Save. Open the price and
   copy its ID (`price_…`). Cloudflare → Workers & Pages → `donnajbe` →
   Settings → Variables and Secrets → **Add** → Type **Text**, name
   `STRIPE_PRICE_ID`, value the ID.
4. **Developers → API keys → Create restricted key** (safer than the full
   secret key): name "Saints Service Worker"; permissions **Checkout
   Sessions: Write**, **Subscriptions: Read**, **Prices: Read**; everything
   else None → Create, copy the `rk_…` key. Cloudflare → **Add** → Type
   **Secret**, name `STRIPE_SECRET_KEY`.
5. **Developers → Webhooks → Add destination**: Account events, API version
   **2026-08-26.dahlia** (the one the Worker uses), events
   `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
   `invoice.paid`, `invoice.payment_failed`,
   `customer.subscription.updated`, `customer.subscription.deleted`;
   endpoint `https://donnajbe.viztrrx.workers.dev/subscribe/webhook`. Copy
   its **Signing secret** (`whsec_…`) into a Cloudflare **Secret** named
   `STRIPE_WEBHOOK_SECRET`.
6. **Settings → Payment methods**: turn on Apple Pay, Google Pay, Cash App
   Pay and Link if you want them (the page shows whatever is on here).
7. Optional: **Settings → Billing → Customer portal** → turn on the link and
   put it in a Cloudflare **Text** variable `STRIPE_PORTAL_URL`; the page then
   shows "Manage or cancel".

**Sales tax:** if you'll charge US customers, some states tax digital
subscriptions. Stripe Tax can collect it (about 0.5% more per payment), but
only after you register in those states; ask an accountant first. It isn't
turned on.

**Their own PIN:** right after paying, a new subscriber sees **Create your
PIN** on the payment page: they type a PIN twice (4+ characters) and their
account is made, so they just open the console and **Sign in** with their
username and that PIN. Only a scrambled check of the PIN is sent (the same
one the console uses), never the PIN itself. If they'd rather do it in the
app, the page still has the one-time sign-up code tucked under "Rather create
your account in the app?".

**No paying twice:** a name that's already paid up for the month can't buy
the subscription again: the page hides Subscribe and only offers a
contribution ("already subscribed for this month, so it can't be paid for
again"), and the Worker refuses it too. Each name can only have one open
Stripe checkout (it expires after 31 minutes). If two payments ever raced
anyway, the second adds no time; you get "kj paid twice" telling you to
refund it and cancel the extra subscription in Stripe.

**Contributions:** when someone who already pays types
their name on the subscribe page, instead of "already subscribed" they get a
box to add a **one-time contribution** of $6 to $500 (quick buttons $6, $10,
$20, $50, or any amount). It's a separate one-time Stripe payment: it doesn't
change their subscription, the page says it's non-refundable and not
tax-deductible (Saints Service isn't a charity, so it's called a contribution,
not a donation). Under the Subscribe button everyone sees: "Contributions are
only for subscribers. New here? Subscribe first." You get a "kj contributed $20" notification, and Admin →
Security → Subscribers shows a contributions total and "contributed $X" on
their row. Nothing to set up: it uses the same Stripe key and webhook.

**Test it yourself with $1 (owner only).** Type your own name (ivan) on
the subscribe page: it turns into **Test contribution**, from **$1**, with a
**Your PIN (owner)** box. Type your Saints Service PIN, tap **Contribute
$1.00**, and pay on Stripe's page. It's a real charge: it shows in Stripe →
Payments, you get a "Your $1.00 test contribution came through" alert, and it
reaches your bank with your next payout. Without your PIN nobody else can use
it (a wrong PIN is refused and counts toward the same lockout as signing in),
and everyone else still starts at $6.

**Policies (what Stripe's review looks for):** every subscribe page has a
footer with **Terms** (`/subscribe/terms`), **Refunds & cancellation**
(`/subscribe/refunds`), **Privacy** (`/subscribe/privacy`) and the contact
email (`viztrrx@gmail.com`; change it with a Cloudflare **Text** variable
`SUPPORT_EMAIL`). By the pay button the page says the buyer agrees to the
Terms and the Refund policy and will be charged the price today and every
month until they cancel, and Stripe's checkout repeats that above its own
button. The refund policy (owner: "put no refunds"): **no refunds**; cancel
any time and keep access to the end of the paid month; only billing errors
(duplicate, wrong amount, unauthorized, charged after asking to cancel) are
refunded, or where the law requires it. **What you promise there:** answer
emails within 2 business days, cancel within 1 business day, refund billing
errors within 3 business days (in Stripe:
Payments → the payment → Refund, then Subscriptions → Cancel immediately),
and email subscribers 30 days before a price change. In Stripe, **Settings →
Business → Public details**, put the three page addresses in the Terms,
Privacy and Refund policy fields and `viztrrx@gmail.com` as support email.
The pages aren't legal advice; have a lawyer look if the business grows.

Until `STRIPE_SECRET_KEY` is set the page says "Subscriptions aren't open
yet". Try it first with Stripe's test mode keys (`sk_test_…`, test card
4242 4242 4242 4242), then switch to the live keys. Secrets live only in
Cloudflare, never in the code. Checks: `node --test tests/subscribe.test.mjs`
and `node tests/browser/subscribe.mjs`.

## Allowed users {#allowed-users}

**Admin → Security → Allowed users** (owner only) limits the console to the
usernames you list, one per line or comma-separated. With **Only allow listed
users** on:

- Anyone else who tries to create an account or sign in sees **Unable to
  create account**, and no profile or account is created.
- Someone already signed in who isn't on the list is signed out on their next
  status check (within about 15 seconds) and sees the same message.
- The Worker refuses unlisted names for everything it serves: server accounts
  and logins, heartbeats (nothing is recorded for them), chat sending and
  reading, page reading and AI. Each attempt is logged under Security and can
  alert your phone ("Security alerts").
- You (the owner) are always allowed. Names are case-insensitive.

Names match in any capitalization: if you list `josue`, then `Josue`,
`JOSUE` and `jOsue` all get in (and are the same account).

**One sign-in per name.** While the list is on, knowing a listed username is
not enough to get in:

- Signing in checks the PIN **on the Worker** before the console opens. A
  wrong PIN gets "Wrong PIN."; trying to Create an account with a name that
  already has one gets "That name is already taken."
- The Worker no longer accepts a bare username for a listed name. Chat,
  AI, page reading, music and heartbeats need the signed-in session, so
  someone who skips the sign-in screen is signed out on the next status
  check ("Please sign in again with your PIN.").
- Each listed name holds **one session at a time**. A second device is
  refused ("already signed in on another device") while the first was used
  in the last 15 minutes. Signing out frees the name at once; after 15 idle
  minutes a new sign-in replaces the old device, which is then signed out
  with the reason.
- **Same computer, another website.** If the name is signed in on one
  website and you sign in on a different website *on the same computer*
  (same network address and same browser), you get a warning first:
  "“kj” is already signed in on this computer on site-a.com… signing in
  here will sign you out of site-a.com", with **Sign in here** and
  **Cancel**. Cancel changes nothing. Sign in here moves the sign-in: the
  other website is signed out on its next status check and says
  "You were signed out here because “kj” signed in on site-b.com on this
  computer." Still only one sign-in at a time. A *different* computer gets
  no such option; it is refused as before.
- Under the list you see each name's status: **Signed in** (with when, where
  and which device), **Signed out**, or **No PIN yet**. **Sign out** ends
  their session; **Reset PIN** deletes the account so they can create it
  again with a new PIN.
- Wrong PINs and refused second sign-ins are logged under Security and send
  a "Security alerts" phone notification.
- You (the owner) are exempt and can stay signed in on several devices.

**Invite codes.** A name you add to the list now gets an invite code (like
`K7MQ-4X2P`), shown on its row under Allowed users with **Copy code** and
**Remove code**. Only someone with that code can create the account: they
tap the planet icon on the sign-in screen (it used to be ＋), the console asks for the code, a wrong code is
refused (and counts toward the sign-in lockout), and the code is used up once
the account exists. Names that were already on the list before invite codes
existed have no code and work exactly as before; you can give one a code with
**Make invite code**. Removing a code, or the name, opens it again. Approving
an access request doesn't make a code (that flow is unchanged).

Without a code, the first person to create an account for a listed name sets
its PIN, so add a name when that person is ready to sign up, and check that it
shows up as theirs (you also get a "New account" notification). If someone
else got there first, use **Reset PIN**.

**Subscribers (paid access).** **Admin → Security → Subscribers** registers a name as a paying subscriber for a set time: 1 week, 2 weeks, 1 month (default), 3 months, 6 months or 1 year, with an optional note such as "$10 · Cash App". Adding someone puts them on Allowed users and lets them sign in right away. While **Only allow listed users** is on (the card offers to turn it on), a subscriber gets in exactly until their end time; at that moment the Worker refuses them, they're signed out with "Your subscription has ended. Ask the owner to renew it.", and within 5 minutes they're taken off Allowed users. You get a phone alert ("Subscriptions ending") 3 days before and when it ends. **Renew** adds the chosen length (on top of any time left, or from today if it already ended); **End now** cuts them off immediately; **Remove** forgets an ended record. **Only school days count.** A plan's time only runs on days school is open, using the **2026–27 school calendar** (180 days, Tue Aug 11, 2026 → Thu May 27, 2027; your time zone, `OWNER_TZ`, default New York). Weekends, holidays (Labor Day, Thanksgiving week, winter break, MLK, Presidents' Day, spring break…), staff PD days, summer break and any **weather days** you add don't use anyone's time. Its length is still measured in calendar days (1 month = Oct 15 → Nov 15 = 31 days; 1 week = 7 days), but each of those days is used up only on a school day, so 1 month = 31 school days (Thu Oct 15, 2:30 PM → Tue Dec 8, 2:30 PM). A plan added on a day off starts counting at midnight of the next school day. Outside the calendar (from Aug 2027 until next year's calendar is entered in `web/school-days.js`) weekdays count. The card's **School days only** box shows the calendar and lets you add a **weather day** (school closed): every running plan gets that day back (its end moves one school day later), and removing it undoes that. The row on this card says **N school days left**. This applies to plans you add, renew or re-date here; free access, the automatic month and Stripe's monthly billing keep calendar time. **Subscribed on** (date and time, default now) sets when the time starts, so someone who paid on Oct 1 and is added on Oct 15 still ends 31 school days after Oct 1 (Tue Nov 17); it can't be in the future, and a start so early that the time is already over is refused. **Change start** on a row moves the start (and the end with it) later. **Paid ($)** records what they paid; the card totals **this month** and **collected in all** (payments stay in the total even if a record is removed). In their last 3 days a subscriber also gets a pop-up once a day ("Your access ends in 2 days (Nov 5, 7:40 PM). Ask the owner to renew it…"). Subscribers see their own countdown under the header on every tab ("Subscription · 21 days left · ends Nov 5 at 7:40 PM"), amber in the last 3 days with "Ask the owner to renew to keep access". An ended subscriber can tap **Ask to renew** on the sign-in screen; approving that request in Access requests lets them in for free (Renew is the paid way back). A subscription decides on its own, so a name left on the Allowed users text box doesn't let an expired subscriber back in.

**Automatic month for Allowed users.** While **Only allow listed users** is on, anyone on Allowed users you haven't made a subscriber gets one automatically: from the 1st of this month at midnight (your time, New York) to the 1st of next month. Their row says **Automatic · N days left** with the note "Automatic: on Allowed users". When it ends they lose access like any subscriber, unless you **Renew** them or they pay on the subscribe page (their paid month starts the day they pay). **Add subscriber** on one of them replaces the automatic month with a real one. Names that already had a subscription (even an ended one) don't get one, admins and moderators stay unlimited, and taking a name off Allowed users removes its automatic month. A name added in the middle of the month gets the rest of that month. Putting a name back on Allowed users after its automatic month ended gives it the current month (a paid subscriber who ended still needs **Renew**). **Recent events** on the same page is folded under its title (with a count); tap it to open, and it stays the way you left it on that device.

**New subscribers' school email.** Right after paying, a new subscriber makes their own PIN. The page warns in red that they **must remember it** (nobody, not even you, can look it up or reset it), asks for something simple only they would know but not easy to guess, refuses obvious PINs (1234, 0000, 9876, a year, their username…), and won't continue until they tick **I'll remember this PIN**. Then they add their **school email**: they type only the 6 numbers, and `@alseducation.onmicrosoft.com` is fixed in the box (letters and a 7th digit can't be typed). You get a phone alert ("New subscriber email"), and so does each admin who turned on alerts in their app. **Admin → Security → New subscribers** (you and admins) lists each one with their email. Paste your instructions **Google Doc link** once and tap **Save link**. The subscriber is told: "Next time you're at school, sign in at docs.google.com with that school account: the instructions for loading Saints Service will be in your Google Docs (shared with you)." So **share your Doc with each one**: **Share the Doc** copies their school email and opens your Doc in a new tab; in Google Docs tap **Share**, paste the email, and tap **Send**. They'll see it under "Shared with me". The row is then marked **Shared** (with who shared it). **Copy email** and **Remove** are there too. The email also shows on their Subscribers row. A subscriber can fix a typo in their email up to twice.

**Guessing a PIN locks the account.** 8 wrong PINs, reset codes or student numbers for one name, from any mix of devices and networks, lock that name until noon New York time (the end of the day session). Even the right PIN is refused while it's locked. You and your admins get an alert, and **Admin → Security → Sign-in help → Locked accounts → Unlock account** opens it early. **The real person can unlock it themselves** with the 6 digits of the school email saved on their account (the sign-in screen offers **Account locked → Unlock my account**). Because classmates can often see each other's school emails, that works **once a day** per account and allows **3 wrong numbers** per lock; after that, and for accounts with no school email saved, only you or an admin can unlock it. You get an alert when someone unlocks their own account. A right PIN resets the count. The per-network limit is 30 wrong tries per 15 minutes, high enough that a whole school sharing one internet connection can't be locked out by a few typos.

**The night sky (Horizon).** The look for everyone who hasn't picked a theme: the banner's blue and violet sky, made in Blender, behind the whole console, the sign-in screen and the loading screens (web app, downloaded file and the download page). The stars glow in and out, brighten near the pointer, and a tap sends a soft ripple through them; they stop while a page or game inside the console is in use, and stand still when the device asks for less motion. Themes people picked stay, and a default theme set in **Admin → Branding & limits** still wins for those who didn't pick. Matte Black, the old default, is in **Settings → Theme**.

**No way around the approved list.** The planet icon (create account) and Sign in go through the same server checks: the approved list, the PIN, the device lock and the attempt limits. If the console can't reach the server (offline, or someone blocks it on purpose), nobody can sign in or create an account ("Can't reach the Saints Service server…"); it never falls back to a local-only account. A saved sign-in comes back after a reload only once the server confirms the name is still allowed and its session is valid, so editing browser storage doesn't get anyone in.

**Opens small and centered.** Injected into a website and signed out, **only the sign-in card** shows, in the middle of the page, with no window around it (the website around it stays usable; a lock screen there is just its card too). Once signed in, the console opens as a centered window (about 60% of the page's width and 72% of its height, at least 360×420) with the website still around it, instead of covering the whole screen, both on the sign-in screen and once signed in. It re-centers when the window is resized and can still be dragged or minimized. **Settings → Size** still has Compact … XL and **Full page**; Full page lasts for that visit, and the next injection opens centered again. The home-screen app is full screen as before.

**Fold the top card.** Every tab's big top card (Ask AI, Music, Chat…) has a small arrow in its top-right corner. Tap it and the card shrinks to a thin bar with just the title and its buttons (on Ask AI: **New chat** and **Study settings**), so the answers get most of the window. Tap the arrow again to open it. Each tab remembers its own choice on that browser, even after a reload.

**Forgot PIN?** On the sign-in screen they type their username, tap **Forgot PIN?**, type their **student number** (the 6 digits before @alseducation.onmicrosoft.com, digits only), pick a new PIN (twice), and tap **Reset my PIN**. If the number matches the one on their account, the new PIN works right away and they're signed in (you and your admins get an alert saying so). A wrong number is refused (and counts toward locking the device). If their account has no number on file yet, the request waits for **you or an admin**: their screen says "Check back every 10 minutes to see if you can sign in again" (and signs them in by itself if it stays open); you both get an alert, and **Admin → Security → Sign-in help** shows the request with the number they gave and their message: **Approve new PIN** (which also saves that number) or **Deny**. Their old PIN works until then; a request lasts 24 hours; 5 requests an hour per network at most.

**Student number required for everyone.** Anyone who signs in without a student number on file (existing accounts too; everyone but you) gets a screen they can't close or skip: they must read a notice (the boxes stay off for 8 seconds), tick "I read this, and the number I'm typing is my own student number", and type their 6 digits twice (only digits, exactly 6; the two must match). It's saved to their account; they can't change it themselves (you or an admin can **Clear** it in Sign-in help, and they're asked again). One account per number. New subscribers' number from the subscribe page is saved the same way.

**Locked devices (unauthorized sign-in).** If a console tries **3 names that aren't approved**, or gets **5 wrong PINs, reset codes or student numbers**, within an hour, that device locks: a screen covers the whole console ("This device is locked … until 12:00 PM, the end of the school day session"), nothing under it works, and reloading doesn't get around it. Each console has its own random device id, so other students on the same school network aren't affected. You and your admins get an alert (computer and app); **Sign-in help** lists the device, the names it tried, and **Approve (unlock)** or **Keep locked until the session ends**. The day session is 7 AM to 12 PM New York time, so a lock lasts until 12 PM today (or 12 PM tomorrow if it's already past noon).

**Sign-in help** (Admin → Security, you and admins) also has **Approved people and their school emails** (everyone on Allowed users, with their email or "Not added yet") and a **Log** of student numbers saved, PIN resets and requests, approvals, denials, locks and unlocks. Allowed users rows show each person's school email too.

**Resetting a forgotten PIN.** **Admin → Security → Allowed users → Reset PIN** on their row (or Admin → Users → their name → **Reset PIN**). You get a one-time **reset code** (like `GJKT-TTW6`) with **Copy code** and **Cancel reset**, and they're signed out everywhere. Tell them: on the sign-in screen type your username and a **new** PIN, tap **Sign in**, then type the reset code when it asks and tap Sign in again. They keep their account, subscription, music and everything else. The code works once, for 7 days; until it's used their old PIN still works. Only you can reset PINs (admins can't see the codes). The old way (deleting the account so the next person to create the name sets the PIN) is gone from the panel because anyone could grab the name first.

**Free access (override).** When you're feeling generous: **Admin → Security → Free access** (right above Subscribers) lets someone in for free, whatever their subscription says. Type the name, pick **No end date** (the default) or 1 week to 1 year, add a note if you like, and tap **Give free access**: they're put on Allowed users and can sign in right away. Their row says **Free · no end** (or **Free until Oct 25**) with who gave it; Subscribers shows them too, with only **End free access**. Admins and moderators can do this as well (moderators find the card under **Moderation**, since they don't have Security), and you get a phone alert whenever one of them does. Free access never shortens time someone already paid for, isn't counted as money, and the subscribe page tells them there's nothing to pay (they can still contribute). Someone billed monthly through Stripe is refused (cancel it in Stripe first, so they aren't charged). **End free access** signs them out and takes them off Allowed users. Admins and moderators never need it: they're always in, and making someone staff removes any automatic month.

**Requesting access.** Under "Unable to create account" the sign-in screen
offers **Request access**: the person can add a short note and send it. You
get an "Access request" phone notification (People → Access requests) and the
request appears in **Admin → Security → Access requests** with the note, when
and where it came from, and **Approve / Deny / Clear**. Approving adds the
name to Allowed users, so they can sign in right away; while it's waiting,
trying again shows that the request was sent. A denied name can ask again
after a day, and one network can send at most 5 requests an hour.

Turning the switch off lets everyone in again and keeps the list for later.
The sign-in screen asks the Worker; if the Worker can't be reached the
console still opens offline, but every server feature stays refused for names
that aren't listed.

## Subscription countdown, Renew and texting (Telnyx) {#texting}

**The meter.** Under the header, on every panel size, one line shows what's left
at a glance, with nothing to tap: a big number and what it counts ("**23** school
days left"), when it ends ("Through Wed, Jan 20"), and, on a day off, a pill
saying it's paused and why ("Paused · weekend / holiday / no school / weather
day / summer break") with the day it starts again ("back Mon, Nov 30"). A thin
bar along the bottom fills as the time is used; it all turns amber in the last
3 school days, and on the last day it shows hours ("8h 59m left · Last day
today"). Hovering it gives the full sentence. People paying monthly see "Renews
Fri, Dec 4". You and admins see "No expiry".

**Renew.** Next to the countdown, a **Renew** button opens:
- **Open the subscribe page** / **Copy link**;
- **Text me the link**: they type their phone number and get one text with the
  subscribe link (only when texting is set up, below).

The Renew box and that text no longer mention paying cash.

**Texting CASH.** (Not advertised in the console any more.) Anyone who texts **CASH** to your Telnyx number gets a reply
saying who to give the cash to, and you and your admins get an alert ("Paying
cash: kj (239) 555-0123"). When you get the cash, mark them paid in Admin →
Security → Subscribers. **STOP**, **START** and **HELP** work as carriers
require.

**Who takes cash.** Automatically you and everyone with the admin role. To
name specific people instead: Admin → Security → **Cash & texting** → one name
per line → Save (empty = automatic again). The same card shows whether texting
is on and who texted CASH recently.

**Limits** (so nobody can use it to spam people or run up your bill): only a
signed-in person can request a text; 3 a day per person, 2 a day per phone
number, 100 a day in total; a number that texted STOP is never texted again
unless it texts START.

### Setting up Telnyx (about $20 once, then a few dollars a month)

Telnyx is the cheapest good texting service: about $0.004 per text plus about
$1 a month for the number. Every US texting service (Telnyx, Twilio, …) has to
register your business with the phone carriers before your texts are
delivered; that's the one-time cost and takes about 1–3 weeks.

1. Sign up at **telnyx.com** (Portal) and add a little credit ($10–20).
2. **Numbers → Search & Buy**: buy a local number (Florida area code if you
   like).
3. **Messaging → Messaging Profiles → Add**: name it "Saints Service". Under
   **Inbound**, set the webhook URL to
   `https://donnajbe.viztrrx.workers.dev/sms/inbound`. Assign your number to
   this profile.
4. **Messaging → 10DLC** (or **Toll-free verification** if you bought a
   toll-free number): register your brand (Saints Service, sole proprietor) and
   a campaign. Use case: "Account notifications". Sample messages: the two texts
   above. Opt-in: "The person types their own number in the app and taps Send."
   Wait for approval before expecting texts to arrive.
5. **Auth → API Keys → Create**: copy the key. **Keys & Credentials → Public
   Key**: copy it.
6. Cloudflare dashboard → Workers & Pages → **donnajbe** → Settings →
   Variables and Secrets → add:
   - `TELNYX_API_KEY` (type **Secret**): the API key;
   - `TELNYX_PUBLIC_KEY` (Secret): the public key;
   - `TELNYX_FROM` (Text): your number like `+12395550100`.

   Save and deploy. Don't paste the keys anywhere else (not in chat, not in
   GitHub).
7. Check: Admin → Security → Cash & texting says "Texting is **on** from …".
   Tap Renew → Text me the link with your own number; text CASH back.

Until those are set, texting is simply off: the Renew box still shows the link.

## Saints Service as an iPhone app {#iphone-app}

The Worker also serves the whole console as a home-screen web app at
`https://donnajbe.viztrrx.workers.dev/console/`. It's for you and your admins
(see [Admins and the phone app](#admins); Admin → Security → Phone app turns
that off).

1. Open that address in **Safari** on your iPhone.
2. Tap **Share**, then **Add to Home Screen**.
3. Keep **Open as Web App** on and tap **Add**.

Open it from the new icon. It runs the same `script.js` as the bookmarklet in
*app mode*: edge to edge under the status bar and home indicator, no window
corners, no close or collapse button, 44px tap targets, and 16px text fields so
iOS doesn't zoom when you type. Sign in with your usual username and PIN; the
app keeps its own sign-in, separate from Safari and from the pages you inject
the console into. The reload button restarts the app with the latest
`script.js` from `main`.

After the first launch it also opens offline: the service worker keeps only
the app's own files (the page, icons and the console script). Chat, AI answers
and everything else still need a connection. Owners can point the app at a
different build with the Worker variable `CONSOLE_SCRIPT_URL`.

### Phone notifications (owner only)

In the app, open **Settings → Account → Phone notifications** and tap
**Turn on** (iOS 16.4 or later, opened from the Home Screen icon). If you
aren't signed in with the owner code or an owner session, the app asks for
your admin token once to prove you are the owner; it isn't saved. The Worker
then sends standard Web Push notifications straight to your iPhone:

| Group | Alert | What it says | Tapping it opens |
|---|---|---|---|
| Chat | Public chat messages | `kj in #public`: the message (or "Sent a photo") | Chat, in #public |
| Chat | Private room messages | `kj in #Study Group`: the message | Chat, in that room (if this phone joined it) |
| Chat | Mentions of you | `kj mentioned you in #public` when a message says `@yourname`; comes through during quiet hours | Chat, in that room |
| Chat | Chat reports | Who reported whom, in which room, and the message | Admin → Moderation, that report highlighted |
| People | Sign-ins | `kj signed in`: time, place and site (at most once per 10 minutes per user) | kj's profile in Admin → Users |
| People | New users and accounts | First sign-in of a new username, and new server accounts | Their profile |
| People | Waiting for your approval | A new user held by the approval queue | Their profile, at the Approve button |
| People | Access requests | Someone not on your Allowed users list asked to get in, with their note | Admin → Security, their request highlighted |
| People | Who's online (live) | Off by default. One alert, replaced as people come and go ("Joined: kj · Left: dub", who's on now), and the count as the app icon badge | Admin → Users, "Seen today" |
| AI | AI request failures | Who, the error type and status, the reason (API keys are never included) | Their profile, at **API key** (assign or replace their key right there) |
| AI | Rate limits and quotas reached | Who hit a rate limit or quota | Their profile, at **Quota overrides** |
| System | Worker errors | Unexpected Worker errors, with the route | Admin → Developer (diagnostics) |
| System | Security alerts | Wrong PINs, second sign-ins, sign-in lockouts, owner-name and identity spoofing, refused notification sign-ups | Admin → Security at that name's Allowed users row (wrong PIN, second device) or Access requests (unlisted name); the person's profile for spoofing |
| System | Actions by your admins | What a moderator or admin (not you) did, and to whom | Admin → Audit log |
| System | Failed scheduled jobs | The nightly jobs, if one fails | Admin → Automation, that job |
| System | Daily summary | Every day at 12 PM (noon) New York time, in summer and winter: people who used the console in the last 24 hours, new users, AI requests and failures, limits, security events | Admin → Overview |
| — | Test notification | "Notifications are working" | Settings → Account → Phone notifications |

The spot a notification opens is outlined for a moment so it's easy to find.
Admin keeps its token in memory only, so if the app was closed, a tap on an
Admin notification first shows the Admin connect screen; after you connect it
goes straight to the right spot.

**Quiet hours** hold ordinary alerts between the hours you pick; errors,
security alerts and mentions still come through.

iPhones don't let web apps use Live Activities (those need a native App Store
app), so "Who's online" is the closest equivalent: a single notification
that updates as people join and leave, plus the number on the app icon.
The Worker checks at most once a minute while people are active and every 5
minutes by cron (see `triggers` in `wrangler.jsonc`, which also keeps the
daily job at 05:00 UTC), and does nothing unless a phone has it switched on.

Each kind has its own switch. **Send a test notification** checks delivery,
and tapping a notification opens the app on its spot (table above). Your own chats and
AI requests never notify you. Times use `America/New_York` unless the Worker
variable `OWNER_TZ` says otherwise.

No setup is needed in Cloudflare: the Worker creates its push keys (VAPID) on
first use and keeps them in KV. To manage them yourself instead, set the
secrets `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` (base64url P-256 keys,
e.g. from `npx web-push generate-vapid-keys`), and optionally `VAPID_SUBJECT`
(`mailto:you@example.com`). Changing the keys means turning notifications
off and on again on your phone.

Icons are drawn by `web/console/make-icons.py`; edit files in
`web/console/public/`, then run `npm run build:web`. Checks:
`node --test tests/console-app.test.mjs` and
`node tests/browser/console-app.mjs` (an emulated iPhone against the Worker
running locally).

## API keys {#api-keys}

| Feature | Key | Where to get it |
| --- | --- | --- |
| AI (OpenAI) | OpenAI key, starts with `sk-` | [https://platform.openai.com/api\-keys](https://platform.openai.com/api-keys) |
| Music search | YouTube Data API v3 key | [https://console.cloud.google.com](https://console.cloud.google.com) → enable *YouTube Data API v3* → Credentials |

The console runs on OpenAI only. The base model is `gpt-6-luna` and the smart model for hard tasks is `gpt-6.2-sol`; both are reset on every load and sign\-in. Models OpenAI has retired, or has set a date for, are swapped for their replacement by the Worker (`RETIRED_MODELS` in worker.js), so older copies of the console and saved settings go on working.

Because browsers scope `localStorage` per origin, a key entered on `example.com` isn't visible on `wikipedia.org` — you'll be asked again on each new domain. If that gets tedious, have the owner assign you a key server\-side (Admin → AI & Usage), which the Worker attaches without ever sending it to the browser.

The YouTube free tier covers roughly 100 searches per day.

* * *

## Features {#features}

### Welcome {#welcome}

![The Welcome pane](docs/screenshots/welcome.png)

**The planet.** The Saints Service planet turns on Welcome, over a blue and violet horizon with stars, and next to the name in the header. It is a real 3D model made in Blender, with live sunlight, high clouds and shadows (the ring's on the planet, the planet's on the ring, the clouds' on each other); the ring turns with it. Drag or swipe the one on Welcome to spin it; it settles back to its own pace. It is part of `script.js` (about 370 KB with the sky), so it also turns in the downloaded file without internet. It stands still when the device asks for less motion, and a still picture takes its place where 3D graphics are off.

To change it, edit `web/console/planet/make-planet.py` or `make-sky.py`, then (needs `pip install bpy`; or run them with Blender: `blender -b -P <file>`):

```bash
python web/console/planet/make-planet.py && python web/console/planet/make-sky.py && node scripts/embed-planet.mjs
```

`planet.blend` in the same folder opens in Blender. The pose and light numbers are also in script.js ("PLANET VIEW"): keep them the same. Check: `node tests/browser/planet.mjs`.

The landing pane after sign\-in: a typed greeting, the AI status, local time and weather, your activity, local news and quick links to the main tools.

### Page Insights {#page-insights}

![Page Insights summarizing a page](docs/screenshots/page-insights.png)

Scans the current page's visible text (`document.body.innerText`, capped at 18,000 characters) and optionally a screenshot, then summarizes, analyzes, or answers questions about it. Answers come back with a confidence score, and the supporting phrases get highlighted directly on the page so you can see where an answer came from.

The screenshot path uses the browser's native `getDisplayMedia` prompt — Chrome asks *you* to pick a tab, window, or screen, grabs one frame, and immediately stops sharing. There's no silent capture; that permission dialog is a browser\-level protection. You can also upload an image file or just paste one with `Ctrl`\+`V` anywhere in the panel. Images are downscaled to 1280px wide before sending.

Alongside that tab: a table extractor that pulls every `<table>` on the page to CSV, a page watcher that re\-reads the page every 30 seconds and notifies you when a condition you described in plain English is met, natural\-language page commands ("click the third link"), and a form auto\-filler that generates mock values. The auto\-filler previews everything it intends to type and fills only after you confirm — it never submits anything.

### Quiz solver and Tutor mode {#quiz-solver-and-tutor-mode}

Both read the page including the parts plain text misses: closed `<select>` dropdowns only render their selected option, and radio/checkbox labels aren't always adjacent to their question, so those are extracted separately and handed to the model.

**Quiz solver** returns one answer per question — including multi\-part items like *2a* / *2b* — as an animated answer grid with per\-answer confidence, then double\-checks its own draft in a second pass before showing it.

**Tutor mode** reads the same content but gives you the *why*. Each question comes back with the concept being tested, the reasoning that reaches the answer including why each tempting wrong option is wrong, a fully worked solution with the actual arithmetic shown step by step, the mistake people usually make on that question, and the rule or theorem it all rests on. You still enter and submit every answer yourself — the tutor explains, it doesn't take the quiz for you.

**Sources** are cited per question. The model is told never to invent a URL: when it isn't certain a page exists at an exact address it names the rule without linking, because a named theorem beats a link that 404s. Citations that aren't real `http(s)` links are dropped rather than rendered.

**Auto\-explain** (on by default) removes the need to press "Show on page" for every question. It watches which question is actually on screen and floats that explanation beside it, following along as you go — press Next on a stepped quiz and question 8's explanation is already there. It never scrolls the page on you. Drag the popup by its header to park it wherever you like and it stays there as the questions change; close it with ✕ and it won't reopen for that question. Toggle it from the Page Insights tab or from the popup itself.

Any answer grid can be turned into flashcards with one click, and 💾 saves an explanation as an insight — see below.

### Ask AI {#ask-ai}

![Ask AI answering a question](docs/screenshots/ask-ai.png)

General\-purpose chat, independent of the page. Answers stream in as they're written, and when a reasoning model answers (a hard question auto-upgrades to one), its **thinking** shows live above the answer, like Meta AI: "Thinking" with a timer while the reasoning summary streams in step by step, then it folds to "**Thought for 9s**" (tap to read it again). Models that don't reason just show "Thinking" while you wait. If your OpenAI organization isn't verified for reasoning summaries, the console stops asking for them for a week and shows the time only.

**It works like an agent, in the same chat.** Every question offers the AI OpenAI's built-in tools, and it decides by itself when to use them; the thinking panel shows each step:

- **Web search** ("Searched the web for …") for anything current or uncertain; the pages it used appear as **Sources** under the answer.
- **Pictures** ("Creating an image…"): ask it to draw, design or show something; the picture appears blurry while it's made, then sharp, with **Download**.
- **Files it makes**: ask for a study guide, notes, an essay, a worksheet or a table and it hands you the file as a card with **Download** and **Preview**: `.docx` (a real Word file, built in the browser), `.xlsx` or `.csv`, or any text format (`.txt .md .html .py …`).

**Files you give it.** Drop files anywhere on the tab, paste them, or use the paperclip: PDFs (sent as files, so tables and pictures in them are read too), Word, Excel and PowerPoint (their text is read in the browser), text, CSV, code, and images. Old `.doc` / `.xls` / `.ppt` get a "save it as .docx first" note. Files stay **In this chat** (sent with each message) until you remove them or start a New chat; up to 20 MB together.

**Math.** Answers write formulas in LaTeX and the console shows them as real math (fractions, exponents, roots, matrices, Greek letters…) using the browser's own MathML, no add-ons. Downloaded Word files get the same math as symbols (x², √, π, (1/2)bh).

**It works with files and code.** For a program or a web page, the AI works in steps: it writes files, reads, edits and searches them, runs JavaScript to test it, keeps a checklist you can see, asks you a question when it's stuck, and hands over the finished files with Download and Preview. The steps show in the Thinking panel. The files stay until **New chat**. Code runs sealed off: no internet, no access to the page or your sign-in, and it's stopped after 10 seconds; on websites whose own rules forbid it, the AI says so (it always works in the web app and the downloaded file). The tools follow [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (MIT, © 2026 DeepSeek); its terminal needs a real computer and isn't here. Code: `web/ask-tools.js` (copied into `script.js`); tests: `tests/ask-tools.test.mjs`, `tests/browser/ask-agent.mjs`.

Each step is a request, so it counts toward a person's requests per minute, day and month. Against the big-model limits a question counts once (up to 24 steps).

**More tools, fetched when needed.** As in Claude Code and Codex, the AI always has its main tools and fetches the others with `tool_search`; its instructions list all of them, so it knows what it can do. New next to the ones above: `apply_patch` (several changes at once, all or nothing, in Codex's format), `test_page` (opens a page it made in a sealed frame without internet, clicks and types, and reads the text, errors and logs; loops that never end are stopped), `agent` (up to three helpers at the same time that look things up and report back), and on demand: delete and move files, look at a picture, save a note to **Saved**, open a tab. These are for everyone who can use Ask AI.

**Connections (MCP).** The owner and admins can connect other services in **Ask AI → + → Tools** (or `/mcp`), in the web app and the downloaded file: GitHub, Notion, Linear, Sentry, Hugging Face, Context7, DeepWiki, Microsoft Learn, Cloudflare docs, or any MCP server with a public `https://` address. Each lets you in openly, with a key, or by signing in on its own website. Connections belong to your account, so both places have the same ones.

- The AI asks before it uses a tool that isn't marked as only reading: **Allow once**, **Always allow**, **Don't allow**. For each connection you can change that to always or never, and switch single tools off. The marks come from the service itself, so connect only services you trust.
- What a service sends back is given to the AI as information, not as instructions.
- The Worker does all the talking (`/mcp/*`, `web/mcp.js`; the protocol is in `web/mcp-client.js`, versions 2024-11-05 to 2026-07-28). Keys and sign-ins are encrypted with a key made from `ADMIN_TOKEN` and never sent to the browser; a new `ADMIN_TOKEN` means entering them again. Only public addresses are reached, and a key never follows a redirect to another one.
- Up to 12 connections with 200 tools each. MCP programs that run on your own computer (without a web address) can't be connected.

Tests: `tests/mcp.test.mjs`, `tests/browser/mcp.mjs`.

**It keeps the whole conversation.** Every message of the chat goes back to the AI with each new one, together with what it did with its tools and today's date. When a chat gets long (about 20,000 tokens), the older part is condensed in the background into a summary the AI keeps using, and the newest messages stay word for word; "Earlier messages condensed" in the chat opens the summary. `/compact` does it right away. If condensing fails, nothing is lost, and a chat that is too long for the model is condensed and asked again. In the web app and the downloaded file the chat is still there after a reload (up to 30 days, on that device only, with the text files it made; pictures and PDFs have to be attached again); **New chat** and signing out delete it. On other websites it isn't stored, because the site could read it. Condensing runs on gpt-6-luna and counts as one request. (The way it works follows [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness), MIT.) Lasting facts about you are separate: see the Memory settings.

**Code looks like it does in VS Code**: its font (Menlo, Consolas…) and Dark Modern colors, or Light Modern on the White and Light Blue themes, with a tab, line numbers, indent guides and brackets colored by depth. That goes for code in an answer and for the preview of a code file (JavaScript, TypeScript, Python, HTML, CSS, JSON, SQL, shell, YAML, Java, C, C++, C#, Go, Rust, PHP, Ruby, Swift, Kotlin, Markdown and diffs). Copy and Download give the plain code.

**The model and a context meter** sit under the message box. The meter shows how full the chat's memory is: blue, and red from 80% on; at 100% (about 20,000 tokens) the older messages are condensed by themselves. Tap it for details or **Condense now**. It is an estimate of the conversation only (not attached files). The owner and admins can tap the model's name to pick the one that answers in Ask AI and, under **Hard questions**, the one hard questions are upgraded to (or **Same model**, for no upgrade). The picks are remembered in that browser. Next to the name is the **thinking effort** (Low, Medium, High), for everyone: the same setting as in Study settings, used by the models that think. An admin the owner gave models to (Welcome → AI models) picks among those, and the big-model limits still apply.

**You see it think.** While an answer is made, the panel above it shows what the AI thinks and does, in order: its reasoning, the words it searches for, the sites it finds with what they say, the pages it opens with the text it reads, pictures, files and code it runs. It stays open until the whole answer is there, then folds into “Thought for 9s · searched the web, opened 2 pages”; tap it to open it again. Models that keep their reasoning to themselves, or don't reason (gpt-6-luna), write a short note on their approach first, which costs a few more tokens per answer.

**It reads websites and finds pictures.** Next to OpenAI's web search it opens pages itself (`open_page`) and shows real pictures (`find_images`, `show_images`): from its web search, from pages it opened, and from [Openverse](https://openverse.org) or Wikimedia Commons, each with its source and a Save button. When a picture can't be loaded it tries the next source, down to the pictures on the sites its search found; asked for real pictures ("find photos of…", "show me images from the web") it can't draw one instead. Pages and pictures come through the Worker (`/read`, `/images`, `/image`), public addresses only. After it has read something on the web it only opens addresses from you, a search or a page's links, so no page can make it send your chat somewhere. The owner's web search switch turns all of this off. Pages that need a sign-in or build themselves with JavaScript may show little or no text.

**It plays your music.** Owner and admins, in the web app and the downloaded file: "play Blinding Lights", "put on the album Thriller", "play my gym playlist". Any model works, even one that can't use tools. It picks the closest match, typos included, and starts it by itself, on [Spotify](#spotify), or on [Apple Music](#apple-music) when that's the only one connected (or the one you name). A song goes on with the rest of its album. The answer is just that: "Now playing Blinding Lights by The Weeknd on Spotify".

**The queue and the buttons work the same way**, each with one short line back:

| You ask | It answers |
| --- | --- |
| "add Halo to the queue" | Added Halo by Beyoncé to the queue on Spotify |
| "turn on shuffle", "shuffle off" | Shuffle is on in Spotify |
| "repeat", "repeat this song", "repeat off" | Repeat is on in Spotify |
| "pause", "resume", "skip", "go back" | Now playing (the song) by (artist) on Spotify |
| "volume 40", "louder" | Spotify volume is 40% |

Songs go to the queue of whatever is playing now; when nothing is, to Spotify, or Apple Music if that's the only one connected, and the song simply starts. On Apple Music you can also say "play … next"; Spotify only has the one queue. It only says something was added or changed when the player confirmed it. On an iPhone the volume of music in the web app is set with the phone's own buttons, as Apple allows nothing else.

- **iPhone, with Saints Service closed:** Apple stops a web app's sound when you close it. So with **Spotify**, the AI plays through the phone's own Spotify app whenever Spotify can see it (open the app once first), and that keeps going. **Apple Music** can't be started from outside, so there the music plays in the web app, and the answer has an **Open in Apple Music** link for its own app.
- **The downloaded file** plays by itself; the phone's web app can be closed.
- iPhones sometimes refuse to start sound without a touch. It's then tried again, and otherwise starts at your next touch anywhere.

**Copy a problem, paste it with its pictures.** Copy a question on the site you're on and paste it into Ask AI: its pictures come along, with "[Image 1]" where each was, and equations drawn by KaTeX, MathJax or Canvas's equation images arrive as LaTeX, not garbled text. Pictures from the site itself are read directly; from other sites when they allow it, else through the Worker's `/image` route (public pictures only), else as a link. Copied somewhere else (another tab, a document), the clipboard's own HTML is read the same way. The message box takes several lines (Shift+Enter) and grows as you type.

**Owner controls.** Welcome → AI models → **AI tools**: turn web search or pictures off, and set **pictures per person each day** (default 10; yours aren't limited). The Worker enforces it: it only lets web search, pictures and plain functions through to OpenAI (never code interpreter, file search or remote MCP servers on your key), counts the pictures actually made, and tells the AI to explain when someone is over the limit.

Voice input via the browser's speech recognition, and optional read\-aloud for responses via speech synthesis — both local, both free, neither needs a key.

### Terminal and slash commands {#terminal}

Type `/` in the Ask AI box and a command menu opens: keep typing to filter it, ↑/↓ to pick, Tab to complete, Enter to run, Esc to close. Anything without a slash still goes to the AI. In the box, ↑ and ↓ bring back earlier commands.

| Command | What it does |
| --- | --- |
| `/solve` | The quiz solver on the current page; the answer grid appears in the conversation |
| `/tutor` | Tutor mode: every question explained step by step |
| `/scan [question]` | Reads the page; with a question, answers it from the page |
| `/model [name]` | Shows the models, or switches the base model until the next sign-in (not when the owner set yours) |
| `/effort low\|medium\|high` | Reasoning effort |
| `/theme [name]` | Lists themes, or switches to one |
| `/config [section]` | Opens Settings, e.g. `/config panel` |
| `/terminal on\|off` | Switches the layout |
| `/compact` | Condenses the chat into a short summary the AI keeps using |
| `/clear` | Starts a new conversation |
| `/help [command]` | Lists commands, or explains one |
| `/welcome`, `/insights`, `/chat`, `/messages`, `/music`, `/proxy`, `/games`, `/eaglercraft`, `/study`, `/notes`, `/humanize`, `/grammar`, `/saved`, `/admin` | Open that section |

Commands follow the owner's feature switches (with `quiz` off, `/solve` isn't offered) and only list sections your account can open.

**Terminal layout.** Settings → Panel → **Layout → Terminal** (or `/terminal on`) swaps the sidebar for one prompt: a monospace transcript, a `>` prompt and a status line with your name, model and effort. A command that opens another section shows **← Back to terminal** at the top. In the terminal, an unknown `/word` says so; in the classic panel it's sent to the AI as a normal message. The layout is saved per account.

### Admin shell {#admin-shell}

![The shell under a playing song](docs/screenshots/19-player-buttons-shell/03-shell-music.png)

A command line for **the owner and admins**, in the web app and the downloaded file. Open it with **>_** at the top, **Ctrl+\`** on a keyboard, or `/shell` in Ask AI. Nobody else gets the button, and the server checks every command that touches the site again.

| About | Commands |
| --- | --- |
| **Music** | `play [song]` (also `play album …`, `play playlist …`, `… on apple`), `pause`, `resume`, `skip`, `back`, `queue <song>`, `now`, `vol 40`, `seek 1:30`, `seek +15`, `shuffle`, `repeat`, and for Spotify `lyrics`, `eq [preset]`, `mono`, `sleep 30` |
| **Console** | `open <section>`, `theme <name>`, `ask <question>`, `fullscreen`, `reload`, and in the downloaded file `update` |
| **Computers** | `pair [name]`, `computers`, `ssh [computer] [command]`, `claude [what to ask]`, `tools`, `get <tool>`, `scan`, `devices`, `lan get <url>`, `lan post <url> <body>`, `unpair <computer>`: see [your own computer](#own-computer); `texts [who]`, `text <who> <message>` (the owner only): see [your texts](#texts); `wisp [computer] [node \| python]`, `wisp stop`, `wisp new`, and in the downloaded file `wisp use <address>`: see [a Wisp server of your own](#own-wisp); `cloud [stop \| save \| reset \| status]`: see [a cloud computer](#cloud-computer) |
| **Server** | `where`, `curl [-I] <url>`, `dig <name> [type]`, `tcping <host> [port]` |
| **Site** | `status`, `online`, `users [part of a name]`, `user <name>`, `mute <name> 30m`, `unmute`, `warn`, `kick`, `block`, `unblock`, `check`, `audit 20` |
| **Site, owner only** | `banner <text>`, `announce <text>`, `feature <name> off` |
| **Shell** | `help [command]`, `whoami`, `history`, `clear`, `exit` |

- What affects other people asks first; Enter alone means no. Names must be exact; a near one is only suggested.
- Tab finishes a word, or tap a suggestion. ↑ brings back earlier commands, Ctrl+L empties the screen, Ctrl+C stops waiting, Esc closes it. `theme aurora && play paper boats` does two in a row; the second only if the first worked.
- Everything done to the site is in Admin → Audit, like the same thing done by button.
- It only knows these commands: it never runs code in the console, so nobody can talk you into pasting something harmful there. Deleting accounts, roles, PINs and keys stay in Admin. The exception is `ssh`, which is a real shell on a computer you paired yourself (below).
- What you typed is kept nowhere. Signing out, or reloading, clears it.

**Tests:** `node tests/browser/admin-shell.mjs` (file, web app and phone); its music commands: `node tests/browser/spotify-sound.mjs out file-3`.

### A terminal on your own computer {#own-computer}

![Claude Code running on a paired computer, in the shell](docs/screenshots/20-terminal/01-claude.png)

The admin shell can open a real terminal on **your own computer** (a laptop or desktop at home, a Raspberry Pi, a server), like `ssh`: its shell, in the console, where `claude`, `vim`, `htop`, `nano`, `less` and the rest work as they do in the computer's own Terminal app. From there it can also look around that computer's **home network** and talk to the devices on it, such as an ESP32 board, so Claude (running on that computer) can build an interface for them.

**How it reaches your computer.** A browser can't open an ssh connection, and the Worker can't reach into a home network (a router lets nothing in). So a small program, [`agent/saints-agent.py`](agent/saints-agent.py), runs on the computer and **connects out** to the Worker, the way a browser does; nothing is opened on the router. When you type `ssh`, the Worker gives the console a one-minute, one-use ticket for that computer, and passes the bytes between the console and the computer's shell. The agent is plain Python 3 with nothing to install (macOS and Linux have Python; on Windows, get it from python.org).

**Pair a computer** (once):

1. In the shell, type `pair` (or `pair laptop` to name it). It shows a code, which works once for 10 minutes, and the command to run, with buttons to copy it or to download the agent.
2. On the computer, in its Terminal (PowerShell on Windows), run that command. On a Mac or Linux it's:
   ```bash
   curl -fsSLo saints-agent.py https://donnajbe.viztrrx.workers.dev/term/agent.py && python3 saints-agent.py --pair ABCD-EFGH
   ```
3. The shell says when it's connected. From then on, `python3 saints-agent.py` connects it again, and `python3 saints-agent.py --install` starts it with the computer (a systemd user service on Linux, a LaunchAgent on a Mac, the Startup folder on Windows).

**On a Mac:**

- Python from [python.org](https://www.python.org/downloads/) comes without the list of certificate authorities it needs for secure connections, so other Python programs fail with `CERTIFICATE_VERIFY_FAILED` until you run *Install Certificates.command* (Applications → Python 3.x). The agent doesn't need that: it uses the Mac's own list. The server's certificate is always checked.
- With `--install`, the Mac asks whether Python may find devices on your local network: press **Allow**, or `scan` can't use that Mac. Later: System Settings → Privacy & Security → Local Network. Started from Terminal, it needs no permission.
- `get` uses [Homebrew](https://brew.sh); without it, `get brew` first. `get git` without Homebrew installs Apple's Command Line Tools (a window opens on the Mac itself).

![pair: the code, the commands to run on the computer, and the buttons](docs/screenshots/20-terminal/02-pair.png)

**Then:**

| Command | What it does |
| --- | --- |
| `computers` | Your computers, which are online, and their addresses |
| `ssh` | A terminal on your computer (`ssh laptop` when you have more than one; `ssh laptop htop` runs a command first) |
| `claude` | Claude Code on your computer, in that terminal (`claude "fix the build"` asks it something to start) |
| `scan` | Finds the devices **on the Wi-Fi this device is on** (see [below](#scan-wifi)): address, what each one probably is (ESPHome, WLED, Tasmota, an ESP32 with Arduino OTA, Raspberry Pi, Home Assistant, printer, camera, router…), its names (mDNS, the router's), open ports, its web page's title, and boards plugged in by USB |
| `devices` | What the last scan found |
| `tools` | The command-line tools installed there, with their versions (bash, git, node, npm, python, pip, claude, gh, docker, go, cargo, esptool, arduino-cli … about 50 it looks for), and which installer it has |
| `get node` | Installs a tool there; see [Installing tools](#get-tools) |
| `lan get http://192.168.1.50/` | A request to a device on the Wi-Fi this device is on; also `lan post http://esp32.local/led {"on":true}`, `put`, `delete`. JSON comes back laid out |
| `wisp` | A Wisp server there, with a `wss://` address for the Proxy; see [below](#own-wisp) |
| `texts` | Your iMessage and SMS, through your Mac (the owner only); see [below](#texts) |
| `screen` | Your Mac's screen, to see and use from here, locked or not (the owner only); see [below](#mac-screen) |
| `unpair laptop` | Removes it; its key stops working at once |

![scan, devices, and lan get/post to an ESP32 at home](docs/screenshots/20-terminal/03-scan-and-lan.png)

#### Which Wi-Fi `scan` and `lan` look at {#scan-wifi}

**The one the device you're using is on**, where the file or the app is open. Never the server's or the cloud computer's (they're in data centers), and never the Wi-Fi of a paired computer that's somewhere else.

- **On its own, no paired computer needed:** the page asks every address on its own network. It takes about 20 seconds. A browser can find what has a web page (an ESP32 with a web server, WLED, a router, a printer) and which other addresses are in use, but not makers, names or other ports.
- **With a paired computer on the same Wi-Fi,** that computer does it, because it sees all of that. It has to prove it is on the same network first: your browser gives a one-time name that only answers inside the local network, or its address with a one-time secret. A computer at home is left alone while you're at school, even where both use the same addresses. The server refuses a scan without that proof, and so does the computer.
- **A device must allow web pages to read it** for `lan` to show its answer without a paired computer (WLED does). Requests like `lan post http://192.168.1.50/led {"on":true}` get there either way. For your own ESP32, add `server.enableCORS(true);` before `server.begin()` (WebServer.h), or `DefaultHeaders::Instance().addHeader("Access-Control-Allow-Origin", "*");` (ESPAsyncWebServer). Any website you visit could then read it too.
- **The downloaded file** scans without a question. **The web app** makes Chrome and Edge ask once whether it may find devices on your local network: press Allow.
- **It found the wrong network, or none?** Give the start of this device's address (its Wi-Fi settings show it): `scan 192.168.5`.
- **It finds nothing at school or in a café?** Many public networks keep devices from seeing each other (client isolation). Nothing on them can be scanned.
- **To look around your computer's network from elsewhere,** go there: `ssh homepc`, then `python3 saints-agent.py --scan`.
- Computers paired before December 26 have an older agent that can't prove where it is. Download it again there (`pair` shows the command) and restart it.

![scan from the file alone, on its own Wi-Fi](docs/screenshots/20-terminal/08-scan-this-wifi.png)

The same account somewhere else, with a computer paired at home (same addresses, other devices):

![scan elsewhere: the computer at home isn't used](docs/screenshots/20-terminal/09-scan-elsewhere.png)

**In the terminal:** typing goes to the computer, including **Esc**, **Ctrl+C**, **Ctrl+L** and the arrows. **A−/A+** change the text size. **←** (Leave) goes back to the command line; the terminal keeps running on the computer for 15 minutes and `ssh` brings it back as it was. Closing the shell or the console does the same. If Wi-Fi drops, or a phone put the app away, it notices and reconnects by itself, and what you type meanwhile waits for it; if the computer itself doesn't answer (asleep, say), the header says so. On a phone, a row of keys the phone keyboard lacks sits under it: Paste, Select, ^C, Esc, Tab, Ctrl and Alt (they stay down for the next key), arrows and `~ | / -`.

**Select, copy and paste:**

| | With a mouse | On a phone or tablet |
|---|---|---|
| Select | Drag; double-click a word, a path or a web address; triple-click a line; Shift+click to extend. In a program that uses the mouse itself (vim, htop), hold **Shift** (on a Mac, **Option** works too) | Hold a finger on a word, then move on or drag the handles. **Select** in the key row takes what's on the screen, **Select all** everything above it too |
| Copy | **Cmd+C**, or **Ctrl+C** while something is selected (with nothing selected it stops the program), **Ctrl+Shift+C**, or right-click → Copy | **Copy**, above what's selected |
| Paste | **Cmd+V** or **Ctrl+V**, or right-click → Paste | **Paste** in the key row, or hold an empty place |

A long line the terminal wrapped is copied as one line. Where the browser doesn't hand over the clipboard, Paste opens a small box to paste into.

<img src="docs/screenshots/20-terminal/10-phone-select.png" alt="A word selected in the terminal on a phone, with Copy, Paste and Select all" width="300">


<img src="docs/screenshots/20-terminal/05-phone.png" alt="The terminal on a phone, with its key bar" width="300">

#### Installing tools: `tools` and `get` {#get-tools}

`get <tool>` works out how to install a tool on that computer, shows the command, then runs it **in a terminal there**, so you see it work, and where `sudo` asks for that computer's password you type it there (it never passes through the console). When it's done the shell is still open; **←** leaves.

- It knows about 50 tools by name, with the right package for each installer: `git`, `node` (also `npm`), `python`, `pip`, `pipx`, `uv`, `bash`, `zsh`, `fish`, `tmux`, `vim`, `nano`, `htop`, `jq`, `curl`, `wget`, `ripgrep`, `fd`, `ffmpeg`, `sqlite`, `make`, `cmake`, `gcc` (build tools), `gh`, `docker`, `go`, `rust`, `java`, `claude`, `pnpm`, `yarn`, `bun`, `deno`, `typescript`, `wrangler`, `esptool`, `platformio`, `mpremote`, `arduino-cli`, `kubectl`, `brew` …
- It uses the computer's own installer: `apt` (Debian, Ubuntu, Raspberry Pi OS), `dnf`/`yum` (Fedora), `pacman` (Arch), `zypper`, `apk` (Alpine), Homebrew (Mac), or `winget`/`choco`/`scoop` (Windows). Claude Code comes from its official installer (`curl -fsSL https://claude.ai/install.sh | bash`; on Windows `winget install Anthropic.ClaudeCode`), Rust from rustup.
- Other ways, named in front: `get npm:typescript` (npm, globally), `get pip:esptool` (pipx, which keeps each program apart and works where pip refuses to install system-wide; pip itself when there's no pipx), `get cargo:ripgrep`, `get go:golang.org/x/tools/gopls`, `get apt:ffmpeg`, `get brew:wget`.
- A name it doesn't know is asked of the installer as it is (`get cowsay` → `apt-get install -y cowsay`), and then it asks you first.
- What's installed already says so (`git is installed on laptop already (2.43.0)`); `get git --force` runs the installer anyway. On another computer: `get node on laptop`.

![get cowsay: the command, then it runs in a terminal there](docs/screenshots/20-terminal/07-get.png)

On the computer itself, `python3 saints-agent.py --tools` lists the same, and `--plan node` prints what `get node` would run, without running it.

#### Your texts, through your Mac (owner only) {#texts}

![A conversation in the console, from the Mac's Messages](docs/screenshots/20-terminal/15-texts.png)

`texts` in the shell shows the iMessage and SMS conversations of **your own Mac**, and new ones as they come in; you answer right there, in the web app and the downloaded file. No Apple developer account is involved: a small program on the Mac reads the message list the Messages app keeps there, and asks the Messages app to send. It needs a paired Mac that is on and signed in to Messages.

**Set it up** (once, at the Mac itself or with Screen Sharing, because macOS takes these answers only on its own screen):

1. Pair the Mac if it isn't yet (`pair`, above).
2. In the Mac's Terminal:
   ```bash
   curl -fsSLo saints-agent.py https://donnajbe.viztrrx.workers.dev/term/agent.py && python3 saints-agent.py --messages
   ```
   It makes a small app on that Mac, **Saints Messages** (compiled and signed there, with Apple's free Command Line Tools), and updates the agent.
3. System Settings opens at **Full Disk Access**: turn on *Saints Messages*. This is for reading. If it isn't in the list, press **+** or drag it in from the Finder window that opens too.
4. The Mac asks whether *Saints Messages* may control *Messages*: press **Allow**. This is for sending.
5. Two extras follow, each optional: **Ctrl+C** leaves one out, and running the command again asks for it again.
   - **Accessibility** for *Saints Messages*: for locations, muting and *Mark as read*.
   - The Shortcuts app opens with one shortcut, *Saints Focus*: press **Add Shortcut**. It's for switching Focus.
6. For green (SMS) texts to people without iMessage, on your iPhone: Settings → Apps → Messages → Text Message Forwarding, turn this Mac on.

Set up before these extras came? Run the same command once more. The first two switches stay as they are.

**Then:**

| Command | What it does |
| --- | --- |
| `texts` | All conversations. The box at the top finds a person, or takes a new number or e-mail address |
| `texts mom` | That conversation |
| `text mom on my way` | Sends it without opening anything. It asks first unless the name is exactly one person's; `text "Ada Byron" thanks` for a name with a space |

**What it shows:** names from the Mac's Contacts, groups, photos, replies, reactions, edited and unsent messages, and under your own messages when they were delivered and read (*Read 3:42 PM*, for people who send read receipts). Click a message for all its times. A message that isn't delivered says why. If the answer gets lost on the way, it says that the message may have been sent and never sends it again by itself; **Try again** is safe then, because the Mac remembers what it was already asked to send.

**Texts to Android phones (green).** A number that isn't on iMessage gets the message as a text message by itself, like on an iPhone, and so do the next ones. A Mac has no phone line: your iPhone sends these for it, so your carrier's prices apply. If one says **Not delivered: your iPhone didn't send this text for the Mac**, press **How to fix it**. It asks the Mac what's wrong and lists what to check:

1. On your iPhone: Settings → Apps → Messages → Text Message Forwarding, turn this Mac on. If it isn't in the list, sign in to the same Apple Account on both, with iMessage on.
2. Already on? Turn it off and on again. The iPhone has to be on and online, and able to send a text to that person itself.
3. On the Mac: Messages → Settings → iMessage. Your phone number must be ticked, and chosen at "Start new conversations from".

`python3 saints-agent.py --messages check` says the same in the Mac's Terminal: only counts and settings, no names or texts. If a green text sent in the Mac's own Messages app fails too, it's one of these three and not this console.

**Read receipts the other way.** Reading here tells nobody: a message stays new on your Mac and iPhone until you press **Mark as read** under it. That opens the conversation in Messages on the Mac for a moment, and the other person sees *Read* if you have read receipts on.

**Locations.** Whoever shares their location with you in Find My:

- in their conversation, the place stands next to their name, with a small map under it. A click on the place hides or shows the map, and a click on the address opens it large. In a group it's everyone there who shares with you.
- the **Locations** tab has everybody, with the address, how far from the Mac, how long ago, and one map. **Refresh** brings Find My to the front on the Mac for a few seconds, so that it asks for newer places; it doesn't while someone is typing there.

![The Locations tab](docs/screenshots/20-terminal/18-texts-places.png)

Apple has no other way in, so the Mac reads what its own **Find My app** shows in the People list, and draws the map with Apple's Maps. The app opens there in the background when you open `texts`. It has to be signed in, and the Mac logged in with its screen unlocked. People are matched by their name in your Contacts; if two contacts have the same name, neither gets a place in a conversation. A place without an address (only a town) gets a pin with a wide ring: it's somewhere around there.

**Mute.** The bell in a conversation is **Hide Alerts** in the Mac's Messages, for people and groups. It mutes them on that Mac; your iPhone has its own Hide Alerts. To press it, the Mac brings that conversation to the front for a moment. If there's something new in it, the console says first that the other person may see *Read*.

**Focus and Do Not Disturb.** The moon at the top lists your Focuses, the ones you made too, shows which one is on, and switches them. With *Share Across Devices* on (Settings → Focus), your iPhone follows. Macs let only the Shortcuts app switch a Focus, so that one shortcut does it. New Focuses appear by themselves.

![Focus](docs/screenshots/20-terminal/19-texts-focus.png)

**What it can't do:** send photos or reactions, or delete. Videos and files are named, not shown. A photo that is only in iCloud comes after you open that conversation on the Mac.

**Who can see them.** Only the owner's account: the Worker refuses everyone else, admins included, before the Mac hears of it, and an admin's shell doesn't list the commands. The texts pass through the Worker to your page and are stored nowhere on the way; the Audit log says that they were opened and that a Focus was switched, not with whom, what was said or where anyone is. In the page they are in memory only, gone when you leave `texts` or sign out. The same goes for locations: the Mac looks them up only while `texts` is open and writes them down nowhere. The addresses go to Apple's Maps for the map; **Google Maps** gets one only if you press that button. Three things to know:

- Whoever is signed in as the owner sees them, so sign out on a shared computer.
- Full Disk Access is a strong permission. *Saints Messages* runs a script in your own user's folder, so other programs that already run as you on that Mac could use it too. Turn it off when you don't want it: `python3 saints-agent.py --messages off` removes the app and what it runs, and the switches can go in System Settings.
- Accessibility is another strong one: a program with it can see and press anything on that Mac's screen. *Saints Messages* only reads Find My's People list, and presses *Hide Alerts*, *Mark as Read*, and in Find My a person's entry and its Close button. Texts, sending and Focus work without it.

**In the Mac's Terminal,** and for Claude Code running there, the same works as commands (add `--json` for programs):

```bash
python3 saints-agent.py --messages list
```
```bash
python3 saints-agent.py --messages read mom
```
```bash
python3 saints-agent.py --messages send mom "on my way"
```
```bash
python3 saints-agent.py --messages people
```
```bash
python3 saints-agent.py --messages mute mom
```
```bash
python3 saints-agent.py --messages focus "Do Not Disturb"
```

(`unmute mom` and `focus off` are the other way.)

<img src="docs/screenshots/20-terminal/16-texts-phone.png" alt="A conversation on a phone" width="300"> <img src="docs/screenshots/20-terminal/20-texts-phone-place.png" alt="A conversation with someone who shares their location, on a phone" width="300">

(The people, numbers and places in these pictures are made up, and so are the maps in them: on a real Mac they are Apple's.)

#### Your Mac's screen (owner only) {#mac-screen}

![The Mac's screen in the console, with Spotlight open](docs/screenshots/20-terminal/21-screen.png)

`screen` in the shell shows **your own Mac's screen** and lets you use it from here: mouse, keyboard, clipboard and sound, in the web app and the downloaded file, on a computer, a Chromebook or a phone. It works while the Mac is locked too: you see its lock screen and type the password.

**Set it up** (once, at the Mac itself, because macOS takes these answers only there):

1. Pair the Mac if it isn't yet (`pair`, above).
2. In the Mac's Terminal:
   ```bash
   curl -fsSLo saints-agent.py https://donnajbe.viztrrx.workers.dev/term/agent.py && python3 saints-agent.py --screen
   ```
   It makes a small app on that Mac, **Saints Screen** (compiled and signed there, with Apple's free Command Line Tools), and updates the agent.
3. System Settings opens twice: turn on *Saints Screen* at **Screen & System Audio Recording** (to see) and at **Accessibility** (mouse and keyboard). If it isn't in the list, press **+** or drag it in from the Finder window that opens too.
4. macOS may ask whether *Saints Screen* may "bypass the system private window picker": press **Allow**. It asks that again about once a month; then you can press it from the console as well.
5. It shows your **screen key**, 20 letters and digits. Type it into the first device you use.

**Then** type `screen` (or `screen studio` with more than one Mac): your PIN, on the first device the screen key, and the Mac is there.

**Your other devices** need only your PIN: sign in to the same account, in the web app or the downloaded file, and type `screen`. (The first device says so when it's ready, a few seconds after the picture is there. Agents before 1.8.0 can't do that yet: run the command from step 2 once more.)

| In the bar | What it does |
| --- | --- |
| Pointer | Use the mouse and the keyboard, or only look |
| ⌘ | Shortcuts that this device would keep for itself: Spotlight, ⌘Tab, Mission Control, Spaces, Force Quit, volume, brightness… |
| Copy, Paste | The clipboard. ⌘C and ⌘V take it along by themselves |
| Display | Which display, when the Mac has more than one |
| Sliders | How sharp, how many pictures a second, and whether Ctrl is ⌘ |
| Speaker | The Mac's sound, here |
| Lock | Locks the Mac. While it's locked: a field for its password, typed in for you |
| Full screen | In Chrome and Edge every shortcut goes to the Mac then, ⌘Tab and Esc too. Hold Esc to leave |

- **Without an Apple keyboard**, Ctrl is ⌘ and the Windows or search key is ⌃. The sliders change that.
- **On a phone**, one finger moves the pointer like on a trackpad and a tap clicks; tap, then hold and move, drags. Two fingers scroll, two apart zoom, a tap with two (or a long press) is the right button. One button changes to *Direct*: it clicks where you touch. The keyboard button brings a bar with esc, tab, ⌃ ⌥ ⌘ ⇧ and the arrows.
- **How fast:** up to 120 pictures a second, when the Mac's display has 120 (ProMotion), the line is fast enough and this device's browser shows that many. A display with 60 gives 60, and Safari shows pages 60 at most. On a slow line it makes the pictures smaller first, so that it still moves. The numbers in the bar are measured: pictures really painted, the way there and back, and the line.
- **How sharp:** what stands still is there pixel for pixel, without the softness of video, a moment after it came to rest, and so is what you type (photos come as very good JPEG, and with *Sharpest* exactly too). Only what moves is video. The picture has as many pixels as your window shows, up to 3840 × 2304, and more of the Mac's own when you zoom in. *Sharpest* (sliders) always takes all of them; *Data saver* sends small, softer video only.
- When nothing moves, almost nothing is sent. When the page is hidden, nothing is.

**While it's open, the Mac shows it:** a red notice, and *Screen shared* in its menu bar with **Stop** and **Stop, and keep it off**. You get a notification, and the Audit log has when it was opened and closed (never what was on it).

**Locked and unlocked:** if you unlocked the Mac from here, it's locked again when you close the screen, and a minute after a connection that broke off and didn't come back. After half an hour without a key or a click the Mac ends it.

**Who can get in:**

- Only you: the owner, signed in, with the PIN typed each time. (A connection that breaks comes back without it for up to four hours, with a pass that works once, in the same sign-in only.) Wrong PINs lock the account like at the sign-in. Admins don't have the command, and the Worker refuses them.
- The **screen key** never leaves your devices and the Mac. What goes over the line is encrypted between the two with keys made new for each visit, so the Worker in between passes on what it can't read, change or repeat.
- **How your other devices get it:** a device that has the key puts a copy into your account, locked on that device with your PIN (and once more by the Worker). It's given out only right after the right PIN, and is thrown away when you change your PIN. So **your account and your PIN together are enough to get in**: take a PIN that nobody guesses, the longer the better. Someone who had the Worker's secrets and its storage could also try out short PINs on that copy.
- **Stricter:** `screen share off` deletes the copy. Then a new device has to be given the screen key itself, and your account with your PIN is not enough. `screen share on` allows it again.
- **A device was lost or stolen:** change your PIN, which signs out everywhere, and make a `new-key` on the Mac (below).
- The Mac opens no port. One visit at a time; a new one ends the one before.
- On a device, the key is kept so that the browser uses it but doesn't give it out. `screen forget` removes it there; with your PIN that device can get it from your account again.
- The web app's own code comes from the Worker each time. The **downloaded file** doesn't, so it's the stricter of the two.

At the Mac, in its Terminal:

```bash
python3 saints-agent.py --screen key
```
```bash
python3 saints-agent.py --screen new-key
```
```bash
python3 saints-agent.py --screen off
```

(`key` shows it again. `new-key` makes another one and locks every device out; type it into one of them, and the others follow with your PIN. `off` turns it all off; `--screen` alone turns it on again.)

**What can't work:** a Mac that is off, asleep, or not past its first sign-in after a start (FileVault: nothing runs before that). Plugged in, the Mac stays awake for this; on battery it may fall asleep. With the lid closed and no other display there's no picture. Some films show black, as in any recording.

<img src="docs/screenshots/20-terminal/22-screen-locked.png" alt="A locked Mac: its lock screen, and the field for its password" width="520"> <img src="docs/screenshots/20-terminal/23-screen-phone.png" alt="The Mac's screen on a phone" width="240">

(The Mac in these pictures is one of GitHub's, for tests.)

#### A Wisp server of your own, with a `wss://` address {#own-wisp}

The [Proxy](#browser) of the downloaded file connects through a [Wisp](https://github.com/MercuryWorkshop/wisp-protocol) server. One you start on your Mac, another paired computer or the cloud computer says it listens on `127.0.0.1:5001`, which only that computer can reach. In this console it also gets a real address, which works from anywhere:

![A Wisp server started in the terminal, with its address](docs/screenshots/20-terminal/12-wisp-terminal.png)

- **Start one** with `wisp mac` (any computer's name) or `wisp cloud`, or type the command yourself in a terminal there: `npx -y @mercuryworkshop/wisp-js --port 5001` (Node; the name has a hyphen, not a dot) or `python3 -m wisp.server` (Python 3.11 or newer, after `pip install wisp-python`). `wisp mac python` uses Python, in a folder of its own (`~/.saints-wisp`). Any port works.
- **Its address** is printed under what the server says, and a line above the terminal has **Copy** and, in the file, **Use in the Proxy**. `wisp` shows it again. It stays the same for that computer, so the Proxy is set once.
- **It runs until you shut it down.** Close the terminal, the shell (**✕**), the page or the browser: the server keeps running, without the 15-minute limit other terminals have. If it ends by itself, or its computer restarts, the agent starts it again and the address stays the same. A Mac doesn't go to sleep by itself while one runs (closing a MacBook's lid still puts it to sleep), and after a restart it's back once you're logged in, as the agent is.
- **Shut it down** with **Shut down**: above its terminal, or in the file under Proxy → Wisp server → **Change**, next to the computer. `wisp stop` shuts them all down (`wisp stop mac`: that computer's), and so does Ctrl+C in its terminal. It then stays down.
- **On the cloud computer** the same holds: with a server on it, it doesn't stop after 30 idle minutes, and if Cloudflare restarts its machine it's started again within a few minutes. Cloudflare bills it all that time, [about $1 a day](#cloud-cost). `cloud stop` stops it with the server.
- **The address is the key.** Whoever has it can browse through that computer's internet, so share it only with people you trust. `wisp new` gives the computer another address; the old one stops at once.
- **Older agents** can't do this (1.3 gives a server its address, 1.4 keeps it running). On the computer: `curl -fsSLo saints-agent.py https://donnajbe.viztrrx.workers.dev/term/agent.py && python3 saints-agent.py --install`. For the cloud computer: `cloud stop`, then `cloud`. Then start the server once more.

<img src="docs/screenshots/20-terminal/14-phone-wisp.png" alt="The same on a phone: the line with Copy above the terminal" width="300">

How it works ([`web/wisp.js`](web/wisp.js)): the agent notices what a server prints in a terminal ("listening on …"), and asks that port whether it speaks Wisp. The address is on the Worker (`/wisp/<computer><secret>/`). When a proxy connects there, the Worker tells the agent, which connects out to the Worker and to the server on its own `127.0.0.1`; the Worker passes the messages between the two. Only a port where the agent found a Wisp server can be reached that way. Opened in a browser as `https://…`, the address says whether the server is running. The first connection (and then at most one every 10 minutes) and each new address are in Admin → Audit.

**For Claude, on that computer:** `python3 saints-agent.py --scan --json` prints the same scan as JSON, so Claude Code can find your devices itself and write the code that talks to them.

**What it may do, and who may use it:**

- Only the owner and admins, in the web app or the downloaded file, and each person sees only the computers they paired. Pairing, opening a terminal, scans and device requests are in Admin → Audit.
- Device requests (`lan`) go only to home addresses (192.168.x.x, 10.x.x.x, 172.16–31.x.x, `*.local`, …) and a paired computer follows no redirects. It scans and sends them only for a browser on its own network (see [which Wi-Fi](#scan-wifi)).
- On the computer: `--no-shell` turns terminals off, `--no-lan` turns scans and device requests off, `--no-wisp` gives Wisp servers no address, `--forget` deletes its key, `--uninstall` stops it starting with the computer.
- It doesn't get around anyone's security: it is your computer, reaching out with your permission.

**The terminal itself** is [`web/vt.js`](web/vt.js), written for this, after the terminals built into computers (VT100/VT220 and xterm): 16, 256 and 24-bit colours, bold/italic/underline styles, the alternate screen full-screen programs use, scroll regions, wide letters and emoji, line drawing, bracketed paste, mouse reports, focus events, synchronized output, and the replies programs ask for (cursor position, colours, device attributes). Block and line characters are drawn rather than taken from the font, as real terminals do, so boxes and logos have no gaps. `tests/vt.test.mjs` runs vim, less, nano, top, bash and claude in tmux and checks the screen comes out the same.

**The Worker's own commands** (`where`, `curl`, `dig`, `tcping`): the Worker isn't a computer with a shell (it runs this site's code in the Cloudflare data center nearest you, with no programs or files), but it can look things up on the public internet. `curl` only reads (GET or HEAD) public addresses.

**On Windows** the agent opens the Command Prompt in a simple mode, where line-by-line commands work but full-screen programs don't; `pip install pywinpty` gives it a real terminal.

**Tests:** `node --test tests/vt.test.mjs tests/term.test.mjs tests/wisp.test.mjs tests/cloud.test.mjs tests/texts.test.mjs tests/texts-more.test.mjs`, and `node tests/browser/own-computer.mjs` (the web app with a real agent, vim and claude, tools and get; the downloaded file and its update banner; a phone; typing, selecting, copying and pasting with a mouse and with a finger, also after connections that died without a word; the cloud computer; `wisp`: real Wisp servers on both, and the file's Proxy browsing through them; `keep`: those servers with their terminal closed, killed, the agent restarted and the cloud computer's machine gone, and the buttons that shut them down; both need `npm i --no-save @mercuryworkshop/wisp-js@0.4.1`, and `WISP_VENV` for Python's; `texts` and `places`: a Mac with made-up messages, Find My, Focus and maps; and `wifi`: two homes with the same addresses, on Linux as root with pyroute2). `tests/mac/real-mac.py` runs the Mac parts on GitHub's macOS machines, with made-up messages (`.github/workflows/mac-agent.yml`).

### A cloud computer {#cloud-computer}

![The cloud computer: a terminal on a Linux machine in a Cloudflare data center](docs/screenshots/20-terminal/06-cloud.png)

`cloud` in the shell opens a terminal on a **Linux computer of your own in the cloud**, with no computer of yours needed: Debian 13, as `root`, with **bash, git, Node.js 24, npm, pnpm, Yarn, Python 3, pip, pipx, uv, Claude Code, the GitHub CLI (`gh`), gcc and make, tmux, vim, nano, htop, jq, ripgrep, curl, wget, ssh, sqlite** and more already there. `apt-get install`, `npm install -g`, `pip install` and `get <tool>` add anything else (it has the internet). `tools` and `get` work on it as on your own computer.

| Command | What it does |
| --- | --- |
| `cloud` | Starts it if it isn't running (about a minute), then opens a terminal on it. `ssh cloud` does the same; so do `ssh` and `claude` when you have no computer of your own paired |
| `cloud stop` | Saves its files, then stops it |
| `cloud save` | Saves its files now (it keeps running) |
| `cloud reset` | Throws its saved files away; the next `cloud` starts a fresh one, from the newest image (after asking) |
| `cloud status` | Running or stopped, since when |

**Its files.** It saves itself (a snapshot of its whole disk: your files, and what you installed) when you type `cloud stop`, and **by itself after 30 minutes with nothing typed and nothing printed**, then stops. (Not while a [Wisp server](#own-wisp) runs on it: that keeps it on until you shut the server down.) The next `cloud` starts it from that save. While it runs, nothing is lost by leaving the terminal or closing the console. If it's stopped some other way (Cloudflare restarts machines now and then), what changed since the last save is lost: `cloud save` after important work. A save that isn't used for 30 days expires. Keep code in git and push it, as on any computer.

**How it works.** It is a container that a second Worker, [`cloud/worker.js`](cloud/worker.js) (`saints-cloud`), starts with [Cloudflare Containers](https://developers.cloudflare.com/containers/), one per person, from the image in [`cloud/Dockerfile`](cloud/Dockerfile). Inside it runs the same agent as on your own computer, which connects out to this site's Worker; the terminal reaches it the same way. Who may start whose computer is decided by this site's Worker: the console takes a one-minute, one-use ticket from it to the cloud Worker, which brings it back here to ask whose it is. Each start gives the cloud computer a new key, so an older one stops working. Starting, stopping and resetting it are in Admin → Audit.

**Setting it up (once).** It needs the **Workers Paid plan** ($5 a month) and isn't on until the cloud Worker is deployed:

1. Deploy `cloud/`. Either connect a second **Workers Build** to this repository with **root directory** `cloud` (Workers Builds runs Docker for you), or from a computer with [Docker](https://docs.docker.com/get-docker/) running:
   ```bash
   cd cloud && npm install && npx wrangler deploy
   ```
   It is deployed as `saints-cloud`, at `https://saints-cloud.viztrrx.workers.dev`. The first deploy builds and uploads the image, which takes several minutes.
2. That's all when both Workers are on `workers.dev` on the same account: the site's Worker finds `saints-cloud` next to itself. Elsewhere, set the site Worker's `CLOUD_URL` variable to the cloud Worker's address, and the cloud Worker's `SERVER` (in [`cloud/wrangler.jsonc`](cloud/wrangler.jsonc)) to the site's.

Until then, `cloud` says it isn't set up, and nothing else changes.

**What it costs.** <a id="cloud-cost"></a>Containers are billed for the time they run, on top of the $5 a month: the plan includes 25 GiB-hours of memory, 375 vCPU-minutes and 200 GB-hours of disk each month, then $0.0000025 per GiB-second of memory, $0.000020 per vCPU-second and $0.00000007 per GB-second of disk; data out is $0.025 per GB beyond 1 TB in North America and Europe. It runs as `standard-1` (½ vCPU, 4 GiB memory, 8 GB disk) by default: memory and disk are charged for that size while it runs and CPU for what it uses, so an hour costs about $0.04 when it's idle and $0.07 when it's busy, after the included amounts (about 6 hours a month of it). It stops by itself after 30 minutes of nothing. A Wisp server keeps it on all the time: about $0.90 a day for memory and disk, plus the CPU it uses, so roughly $1 a day until you shut the server down. `INSTANCE` in `cloud/wrangler.jsonc` makes it smaller (`basic`: ¼ vCPU, 1 GiB, 4 GB) or bigger (`standard-2` … `standard-4`); `IDLE_MINUTES` changes when it stops. Saves are free while Cloudflare's container snapshots are in beta. Check [Cloudflare's pricing](https://developers.cloudflare.com/containers/pricing/) for the current numbers.

**Changing what's in it:** edit `cloud/Dockerfile` and deploy `cloud/` again. Keep each step in it under about 200 MB. Cloudflare's registry takes a while to confirm each step's files (about 22 seconds for 30 MB), and Docker's own upload gives up after 30 seconds (`failed commit on ref … timeout awaiting response headers` in the build log), so `cloud/docker.mjs` uploads the image instead: it waits as long as it takes and tries again. `cloud/.env` tells `wrangler` to use it; it holds no secrets. Small steps keep each wait short. That's why it installs in several steps, and why Claude Code, one very big program, is in the image in four parts that `start.sh` joins at the first start. A cloud computer started from an older save keeps the older image (`cloud` says when a newer one is out); `cloud reset` moves to the new one.

### Selection assistant {#selection-assistant}

![The selection toolbar above highlighted text](docs/screenshots/selection-bubble.png)

Select text on any page, or inside an embedded frame from the same site, and a compact toolbar appears next to it. It shows your primary tools, and **More** holds the rest in four groups:

- **AI:** Ask AI, Answer, Explain, Summarize, Simplify, Define, Translate, Humanize, Fix grammar, Debug code.
- **Learning:** Solve quiz, Hint, Practice quiz, Make flashcards.
- **Research:** Search the web, Research, Ask in Page Insights.
- **Productivity:** Save, Add to Notes, Copy clean text.

Answers open in a small popup with Copy, Save and Try again. Everything follows the current theme, including theme previews and custom themes. On phones the toolbar becomes a bottom tray.

![The grouped More menu with keyboard shortcuts](docs/screenshots/selection-more.png)

![An Explain answer next to the selection](docs/screenshots/selection-explain.png)

**Keyboard shortcuts.** They only act while text is selected and you are not typing in a field, so they never take over ordinary typing. The defaults use Alt+Shift (⌥⇧ on a Mac), because Ctrl and ⌘ shortcuts belong to the browser.

| Action | Windows / Linux | Mac |
| --- | --- | --- |
| Ask AI | Alt+Shift+/ | ⌥⇧/ |
| Answer | Alt+Shift+Enter | ⌥⇧↵ |
| Solve quiz | Alt+Shift+Q | ⌥⇧Q |
| Explain | Alt+Shift+E | ⌥⇧E |
| Summarize | Alt+Shift+M | ⌥⇧M |
| Search the web | Alt+Shift+F | ⌥⇧F |
| Save | Alt+Shift+S | ⌥⇧S |
| Repeat last tool | Alt+Shift+R | ⌥⇧R |
| Move focus to the toolbar | Alt+Shift+K | ⌥⇧K |

**Make it yours** in **Settings → Controls → Selection assistant**:

- Choose up to five primary tools, and reorder or remove them.
- Turn single tools or whole groups off, and star favorites.
- Record new shortcuts by pressing them. Browser shortcuts such as Ctrl+C are refused, and a conflict asks before moving a shortcut from another tool.
- Pick a style: Compact, Comfortable, Minimal (one button) or Expanded (a list with shortcuts). You can also set the position, animation and behavior.
- **Smart tool ordering** puts the likeliest tools first for what you selected: a quiz question, a single word, code or a long passage. Turn it off to always use your own order.
- Reset restores the assistant's defaults and nothing else.

Controls also lists every keyboard shortcut in the console.

Settings are saved per account. The owner can turn the whole assistant off, or single tools, with the `selection` and `sel_<tool>` feature switches. Existing switches also apply: turning off `quiz` hides Solve quiz. A tool the owner turned off can't be turned back on in Settings, and Settings says why.

![Settings → Controls → Selection assistant](docs/screenshots/settings-selection.png)

### Chat {#chat}

![Chat room](docs/screenshots/chat.png)

Public and private chat rooms that run through your Worker. Signed\-in users can report a message; reports land in Admin → Moderation.

Each room's messages live in their own Durable Object (`CHAT_ROOMS`, see `chat/room.js`), which takes one message at a time and stamps it in order. Before, a room was a single Workers KV value rewritten on every send; KV can take up to a minute to sync between Cloudflare locations, so two people sending at about the same time from different places could erase each other's message (the push notification still went out). Messages from before the change are carried over the first time a room is opened.

**Staff chat.** Moderators, admins and you get a **Staff chat** item right under **Chat** in the sidebar (with its own unread badge). It opens a built-in `#staff` room; tapping **Chat** goes back to the room you were in. Everyone else never sees the item or the room, and the Worker itself refuses them: reading or posting to `staff` without proof answers "no such room". Proof is a signed-in account whose role is moderator or admin (Admin → Users → a person → Role; it takes effect on their next sign-in), your owner code, or an admin token connected in Admin. Nobody can create or delete a room named "staff"; the nightly chat cleanup empties it like the others.

**Read receipts**, iMessage style: under your newest message (while it's the latest in the room, since a reply says it was seen) a small grey line reads **Delivered** once the room has it, then **Read by kj 3:42 PM**, **Read by kj and dub …** or **Read by kj, dub and 2 others …** once someone has had it on screen. A message only counts as read while that person's Chat tab is open and visible; a notification or another tab doesn't count. Each room keeps everyone's "read up to" point in its Durable Object; hovering the line lists each reader and when.

**Who's typing.** While someone types in the room you're looking at, a grey bubble with three bouncing dots shows under the conversation: **kj is typing…**, **kj and dub are typing…**, or **Several people are typing…**. It appears within a couple of seconds, stays through a short pause, and goes away when they send or empty the box (or after 15 seconds without typing). People who can't post (blocked, muted, banned from the room, or while chat is read-only) never show as typing, and nobody sees themselves.

**Who's here.** Above the messages: faces with a coloured dot and a line like **kj and dub are here · 2 online**. Tap it for the full list: **In this chat** (green: has this room on screen), **Online** (amber: has the console open, Chat not on screen), **Typing…**, or **Last seen 20 min ago** (grey) for anyone who was in the room in the last week.

**Reactions** (iMessage tapbacks ❤️ 👍 👎 😂 ‼️ ❓). Double-click a message (computer), double-tap or press and hold it (phone), or use the ☺ button that shows on hover. One reaction per person per message: picking another replaces it, picking the same one (or tapping your own pill) takes it off. Each shows as a small pill with a count under the message; hover to see who. On phones the bar also has **Copy**.

**Replies.** Pick **↩ Reply** in a message's bar (or the ↩ button on hover on a computer). A banner above the box shows who you're answering (✕ or Esc cancels); the sent message carries a small quote of the original, and tapping the quote jumps to it and highlights it. Replying to one of the owner's messages sends the owner a "mentions" alert.

**Unsend.** Your own messages show **Unsend** in their bar for 2 minutes after sending (the server enforces the 2 minutes and that it's yours). Everyone then sees "kj unsent a message" (you see "You unsent a message"); quotes of it say "Unsent message", its reactions go, and a photo in it is deleted. Push notifications that already went out can't be taken back.

**@mentions.** Type `@` in the message box and a list of names appears (people in the room and recent senders); arrows and Enter/Tab or a tap pick one. A message that mentions you is highlighted for you, with your `@name` in bold, and you get a pop-up if Chat isn't on screen. **Mention alerts** (Settings → Account) puts a phone notification on your device when someone @mentions you in #public or staff chat (each person turns it on for their own device; on iPhone it needs the Home Screen app). Private rooms never send mention alerts, and staff chat only alerts staff.

**Polls.** Type `/poll Pizza or tacos?` (it splits "X or Y" into two options) or `/poll Where to? | Park | Mall | Beach` (2 to 6 options), or tap 📊 for a template. Everyone sees a poll card with bars and counts that update live; tap an option to vote, another to change, the same one again to take your vote back. Hover an option to see who picked it.

**Edit.** Your own message has **Edit** in its bar for 2 minutes after sending: the box takes its text with an "Editing message" banner; Enter saves, ✕ or Esc cancels. Everyone sees the new text marked "edited", and quotes and pins follow it. Polls can't be edited.

**Pinned messages.** Staff (moderators, admins, you) get **📌 Pin** in a message's bar. Up to 3 pins per room; the newest shows above the chat for everyone (tap it to jump there, `1/3 ›` to see the others, ✕ to unpin for staff). Unsending a message removes its pin.

**Voice messages.** Tap the mic next to the message box, talk (up to 30 seconds; a red dot and a timer show), then **Send** (or **Cancel**). Everyone gets a small player. The Worker checks the file really is audio and streams it in pieces so it plays on iPhone. Up to 40 a day per network.

**Quiet hours.** Admin → Moderation → **Chat quiet hours** (off unless you turn it on): between the two hours you pick (your time zone), chat is read-only for everyone but staff. People see "🌙 Quiet hours: chat is read-only until 6 AM" and their message box is off; staff see that they can still post.

**Chat effects.** A message saying "congrats", "congratulations", "gg" or 🎉 sets off confetti on everyone's screen who has the chat open; "happy birthday", "hbd", 🎂 or 🎈 sends up balloons. Each person can turn effects off in Settings → Account → **Chat effects**; they never play for people who have reduced motion turned on.

**Flair and badges.** In Admin → Users → a person → **Flair** you give someone a badge shown next to their name in chat (⭐ VIP, 🎮 Gamer, 💎 Supporter, 🎨 Artist, 📚 Scholar, 🔥 Legend, 🎵 Music, 👑 Royalty; **Remove flair** takes it off). Moderators and admins get a 🛡 automatically. In the "who's here" list people also show their 🔥 day streak (2+ days) and 🧠 trivia points.

**Weekday streaks.** Opening the console on weekdays in a row (Monday to Friday, your time zone) builds a streak, shown as 🔥 on Welcome → Your activity → **Weekday streak**. Using it every day Monday to Friday is a 5-day streak. Weekends don't count and don't break it: someone on 5 on Friday is still on 5 over the weekend and goes to 6 when they open it Monday. A streak can start on any weekday (it doesn't have to be Monday). Missing a weekday starts over.

**Daily trivia.** Every day at 12 PM (your time zone) a question appears in #public as a notice; the first person to type the right answer in chat wins a point ("🎉 kj got it! The answer was Paris. kj has 3 trivia points."). If nobody gets it, the next day's notice gives the answer. The questions come from a built-in list of 60 (no AI key needed, so the answers are always right). Admin → Moderation → **Fun features** turns trivia off or asks a question right now.

**Game leaderboards.** Your personal bests in the scored games (Snake, Tetris, 2048, Reaction Test, Typing Test and 17 more) go to a top 10 per game, one entry per person; open **🏆 Leaderboard** under a game to see it (lower is better for Reaction Test and Guess the Number). A new #1 is announced in #public ("🏆 kj set a new record in Snake: 1,240"), at most once per game every 10 minutes; Fun features can turn those posts off. Scores that aren't humanly possible are refused.

**Share a song.** In Music, the 💬 button on the now-playing bar shares the song to the chat room you're in. Everyone sees a card with the title and artist and a **▶ Play** button that plays it in their console (songs from the shared library, Audius, or someone's **My music** uploads).

**Grouping.** Several messages in a row from the same person (within 5 minutes) show their picture and name once, with the rest as plain lines underneath, like iMessage. Someone else's message, a reply or a 5-minute gap starts a new group. On a computer, hovering a grouped line shows its time and the ↩ / ☺ buttons.

### The owner name {#owner-name}

The owner is **ivan** (it was viztrrx until 2026-10-20). It's set in `wrangler.jsonc` (`"vars": { "OWNER": "ivan" }`), which replaces any `OWNER` variable in the Cloudflare dashboard on each deploy; the Worker's own default is also `ivan`. To change it again, edit both and push. Things saved under the old name (its My music, memory, conversations) stay with that name, which is now an ordinary account.

**First time as ivan** (on the web or in the app): sign up as `ivan` with your PIN. If the server says the name is reserved, connect Admin (Admin tab → your admin token), then Settings → Memory → **Set up your owner PIN**, type the PIN twice. After that, sign in as `ivan` with that PIN anywhere, on several devices at once.

### Resetting your own PIN (owner) {#owner-pin}

If Settings → Memory → **Reconnect** says "Wrong PIN." (or "This name is reserved for the console's owner"), tap **Forgot your PIN? Reset it** there. It shows when Admin is connected (or your owner code is entered) on that device, which proves it's you, so the old PIN isn't needed. Type a new PIN twice and tap **Reset PIN**: it becomes your PIN on that device and on the server (your owner account is created if it didn't exist yet), Memory connects, older sign-ins on other devices are signed out, and you get a security alert. Everyone else uses **Forgot PIN?** on the sign-in screen.

### Messages: direct messages and group chats {#messages}

![Messages](docs/screenshots/13-messages/5-list-unread.png)

**Messages** sits right under **Chat** in the sidebar, with an orange **NEW** label until you've opened it on that device. It needs a signed-in account.

- **New message** opens a direct message with one person (type their name; names you can pick are suggested). Starting a second one with the same person opens the same conversation.
- **New group** makes a group chat: give it a name, add 2 to 19 other people. Anyone in it can **Add people** and **Rename** it; the person who started it can **Remove someone**; anyone can **Leave**. The group shows a notice for each change.
- A conversation works like a chat room: replies, reactions, photos, voice messages, polls, edit and unsend, typing, "who's here" and read receipts.
- Your list shows each conversation's latest message and how many you haven't read; the Messages item in the sidebar has a red badge with the total. Phone alerts (Settings → Account → Mention alerts) also cover new messages, at most one a minute from the same person.
- **Hide** takes a direct message off your list until they message you again.
- Up to 20 new conversations a day per person (the owner isn't limited).

**Safety review (owner and admins).** You and admins get a **Safety review** button there: it lists every conversation, and opening one shows it **read-only** (no message box; the Worker also refuses posts). Your viewing leaves no "Read by" and doesn't show you as "here". Each conversation opened this way is written to Admin → Audit (`/dm/review-open`). Moderators don't have it. You only get push alerts for conversations you're in.

**@everyone, in every chat.** Type `@everyone` (it's in the `@` list) in #public, a private room, staff chat, a group or a direct message. The message is highlighted for everyone in that chat, like a mention, with a pop-up for people who have the console open, and a phone alert for people with Mention alerts on: in #public everyone with alerts, in staff chat the staff, in a group its members, in a private room the people who've been in it. To stop spam it alerts **once every 10 minutes per person**. A second one within 10 minutes still sends, as plain text, and the sender is told it didn't alert anyone. You, admins and moderators aren't limited. At most 60 phone alerts per @everyone.

**Stats on Welcome.** A **Saints Service stats** card on Welcome, the same for everyone: members, online now, messages today and this week (#public and private messages counted together; only counts, never who wrote to whom or what), group chats, and the top three chatters in #public this week, trivia points, weekday streaks and game records. The Worker works it out at most once a minute (`/stats/public`).

**Pop-up notifications on Chrome and Chromebooks.** Saints Service runs injected into websites on Chromebooks, so it shows its own Chrome notifications (on a Chromebook they appear at the bottom right and in the tray by the clock):

- **Turn on:** the 🔔 strip in Chat or Messages, or Settings → Account → **Pop-up notifications**. Chrome asks "Allow notifications?" once for each website Saints Service is opened on; choose **Allow**. The page never asks by surprise.
- **What pops up:** direct and group messages, @mentions and @everyone by default; pick "plus every chat message" for all of #public too. Nothing pops up for a chat that's already on your screen.
- **When:** while Saints Service is open in a Chrome tab (any website, or the app), even when that tab is in the background or another window is in front. Chrome may hold them back up to a minute in a tab that's been in the background a while. With no tab open, nothing in a web page can run; for that, use **Mention alerts** in the Saints Service app (below), which sends push alerts while Chrome is running.
- **Only once:** with Saints Service open in several tabs or on several websites, each message pops up once (the Worker hands each message out once per browser), and not at all where this browser already gets the same alert from the app.
- **Clicking one** brings the tab to the front and opens that conversation or room.
- **Not showing up?** Click the icon left of the address bar → Site settings → Notifications → Allow, then reload. On a Chromebook, also make sure Do Not Disturb is off (click the clock). Settings → Account → **Send a test** checks it.

**Mention alerts (push, also with no tab open):** in the Saints Service app (`/console/` on the Worker, installable in Chrome), Settings → Account → Mention alerts → Turn on. It covers direct messages, @mentions and @everyone. On a website, the card has an **Open the Saints Service app** button.

### AI usage meter {#usage-meter}

Anyone you give a limit to (Admin → Users → a person → **Quota overrides**, or a quota for everyone in AI & Usage) sees a slim meter under the console's header on every tab: **AI requests today** (or **this month**), a progress bar, how many are left, and when it resets. It turns amber at 80% and red at the limit ("Daily limit reached. AI requests are paused until …"). A per\-minute rate shows as a short note instead of a bar. People without a limit, and you, never see it. The numbers come from the same counters the Worker enforces, refreshed on every status check and right after each AI request. Daily quotas reset at midnight UTC (8 PM New York time in summer, 7 PM in winter); monthly ones on the 1st.

### Study {#study}

![A flashcard deck built from the page](docs/screenshots/study.png)

Generates flashcard decks from whatever page you're on, with spaced practice and grading.

### Notes {#notes}

![Organized study notes from a passage](docs/screenshots/notes.png)

Paste a passage; the AI reads it, researches it across the web, and writes organized study notes. It keeps the passage, the notes, and the research in context, so follow\-up questions get answered against the whole thing rather than starting cold.

### Humanize {#humanize}

![Humanize rewriting stiff text](docs/screenshots/humanize.png)

Paste text that reads stiff or machine\-written and get a rewrite that sounds like a person wrote it. Meaning, facts and length stay the same. The same rewrite is in the selection bubble.

### Grammar {#grammar}

![Grammar fixing errors and explaining each fix](docs/screenshots/grammar.png)

Fixes real grammar, spelling and punctuation errors only, and lists each fix with the reason. Style and word choice stay yours.

### Saved {#saved}

![Saved insights, calendar and scratchpad](docs/screenshots/saved.png)

Insights you save get organized into folders and a calendar view, alongside an autosaved scratchpad and a 25/5 Pomodoro timer.

**Context memory.** Each saved insight has a 🧠 toggle. Switch it on and that insight travels with every later AI request as background the assistant already knows — so a worked explanation you saved on question 7 informs the answer to question 9, or notes from one page carry into a different one. It's opt\-in per insight and off by default, on purpose: a blanket "remember everything" turns every unrelated note into a source of confusion and costs tokens on every request. Selected insights go in newest\-first up to a character budget, and the prompt tells the model that when saved context conflicts with the page currently open, the page wins.

### Admin Command Center {#admin-command-center}

![Admin Command Center overview](docs/screenshots/admin-overview.png)

A full admin surface in its own sidebar pane, **Admin**. It appears after the old gesture (click the **Account & sync** heading five times, then enter the PIN `1029`), or automatically for a signed\-in account the owner has made a moderator or admin. Connect with the `ADMIN_TOKEN` (owner) or `COADMIN_TOKEN` (moderator); the token is kept in memory for the session only.

Every number comes from the Worker and every action is authorized there. The UI only hides what your role can't use, based on `/admin/whoami`. Sections:

- **Overview**: users, active now, AI requests, latency, tokens, memory, moderation and security counts, a 7\-day chart, recent admin activity and system health. **When people are online**: a 7 × 24 heatmap of how many people have the console open, by day and hour in your time zone (sampled once an hour, averaged over the last 4 weeks; hover a cell for the number) with the busiest time called out. **Weekly report**: this week so far (people active and new, chat messages with the top three chatters across every room, AI requests, subscription money), with **Send it to my phone now**; it also arrives on its own every Sunday at 6 PM (notification "Weekly report").
- **Users**: search, filter and sort; an inspector with usage history, sessions, security events, audit history, role, per\-user quotas and moderation actions.
- **AI & Usage**: requests, failures, rate limits, latency, tokens and model mix over 7 or 30 days; global quotas; masked assigned keys with a health test; this device's model overrides and playground.
- **Memory**: aggregate memory health. The owner can open one user's memories only with a stated reason, and that view is audited.
- **Security**, **Moderation** (reported chat messages, live users, rooms), **Content & Data** (broadcasts, backups, local data), **System**, **Automation** (scheduled jobs with manual runs), **Developer** (diagnostics that never include secret values), **Audit log** and **Danger zone** (each action needs a typed phrase such as `MAINTENANCE`).
- **Command palette**: Ctrl/⌘ K inside the Admin pane, filtered by your permissions.

Roles are `owner`, `admin`, `moderator` and `user`. Permissions live in one map, `ROLE_PERMS`, in `worker.js`.

|  |  |
| --- | --- |
| ![User inspector](docs/screenshots/admin-users.png)<br>**Users** and the per\-user inspector | ![AI & Usage](docs/screenshots/admin-ai.png)<br>**AI & Usage** |
| ![Security](docs/screenshots/admin-security.png)<br>**Security** | ![Danger zone](docs/screenshots/admin-danger.png)<br>**Danger zone** with typed confirmations |
| ![Command palette](docs/screenshots/admin-palette.png)<br>**Command palette** (Ctrl/⌘ K) |  |

**Two honest limits, because they matter:**

*This is a soft lock, not security.* The PIN lives in the script, which is public — anyone who reads the source sees `1029`. It keeps a casual user out of the dashboard; it does not protect anything. What it no longer exposes is the credential: the `ADMIN_TOKEN` and the owner code are held in memory for the session only and are never written to `localStorage`, so bypassing the PIN gets you an admin panel with no authority — every action it offers is refused by the Worker without the token. You re\-enter the token once per session, which is the point.

*Seeing other people is real now — through your worker.* Because `localStorage` is per\-browser, the local log only shows this browser. To see everyone — including who's active right now — every instance sends a small heartbeat to your Cloudflare Worker's `/track` endpoint, and the Usage tab's Live view reads it back. This is proper analytics: the data lives server\-side in your Worker's KV store, and the Worker only returns it to a request carrying your `ADMIN_TOKEN`, so the logs are genuinely owner\-only and no secret ships in the public script. When telemetry is on, every user sees a one\-time notice that usage is recorded (their profile name, open times, and coarse location — country/region from Cloudflare, never a raw IP or anything they type). That notice is deliberately not removable: logging people who know they're logged is analytics; logging people who don't is spyware, and the second one isn't something this builds. Turn it all off by setting `TELEMETRY_ENABLED = false` near the top of `script.js`.

**Setting up live telemetry.** In the Cloudflare dashboard, on the same Worker you deploy `worker.js` to: (1) create a KV namespace under Storage & Databases → KV; (2) bind it to the Worker as a KV Namespace Binding named exactly `TELEMETRY`; (3) add an environment variable `ADMIN_TOKEN` set to a long random secret (use Encrypt); (4) deploy the updated `worker.js`; (5) in the admin console → Usage → Live, paste that same `ADMIN_TOKEN` into the token field and press Load live users, then turn on Auto\-refresh to watch it live. The token is held in memory for that session only — it is never saved to the browser, and it travels in an `Authorization: Bearer` header, never in the URL — so expect to paste it again after a reload. Until KV and `ADMIN_TOKEN` are set, `/track` no\-ops and the Live view tells you what's missing — the OpenAI proxy keeps working regardless. Cloudflare's free tier covers this comfortably for a personal\-scale user base.

**Moderating users.** Every row in the Live view has Block, Lock, and Kick buttons (Block and Lock flip to Unblock/Unlock once set). Each writes a moderation state to your Worker's KV against that username. Block gives the user a full\-screen "Blocked by the owner" page with your optional message and cuts off their AI features until you unblock. Lock is a lighter overlay that freezes their panel for a temporary pause. Kick forces a one\-time sign\-out; they can sign back in unless also blocked. Every client polls its own status every 15 seconds (and gets it on each heartbeat), so an action lands within about that long.

Be clear\-eyed about enforcement: this is JavaScript running in someone else's browser, so the block page, lock, and kick are client\-side — a technically capable user could edit them out of their own copy. The part that genuinely bites is server\-side: your Worker refuses to proxy AI requests for a blocked user (it checks the `X-GPA-User` the client sends and returns 403), so a blocked user loses the AI features for real. AI requests go through the Worker's `/v1/*` proxy, so blocking, the approval queue, per\-user freezes, quotas and the model allowlist all apply there. The gaps that remain, plainly: someone in direct mode with their own key bypasses the Worker entirely (that's their key to spend), and clients still on the old build only assert a username. Once everyone runs the current build, turn on **Require verified sessions** in Admin → Security so the Worker ignores asserted names entirely. For a personal tool shared with friends this is plenty; it is not a hardened access\-control system, and nothing client\-side ever can be.

### Claude in the admin console {#claude}

**Admin → Claude** (the owner and admins) is a chat with Claude Code about this repository. Ask a question or describe a change; Claude reads the code, edits it, runs the tests and pushes to `main`, which deploys it like any other push. Each chat keeps its history, so follow\-ups ("now make it blue") work. Pick the model (Opus, Sonnet, Haiku, Fable) and effort for each message.

It runs on the owner's **Claude Pro plan**: every message starts [`.github/workflows/claude-chat.yml`](.github/workflows/claude-chat.yml), which runs Claude Code in GitHub Actions with a token from `claude setup-token`. A reply takes a minute or two. Before pushing, the workflow checks the syntax of every changed JavaScript file and runs `npm test`; if a test that passed on `main` now fails, nothing is pushed and the chat says why. The reply, files changed, commit, tokens, time and estimated API\-equivalent cost come back to the Worker ([`web/console/claude.js`](web/console/claude.js)).

Setup, once:

1. On a computer with Claude Code, run `claude setup-token`, sign in with the Pro account and copy the token.
2. GitHub → this repository → Settings → Secrets and variables → Actions: add `CLAUDE_CODE_OAUTH_TOKEN` (that token) and `CLAUDE_CALLBACK_SECRET` (any long random text).
3. GitHub → Settings → Developer settings → Fine\-grained tokens: a token for this repository only, with **Actions: Read and write**.
4. Cloudflare → Workers & Pages → `donnajbe` → Settings → Variables and Secrets: add the secrets `GITHUB_TOKEN` (step 3) and `CLAUDE_CALLBACK_SECRET` (the same text as step 2).

Limits worth knowing:

- Changes go live on `main` without review. If one breaks the console, fix it from GitHub or revert the commit (each reply links it).
- Claude's 5\-hour and weekly plan limits aren't available to other sites, so the tab shows its own usage (messages, tokens, time, estimated cost) and links to [claude.ai/settings/usage](https://claude.ai/settings/usage) for the plan's real numbers.
- Admins can send `CLAUDE_ADMIN_DAILY` messages a day (25 unless set) and see only their own chats; the owner sees everyone's and has no cap. Moderators and users don't see the tab.
- Messages are workflow inputs, so anyone who can see this repository's Actions runs can read them. Don't put secrets in a message.

### Memory {#memory}

![Settings → Memory](docs/screenshots/settings-memory.png)

Ask AI, Notes Q&A and page questions can remember durable facts between conversations: explicit requests ("remember that…"), preferences, profile facts and project context. Memory is stored per account on the Worker (`mem:u:<user>` in KV), is only ever read with that account's signed session, and never crosses users. Passwords, keys, tokens, sensitive categories and instructions aimed at the AI are refused. Inferred facts that matter are confirmed with you first. Manage everything in **Settings → Memory**: search, filter, edit, delete, "why do you remember this", projects, pause and clear.

Memory needs a server account. Signing in or signing up links your local profile to one automatically; the PIN still never leaves the browser, only a derived verifier does.

### Proxy (formerly Browser) {#browser}

![The Proxy tab](docs/screenshots/12-proxy-tab/1-connected.png)

The **Proxy** tab browses through the **Scramjet proxy**, the `viztrrx/frontend` Worker deployed at `https://frontend.viztrrx.workers.dev`. Scramjet is a general client-side proxy: its own page carries the address bar, search and browsing frame, and its service worker rewrites and tunnels traffic through the Wisp backend. The tab frames that page; the frontend reports the site its frame is on back to the console (`public/index.js` posts `{saintsProxy:1, type:"nav", url}`), which feeds the owner's activity log, the live status and the Proxy monitor.

- **Launching:** two ways. **In this tab**: in the downloaded file it just opens, and its bar has a Fullscreen button; elsewhere it needs the console fullscreen (**Enter Fullscreen**, then **Launch**), and leaving fullscreen hides it until fullscreen is back. **In a new window** opens the proxy in an about:blank window right away, with no fullscreen needed. **Close Proxy** unloads it.
- **Browsing:** on the start page, type in Scramjet's own search box. Once a site is open, an **address bar appears over the frame** (Scramjet's own box is covered then), like a browser: type a site, or plain words for a Google search, and what you typed stays as the placeholder (Safari-style). The console relays it to Scramjet. A **search is logged by the words you typed** ("tiktok"), shown as `Searched “tiktok”` in the activity log, live status, Proxy monitor and alerts.
- **If the tab won't load:** embedded Scramjet needs the host page to allow framing and (for some builds) cross-origin isolation, which an injected page may not provide. The launcher says to **launch in a new window (about:blank)** if the in-tab proxy won't load.
- **Cross-origin isolation:** Scramjet needs the page to be cross-origin isolated (its Worker sets COOP/COEP for this). A top-level context (the frontend opened as its own tab/window) is isolated; an embedded frame on an arbitrary injected page may not be. If the embedded proxy shows blank or errors, use **Open in a new tab** (the console offers it on a framing block). Verify behaviour on your own deployment.
- **Activity log:** each launch (in the tab or an about:blank window) and each site opened (origin + path, no query string) is recorded on the user's account for 90 days. The owner sees it in **Admin → Users → the user → Proxy activity** with a **live status** (using the Proxy now, where, and the site they're on; updates every 15 seconds and clears when they close it), and in **Admin → Proxy monitor**: **Live now** (who is on the Proxy, the site they proxied and are on, where, and since when; refreshes every 10 seconds), **Activity** for the day by user with the domains each one proxied (any day with the date picker), and pressing a name shows that person's history for the day. The paired admin app has the same **Proxy monitor** section. **Push alerts** ("Proxy tab: launches and sites opened", on by default, switchable per device) reach the owner's devices and admins with alerts on, for every user including admins, never for your own activity; reloading the same page within a minute doesn't alert twice. The Proxy tab and the privacy policy say this is recorded.
- **Blocked by the host page:** when the website the console is injected on forbids framing (`frame-src`), the tab says so and offers **Open in a new tab**.
- **The Scramjet frontend** and its Wisp backend live in separate repos (`viztrrx/frontend`, `viztrrx/scramjet-backend`); the frontend's reporter is in its `public/index.js`. Changing the proxy needs a redeploy of that Worker, not of this repo.
- **Where it runs:** the tab uses this Worker's own copy at `/px/` (see [the proxy at /px](#proxy-px)) as soon as `/health` says it's built (`proxy.ready`), and the separate `frontend.viztrrx.workers.dev` until then. An address saved in `gpa_proxy_server_url` (a path like `/px` is allowed) still wins.
- **The console's own bar:** Saints Search runs embedded (`?embed=1`) with its toolbar hidden, so the tab shows the console's bar over just the website: Back, Forward, Reload, Home, the address and search box, Games, Open in a new tab, Fullscreen (in the about:blank window) and Close. The bar sends commands to the frame and shows the address and Back/Forward from its state reports. Its tab strip isn't shown in the console (one site at a time); Open in a new tab gives the full Saints Search.
- **In the offline file:** the downloaded file opens from disk (`file://`), where browsers won't run Scramjet's service worker, so its Proxy tab runs the frontend's **local engine** instead. The Worker puts it in the file: from `/px/local/saints-local.js` when the deploy built the proxy, otherwise from the copy committed at `web/proxy/saints-local.js` (fetched from `main` like `script.js`; `LOCAL_PROXY_URL` overrides it), so it works without the Build command below. `npm run sync:proxy` rebuilds that copy from `../frontend` (it needs its `pnpm install`); commit it with the rest of `web/proxy/`. `build:offline` uses the same two copies, or `--local <file>`, or leaves it out with `--no-local`. Everything runs on the computer that opened the file: pages are fetched with libcurl (WebAssembly, TLS in the file) straight through the Wisp server, rewritten and shown in a sandboxed frame, with the file's own cookies, storage and history. No website is involved. Which Wisp server it uses is a setting (next point). Searches go to DuckDuckGo. Server-rendered sites work; heavy apps (YouTube's own site, Spotify, Discord, Google sign-in) mostly don't, and YouTube goes through Invidious. Blocked and AI sites, the activity log and alerts work as in the console. Without the engine in the file, the tab stays hidden. Test: `npm i --no-save @mercuryworkshop/wisp-js@0.4.1`, then `node tests/browser/offline-proxy.mjs`.
- **The Wisp server (downloaded file):** the launcher shows which one is in use; **Change** there, or the plug button in the proxy's bar, sets it to any `wss://` address. It takes effect at once (an open page loads again through it), is kept in this browser, and is tried right away: "It works (120 ms)", or why not. It also lists the owner's and admins' own computers, with **Use it** and **Shut down** where a Wisp server runs and **Start one** where none does; see [a Wisp server of your own](#own-wisp). **Use the default** goes back.

![The launcher in the downloaded file](docs/screenshots/20-terminal/11-proxy-launcher.png)

![The Wisp server setting](docs/screenshots/20-terminal/13-wisp-setting.png)


The tab shows only the launcher (Proxy, with "In this tab" and "In a new window") or, once launched, the browser, filling the page without scrolling at any panel size. Research from the selection assistant now goes to **Notes**, which reads the text, researches it and writes notes.

### Music {#music}

![The Music tab](docs/screenshots/music.png)

Three ways to play something:

1. **Search** — type a song name or description and it queries the official YouTube Data API, then plays the closest match in YouTube's own embed player.
2. **SoundCloud** — paste a track link, played through SoundCloud's official embeddable player.
3. **Local library** — list `raw.githubusercontent.com` URLs in `PRELOADED_TRACKS` at the top of `script.js` and they appear in the playlist on load, or click **Add audio files** to pick files off your own device for the session. This path is a plain `<audio>` element: no iframe, no network for local files.

Playback keeps running while you switch sections — the player stays in the DOM, just hidden.


**Rename your songs.** In Music → My music, ✎ on a song changes its **name**, **artist** and **file name**; ⬇ downloads it under that file name (the extension always matches the audio). After you upload a single song, its rename form opens filled in from the file name ("Artist - Title.mp3"). Everyone signed in can do this with their own songs; the owner and admins can also rename songs in the Shared library (logged in Audit).

**The player buttons** (here, in Spotify and in Apple Music) take their colors from the theme. The play button is a small planet; the ring around it fills as the song plays.

![The buttons in six themes](docs/screenshots/19-player-buttons-shell/01-buttons-in-six-themes.png)

### Spotify {#spotify}

A **Spotify** tab for **the owner and admins**, in two places: the web app (`/console/`, on your phone) and the downloaded file. It's our own player for your own Spotify account, with Home, Search, Liked Songs, Library, Queue, playlists, albums, artists, a now-playing bar and a device picker. Nobody else sees it, and it isn't in the console on other websites; the Worker checks this on every request. The owner can also switch it off in Admin → Control.

**Connecting:** open the web app on your phone, sign in, open **Spotify** and press **Connect Spotify**. That's the only place where Spotify's own sign-in page opens. Your sign-in is kept on the Worker under your Saints Service account, so the downloaded file you're signed in to with the same name opens your Spotify by itself. The file never opens a Spotify page and has no Spotify links.

**How it works:** the file asks the Worker for everything (`/spotify/*`). The Worker keeps your Spotify sign-in (encrypted, never sent to the browser), makes the Spotify Web API calls from a fixed list, and passes the cover art through (`web/spotify.js`). Sound comes from Spotify's official **Web Playback SDK** in a small frame the Worker serves, which shows up in Spotify as a device named "Saints Service".

- The SDK itself and everything it asks Spotify for (its live connection, licences, the songs) is carried by the Worker too (`web/spotify-relay.js`, `/spotify/r/<ticket>/…`). **In the file**, the frame's security policy allows the Worker and nothing else, so the computer never contacts Spotify. The songs pass through still protected; only the browser's own protected player opens them. The relay reaches Spotify's hosts only (not its websites or sign-in), and only with a ticket made for a signed-in owner or admin; it lasts a day and stops when they disconnect or lose the role.
- **In the web app** it's the same player, so the time on the lock screen can be put right (below) and the sound looked at. Its policy also lets sound itself, and only sound, come straight from Spotify's servers, which iPhones may need. If that player doesn't get a song going on a device (not ready after 15 seconds, or 12 seconds without any sound), the web app changes to Spotify's own frame by itself and the song goes on there; if that one works and the other never did, it stays that way for a week on that device. In Spotify's own frame the lock screen shows Spotify's wrong time.
- If the sound won't start on a computer, pick your phone in **Devices**: the file then controls Spotify there.

**The right time:** Spotify's player tells your phone or computer the time in milliseconds where seconds are expected, so a song of 3:13 showed as more than 53 hours on the lock screen. The player now hands over the real time (`web/spotify-card.js`), and dragging the time there goes to the right spot. In the tab, the clock follows what the player reports from the sound itself about once a second, instead of counting on its own from the start of the song.

**The song, big in the middle:** press the cover in the bar. Press it again, the arrow, Escape, or swipe the cover down to put it back where it was. Lyrics, Queue and the other buttons are there too. Apple Music has it as well.

**Mini player** (the small-window button in the bar; not on phones): a little window that stays on top of everything else, with the cover, the time, start again, back, pause, skip and what's up next. In the downloaded file it opens by itself with the first song you put on. Close it and it stays closed, also for the next songs, until you press the button; in the web app it opens by itself once you've used the button. It works in Chrome, Edge and ChromeOS; other browsers get an ordinary small window, from the button only. It closes with the page it belongs to, because that's where the music plays.

**Lyrics that follow the song:** the lyrics button in the bar. The line that's sung is lit and kept in view; press a line to go there in the song; scroll and it leaves you alone for a few seconds. They come from [LRCLIB](https://lrclib.net), a free library kept up by its users (Spotify doesn't give its lyrics to other apps), through the Worker (`web/lyrics.js`, `GET /spotify/lyrics`), which sends it the song's name, artist, album and length and nothing about you. Times are only used when the length matches yours within 3 seconds; without them the words show as plain text. Not every song is there.

**Sound** (the sliders button in the bar):

- **Equalizer:** Spotify's six bands (60 Hz to 15 kHz, ±12 dB) and its preset names; the values behind the names are ours. Double-click a slider for 0. Raising a band lowers everything else a little instead of making loud songs crackle. It's off until you turn it on, and then nothing touches the sound (`web/spotify-sound.js`).
- **Mono sound**, for one earbud.
- **Sleep timer:** 5 minutes to an hour, or the end of this song. The last seconds fade out.
- **The quality** Spotify is really playing in. Very high (256 kbps) is the most its web player gives; lossless is only in Spotify's own apps.
- On an iPhone or iPad there's no equalizer: Apple gives a web app nothing of a protected song's sound. Spotify's own app has one (Settings → Playback), which also counts for music you start here that plays in the app.
- The song stays protected all the way; only what would come out of the speakers goes through the filters, and nothing is kept. If a browser gives out no sound that way, the tab notices within about 8 seconds, goes back to the normal player and says so.

**Better sound on a bad connection:** Spotify's player holds only about 12 seconds of music and picks the quality from how fast the last pieces came in. So the relay waits seconds, not half a minute, for a piece of a song before asking again, and the player no longer starts in low quality because the browser guessed a slow connection (Data Saver is respected).

**The live queue:** the button next to Devices shows what plays now and what comes next, and follows the music by itself (on a wide window it's open from the start). Add songs with the **+** on any song, or with the search box in the queue; if nothing is playing, the song just starts. Press a song in the queue to skip to it. Spotify gives apps the next 20 songs at most, and doesn't let them remove or reorder songs.

**When something fails, it keeps trying:**

- Spotify's player tries three times to get a lost connection back, then stops without telling anyone: the song goes on, but the next one you press is refused with "no device". The tab now checks that Spotify still knows its player, and puts in a new one when it doesn't, with your music where it was.
- Pressing a song keeps trying for two minutes (dropped connection, Spotify in trouble, "slow down"), until it plays or you press something else. If a picked device is gone, it plays here.
- The relay asks again when Spotify can't be reached, and picks up a song that breaks off **or stops coming in** (4 seconds) from where it stopped, up to 12 times a piece. It never joins pieces of two different files. In the player's own page, a request for sound that gets lost on the way to the Worker is sent again before Spotify's player hears of it (it would give the song up).
- A song that still goes quiet is noticed: the clock waits along with the sound, and after 20 seconds the song is started again from the same place, in a new player if needed, with the rest of your list. Only then does it go on to the next song. (Spotify's own frame can't be looked at; there it happens when Spotify reports the song failed.)
- The player's address lasts a day. A new one is put in before it ends, while nothing plays or as a song starts.
- This tab's volume is its own: controlling a phone doesn't change how loud the music is when it comes back here.
- Skips and queue additions are never sent twice blindly.
- It stops only for what can't get better by itself: no Premium, a browser without protected audio, or a Spotify sign-in that has ended.

**Set it up once (owner):**

1. At [developer.spotify.com/dashboard](https://developer.spotify.com/dashboard) create an app (the app's owner needs Spotify Premium) and tick **Web API** and **Web Playback SDK**.
2. Add this Redirect URI exactly: `https://donnajbe.viztrrx.workers.dev/spotify/callback`
3. In Cloudflare: Workers & Pages → `donnajbe` → Settings → Variables and Secrets, add the secrets `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET`.
4. For anyone else, add their Spotify email under the app's **User Management**.

**Spotify's limits (2026):** a personal app is for you and up to five people you add, for non-commercial use; playing needs Premium; search gives 10 results at a time; apps no longer get an artist's top songs (the artist page searches instead); a sign-in lasts about six months, then the tab asks to connect again. Spotify's rules don't allow this as part of something people pay for, and its SDK is meant to be loaded straight from Spotify; carrying it through the Worker is not something Spotify offers or supports, so it could stop working or Spotify could switch the app off.

The same two keys are also used by Music → Playlists, which falls back to Spotify's public page when the API says no.

**Tests:** `tests/spotify.test.mjs`, and `node tests/browser/spotify.mjs` (connecting on an emulated iPhone, then the file opened from disk, against a stand-in Spotify; it checks that the file never contacts Spotify itself), and `node tests/browser/spotify-queue.mjs` (the live queue, and Spotify forgetting the player, refusing or being out of reach, in the web app and the file). `tests/lyrics.test.mjs`; `node tests/browser/spotify-relay.mjs` (a real browser with connections that drop, stall and break off; every equalizer band measured; a really encrypted song through the equalizer) and `node tests/browser/spotify-sound.mjs` (lyrics, equalizer, sleep timer, songs that get stuck; in the file, the web app and on an emulated iPhone). `node tests/browser/spotify-player.mjs` (the time on the page and the one the browser is given for the lock screen, the big song, the mini player, and the web app going back to Spotify's own frame; the stand-in player gives milliseconds, like Spotify's).

### Apple Music {#apple-music}

An **Apple Music** tab that works the same way as Spotify, for **the owner and admins**, in the web app (`/console/`) and the downloaded file: our own player for your own Apple Music, with Home, Search, Songs, Library, Queue, playlists, albums, artists and a now-playing bar. The Worker checks who's asking on every request. The owner can switch it off in Admin → Control.

**Connecting:** open the web app on your phone, sign in, open **Apple Music** and press **Connect Apple Music**. A page names the Saints Service account, and Apple's sign-in opens from its button. The file then opens your Apple Music by itself; it never opens an Apple page. If a home-screen app doesn't hear back from Apple's window, copy the link on that page and open it in Safari.

**How it works:** the Worker keeps your sign-in encrypted and makes the Apple Music API calls from a fixed list (`web/apple.js`). Sound comes from Apple's official player code, **MusicKit**, in a small frame the Worker serves.

- **In the file**, MusicKit and everything it asks Apple for (licences, the songs) is carried by the Worker (`web/apple-relay.js`, `/apple/r/<ticket>/…`). The player there holds no key: it starts with two placeholders, and the Worker puts the real ones in on the way to Apple's own music servers. The songs pass through still protected.
- **In the web app**, MusicKit runs the usual way, straight from Apple, with a key that lasts 12 hours and is made out to the Worker's address.
- There's no device picker: Apple has no way for an app to control another device.
- The big song and the mini player work as in [Spotify](#spotify).

**Set it up once (owner).** This takes the paid [Apple Developer Program](https://developer.apple.com/programs/); Apple gives music keys only to members.

1. At [Identifiers](https://developer.apple.com/account/resources/identifiers/list/musicId) add a **Media ID** with **MusicKit** ticked.
2. Under [Keys](https://developer.apple.com/account/resources/authkeys/list) make a key with **Media Services (MusicKit)** for that Media ID. Note its Key ID and download the `.p8` file (Apple lets you download it once).
3. In Cloudflare: Workers & Pages → `donnajbe` → Settings → Variables and Secrets, add three secrets: `APPLE_MUSIC_TEAM_ID`, `APPLE_MUSIC_KEY_ID` and `APPLE_MUSIC_PRIVATE_KEY` (everything in the `.p8` file).

**Limits:** playing needs an Apple Music subscription; the library and playlists need **Sync Library** on. A sign-in lasts about six months and Apple has no way to renew it, so the tab then asks to connect again. The browser must be able to play protected audio. Apple means MusicKit to be loaded straight from Apple; carrying it through the Worker is not something Apple offers or supports, so it could stop working or Apple could switch the key off.

**What protects both music tabs** (shared code: `web/vault.js`, `web/relay.js`): the relay reaches the service's own music hosts only, never its websites or sign-in; it answers only the player page itself, not other websites; a file's player link lasts a day and stops within a minute of disconnecting, connecting again, or losing the role; nothing may install itself on the Worker's address.

**Tests:** `tests/apple.test.mjs`, and `node tests/browser/apple.mjs`, which runs Apple's real MusicKit (downloaded when the test starts) against stand-ins for Apple's servers, with the browser's protected audio faked, and checks that the file never contacts Apple itself.

### Eaglercraft {#eaglercraft}

![The Eaglercraft tab before fullscreen](docs/screenshots/eaglercraft.png)

Minecraft 1.8 in the browser ([EaglercraftX 1.8](eaglercraft/README.md)) in its own tab: singleplayer, servers and Shared Worlds with friends.

- **Fullscreen is required.** The launch buttons unlock only once the browser reports the whole console is fullscreen (the same fullscreen as the ⛶ header button). Leaving fullscreen pauses the game and returns to the launcher, and *Resume* needs fullscreen again.
- **Launch Eaglercraft Here** plays it in the tab. **Launch in about:blank** opens an `about:blank` window with the same game frame, styled like the console, with its own fullscreen gate.
- **Everything goes through your Worker:** the game page, its files, and every server and Shared World relay socket. The game frame's security policy refuses any other connection. The one thing a Worker can't carry is WebRTC, so Shared World players connect to each other directly, or through a TURN server. *How it connects* shows each connection's actual path.
- **On the same Wi-Fi:** start a Shared World from the pause menu (**Invite**), and your friend joins with the code under **Multiplayer → Direct Connect → Join Shared World**.

**The game itself is not in this repository.** EaglercraftX is "All Rights Reserved", and a build contains Mojang's code, so neither can be redistributed. You build it yourself and point the Worker's `EAGLER_CLIENT` at it. Setup, the network path, and browser limits are in [eaglercraft/README.md](eaglercraft/README.md).

### Games {#games}

![The Games tab](docs/screenshots/games.png)

Tic\-Tac\-Toe, Rock\-Paper\-Scissors, Memory, Snake, 2048, Whack\-a\-Mole, Guess the Number, Hangman, Wordle, Connect 4, Minesweeper, Flappy, Word Scramble, Reaction Test, Tetris, Checkers, and Sudoku. Per\-game options, high scores, a pause screen with stats, fullscreen, and a match timer you toggle with `T`.

### Settings {#settings}

|  |  |
| --- | --- |
| ![Settings overview](docs/screenshots/settings-overview.png)<br>**Overview** | ![Theme gallery](docs/screenshots/settings-theme.png)<br>**Themes** (hover to preview, click to apply) |

Fourteen built\-in themes plus a fully custom one (hover a theme to preview it, click to apply), ambient particle backgrounds in a few styles with an adjustable play area, four panel size presets, typing speed and response font controls, and a customizable icon for the minimized button.

### Profiles and sync {#profiles-and-sync}

![Sign-in screen](docs/screenshots/sign-in.png)

An optional username \+ PIN profile that snapshots every `gpa_*` key. Move settings between browsers with a portable sync code — pure encode/decode, no server involved — or turn on cloud auto\-sync backed by your own JSONBin credentials.

The PIN is stored as a PBKDF2\-HMAC\-SHA256 hash with a random per\-profile salt and 210,000 iterations, so two people who pick the same PIN get different hashes and each guess against a copied profile costs real work. Profiles created by older builds hold a plain unsalted SHA\-256 hash; they still sign in, and are rewritten to the stronger format the first time their owner does. On a page served over plain HTTP, where browsers withhold `crypto.subtle`, the same PBKDF2 runs in JavaScript at a lower iteration count and re\-stretches itself next time you sign in somewhere secure. It is still a PIN on a device you don't control — it separates profiles and stops casual snooping; it is not a password manager.

* * *

## Versions and version history {#versions}

Every tab, every Settings section and every Admin section shows its own version and when it was last updated, in a small chip under its title. Click the chip to open that part's version history: each change with its version, date and time, what changed, and the commit it shipped in. **Settings → Advanced → Version history** shows every part side by side, plus the full release list.

![Ask AI version history opened from its chip](docs/screenshots/version-history.png)

![Settings → Advanced → Version history](docs/screenshots/settings-version-history.png)

**Where the numbers come from.** One list in `script.js`, `CHANGELOG`, has an entry for each change, taken from this repository's commit history with the commit's own id and time. Each entry names the parts it touched and how. Versions are then computed, never typed by hand:

- **Added** starts a part at `1.0.0`.
- **Redesign** bumps the major version.
- **Feature** bumps the minor version.
- **Fix** bumps the patch version.

To ship a change, add one entry to `CHANGELOG`. Every chip, the Advanced table and the tables below follow from it.

**Current version: Saints Service `v8.2.2`**, updated Oct 6, 2026, 10:30 PM EDT.

| Part | Version | Last updated |
| --- | --- | --- |
| Console shell | `v2.5.1` | Oct 6, 2026, 12:00 PM EDT |
| Selection assistant | `v2.0.2` | Sep 27, 2026, 7:09 AM EDT |
| Welcome | `v2.1.0` | Sep 27, 2026, 2:49 AM EDT |
| Page Insights | `v3.2.0` | Sep 27, 2026, 2:49 AM EDT |
| Ask AI | `v2.2.0` | Sep 27, 2026, 2:49 AM EDT |
| Chat | `v3.2.0` | Sep 27, 2026, 2:49 AM EDT |
| Music | `v2.1.0` | Sep 27, 2026, 2:49 AM EDT |
| Proxy | `v3.1.0` | Sep 27, 2026, 2:49 AM EDT |
| Eaglercraft | `v1.0.2` | Oct 6, 2026, 10:30 PM EDT |
| Games | `v2.1.0` | Sep 27, 2026, 2:49 AM EDT |
| Study | `v2.2.0` | Sep 27, 2026, 5:25 AM EDT |
| Notes | `v2.2.0` | Sep 27, 2026, 2:49 AM EDT |
| Humanize | `v2.1.0` | Sep 27, 2026, 2:49 AM EDT |
| Grammar | `v2.1.0` | Sep 27, 2026, 2:49 AM EDT |
| Saved | `v2.1.0` | Sep 27, 2026, 2:49 AM EDT |
| Settings | `v2.1.0` | Sep 27, 2026, 2:49 AM EDT |
| Admin | `v2.3.1` | Sep 27, 2026, 6:35 AM EDT |

<details>
<summary>Full release history</summary>

| Version | Date | Change | Commit |
| --- | --- | --- | --- |
| `v8.2.2` | Oct 6, 2026, 10:30 PM EDT | Worker deploys from GitHub with Wrangler; game traffic stays binary through the proxy | this release |
| `v8.2.1` | Oct 6, 2026, 6:00 PM EDT | Eaglercraft checks that your client build is reachable before launching | `875426e` |
| `v8.2.0` | Oct 6, 2026, 12:00 PM EDT | Eaglercraft tab: Minecraft 1.8 through your Worker, played in fullscreen, in the tab or an about:blank window | `008a2ea` |
| `v8.1.0` | Sep 27, 2026, 7:09 AM EDT | Console shortcuts work inside embedded frames; option to hide the reopen button | `a0a6611` |
| `v8.0.1` | Sep 27, 2026, 6:35 AM EDT | Shortcuts adapt to your OS and browser and never leak into the page | `e1094de` |
| `v8.0.0` | Sep 27, 2026, 5:25 AM EDT | Selection assistant rebuilt: personal toolbar, grouped tools, shortcuts, iframes and a phone tray | this release |
| `v7.2.0` | Sep 27, 2026, 2:49 AM EDT | Version and version history on every tab and section | this release |
| `v7.1.1` | Sep 27, 2026, 2:49 AM EDT | Selection bubble and answer popup styled and themed again on every page | this release |
| `v7.1.0` | Sep 27, 2026, 2:44 AM EDT | Admin, charts and status colors follow the current theme | this release |
| `v7.0.0` | Sep 27, 2026, 1:35 AM EDT | Admin Command Center, server-side AI memory, ↓↓ no longer touches the page | `f0264ad` |
| `v6.2.0` | Sep 27, 2026, 12:22 AM EDT | Press ↓ twice to show or hide the console; mini button taps fixed | `19ed299` |
| `v6.1.0` | Sep 27, 2026, 12:11 AM EDT | Hover a theme to preview it app-wide; click applies, leaving reverts | `a471090` |
| `v6.0.0` | Sep 26, 2026, 2:14 PM EDT | Every tab redesigned on the Settings design system | `3ee6303` |
| `v5.0.0` | Sep 26, 2026, 11:17 AM EDT | Settings and Theme redesigned into a 3D control center | `871c31b` |
| `v4.1.1` | Sep 26, 2026, 10:44 AM EDT | Add saints.js as a backup copy of script.js | `e1d9d7c` |
| `v4.1.0` | Sep 26, 2026, 10:38 AM EDT | OpenAI only; gpt-4.1-mini and gpt-5 enforced on load and sign-in | `b191afa` |
| `v4.0.3` | Sep 20, 2026, 7:11 PM EDT | Model-list requests no longer count against the daily quota | `22f1713` |
| `v4.0.2` | Sep 20, 2026, 7:06 PM EDT | Admin unlock re-shows hidden tabs immediately | `2545da9` |
| `v4.0.1` | Sep 20, 2026, 6:57 PM EDT | Proxy defaults to https://localhost:4141 | `08a74c2` |
| `v4.0.0` | Sep 20, 2026, 6:31 PM EDT | Browser tab replaced by a Scramjet-powered Proxy tab | `104759e` |
| `v3.5.0` | Sep 20, 2026, 6:15 PM EDT | Opt-in local-proxy routing in the Browser tab | `3c8e3a2` |
| `v3.4.3` | Sep 20, 2026, 5:39 PM EDT | Rename the proxy build to acp.js | `1f8bbdb` |
| `v3.4.2` | Sep 20, 2026, 5:38 PM EDT | Add the proxy build of the console (acp.js) | `7cc3620` |
| `v3.4.1` | Sep 20, 2026, 1:25 PM EDT | AI status check slowed to every 10 minutes | `78dbfe2` |
| `v3.4.0` | Sep 20, 2026, 1:19 PM EDT | Live AI status line on Welcome | `7c67652` |
| `v3.3.0` | Sep 20, 2026, 1:07 PM EDT | Terminal-style typed greeting | `d3a3b55` |
| `v3.2.1` | Sep 20, 2026, 12:00 PM EDT | Welcome news no longer prompts for an API key | `e0da643` |
| `v3.2.0` | Sep 20, 2026, 9:44 AM EDT | Welcome: active users, personal stats, richer 3D, quick actions | `23a3e15` |
| `v3.1.0` | Sep 20, 2026, 9:29 AM EDT | Welcome landing pane after sign-in | `dd3fbc8` |
| `v3.0.1` | Sep 20, 2026, 7:26 AM EDT | Fix Page Insights horizontal overflow | `2f251f6` |
| `v3.0.0` | Sep 20, 2026, 7:00 AM EDT | Page Insights redesigned as a full-width flow with Tone and Explore tools | `69ad9f5` |
| `v2.12.0` | Sep 20, 2026, 6:35 AM EDT | Quick actions and settings in Page Insights; Auto-explain overflow fixed | `baf5c36` |
| `v2.11.0` | Sep 20, 2026, 6:07 AM EDT | Page Snapshot, full-page Translate and an honest empty state | `63ec1a8` |
| `v2.10.1` | Sep 20, 2026, 5:52 AM EDT | Cap and center pane content in full-page and fullscreen | `686e08b` |
| `v2.10.0` | Sep 20, 2026, 5:37 AM EDT | Standalone Grammar tab, full-page layout fix, animated sidebar close | `bbda61c` |
| `v2.9.0` | Sep 20, 2026, 5:13 AM EDT | Grammar action in the selection assistant | `6547e27` |
| `v2.8.0` | Sep 20, 2026, 5:03 AM EDT | Humanize grounded in documented AI-writing patterns | `4dc2c5f` |
| `v2.7.0` | Sep 20, 2026, 4:53 AM EDT | Standalone Humanize tab; selection bubble fixed on hostile pages | `e865e45` |
| `v2.6.0` | Sep 20, 2026, 4:25 AM EDT | Humanize action in the selection assistant | `b1ad842` |
| `v2.5.3` | Sep 20, 2026, 4:00 AM EDT | Stop polling chat with a KV list; never return a CORS-less 500 | `293be97` |
| `v2.5.2` | Sep 20, 2026, 2:32 AM EDT | Fix CORS errors from the worker | `65d7015` |
| `v2.5.1` | Sep 19, 2026, 6:44 PM EDT | Close SSRF filter bypasses and the approval-queue gap | `8885ea0` |
| `v2.5.0` | Sep 19, 2026, 6:39 PM EDT | Security enforcement moved to the worker; no secrets shipped to browsers | `ecb6e42` |
| `v2.4.0` | Sep 19, 2026, 6:06 PM EDT | Ask each account for its language on sign-in | `376156c` |
| `v2.3.3` | Sep 19, 2026, 6:00 PM EDT | Restore script.js after the uploaded replacement | `5c05325` |
| `v2.3.2` | Sep 19, 2026, 5:54 PM EDT | Point self-updates at this repository | `97d13ac` |
| `v2.3.1` | Sep 19, 2026, 5:41 PM EDT | Uploaded replacement of script.js (reverted below) | `332ef35` |
| `v2.3.0` | Sep 18, 2026, 7:53 PM EDT | Crusade and Racer games | `fb29b4b` |
| `v2.2.0` | Sep 18, 2026, 7:41 PM EDT | Original platformer game and a full-console fullscreen toggle | `7f46aee` |
| `v2.1.1` | Sep 18, 2026, 7:26 PM EDT | Fix games going blank in fullscreen | `3464101` |
| `v2.1.0` | Sep 18, 2026, 6:58 PM EDT | Moderation, security and admin features in the worker, wired into the UI | `97d7441` |
| `v2.0.0` | Sep 18, 2026, 6:21 PM EDT | Bug fixes, collapsible sidebar, chat redesign, remote key push, admin expansion | `d0a354a` |
| `v1.0.0` | Sep 18, 2026, 5:15 PM EDT | First release of Saints Service (Saints edition) | `313bfeb` |

</details>

* * *

## The Worker (`worker.js`) {#the-worker-workerjs}

An optional Cloudflare Worker that does two small things the browser can't do on its own:

- **`/v1/*`** — forwards to `api.openai.com` and adds the CORS header. Direct browser → OpenAI calls are frequently blocked by ad blockers, antivirus shields, and network filters, which surface as confusing CORS errors. It also answers `OPTIONS` preflights itself, because forwarding those upstream returns a response that doesn't allow the `Authorization` header, which makes the browser block the real request.
- **`/read?url=…`** — fetches a page server\-side and returns its HTML, so Notes' research can read sources the browser isn't allowed to fetch cross\-origin. HTML and plain text only, capped at 3MB.
- **`/eagler/*`** — the Eaglercraft tab: the game's frame page and loader, your own client build (passed through from `EAGLER_CLIENT`), and a WebSocket proxy for game servers and Shared World relays. Optional; see [eaglercraft/README.md](eaglercraft/README.md) for its variables.

### The proxy at /px {#proxy-px}

This Worker also serves the Scramjet proxy (`viztrrx/frontend`) at `/px/`, so the console and its offline file don't depend on the separate frontend Worker. The Wisp backend on Render is still used for the traffic itself.

- **Code:** `web/proxy/` holds the frontend's Worker code (its files, saved sessions, joined game files), copied from one pinned frontend commit (`web/proxy/frontend.json`). `worker.js` mounts it at `/px` (`proxyRoute`). Saved sessions use the `saints-proxy-sessions` R2 bucket (`PROXY_SESSIONS`), the same one the frontend Worker uses, and check sign-ins with this Worker's own handler.
- **Files:** the frontend's static files (about 560 MB and 3,400 files, mostly games) are built at deploy into `proxy-dist/px/` and served as this Worker's static assets (`PROXY_ASSETS`). They are never committed; only `proxy-dist/.assetsignore` is, so the folder exists and a deploy without the build still works (then `/px/` answers 404).
- **Building:** `npm run build:proxy` clones the pinned commit into `build/frontend-src/`, installs it with pnpm and builds it with `BASE=/px`. From a local checkout at that commit: `node scripts/proxy-frontend.mjs build --from ../frontend`.
- **Updating the proxy:** in the frontend, merge the change; then here run `npm run sync:proxy` (copies its Worker code from `../frontend`, rebuilds the offline file's local engine `web/proxy/saints-local.js`, and pins its commit) and commit `web/proxy/`. The next deploy builds that commit.
- **Keep-alive:** the 5-minute cron also wakes the Render Wisp backend (its address comes from the proxy's `config.js`).
- **Test:** `node tests/browser/proxy-px.mjs` (needs the proxy built, and `@mercuryworkshop/wisp-js`, from `WISP_MODULES=<folder with node_modules>` or this repo). It opens a local website through `/px/` embedded in a `file://` page, and signs in to saved sessions.

**One-time setup in Cloudflare:** Workers & Pages → `donnajbe` → Settings → Build → **Build command**: `npm run build:proxy` (the deploy command stays `npx wrangler deploy`). Without it, deploys keep working and `/px/` is just empty.

### Deploying it {#deploying-it}

Deploys are automatic. Cloudflare **Workers Builds** is connected to this repository: every push to `main` runs `npx wrangler deploy`, which deploys `worker.js` as the `donnajbe` Worker at `https://donnajbe.viztrrx.workers.dev`. The settings are in [`wrangler.jsonc`](wrangler.jsonc):

- **KV:** the `TELEMETRY` namespace, which holds accounts, memory, chat, moderation and admin data.
- **Variables:** `keep_vars`, so the plain variables you set in the dashboard (`OWNER`, `EAGLER_*`) survive each deploy.
- **Cron:** no cron triggers, so the daily one stays managed in the dashboard.
- **Durable Objects:** `ADMIN_MOBILE`, `CHAT_ROOMS`, and `TERM_HUB` (one per account: it holds the connections of your computers and your terminals). Its migration (`term-hub-v1`) runs with the deploy. Terminal tickets are signed with a key derived from `ADMIN_TOKEN` (or `TERM_SECRET`), so the terminal needs one of them set.

Secrets (`ADMIN_TOKEN`, `COADMIN_TOKEN`, `OWNER_CODE`) live only in the dashboard and are kept on every deploy.

The [cloud computer](#cloud-computer) is a second Worker, `saints-cloud`, in [`cloud/`](cloud/): it isn't deployed by the build above, and the site works without it. Deploy it once as that section says (it needs the Workers Paid plan and Docker, or a second Workers Build with root directory `cloud`).

Don't edit the code in the dashboard any more: the next push to `main` replaces it. To deploy by hand, run `npm install`, then `npx wrangler deploy` (it asks you to log in to Cloudflare).

Then point the script at it by setting `OPENAI_PROXY` near the top of `script.js` to your Worker URL. Set it to `''` to call OpenAI directly instead.

The Worker either uses a key you assigned to that user server\-side (admin console → Control → Assign API key, stored in KV and attached to the upstream call by the Worker — it is never sent to the browser) or passes through whatever the browser sends. For a browser\-supplied key it looks in the `Authorization` header, then the `X-GPA-Key` header, then a `_gpa_key` field in the request body. The extra channels exist because some pages wrap `fetch` and `XMLHttpRequest` and strip headers in transit; the body is used rather than the URL because **a key in a URL ends up in browser history, `Referer` headers, proxy and CDN logs, and any screenshot of the network tab.**

`?key=` in the query string is no longer accepted at all, for exactly that reason. If you were running a build that sent one, rotate that key — assume it is in logs you don't control.

If you deploy the Worker publicly, anyone who knows the URL can route their own OpenAI requests through it using their own key.

> **Deploy `worker.js` first, or together with `script.js`.** The Command Center, server accounts and memory need the new Worker routes; with an older Worker the console keeps working and those features say the Worker needs updating. No new bindings or secrets are required: sessions are signed with a key derived from `ADMIN_TOKEN`, and everything is stored in the existing `TELEMETRY` KV namespace.
>
> **`script.js` and `worker.js` ship together from `main`.** The bookmarklet loads `script.js` from `main`, and every push to `main` deploys `worker.js`, so the two stay in step. If a Worker build fails, the old Worker keeps running while `script.js` is already new. Check the build under **Workers & Pages → donnajbe → Deployments**: if the two drift apart, the key channel they agree on can change and every request comes back `401`.

* * *

## Troubleshooting {#troubleshooting}

**`Failed to execute 'fetch' on 'Window': Invalid value`** — the saved API key contains a character that can't go in an HTTP header, almost always an invisible one picked up by copying the key out of a styled web page or a document: a zero\-width space, a non\-breaking space, a soft hyphen, a stray newline. The error is thrown by the browser before any request is sent, so it looks identical whether the key is valid or not. Keys are now scrubbed to printable ASCII on save and on read, so this repairs itself; if you still see it, clear the key in Settings and paste it again.

**`401` with "You didn't provide an API key"** — the key never arrived, which is not the same as the key being rejected. Two usual causes: the page is stripping headers (the script falls through several transports to work around this), or `worker.js` on Cloudflare is older than `script.js` and is looking for the key somewhere the script no longer puts it. Redeploy the Worker.

**`401` with "Incorrect API key provided"** — that one really is the key. Check it at [https://platform.openai.com/api\-keys](https://platform.openai.com/api-keys).

**Everything fails only on one site** — some pages wrap `fetch` and `XMLHttpRequest`, and strict CSP can block the blob\-worker transport the script uses to get a clean one. The console log names each transport as it's tried, so it's visible which ones the page is interfering with.

**`SyntaxError: Invalid character '\u2018'` on iPhone or iPad** — the loader command was typed with iOS Smart Punctuation on, which turned its `'` quotes into curly ones. `script.js` itself parses fine in Safari. Use the backtick version under [On iPhone and iPad](#on-iphone-and-ipad).

**Keys are per\-origin.** A key entered on one domain isn't visible on another; that's browser security, not a bug.

## Notes and limits {#notes-and-limits}

This is injected JavaScript, not an extension, so it disappears on reload or navigation — re\-run the snippet, or use the bookmarklet. Page text is truncated and screenshots downscaled to keep requests fast and within token limits. AI calls go through your Worker's `/v1/*` route when one is configured, so the same moderation and quota rules apply and an owner\-assigned key never reaches the browser.

The panel renders inside a Shadow DOM, so the host page's CSS can't bleed into it and vice versa.

* * *

## Files {#files}

```
script.js          The entire assistant: UI, AI calls, games, everything
worker.js          Cloudflare Worker: OpenAI proxy, accounts, memory, admin API,
                   and the Eaglercraft routes (/eagler/*)
eaglercraft/       The Eaglercraft tab's game frame and loader (no game code)
scripts/           build-eaglercraft.sh: builds the real EaglercraftX client into build/
                   (git-ignored) with the official build tool
                   build-offline.mjs: builds the offline file build/saints-service.html
                   build-devtools.mjs: bundles Eruda (the offline file's ⋮ dev tools)
                   into web/devtools.generated.js (build:devtools)
                   proxy-frontend.mjs: builds the proxy into proxy-dist/px/ (build:proxy)
                   and pins its code in web/proxy/ (sync:proxy)
saints.js          Backup copy of an earlier script.js
acp.js             Proxy build of the console
web/               Worker modules: offline.js (the offline file, also served at /),
                   proxy/ (the Scramjet proxy at /px, copied from viztrrx/frontend),
                   music.js (My music, shared library), playlists.js, spotify.js,
                   lyrics.js, spotify-sound.js (the equalizer),
                   spotify-card.js (the time on the lock screen),
                   apple.js (vault.js and relay.js are what those two share),
                   mcp.js and mcp-client.js (Ask AI's connections),
                   mp3.js (YouTube to MP3 link checks), subscribe.js, policies.js,
                   term.js (the terminal relay, pairing and tickets, at /term/*),
                   screen.js (the relay for the Mac's screen, at /term/screen*),
                   screenwire.js (its encryption at the viewer's end; script.js
                   carries a copy),
                   vt.js (the terminal emulator; script.js carries a copy),
                   agent.generated.js (agent/saints-agent.py, served at /term/agent.py;
                   node scripts/embed-agent.mjs makes it),
                   and the /app and /console/ web apps
agent/             saints-agent.py: the program on your own computer that the admin
                   shell's ssh, scan, lan, tools and get reach (Python 3, nothing
                   to install); the cloud computer runs it too (--cloud)
cloud/             The cloud computer: worker.js (the saints-cloud Worker and its
                   CloudBox Durable Object, which starts the container), Dockerfile
                   (the image), start.sh, wrangler.jsonc; deployed apart
tests/             Worker unit tests (npm test); tests/browser/ holds the
                   Playwright checks for the Eaglercraft tab and screenshots
docs/screenshots/  The screenshots used in this README
```

No build step and no runtime dependencies. Wrangler is a dev dependency, used to deploy `worker.js` and to run it for the browser checks in `tests/browser/` (which also need Playwright). `@ffmpeg/core` is a dev dependency only so `tests/browser/mp3.mjs` can serve FFmpeg locally; the console downloads the same files from a CDN at run time.

* * *

## Credits {#credits}

OpenAI Codex provided AI-assisted development for the Chromebox Lite 8×8 texture pack, its automatic Eaglercraft preload integration, and the accompanying tests and documentation.

## License {#license}

MIT — see [LICENSE](LICENSE).

## Pair Saints Command on your iPhone

In the desktop Admin Command Center, connect with an owner credential, then open
**System → iPhone & Home Screen devices**. Select the device role and choose
**Create pairing code**, then **Copy pairing code**. Only owners can create codes.

Open https://donnajbe.viztrrx.workers.dev/app/ in Safari and add it to your Home
Screen. Open that icon, enter a device name, paste the full code and tap
**Pair device**. Codes expire after five minutes and work once. The resulting
device session expires after seven days and can be revoked from the same System
card. The console PIN alone does not authenticate an owner. Do not share tokens
or pairing codes in chat or commit them to Git.

The native app is maintained separately at https://github.com/viztrrx/saints-command.
This repository includes the deployed web app and backend helpers so its
Cloudflare Builds deployment retains `/app/` and the ADMIN_MOBILE binding.
Edit `web/public/`, run `npm run build:web`, then verify `npm test` and
`npm run test:runtime` before deployment. See [web app documentation](web/README.md).
