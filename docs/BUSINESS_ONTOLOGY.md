# The Business Ontology

This is Tome's core IP: the **fixed lexicon** that maps software concepts onto a business. Tome uses *one* analogy — a business — for *every* codebase, and uses *these* words for *these* things, in every chapter, every time. Consistency is what keeps a whole book coherent instead of a pile of clever-but-clashing metaphors.

> **Rule:** Do not introduce a second analogy (no cooking, no gym, no factory-as-a-separate-thing). A factory, a shop, a restaurant, an agency are all just *kinds of business* — stay inside the one domain.

## Why a business (and not a recipe)

A recipe (cooking) is **linear and one-shot** — it snaps the moment the system has concurrency, long-lived state, or recurring cycles. A **business is a persistent, concurrent, cyclical operating system**: departments running in parallel, daily open/close, suppliers, customers, incidents, growth. That's structurally what software *is*. The analogy is an **isomorphism**, so it never has to be forced.

## The canonical mapping

| In the business | In the codebase |
|---|---|
| Opening for the day (unlock, lights on, count the register) | Startup / `bootstrap()` / config + env load + connection pools |
| The storefront / front desk | Entry point, API gateway, public interface |
| The front door(s) | Listening ports / bound interfaces / served origins |
| A customer walking in | A user / incoming request / event |
| Serving a customer | The request or event lifecycle |
| Departments | Modules / services / packages |
| Employees | Functions / classes / workers |
| The back office | Internal business logic the customer never sees |
| The warehouse / stockroom | Database / persistent state |
| The filing system / records | Schemas / data models |
| Suppliers & vendors | Third-party APIs / external dependencies / integrations |
| The security guard at the door | Authentication / authorization |
| Clearance levels (public / staff / members) | Auth tiers (anonymous / privileged / authenticated) |
| The manager / dispatcher | Router / controller / scheduler / orchestrator |
| Internal memos / the mail room | Message queue / event bus / pub-sub |
| Accounting / the register | Billing / metrics / ledgers / usage counters |
| Membership / loyalty tiers | Licensing / entitlements / plan gating |
| The complaint desk / incident response | Error handling / logging / retries / alerting |
| Crowd control / a one-per-customer limit | Rate limiting / connection caps / throttling |
| Hiring temps for the rush | Spawning workers / autoscaling / concurrency |
| The company policy manual | Config / business rules / constants |
| Closing time / locking up | Graceful shutdown / teardown |
| "Stay open if a worker faints" | Crash resilience / error survival |
| Renovations / closed for maintenance | Migrations / deploys / maintenance mode |
| Multiple branches / locations | Multiple services or apps in a monorepo (each a "branch") |
| Market conditions | Load, rate limits, upstream outages |
| Training a new hire | (meta) the onboarding docs Tome itself produces |

**Business hierarchy:** the whole program = the business; deployable services or apps = branches of that business; modules/packages = departments within a branch.

## Usage guidance for the narrator

- **Spine first.** The *book's arc* follows the business lifecycle: open → serve customers → the departments → suppliers → records → close. Chapters slot into that arc.
- **Precise locals within the one domain.** A cache is "the pantry you check before going to the store"; auth is "the bouncer checking IDs"; a retry-with-backoff is "calling the supplier back after letting the line cool down." All still *business*.
- **Pick the right kind of business when it helps.** A request/response API reads as a *shop or restaurant*; a batch pipeline as a *factory line*; a daemon as a *24-hour operation*. Same domain, apt sub-flavour.
- **Never let the metaphor outrank the truth.** The analogy serves the explanation. When a mechanism is genuinely novel, explain it plainly and *then* anchor it — don't contort the business to fit.

## Worked example

A typical backend renders as a small shop: two front doors (staff vs public), a three-tier bouncer at the entrance (auth → rate-limit → validation), an order desk that takes requests, and a worker in back who does the actual work. Each deployable surface is one branch of the same business, with supply lines drawn between them. For a concrete bundle, see [`../examples/tome.tome.json`](../examples/tome.tome.json) — a structural self-scan of this repo (Tome run on Tome).
