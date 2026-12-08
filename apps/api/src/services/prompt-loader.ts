import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { REPO_ROOT } from "../db/paths.js";
import { err, ok, type Result } from "../result.js";

export const PROMPTS_DIR = resolve(REPO_ROOT, "prompts");

export async function loadPromptTemplate(
  filename: string,
  promptsDir: string = PROMPTS_DIR
): Promise<Result<string, Error>> {
  const fullPath = resolve(promptsDir, filename);
  try {
    const content = await readFile(fullPath, "utf8");
    return ok(content);
  } catch (cause: unknown) {
    const message = cause instanceof Error ? cause.message : String(cause);
    return err(new Error(`Failed to load prompt template "${fullPath}": ${message}`));
  }
}

export function renderPromptTemplate(
  template: string,
  variables: Readonly<Record<string, string>>
): string {
  return template.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (match, key: string) => {
    const replacement = variables[key];
    return replacement !== undefined ? replacement : match;
  });
}
