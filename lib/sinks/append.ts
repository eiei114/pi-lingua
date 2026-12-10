import { stat } from "node:fs/promises";

const pathWriteQueues = new Map<string, Promise<void>>();

/** Serialize writes to one file while allowing independent paths to proceed concurrently. */
export async function withPathWriteLock<T>(filePath: string, operation: () => Promise<T>): Promise<T> {
  const previous = pathWriteQueues.get(filePath) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const queued = previous.then(() => current);
  pathWriteQueues.set(filePath, queued);

  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (pathWriteQueues.get(filePath) === queued) pathWriteQueues.delete(filePath);
  }
}

/**
 * True only when the file already carries content. Checking size rather than existence means a
 * file left empty by an interrupted write still gets its header on the next attempt.
 */
export async function hasContent(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    return info.size > 0;
  } catch {
    return false;
  }
}
