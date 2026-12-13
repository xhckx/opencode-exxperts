---
name: grill-experts
description: Grilling session to define and manage Experten (formerly Räume) for OpenCode sessions. Helps establish expert personas with domain knowledge that support sessions and learn from interactions.
disable-model-invocation: true
---

<what-to-do>

Interview me relentlessly about every aspect of this plan until we reach a shared understanding. Walk down each branch of the design tree, resolving dependencies between decisions one-by-one. For each question, provide your recommended answer.

Ask the questions one at a time, waiting for feedback on each question before continuing.

If a question can be answered by exploring the codebase, explore the codebase instead.

</what-to-do>

<supporting-info>

## Domain awareness

During codebase exploration, also look for existing documentation:

### File structure

Most repos have a single context:

```
/
├── EXPERTS.md
├── docs/
│   └── expert-ads/
│       └── 0001-expert-decision.md
└── src/
```

If a `EXPERTS-MAP.md` exists at the root, the repo has multiple contexts. The map points to where each one lives:

```
/
├── EXPERTS-MAP.md
├── docs/
│   └── expert-ads/
├── src/
    ├── ordering/
    │   ├── EXPERTS.md
    │   └── docs/adr/                 ← context-specific decisions
    └── billing/
        ├── EXPERTS.md
        └── docs/adr/
```

Create files lazily — only when you have something to write. If no `EXPERTS.md` exists, create one when the first term is resolved. If no `docs/expert-adr/` exists, create it when the first expert ADR is needed.

## During the session

### Challenge against the glossary

When the user uses a term that conflicts with the existing language in `EXPERTS.md`, call it out immediately. "Your expert defines 'cancellation' as X, but you seem to mean Y — which is it?"

### Sharpen fuzzy language

When the user uses vague or overloaded terms, propose a precise canonical term. "You're saying 'account' — do you mean the Customer or the User? Those are different things."

### Discuss concrete scenarios

When domain relationships are being discussed, stress-test them with specific scenarios. Invent scenarios that probe edge cases and force the user to be precise about the boundaries between concepts.

### Cross-reference with code

When the user states how something works, check whether the code agrees. If you find a contradiction, surface it: "Your code cancels entire Orders, but you just said partial cancellation is possible — which is right?"

### Update EXPERTS.md inline

When a term is resolved, update `EXPERTS.md` right there. Don't batch these up — capture them as they happen. Use the format in [EXPERT-FORMAT.md](./EXPERT-FORMAT.md).

Don't couple `EXPERTS.md` to implementation details. Only include terms that are meaningful to domain experts.

### Offer Expert ADRs sparingly

Only offer to create an Expert ADR when all three are true:

1. **Hard to reverse** — the cost of changing your mind later is meaningful
2. **Surprising without context** — a future reader will wonder "why did they do it this way?"
3. **The result of a real trade-off** — there were genuine alternatives and you picked one for specific reasons

If any of the three is missing, skip the Expert ADR. Use the format in [EXPERT-FORMAT.md](./EXPERT-FORMAT.md).

</supporting-info>