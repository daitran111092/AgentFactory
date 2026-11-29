import { t } from '@af/shared';
import { execFile } from 'node:child_process';

/** Opens the native macOS folder chooser (Finder sheet) on the daemon's machine.
 *  Resolves the chosen absolute path (no trailing slash), or null when the user cancels.
 *  `activate` first so the dialog comes to the front instead of opening behind the browser. */
export function pickFolder(): Promise<string | null> {
  return new Promise((resolve, reject) => {
    execFile('osascript', ['-e', 'activate', '-e', `POSIX path of (choose folder with prompt "${t('files.pickPrompt')}")`],
      { encoding: 'utf8' }, (err, stdout, stderr) => {
        if (err) {
          // -128 = "User canceled." — not an error, just no pick.
          if (/-128/.test(stderr)) return resolve(null);
          return reject(new Error(stderr.trim() || err.message));
        }
        const path = stdout.trim().replace(/\/+$/, '');
        resolve(path || '/');
      });
  });
}
