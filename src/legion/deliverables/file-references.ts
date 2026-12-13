/**
 * File-reference guidance for hosts that render delivered files as cards.
 *
 * The section is static, so it can be registered once with the prompt
 * composer and rendered for every agent.
 *
 * @module legion/deliverables/file-references
 */

import type { PromptSection } from "../prompt/composer.js";

/** Guidance shared by desktop-style file and deliverable surfaces. */
export const DELIVERABLE_FILE_REFERENCES_GUIDANCE =
  "Prefer showing the primary results in your final response alongside a brief explanation. " +
  "Use ![Description](</absolute/path/to/image.png>) when an image supports an explanation or comparison, " +
  "and [Description](</absolute/path/to/image.png>) when referring to an image or listing files. " +
  "Enclose Markdown file destinations in angle brackets, especially paths containing spaces. " +
  "Do not call present just to list edited source files, and do not run commands to check whether a diff view will appear. " +
  "Use present to publish complete deliverables, including images, office documents, spreadsheets, and slide decks, " +
  "when separate access helps the user; hosts that support file cards can show the presented file with preview and open actions. " +
  "Avoid repeating results already shown inline unless the separate card adds useful access. " +
  "Outside commands, configuration expressions, and code blocks, link every mention of an existing file, including repeats and tables, " +
  "to its absolute path; append #L24 or #L24-L30 to the target for known lines. " +
  "Use the filename or a clear alias as the label, adding only enough parent directories to distinguish files; keep full paths out of labels. " +
  "Default to the name alone; when precise locations matter, append :24 or :24-30, with no # or L in the line suffix.";

/** Prompt section key; stable so hosts can replace or retire it. */
export const DELIVERABLE_FILE_REFERENCES_SECTION_KEY = "ui:deliverable-file-references";

/** Create the static prompt section. */
export function createDeliverableFileReferencesSection(): PromptSection {
  return {
    key: DELIVERABLE_FILE_REFERENCES_SECTION_KEY,
    render: () => DELIVERABLE_FILE_REFERENCES_GUIDANCE,
  };
}
