/** Env for a `claude` child: an account's config dir, or none (default account = ~/.claude — never inherit one from the shell). */
export function claudeEnv(configDir: string | null, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const { CLAUDE_CONFIG_DIR: _inherited, ...rest } = base;
  return configDir ? { ...rest, CLAUDE_CONFIG_DIR: configDir } : rest;
}
