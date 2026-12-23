import * as THREE from 'three';

/** Studio-style reflections for PBR models, rendered once from a tiny emissive scene (no HDR file needed). */
export function createEnvironment(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
  const scene = new THREE.Scene(), junk: { dispose(): void }[] = [];
  const box = new THREE.BoxGeometry(1, 1, 1); junk.push(box);
  const add = (color: number, intensity: number, pos: [number, number, number], size: [number, number, number], side: THREE.Side = THREE.FrontSide) => {
    const m = new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(intensity), side });
    const o = new THREE.Mesh(box, m);
    o.position.set(...pos); o.scale.set(...size);
    scene.add(o); junk.push(m);
  };
  add(0x24384a, 0.55, [0, 0, 0], [20, 12, 20], THREE.BackSide);
  add(0x0b1420, 0.5, [0, -5.9, 0], [20, 0.1, 20]);
  add(0xf4fbff, 9, [2, 5.8, 3], [7, 0.1, 5]);          // main soft box overhead
  add(0xffffff, 5, [-4, 2.5, 9.8], [3.2, 5, 0.1]);     // window behind the viewer
  add(0xdff4ff, 2.2, [6, 0.5, 9.8], [2, 7, 0.1]);
  add(0x35e0ff, 7, [-9.8, 0.5, -2], [0.1, 6, 2.2]);    // cool strip
  add(0x35e0ff, 4, [0, 4, -9.8], [12, 0.35, 0.1]);
  add(0xffb347, 5, [9.8, -0.5, -3], [0.1, 4, 1.4]);    // warm strip
  const pmrem = new THREE.PMREMGenerator(renderer);
  const target = pmrem.fromScene(scene, 0.025, 0.1, 40);
  pmrem.dispose();
  for (const j of junk) j.dispose();
  return target;
}
