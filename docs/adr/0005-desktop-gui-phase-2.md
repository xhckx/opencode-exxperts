# CRUD GUI only in OpenCode Desktop, in phase 2

The graphical management (settings page for CRUD, side panel for browse/consult) is built as an
`@opencode/plugin/gui` part and therefore only runs in OpenCode Desktop, not in the TUI. The
server part (storage, commands, consult, lifecycle) comes first and runs in both surfaces; the
GUI is only a second view on the same RPC logic. Price: dependency on an experimental API and an
additional build (SolidJS/Vite, CJS bundle) — accepted, because the GUI is additive and can be
removed at any time.
