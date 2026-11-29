#!/usr/bin/env node
// Removes the launchd LaunchAgent and the Dock launcher.
import { uninstall } from './service-lib.mjs';

if (process.platform !== 'darwin') { console.error('Dịch vụ launchd chỉ có trên macOS.'); process.exit(1); }
await uninstall();
console.log('Đã gỡ dịch vụ dev.agent-factory.app và Agent Factory.app.');
