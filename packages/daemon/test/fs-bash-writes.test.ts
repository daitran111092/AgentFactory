import { describe, expect, it } from 'vitest';
import { bashWrites } from '../src/fs/bash-writes.ts';

describe('bashWrites', () => {
  it('finds redirect and tee targets, resolved against the cwd', () => {
    expect(bashWrites('echo a > out.txt', '/r')).toEqual(['/r/out.txt']);
    expect(bashWrites('echo a >> /abs/log.txt', '/r')).toEqual(['/abs/log.txt']);
    expect(bashWrites('echo a | tee -a notes.md', '/r')).toEqual(['/r/notes.md']);
  });

  it('follows every top-level cd, quoted paths too; a subshell cd stays inside it', () => {
    expect(bashWrites('cd /other && echo a > b.txt', '/r')).toEqual(['/other/b.txt']);
    expect(bashWrites('cd "/with space" && echo a > b.txt', '/r')).toEqual(['/with space/b.txt']);
    expect(bashWrites('(cd /other && true); echo a > b.txt', '/r')).toEqual(['/r/b.txt']);
  });

  it('expands plain variables set earlier in the command', () => {
    expect(bashWrites('D=/other; echo a > $D/b.txt', '/r')).toEqual(['/other/b.txt']);
  });

  it('skips heredoc bodies, quoted text, scratch paths and targets it cannot tell', () => {
    expect(bashWrites("cat > a.txt <<'EOF'\necho b > c.txt\nEOF", '/r')).toEqual(['/r/a.txt']);
    expect(bashWrites('echo "a > b.txt"', '/r')).toEqual([]);
    expect(bashWrites('echo a > /tmp/x; echo a > /dev/null; ls 2>&1', '/r')).toEqual([]);
    expect(bashWrites('echo a > $UNKNOWN/b; echo a > ~/c', '/r')).toEqual([]);
    expect(bashWrites('cd ~/x && echo a > b.txt', '/r')).toEqual([]);
  });
});
