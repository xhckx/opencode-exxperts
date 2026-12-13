# CRUD-GUI nur in OpenCode Desktop, in Phase 2

Die grafische Verwaltung (Settings-Page für CRUD, Side-Panel für Browse/Consult) wird als `@opencode/plugin/gui`-Part gebaut und läuft daher nur in OpenCode Desktop, nicht im TUI. Der Server-Teil (Storage, Commands, Consult, Lifecycle) kommt zuerst und läuft in beiden Oberflächen; die GUI ist nur eine zweite Sicht auf dieselbe RPC-Logik. Preis: Abhängigkeit von einer experimentellen API und ein zusätzlicher Build (SolidJS/Vite, CJS-Bundle) — akzeptiert, weil die GUI additiv und jederzeit entfernbar ist.
