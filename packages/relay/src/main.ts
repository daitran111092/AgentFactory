import { buildRelay } from './server.ts';
import { loadRelayConfig } from './config.ts';

const cfg = loadRelayConfig();
const app = await buildRelay(cfg);
await app.listen({ host: '0.0.0.0', port: cfg.port });
console.log(`relay listening on :${cfg.port}`);
