import { spawn } from 'node:child_process';
import { createGateway } from './gateway.mjs';
import { superviseChild } from '../pi-launch/child-shutdown.mjs';
// Keep the upstream unexposed on container loopback. The front listener owns
// the configured public port (PORT, 30141).
//
// k3s differs from the Podman package here and only here: the root chart's
// nginx sidecar listens on 30142 in the same Pod network namespace, so Pi Web
// cannot take 30142. Its loopback port comes from PI_WEB_UPSTREAM_PORT (the
// chart's piWeb.upstreamPort), else 30143.
const port = Number(process.env.PORT || 30141);
const upstreamPort = process.env.PI_WEB_UPSTREAM_PORT ? Number(process.env.PI_WEB_UPSTREAM_PORT) : (port === 30143 ? 30144 : 30143);
if (!Number.isInteger(upstreamPort) || upstreamPort < 1 || upstreamPort > 65535 || upstreamPort === port) {
  console.error('Pi Web internal port is invalid (PI_WEB_UPSTREAM_PORT).');
  process.exit(1);
}
const server = createGateway({ agentDir: process.env.PI_CODING_AGENT_DIR, upstreamPort });
const child = spawn(process.execPath, ['/usr/local/lib/pi-paseo-ha/launch.mjs', ...process.argv.slice(2)], {
  stdio: 'inherit', env: { ...process.env, PI_WEB_HOSTNAME: '127.0.0.1', PORT: String(upstreamPort) },
});
server.on('error', () => { console.error('Settings listener unavailable.'); child.kill('SIGTERM'); });
server.listen(port, process.env.PI_WEB_HOSTNAME || '127.0.0.1');
superviseChild(child, { name: 'Agent Connect', killAfterMs: 5500, cleanupTimeoutMs: 1000, deadlineMs: 6000,
  cleanup: async () => { server.close(); server.closeAllConnections(); } });
