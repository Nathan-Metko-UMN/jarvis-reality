/** Things a log must never contain: paths (they hold the user name), names of the user's files, device ids. */
const MODEL_FILE = /["“']?[^"“”'\n:]*\.(?:glb|gltf|obj|mtl|stl|stp|step|igs|iges|bin|png|jpe?g|webp|ktx2|tga|bmp|fbx|blend|sldprt|zip|3mf|ply|dae)\b["”']?/gi;
export function scrub(text: string): string {
  return text
    .replace(/(?:file:\/\/\/?)?\b[a-z]:[\\/][^\n"'<>|]*?(?=(?::\d+)?(?::\d+)?(?:[)\s"'<>|,]|$))/gi, '[path]')
    .replace(/(?:file:\/\/)?\/(?:users|home)\/[^\s"')]+/gi, '[path]')
    .replace(/blob:[^\s"')]+/gi, '[blob]')
    .replace(/app:\/\/jarvis\/(?:assets\/)?/g, '')
    .replace(MODEL_FILE, '[file]')
    .replace(/\b[0-9a-f]{24,}\b/gi, '[id]')
    .slice(0, 400);
}
