# Lead Inbox

A local portfolio demo for a small web studio. A webhook accepts a fictional inquiry, and offline rules score the brief and draft a reply. A person decides what happens next. The app makes no external requests and sends no email.

## Run locally

Use Node.js **22.13 or newer** with npm. The scripts run TypeScript directly with `--experimental-strip-types` and store data with `node:sqlite`. Both are built in. There are no runtime packages.

From the project directory, generate a temporary webhook secret in the shell environment. The server requires it at startup.

**PowerShell**

```powershell
$env:WEBHOOK_SECRET = node -p "require('node:crypto').randomBytes(32).toString('hex')"
npm.cmd start
```

**POSIX shell**

```sh
export WEBHOOK_SECRET="$(node -p "require('node:crypto').randomBytes(32).toString('hex')")"
npm start
```

Open [Lead Inbox](http://127.0.0.1:3000/). An empty `./leads.sqlite` is populated with fictional `example.com` leads. Restarting preserves your changes. Previously contacted examples do not consume the hourly quota.

This is a single-user demo for a trusted machine. The server binds to loopback. The inbox has no user login, and anyone with access to the local app can read the data. Keep it private and use fictional data only. It is unsuitable for production.

## Review a lead

1. Select a new lead. Read the inquiry, score explanation and draft.
2. **Save draft** keeps the reply pending. **Approve** saves the text on screen and authorizes that version. Saving an edit after approval clears approval. **Reject** makes the draft read-only.
3. **Mock send** is a separate action. It records the event in the audit log, locks the approved reply and moves the lead from New to Contacted. You can then mark it Qualified and finally Closed.
4. All leads share a limit of five mock sends per rolling 60 minutes. A sixth attempt returns `429`. Refresh once the oldest send has expired. Stale form submissions return `409` so a second tab cannot overwrite newer work.

## Try the webhook

Use a shell that inherits the **same** `WEBHOOK_SECRET` as the running server. In an interactive POSIX shell, you can run `npm start &` after exporting the variable, then use the same prompt for this example. Use `fg` and Ctrl+C to stop that job.

```sh
printf 'x-webhook-secret: %s\n' "$WEBHOOK_SECRET" | curl -i \
  -H @- -H 'Content-Type: application/json' \
  --data '{"name":"June Vale","email":"june.vale@example.com","message":"We need a portfolio site next month. Can we schedule a call?"}' \
  http://127.0.0.1:3000/webhook/lead
```

`POST /webhook/lead` accepts up to 16 KiB of UTF-8 JSON. All three fields must be nonblank strings. Limits are 100 characters for a single-line name, 254 for an email address and 2,000 for a message, measured in UTF-16 code units. Email addresses are trimmed and lowercased. The first saved inquiry wins.

| Status | Meaning |
| --- | --- |
| 201 | Created, for example `{"id":8,"duplicate":false}` |
| 200 | Existing lead, for example `{"id":8,"duplicate":true}` |
| 400 / 401 | Invalid JSON or fields / missing or incorrect secret |
| 413 / 415 | Body too large / unsupported content type |
| 502 | Triage failed and no lead was saved |

## Triage and tests

[The triage module](src/triage.ts) exports `type Triage = (input: Inquiry) => Promise<Assessment>`. It receives the validated name, email and message. It must return an integer score from 0 to 100, a reason up to 500 characters and a draft up to 4,000 characters. The default rules look for project details, budget, timing and meeting requests. The score is a heuristic.

To try another implementation, pass `new Inbox(path, { triage: myTriage, seed: true })` in [the server](src/server.ts). This is the integration point for a future language model. The demo includes no model or provider. Seed examples always use the built-in rules.

```sh
npm test
# Skip this installation if the development packages are already present. Requires a primed cache.
npm ci --offline
npm run typecheck
```

Tests exercise the HTTP dispatcher in process with isolated in-memory SQLite databases. They need no listener or API credentials. Type checking needs the locked development packages. Run `npm ci --offline` only with a primed npm cache, or skip installation when those packages are already present.
