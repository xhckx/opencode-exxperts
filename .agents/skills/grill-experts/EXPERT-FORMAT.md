# Expert Format

Experts live in `docs/expert-ads/` and use sequential numbering: `0001-expert-name.md`, `0002-expert-name.md`, etc.

Create the `docs/expert-ads/` directory lazily — only when the first Expert ADR is needed.

## Template

```md
# {Short title of the expert}

{1-3 sentences: what's the context, what does this expert know, and why.}

That's it. An expert can be a single paragraph. The value is in recording *that* an expert was defined and *what* knowledge they carry — not in filling out sections.

## Optional sections

Only include these when they add genuine value. Most experts won't need them.

- **Status** frontmatter (`proposed | accepted | deprecated | superseded by Expert-NNNN`) — useful when experts are revisited
- **Knowledge Areas** — only when the expert's knowledge domains are worth remembering
- **Consequences** — only when non-obvious downstream effects need to be called out

## Numbering

Scan `docs/expert-ads/` for the highest existing number and increment by one.

## When to offer an Expert ADR

All three of these must be true:

1. **Hard to reverse** — the cost of changing your mind later is meaningful
2. **Surprising without context** — a future reader will look at the code and wonder "why on earth did they define it this way?"
3. **The result of a real trade-off** — there were genuine alternatives and you picked one for specific reasons

If a decision is easy to reverse, skip it — you'll just reverse it. If it's not surprising, nobody will wonder why. If there was no real alternative, there's nothing to record beyond "we defined the obvious expert."

### What qualifies

- **Specialized knowledge.** "Expert X knows the event-sourced orders domain." "Expert Y knows the billing integration patterns."
- **Integration patterns between contexts.** "Ordering and Billing communicate via domain events, not synchronous HTTP."
- **Technology choices that carry lock-in.** Database, message bus, auth provider, deployment target. Not every library — just the ones that would take a quarter to swap out.
- **Boundary and scope decisions.** "Customer data is owned by the Customer expert; other experts reference it by ID only." The explicit no-s are as valuable as the yes-s.
- **Deliberate deviations from the obvious path.** "We're using manual SQL instead of an ORM because X." Anything where a reasonable reader would assume the opposite. These stop the next engineer from "fixing" something that was deliberate.
- **Constraints not visible in the code.** "We can't use AWS because of compliance requirements." "Response times must be under 200ms because of the partner API contract."
- **Rejected alternatives when the rejection is non-obvious.** If you considered GraphQL and picked REST for subtle reasons, record it — otherwise someone will suggest GraphQL again in six months.