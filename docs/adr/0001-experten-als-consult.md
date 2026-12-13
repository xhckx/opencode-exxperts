# Experten als Consult, nicht als Agent-Switch

Ein Experte wird in einer Session per `@name` oder `consult_expert`-Tool konsultiert und antwortet read-only; er wird nicht zum aktiven Agent der Session. So können mehrere Experten in einer Session wirken, ihr Memory wird nur bei Referenz geladen, und die Session behält Modell und Identität. Die Alternative — jeder Experte als OpenCode-Agent/Subagent — hätte nur einen aktiven Agent erlaubt und Memory-Injection in den System-Prompt erzwungen.
