import { test } from 'node:test';
import assert from 'node:assert/strict';
import { glbNodeNames, glbAnimationNames } from './glb.mjs';

const glb = (json) => {
  const j = Buffer.from(JSON.stringify(json)); const pad = (4 - (j.length % 4)) % 4;
  const chunk = Buffer.concat([j, Buffer.alloc(pad, 0x20)]);
  const head = Buffer.alloc(20); head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4);
  head.writeUInt32LE(20 + chunk.length, 8); head.writeUInt32LE(chunk.length, 12); head.writeUInt32LE(0x4e4f534a, 16);
  return Buffer.concat([head, chunk]);
};

test('glbNodeNames / glbAnimationNames read the JSON chunk', () => {
  const b = glb({ nodes: [{ name: 'tripo_part_0' }, { name: 'tripo_part_12' }, {}], animations: [{ name: 'idle' }, { name: 'walk' }] });
  assert.deepEqual(glbNodeNames(b), ['tripo_part_0', 'tripo_part_12']);
  assert.deepEqual(glbAnimationNames(b), ['idle', 'walk']);
});

test('not a GLB → throws', () => {
  assert.throws(() => glbNodeNames(Buffer.from('nope nope nope nope')), /not a GLB/);
});
