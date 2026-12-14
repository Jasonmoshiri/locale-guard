// Read files as they were at a git revision, to report only what a change introduces.

import { execFileSync } from "node:child_process";

export class GitError extends Error {}

/** The file at `ref`, or undefined when it didn't exist there. */
export function showAt(ref: string, path: string, cwd: string): Uint8Array | undefined {
  try {
    return execFileSync("git", ["show", `${ref}:./${path}`], { cwd, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
  } catch (e) {
    const err = String((e as { stderr?: Buffer }).stderr ?? "");
    if (/exists on disk, but not in|does not exist in|path .* does not exist/i.test(err)) return undefined;
    if (/unknown revision|bad revision|invalid object name|not a valid object name/i.test(err)) throw new GitError(`git doesn't know the revision "${ref}" (fetch it first: actions/checkout with fetch-depth: 0)`);
    if (/not a git repository/i.test(err)) throw new GitError("--since needs a git repository");
    throw new GitError(err.trim() || (e as Error).message);
  }
}

/** Where this branch left `ref`, so that changes made on the base branch since then don't count. */
export function mergeBase(ref: string, cwd: string): string {
  try {
    return execFileSync("git", ["merge-base", ref, "HEAD"], { cwd, stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
  } catch {
    return ref;
  }
}
