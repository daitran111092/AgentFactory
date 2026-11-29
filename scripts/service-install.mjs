#!/usr/bin/env node
// Installs the launchd LaunchAgent + ~/Applications/Agent Factory.app for the stable daemon.
// Re-spawns itself detached first (see serviceInstall): run from a session of the stable app, it would otherwise
// stop the daemon hosting it before the new one is loaded.
import { spawn } from 'node:child_process';
import { install, serviceInstall } from './service-lib.mjs';
import { fetchStableState, openPrivateLog, stableApp, stableHome, waitForIdle } from './stable-lib.mjs';

const home = stableHome();
const app = stableApp(home);
process.exitCode = await serviceInstall({
  home, app,
  detach: (logFile) => {
    const log = openPrivateLog(logFile);
    spawn(process.execPath, [import.meta.filename], {
      detached: true, stdio: ['ignore', log, log], env: { ...process.env, SERVICE_INSTALL_DETACHED: '1' },
    }).unref();
  },
  waitIdle: () => waitForIdle({ getState: () => fetchStableState(home) }),
  doInstall: () => install({ home, app }),
});
