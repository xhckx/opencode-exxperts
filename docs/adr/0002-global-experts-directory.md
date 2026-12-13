# One global directory per expert

Each expert lives in exactly one global directory (`~/.local/share/opencode/experts/<name>/`),
in which definition (`EXPERT.md`) and memory live together; there is no project scope and no
merge rule. This is the simplest model and fits personal experts, the way exxperts understands
them. The price: a codebase-specific expert cannot be shared via Git across the team — this is
consciously accepted, because shared memory would be a data protection risk.
