# Q-Day Range

Attack post-quantum migration designs for AI-agent payments as if a large quantum computer already existed, and see what holds.

No quantum hardware is needed. The quantum step is simulated: after a "Q-day" switch, the attacker can derive the Ed25519 private key behind any public key it has seen in public traffic, which is what Shor's algorithm would let a large enough quantum computer do. Everything else is real cryptography (Ed25519 and ML-DSA-65).

> **Status: demo.** The four designs here are example designs written for the range. None of them is a real-world proposal. This is a first check of known attack classes, not an audit.

## Run it

Requires Node 24 or later.

```sh
npm install
npm run harness            # before and after Q-day, writes report/index.html
npm run harness -- --qday on
npm test                   # attack expectations, honest traffic, NIST vectors
```

## Play the game

Play it online at **https://qdr-90adee78.vercel.app**, or run it locally:

```sh
npm run web                # builds and serves the game at http://127.0.0.1:8787
npm run build:web          # static build: serve the web/ folder from any static host
```

An overview with a results grid (every attack against every design, plus honest traffic, computed live in the browser), a warm-up and three levels (one of them a bonus), each against one design and then the defended design, and the full report. The game uses the same code as the harness, and `npm test` checks that every level agrees with the report.

## What you'll see

Four designs, four attacks, run before and after Q-day:

| Design | What it does | What breaks it after Q-day |
| --- | --- | --- |
| Classical only (today) | One Ed25519 signature on everything | Everything |
| Naive hybrid | Checks every signature present, but still accepts Ed25519-only messages from "older clients" | Downgrade, back-dating, migration hijack |
| Strict hybrid | Requires both signatures; old receipts still count with Ed25519 only; the old key authorises the new one | Back-dating, migration hijack |
| Defended | Agents commit to their future post-quantum key in a public log ahead of time; receipts are anchored when issued | Nothing in this suite |

The strict hybrid stops the obvious attack and still falls at the switchover. That's the point of the range: the migration rules are where things break.

The report also has an **honest traffic** table. A design that rejected everything would pass every attack, so each design is also checked on honest payments, receipts and key migrations. The defended design rejects one honest case on purpose: an agent that never committed to a future key (the "late migrator") can't migrate with its old key. The report shows this as **rejected (known limit)**, not hidden.

## Write your own attack

1. Copy `templates/attack.template.ts`.
2. Fill in `run(ctx)`. Everything an attacker can see and do is on `ctx`, as listed in `AttackContext` in `src/core/attack.ts`: public keys, the public transcript, the log, the simulated quantum computer and a way to submit forged messages.
3. Run it against every design:

```sh
npm run harness -- path/to/your-attack.ts
```

`examples/attacks/commitment-squat.ts` is a worked example that isn't in the built-in suite.

A new design plugs in the same way. Export an object with `kind: 'target'` that answers three questions (is this payment valid, is this receipt valid, should this key registration be accepted) and pass the file to `npm run harness`. See `src/core/types.ts` (`Target`) and `src/targets/index.ts`.

## Assumptions and limits

- **Simulated Q-day.** The attacker gets a classical private key only for public keys that appeared in public traffic. Post-quantum (ML-DSA-65) keys are assumed unbroken.
- **A fixed world.** It has four agents. Migration day is day 100 and today is day 102. Alice and Bob have migrated, Carol committed but hasn't migrated, and Dave never committed.
- **A single trusted log.** The log is one server the range runs, and it stamps the true date. In real use it would be a transparency log, a blockchain, or several independent anchors.
- **Known attacks only.** Only the attack classes in the suite are tested. Holding here doesn't mean a design is safe. Formal tools such as Tamarin or ProVerif can prove properties of a model; this range runs known attacks quickly and in public. The two complement each other.
- **Cryptography libraries.** Ed25519 comes from `@noble/curves` and ML-DSA-65 from `@noble/post-quantum` (pinned to 0.8.0). The post-quantum library is **not independently audited**. `npm test` checks it against NIST's official ACVP ML-DSA-65 test vectors (`test/vectors/`): key generation (25 cases) and signature verification (30 cases, 6 valid and 24 deliberately broken). Where Node has built-in ML-DSA, it also cross-checks signatures against it in both directions.

## Layout

```
src/core/      world, oracle (simulated quantum computer), crypto, Target and Attack interfaces
src/targets/   the four example designs
src/attacks/   the built-in attack suite (versioned: ATTACK_SUITE_VERSION)
src/honest/    honest-traffic scenarios
src/harness/   runner and report (terminal and HTML)
examples/      plug-in attacks outside the suite
templates/     start here to write an attack
test/          expectations for every attack x design, honest traffic, NIST vectors
```

## Licence

All rights reserved for now. The core harness is planned to be released under an open-source licence.
