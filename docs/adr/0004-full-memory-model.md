# Full memory model with budget and ranking

The memory adopts exxperts completely: four sections (chronos, notes grouped by topic, open
items, waiting conversations), a token budget (default 20,000, 10,000–80,000) and
rank-based eviction into the archive with a reason, plus recall counters. A leaner model (notes +
waiting only) would be faster to build, but would weaken the core promise — memory should become
denser, not just bigger, and pins as well as open items must never be lost. The price is
significantly more logic; therefore the budget is only enforced after a working lifecycle exists.
