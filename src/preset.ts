// Which preset of models a space uses. The presets themselves are in the settings, which all spaces of this computer share; the choice lies
// with the tasks of the space, so that every space can have its own.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** The variable that tells the extension of the commander the file with the choice of its space. */
export const PRESET_VAR = "DOGR_COMMANDER_PRESET";

/**
 * Tells where the choice of a space is kept.
 *
 * @param tasks - the folder with the tasks of the space
 * @returns the path of the file, which may not exist
 */
export function presetFile(tasks: string): string {
  return join(tasks, "preset.json");
}

/**
 * Reads which preset a space uses.
 *
 * @param file - the path; without one nothing was chosen
 * @returns the id of the preset; nothing when none was chosen, so that the first one counts
 */
// TEST:preset.test.ts[choice]
export function chosenPreset(file: string | undefined): string | undefined {
  if (file === undefined) return undefined;
  try {
    const { preset } = JSON.parse(readFileSync(file, "utf8"));
    return typeof preset === "string" ? preset : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Writes down which preset a space uses from now on.
 *
 * @param file - the path
 * @param id - the id of the preset
 */
// TEST:preset.test.ts[choice]
export function choosePreset(file: string, id: string): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  // The extension reads the file while the window writes it, so it is never there by half.
  const draft = `${file}.${process.pid}.new`;
  writeFileSync(draft, `${JSON.stringify({ preset: id })}\n`);
  renameSync(draft, file);
}
