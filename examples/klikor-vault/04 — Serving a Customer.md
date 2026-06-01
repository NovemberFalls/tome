---
chapter: 4
reading_level: contributor
analogy: 🏢 Business
primary_source: Klikor/backend/handlers/commandHandler.js
secondary_sources:
  - Klikor/backend/middleware/socketAuth.js
  - Klikor/backend/services/commandService.js
---

> [!abstract] Reading level: **Contributor** · 🏢 Business · [[00 — Klikor, the Business (Start Here)|Back to map]]

# Chapter 4 — Serving a Customer (from a tap to a keystroke)

**In the business:** A customer walks up to the counter and places an order. Before anything happens, the **bouncer** confirms they're allowed in and allowed to ask for *this*. The **order desk** checks they're not spamming, reads what they actually want off their membership card, confirms the item isn't members-only, and hands the job to a **worker** who physically does it. Then everyone gets a receipt.

That is exactly what one button tap does. Let's follow a single order — *"press Ctrl+Shift+M"* — from a phone to a real keystroke on your PC.

```mermaid
sequenceDiagram
    participant P as 📱 Customer (mobile)
    participant B as 🛡️ Bouncer (socketAuth)
    participant D as 📋 Order desk (commandHandler)
    participant W as 🔧 Worker (commandService → nut-js)
    participant All as 📣 Everyone (io.emit)
    P->>B: command:execute {deviceId, authKey, buttonId}
    B->>B: Is this event allowed for this clearance?
    Note over B: command:execute ∈ AUTH_REQUIRED
    B->>D: authorized ✔
    D->>D: rate limit? cooldown? valid ID? Pro tier?
    D->>W: execute(action, config)
    W-->>D: done (keys pressed)
    D->>All: command:executed (receipt)
    D-->>P: { success: true }
```

## Step 1 — The Bouncer (three clearance levels)

Every request is checked the instant it arrives, because the moment a socket connects it's wrapped so that *all* its events pass through an authorization gate (`server.js:376` → `wrapSocketWithAuth`, defined `socketAuth.js:181`). The bouncer sorts every possible request into one of three lists:

| Clearance | Who | Examples | Defined |
|-----------|-----|----------|---------|
| 🟢 **Public** — no ID needed | anyone | `pairing:generate`, `device:authenticate`, `ping` | `socketAuth.js:16–25` |
| 🔵 **Staff only** — must be on localhost | the owner (desktop) | `button:create`, `profile:delete`, `command:test` | `socketAuth.js:28–97` |
| 🟠 **Members only** — must be a paired device with a live token | customers (mobile) | **`command:execute`**, `control:value` | `socketAuth.js:100–114` |

Our order, `command:execute`, is **members-only**. A few nice touches the bouncer enforces:

> [!cite] **Read-but-don't-touch for customers.** A phone is allowed to *read* staff-only resources (it needs to see your pages and buttons) but never *write* them — `socketAuth.js:144–147` allows mobile through only for events ending in `:list` or `:get`, blocking every `create/update/delete`.

> [!cite] **"Re-pair" vs "log in again" are different problems.** If a customer's token has simply expired, the bouncer returns a distinct `TOKEN_EXPIRED` code instead of a generic auth error (`socketAuth.js:161–166`) so the phone knows to *re-scan the QR code* rather than just retry. The reasoning is documented at the top of the file (`socketAuth.js:9–10`).

> [!cite] **Crowd control.** No single address may hold more than 20 simultaneous connections (`MAX_CONNECTIONS_PER_IP = 20`, `socketAuth.js:243–264`), and the slider firehose is capped at 60 events/sec/socket with a *silent* drop — silent on purpose, so a probing attacker gets no timing signal (`socketAuth.js:196–207`).

## Step 2 — The Order Desk (`commandHandler.js`)

Past the bouncer, the order lands at `command:execute` (`commandHandler.js:56`). The desk does six things before any work happens:

1. **Anti-spam at the till** — wrapped in `withCommandLimit`: max **10 commands / 10s** per socket (`commandHandler.js:55–56`).
2. **ID check at the counter** — localhost is trusted implicitly; a mobile order must pass `deviceService.validateDeviceAuth(deviceId, authKey)` or it's refused (`commandHandler.js:62–77`).
3. **Collapse the double-tap** — a per-button **200ms cooldown** drops a second press of the *same* button that arrives too soon (`commandHandler.js:85–96`).
   > [!cite] Why 200ms? `commandHandler.js:20–31`: rapid toggle-spam *"can stack 10+ concurrent async operations against external services, exhausting their connection pools."* 200ms *"collapses a human double-tap into a single execution while still being imperceptible as latency."*
4. **Read the order off the membership card** — given a `buttonId`, the desk looks up the *server-stored* action rather than trusting whatever the phone sent (`commandHandler.js:102–146`); it also flips toggle buttons between State A/B here.
5. **Members-only items** — integration actions (OBS, Twitch, Spotify, …) are gated behind a Pro licence; a free customer gets a polite "upgrade at klikor.io" instead of the action (`commandHandler.js:163–198`). *(More in [[05 — Premium Memberships]].)*
6. **No off-menu scripts for customers** — a non-desktop socket may only run a raw script *through a saved button*, never as an inline payload (`commandHandler.js:200–207`), and every action config is validated before it runs (`commandHandler.js:209–210`).

## Step 3 — The Worker does the job

Only now is the work handed off: `await commandService.execute(execAction, execConfig)` (`commandHandler.js:217`). `commandService` is the worker on the floor — it physically presses the keys (via the `nut-js` OS-automation library), launches the app, or runs the script. *(Generic webhooks are the one order the desk fills itself, inline — `commandHandler.js:213–215, 547`.)*

## Step 4 — The receipt

The desk broadcasts `command:executed` to **everyone** connected (`commandHandler.js:220–224`) so the desktop preview and any other phones stay in sync, then returns `{ success: true }` to the customer who placed the order (`commandHandler.js:226`).

## What you learned
- **Three doors of trust** decide what each visitor may even *ask* for — owner, member, or public.
- The order desk is paranoid *before* it acts: rate-limit → ID → cooldown → read-from-server → licence → validate.
- It trusts the **server's** copy of a button, never the phone's, and won't run off-menu scripts for customers.
- The actual keystroke is the *last* thing that happens, in `commandService`.

**Back to:** [[00 — Klikor, the Business (Start Here)|the map]] · **Floor plan:** [[Klikor Floor Plan.canvas]]
