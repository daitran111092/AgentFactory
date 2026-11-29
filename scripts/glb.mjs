// Minimal GLB reader: the JSON chunk only (node / animation names survive meshopt + WebP compression).
export function glbJson(buf) {
  if (buf.length < 20 || buf.readUInt32LE(0) !== 0x46546c67) throw new Error('not a GLB');
  const len = buf.readUInt32LE(12);
  return JSON.parse(buf.subarray(20, 20 + len).toString('utf8'));
}
export const glbNodeNames = (buf) => (glbJson(buf).nodes ?? []).map((n) => n.name).filter(Boolean);
export const glbAnimationNames = (buf) => (glbJson(buf).animations ?? []).map((a) => a.name).filter(Boolean);
