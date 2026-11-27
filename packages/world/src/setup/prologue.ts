import type { FirstEntryDTO } from "../presence/types.js";
import { buildFirstEntry } from "../presence/builder.js";
import type { CharacterBackground, PrologueDTO, RegionEntrypoint } from "./types.js";

function sentenceList(values: readonly (string | null | undefined)[]): string {
  return values.map((value) => typeof value === "string" ? value.trim() : "").filter(Boolean).join(" ");
}

/** Inputs for the deterministic, authored first-entry scene. */
export interface AuthoredFirstEntryInput {
  readonly characterName: string;
  readonly background: CharacterBackground;
  readonly entrypoint: RegionEntrypoint;
}

/**
 * Builds the canonical first-entry DTO from authored background/entrypoint
 * data only. It never reads the current World, Journal or BeliefModel, so the
 * same start always produces the same scene before and after acknowledgement.
 * Pure and read-only.
 */
export function buildAuthoredFirstEntry(input: AuthoredFirstEntryInput): FirstEntryDTO {
  return buildFirstEntry({
    characterName: input.characterName,
    background: input.background,
    entrypoint: input.entrypoint,
    playerContext: {
      locationTitle: input.entrypoint.title,
      locationDescription: input.entrypoint.description,
    },
    initialTestimony: [input.background.startingTestimony],
    initialKnowledge: [input.background.startingKnowledge],
    accessibleItems: [input.background.startingItem],
    knownContactVisible: true,
  });
}

/** Compatibility presentation adapter for the canonical first-entry scene. */
export function buildPrologueFromFirstEntry(entry: FirstEntryDTO): PrologueDTO {
  const contact = entry.knownContact
    ? "Первым к тебе подходит " + entry.knownContact.name + ": " + entry.knownContact.description
    : "";
  const sensory = entry.sensoryContext.join(" ");
  return Object.freeze({
    title: "История " + entry.character.name,
    paragraphs: Object.freeze([
      entry.character.name + " — " + entry.background.summary,
      sentenceList([entry.startingLocation.title + ".", entry.startingLocation.description, sensory]),
      sentenceList([entry.reasonForArrival, entry.personalHook]),
      sentenceList([contact, entry.visibleSituation]),
    ].filter(Boolean)),
    backgroundReminder: entry.personalHook,
    locationTitle: entry.startingLocation.title,
    openingHook: entry.personalHook,
  });
}

/** Pure, non-authoritative onboarding adapter retained for legacy clients. */
export function buildPrologue(input: AuthoredFirstEntryInput): PrologueDTO {
  return buildPrologueFromFirstEntry(buildAuthoredFirstEntry(input));
}
