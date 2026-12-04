import { lstatSync, realpathSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

/** Locate generated files inside the current workspace, even after a move. */
export function applicationFile(dataDir: string, applicationId: string, folder: 'evidence' | 'sandbox-attachments'): string | undefined {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(applicationId)) throw new Error('申请标识无效。');
  const directory = resolve(realpathSync(dataDir), folder);
  const parent = lstatSync(directory, { throwIfNoEntry: false });
  if (!parent) return;
  if (!parent.isDirectory() || parent.isSymbolicLink() || realpathSync(directory) !== directory) throw new Error('模拟文件目录不符合预期。');
  const extension = folder === 'evidence' ? 'png' : 'pdf';
  const target = resolve(directory, `${applicationId}.${extension}`);
  const entry = lstatSync(target, { throwIfNoEntry: false });
  if (!entry) return;
  if (!entry.isFile() || entry.isSymbolicLink()) throw new Error('模拟文件不是普通文件。');
  return target;
}

export function removeApplicationFiles(dataDir: string, applicationId: string): void {
  for (const folder of ['evidence', 'sandbox-attachments'] as const) {
    const target = applicationFile(dataDir, applicationId, folder);
    if (target) rmSync(target, { force: true });
  }
}
