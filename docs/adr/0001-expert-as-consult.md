# Experts as consult, not as agent switch

An expert is consulted within a session via `@name` or the `consult_expert` tool and answers
read-only; it does not become the session's active agent. This way multiple experts can operate
in one session, their memory is loaded only on reference, and the session keeps its model and
identity. The alternative — every expert as an OpenCode agent/subagent — would allow only one
active agent and force memory injection into the system prompt.
