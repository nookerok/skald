import type { FirstEntryDTO, FirstEntryOpeningDTO } from "./types.js";

/** Bounded single opening line; authored scene data is already short. */
export const MAX_OPENING_TEXT = 700;

function trim(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Composes the one master opening line for the initial appearance.
 *
 * The shape is deliberately fixed and data-driven:
 *   1. where the hero is (arrival scene),
 *   2. what is noticed around them (atmosphere),
 *   3. one present, interactable hook (the authored local contact).
 *
 * It never includes the arrival reason, personal hook, biography or the
 * presentation-only opening problem: those belong to other read-side
 * surfaces or are not simulated. Pure, deterministic and read-only.
 */
export function buildFirstEntryOpening(entry: FirstEntryDTO): FirstEntryOpeningDTO {
  const sensory = entry.sensoryContext.map(trim).filter(Boolean).slice(0, 2).join(" ");
  const location = sensory || [trim(entry.startingLocation.title), trim(entry.startingLocation.description)]
    .filter(Boolean)
    .join(". ");
  const contact = entry.knownContact
    ? `${trim(entry.knownContact.name)} уже здесь. ${trim(entry.knownContact.description)}`.trim()
    : "";
  const text = [location, contact].filter(Boolean).join(" ").replace(/\s+/gu, " ").trim();
  return Object.freeze({
    schemaVersion: 1 as const,
    text: text.length <= MAX_OPENING_TEXT ? text : `${text.slice(0, MAX_OPENING_TEXT - 1).trimEnd()}…`,
  });
}
