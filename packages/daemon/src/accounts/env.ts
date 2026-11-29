/**
 * Env for a `claude` child: an account's config dir, or none (default account = ~/.claude — never inherit one from the shell).
 * ELECTRON_RUN_AS_NODE is the packaged daemon's own: left in, every Electron app claude starts would come up as plain node.
 */
export function claudeEnv(configDir: string | null, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const { CLAUDE_CONFIG_DIR: _inherited, ELECTRON_RUN_AS_NODE: _own, ...rest } = base;
  return configDir ? { ...rest, CLAUDE_CONFIG_DIR: configDir } : rest;
}
