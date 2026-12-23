import { describe, expect, it } from 'vitest';
import { creaseNormals, shareCorners, shells } from '../src/workspace/geometry';

/** A closed ribbed ring as an STL would list it: every corner of every triangle on its own. */
function soup(n: number): Float32Array {
  const p = (i: number, j: number) => { const a = ((i % n) / n) * 2 * Math.PI, c = ((j % n) / n) * 2 * Math.PI, r = 3 + Math.cos(c); return [r * Math.cos(a), r * Math.sin(a), Math.sin(c)]; }, out: number[] = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) out.push(...p(i, j), ...p(i + 1, j), ...p(i + 1, j + 1), ...p(i, j), ...p(i + 1, j + 1), ...p(i, j + 1));
  return new Float32Array(out);
}
describe('sharing corners between triangles', () => {
  it('draws exactly the same triangles from a sixth of the points', () => {
    const position = soup(48), normal = creaseNormals(position), { index, arrays: [p, q] } = shareCorners({ arrays: [position, normal], sizes: [3, 3], normal: 1 });
    expect(index.length).toBe(position.length / 3); expect(p.length / 3).toBe(48 * 48);
    let off = 0, turn = 0;
    for (let i = 0; i < index.length; i++) for (let c = 0; c < 3; c++) { off = Math.max(off, Math.abs(p[index[i] * 3 + c] - position[i * 3 + c])); turn = Math.max(turn, Math.abs(q[index[i] * 3 + c] - normal[i * 3 + c])); }
    expect(off).toBe(0); expect(turn).toBeLessThan(0.003);
    expect(shells(p, index).count).toBe(shells(position, null).count);
  });
  it('keeps corners apart that differ in colour or face another way', () => {
    const position = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), normal = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 0, 0, 1, 0]);
    expect(shareCorners({ arrays: [position, normal], sizes: [3, 3], normal: 1 }).arrays[0].length).toBe(18);
    const color = new Float32Array(18); color[9] = 1;
    expect(shareCorners({ arrays: [position, new Float32Array(18).fill(1), color], sizes: [3, 3, 3], normal: 1 }).arrays[0].length / 3).toBe(5);
  });
});
