import { BackSide, Color, Mesh, MeshBasicMaterial, PMREMGenerator, PlaneGeometry, Scene, SphereGeometry, type Texture, type WebGLRenderer } from 'three';

/** Soft-box studio in the room's colours, so metal has something to reflect. Rendered once. */
export function createEnvironment(renderer: WebGLRenderer): { texture: Texture; dispose(): void } {
  const scene = new Scene(), ball = new SphereGeometry(10, 24, 16), plane = new PlaneGeometry(1, 1);
  const mats: MeshBasicMaterial[] = [];
  const paint = (hex: number, k: number) => { const m = new MeshBasicMaterial({ color: new Color(hex).multiplyScalar(k), side: 2 }); mats.push(m); return m; };
  const back = paint(0x0b2536, 0.9); back.side = BackSide;
  scene.add(new Mesh(ball, back));
  const panel = (x: number, y: number, z: number, w: number, h: number, hex: number, k: number) => {
    const m = new Mesh(plane, paint(hex, k));
    m.position.set(x, y, z); m.scale.set(w, h, 1); m.lookAt(0, 0, 0);
    scene.add(m);
  };
  panel(-2, 7, 4, 7, 3.2, 0xeaf8ff, 4);
  panel(6.5, 3, 4, 1.2, 6, 0xdff6ff, 2.8);
  panel(-7.5, 1, 1, 1.6, 7, 0x35e0ff, 2.6);
  panel(6, -1, -5, 2.4, 4, 0xffb347, 2.2);
  panel(0, -7, 3, 7, 1, 0x1c6f96, 2.4);
  panel(1, 1.5, 9, 3.2, 0.5, 0xffffff, 1.6);
  const pmrem = new PMREMGenerator(renderer);
  const target = pmrem.fromScene(scene, 0.035);
  pmrem.dispose(); ball.dispose(); plane.dispose();
  for (const m of mats) m.dispose();
  return { texture: target.texture, dispose: () => target.dispose() };
}
