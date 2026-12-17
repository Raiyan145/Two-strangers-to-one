# Two strangers to one

Anonymous 1-to-1 text chat for meeting someone new. No signup.

**What makes it different from a plain random-chat site**

- Choose **I am: Male / Female** and **I want to meet: Female / Male / Anyone** before you start. Matching respects both sides.
- Region choice: **Worldwide** or **Only Bangladesh**.
- Abusive words (English, Bangla, Banglish) are **cut out automatically** (`****`). 3 warnings = disconnected for 60 seconds.
- Phone numbers, links and e-mails are always hidden. Social-media names are hidden until the chat has 10 messages.
- Icebreaker chips, typing indicator, "Seen", dark/light theme, Help Center, Terms/Privacy.
- "Save chat on this phone" downloads a .txt to the device only. Reported chats are written to `data/reports.jsonl`.

## Run

```bash
npm install
npm start          # http://localhost:3000
```

`PORT` can be set with an environment variable. Node 18+ required.

## Deploy

Any host that supports Node + WebSockets works (Render, Railway, Fly.io, a VPS with nginx).
If you put nginx in front, enable WebSocket upgrade for `/ws`:

```
location /ws { proxy_pass http://127.0.0.1:3000; proxy_http_version 1.1;
  proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade"; }
```

## Files

| File | Purpose |
|---|---|
| `server.js` | Express + WebSocket server: matching, rooms, rate limit, reports |
| `moderation.js` | Bad-word filter and contact-info hiding. **Add your own words here.** |
| `public/` | Frontend (index.html, style.css, app.js, help.html, legal.html) |
| `test/moderation.test.js` | `npm test` |

## Good next steps

- Real "Only Bangladesh" check (IP geolocation, e.g. MaxMind GeoLite2). Right now it is a user choice.
- Captcha (Cloudflare Turnstile) on Start chatting, and IP-based rate limits / bans.
- Admin page to read `data/reports.jsonl`.
- Scale beyond one server: move the queue/rooms to Redis.
