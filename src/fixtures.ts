import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { validatePixEvent, type PixEvent } from "./domain/pix-event.ts";

export const DEFAULT_FIXTURE_URL = new URL("../data/eventos-pix-ficticios.ndjson", import.meta.url);

export function parsePixEventsNdjson(content: string, source = "ndjson"): readonly PixEvent[] {
  const events: PixEvent[] = [];
  const lines = content.split(/\r?\n/);

  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;

    const lineNumber = index + 1;
    let parsed: unknown;

    try {
      parsed = JSON.parse(trimmed);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`${source}:${lineNumber}: JSON inválido: ${reason}`);
    }

    const result = validatePixEvent(parsed);
    if (!result.ok) {
      throw new Error(
        `${source}:${lineNumber}: evento inválido: ${result.errors.join("; ")}`,
      );
    }

    events.push(result.event);
  }

  return events;
}

export function loadPixEventsFixture(
  fixtureUrl: URL = DEFAULT_FIXTURE_URL,
): readonly PixEvent[] {
  return parsePixEventsNdjson(
    readFileSync(fixtureUrl, "utf8"),
    fileURLToPath(fixtureUrl),
  );
}
