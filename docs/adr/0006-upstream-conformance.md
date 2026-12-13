# Conformance to the original exxperts algorithms, adapted to the plugin API

The memory, recall, consult and lifecycle algorithms are ported from the original EXXETA/exxperts
(repository pinned at commit `b898e85`, v0.16.2) so that behavior is reproducible and testable
against a fixed reference rather than a moving target. The port keeps the local section model
(`Chronos / Notes / Open items / Waiting conversations`), the one-directory-per-expert layout and
the hidden-dir convention for sidecars (`.pending/`, `.history/`, and the new `.use/` and
`.settings/`); everything user-facing stays German while docs and GUI labels are English.
The price is a second, smaller codebase to maintain — accepted, because the algorithms are the
part that must not drift, and the reference anchor in `docs/CONFORMANCE.md` plus the conformance
harness in `plugins/experts/test/conformance/` pin their output.

Monitoring for upstream drift (a CI checker against the reference clone) is deferred: the
reference is a pinned commit, so conformance is a property of this repository's tests, not of a
live upstream connection.