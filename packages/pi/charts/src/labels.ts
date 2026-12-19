import { stripVTControlCharacters } from "node:util";

/**
 * Keep chart text on one line in the picker and viewer, without terminal control codes.
 */
export function chartTerminalLabel(text: string) {
  return stripVTControlCharacters(text)
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ")
    .trim();
}
