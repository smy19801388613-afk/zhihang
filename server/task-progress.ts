import { AsyncLocalStorage } from 'node:async_hooks';
type Progress = { id: string; action: string; stage: string; started: number; updated: number };
const running = new Map<string, Progress>();
const context = new AsyncLocalStorage<Progress>();
export function noteStage(stage: string) {
  const task = context.getStore();
  if (task) { task.stage = stage; task.updated = Date.now(); }
}
export function progress(id: string) { return running.get(id); }
export async function track<T>(id: string | undefined, action: string, initial: string, work: () => Promise<T>): Promise<T> {
  if (!id || !/^[\da-f-]{36}$/i.test(id) || running.has(id)) return work();
  const now = Date.now();
  const task = { id, action, stage: initial, started: now, updated: now };
  running.set(id, task);
  try { return await context.run(task, work); }
  finally { running.delete(id); }
}
