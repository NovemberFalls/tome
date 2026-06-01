---
chapter: 2
reading_level: contributor
analogy: 🏢 Business
primary_source: Klikor/backend/server.js
---

> [!abstract] Reading level: **Contributor** · 🏢 Business · [[00 — Klikor, the Business (Start Here)|Back to map]]

# Chapter 2 — Opening for Business

**In the business:** Before you flip the sign to **OPEN**, you unlock the doors, turn on the lights, the staff clock in, you count the register, pull the regulars' files out of the cabinet, and confirm your suppliers are reachable. Only *then* do customers come in. If a key supplier is missing, you don't open half-broken — you fix it first.

**In this codebase:** all of that happens in one file, `server.js`, top to bottom. It is the manager arriving early to open the shop.

## The two front doors

Klikor's shop has **two entrances**, and which door you use decides what you're allowed to do:

```mermaid
flowchart LR
    Owner[🖥️ Desktop editor<br/>the Owner] -->|staff door| H[🔒 HTTP :5000<br/>127.0.0.1 only]
    Phone[📱 Mobile app<br/>the Customer] -->|public door| S[🚪 HTTPS :5443<br/>0.0.0.0 + TLS cert]
    H --> App[Same shop floor<br/>shared Socket.IO + state]
    S --> App
```

- The **staff door** — plain HTTP on port `5000`, bound to `127.0.0.1` so *only this machine* can reach it. The desktop app is the owner; it's already inside the building, so no lock is needed. `httpServer.listen(PORT, '127.0.0.1', …)` — `server.js:701`.
- The **public door** — HTTPS on port `5443`, bound to `0.0.0.0` so phones on your Wi-Fi can reach it, but **encrypted** with a self-signed certificate. `httpsServer.listen(HTTPS_PORT, '0.0.0.0', …)` — `server.js:705`.

> [!cite] Why two doors instead of one? `server.js:243–246` spells it out: *"WebView2 cannot accept self-signed certs"* — the desktop's embedded browser refuses the homemade certificate, so the owner gets a plain-HTTP staff door, while customers get the encrypted public one. Both doors open onto the **same shop floor**: one Express app and one Socket.IO instance are attached to both servers (`server.js:285–288`), so a change made by the owner is instantly visible to every customer.

If the certificate can't be made, the shop still opens — it just warns that the public door will be unlocked-plaintext rather than refusing to trade at all (`server.js:250–262`).

## The opening checklist (in order)

| # | The business | The code | Where |
|---|--------------|----------|-------|
| 1 | Post the guest list (who's allowed in) | CORS allow-list of localhost + Tauri origins | `server.js:53–79` |
| 2 | Put up the safety signage | security headers (`nosniff`, `DENY`, …) | `server.js:82–88` |
| 3 | Hire the bouncer | `io.use(connectionMiddleware)` | `server.js:328` |
| 4 | Staff clock in | audio, process-monitor, Elite, OBS, Spotify… services start | `server.js:330–369` |
| 5 | Pull the regulars' files | `loadPersistedDevices()` reads paired devices from storage | `server.js:522–538, 580` |
| 6 | Re-file the cabinet to the new system | idempotent one-time data migrations | `server.js:598–666` |
| 7 | Check the business licence is current | background entitlement re-validation | `server.js:668–679` |
| 8 | Call every supplier to reconnect | `lifecycle.connectAll()` + 30s heartbeat | `server.js:685–695` |
| 9 | **Flip the sign to OPEN** | both servers `.listen()` | `server.js:701–710` |

> [!cite] **Cancelling lapsed memberships.** A regular who hasn't shown up in 30+ days gets their file shredded — `cleanupExpiredDevices()` removes devices whose auth token has gone stale, and it re-runs every 6 hours, not just at open (`server.js:583–596`). Keeping dead credentials around is a standing security risk; the shop tidies them automatically.

## The shop refuses to close just because one worker faints

A real business doesn't lock the front doors because one employee tripped. Klikor's backend takes the same stance, and this is a *deliberate* design decision, not an accident:

> [!cite] `server.js:737–748` — an uncaught exception is **logged and survived** rather than crashing the process. The reasoning is written right there: the backend runs as a *sidecar inside the Tauri app and cannot auto-restart*, so crashing would force the user to relaunch the whole app. Only genuinely fatal codes (`ENOMEM`, `EBADF`, …) are allowed to bring it down. The same logic protects against "button-spam" promise-rejection cascades (`server.js:730–735`).
>
> The same defensiveness appears when wiring up the order desks: each of the 27 handlers is registered inside its own `try/catch` (`server.js:433–474`) so that *"a single handler failing to register does NOT silently prevent all subsequent handlers from registering"* — one closed desk doesn't shutter the whole shop.

## What you learned
- The backend's whole life is one file read top-to-bottom: `server.js`.
- **Two doors, two trust levels:** localhost HTTP for the owner, LAN HTTPS for customers — same floor behind both.
- Opening is a fixed checklist; the sign only flips to OPEN at the very end.
- The shop is built to **stay open under failure**, on purpose, because it can't restart itself.

**Next:** the doors are open and a customer just walked in. → [[04 — Serving a Customer]]
