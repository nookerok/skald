export type { CharacterBackground, CharacterPreset, WorldTemplate, WorldTemplateAudience, RegionEntrypoint, PrologueDTO } from "./types.js";
export { CHARACTER_BACKGROUNDS, CHARACTER_PRESETS, getCharacterBackground, getCharacterPreset, listCharacterBackgrounds, listCharacterPresets } from "./character-presets.js";
export { WORLD_TEMPLATES, getWorldTemplate, listWorldTemplates, listPlayerWorldTemplates } from "./world-templates.js";
export { buildBootstrapEvents } from "./bootstrap-builder.js";
export type { BootstrapSelection } from "./bootstrap-builder.js";
export { listRegionEntrypoints, getRegionEntrypoint, getCompiledRegionEntrypoint, getDefaultRegionEntrypoint } from "./entrypoints.js";
export { buildAuthoredFirstEntry, buildPrologue, buildPrologueFromFirstEntry } from "./prologue.js";
export type { AuthoredFirstEntryInput } from "./prologue.js";

export { buildBackgroundNarrativeContext, buildNarrativeAdapterContext } from "./background-context.js";
export type {
  BackgroundNarrativeContext,
  NarrativeFact,
  NarrativeFactEpistemicClass,
  NarrativeFactSource,
  NarrativeAdapterContext,
  NarrativeAdapterContextOptions,
} from "./background-context.js";
