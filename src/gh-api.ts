import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);

export class GhApiError extends Error {}

export async function ghApi(path: string, ...args: string[]): Promise<string> {
  try {
    const { stdout } = await exec("gh", ["api", path, ...args], { timeout: 30_000, maxBuffer: 32 * 1024 * 1024 });
    return stdout.trim();
  } catch (e) {
    const { code, stderr } = e as NodeJS.ErrnoException & { stderr?: string };
    if (code === "ENOENT") throw new Error("Install GitHub CLI and run gh auth login");
    throw new GhApiError(stderr?.trim().split("\n")[0] || `gh api ${path} failed`);
  }
}
