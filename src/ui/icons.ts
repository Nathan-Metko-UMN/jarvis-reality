/** 24-unit stroke icons; colour and weight come from CSS. */
const I = {
  // objects
  open: '<path d="M3 18.500V6h6l2 2.500h9v10z"/>',
  add: '<path d="M12 5v14M5 12h14"/>',
  reactor: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3.200"/><path d="M12 3v4M12 17v4M4.200 7.500l3.500 2M16.300 14.500l3.500 2M4.200 16.500l3.500-2M16.300 9.500l3.500-2"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M10.4 3h3.2l.5 2.6 1.9.8 2.2-1.5 2.2 2.3-1.4 2.2.7 1.8 2.6.5v3.2l-2.6.5-.7 1.8 1.4 2.2-2.2 2.3-2.2-1.500-1.9.8-.5 2.6h-3.200l-.5-2.6-1.9-.8-2.2 1.500-2.2-2.300L5 17.200l-.7-1.800-2.600-.5v-3.200l2.600-.5.7-1.800-1.400-2.200 2.200-2.300L8 6.400l1.900-.8z" transform="translate(1.300 .7) scale(.9)"/>',
  drone: '<rect x="9" y="9" width="6" height="6"/><path d="M9 9 6 6M15 9l3-3M9 15l-3 3M15 15l3 3"/><circle cx="5" cy="5" r="2.600"/><circle cx="19" cy="5" r="2.600"/><circle cx="5" cy="19" r="2.600"/><circle cx="19" cy="19" r="2.600"/>',
  cube: '<path d="M12 2.800 20 7.400v9.200l-8 4.600-8-4.600V7.400zM4 7.400l8 4.600 8-4.600M12 12v9.200"/>',
  duplicate: '<path d="M8 8h12v12H8zM4 16V4h12"/>',
  reset: '<path d="M5 12a7 7 0 1 0 2.200-5.100M4 4l3 3.200L10.400 4.400"/>',
  undo: '<path d="M8.500 5 4 9.500 8.500 14M4 9.500h10a5.500 5.500 0 0 1 0 11h-4"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6.500 7l1 13h9l1-13"/>',
  style: '<path d="M12 3a9 9 0 0 0 0 18z" fill="currentColor"/><circle cx="12" cy="12" r="9"/>',
  explode: '<path d="M9.500 9.500h5v5h-5zM7 7 3.500 3.500M17 7l3.500-3.500M7 17l-3.500 3.500M17 17l3.500 3.500M3.500 7V3.500H7M17 3.500h3.500V7M7 20.500H3.500V17M20.500 17v3.500H17"/>',
  file: '<path d="M6 3h8l4 4v14H6zM14 3v4h4"/>',
  // instruments
  strings: '<path d="M6.800 17.200 17.200 6.800M11 11l2 2"/><path d="m5 16.500 2.500 2.500L5 21.500 2.500 19zM19 2.500 21.500 5 19 7.500 16.500 5z"/>',
  chords: '<path d="M6 17.500 12 12l6-5.500"/><g fill="currentColor"><circle cx="6" cy="17.500" r="2.300"/><circle cx="12" cy="12" r="2.300"/><circle cx="18" cy="6.500" r="2.300"/></g>',
  stretch: '<path d="M2.500 12C4.800 4 7 4 9 12s4 8 6 0 4-8 6.500 0"/>',
  voice: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.500 11.500a6.500 6.500 0 0 0 13 0M12 18v3"/>',
  time: '<path d="M3 11v2M6.600 8.500v7M10.200 4v16M13.800 7v10M17.400 9.500v5M21 11v2"/>',
  beat: '<path d="M4 4h6.500v6.500H4zM13.500 13.500H20V20h-6.500z"/><path d="M13.500 4H20v6.500h-6.500zM4 13.500h6.500V20H4z" opacity=".45"/>',
  harmonics: '<path d="M4 20V4M9 20V9M14 20v-7M19 20v-4"/>',
  sculpt: '<path d="M2.500 19c5 0 4.500-11 9.500-11s4.500 11 9.500 11"/><circle cx="12" cy="8" r="2.200" fill="currentColor"/>',
  more: '<path d="M5.500 12h.01M12 12h.01M18.500 12h.01" stroke-width="2.600" stroke-linecap="round"/>',
  // transport
  play: '<path d="M7.500 5v14l11-7z" fill="currentColor"/>',
  stop: '<path d="M7 7h10v10H7z" fill="currentColor"/>',
  rec: '<circle cx="12" cy="12" r="5" fill="currentColor"/>',
  loop: '<path d="M4 12V9.500A3.500 3.500 0 0 1 7.500 6H19M16 3l3 3-3 3M20 12v2.500a3.500 3.500 0 0 1-3.500 3.500H5M8 21l-3-3 3-3"/>',
  // app
  recenter: '<circle cx="12" cy="12" r="6"/><path d="M12 2.500V8M12 16v5.500M2.500 12H8M16 12h5.500"/>',
  depth: '<path d="M3 4h18v16H3zM8 9h8v6H8zM3 4l5 5M21 4l-5 5M3 20l5-5M21 20l-5-5"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.300 9.500a2.800 2.800 0 1 1 4 2.500c-.9.5-1.300 1-1.300 2M12 16.800v.3"/>',
  settings: '<path d="M3 7h9M17 7h4M3 17h4M12 17h9"/><circle cx="14.500" cy="7" r="2.500"/><circle cx="9.500" cy="17" r="2.500"/>',
  fullscreen: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>',
  camera: '<path d="M3 7h12v10H3zM15 11l6-3.500v9L15 13z"/>',
  mouse: '<rect x="6.500" y="3" width="11" height="18" rx="5.500"/><path d="M12 7v3.500"/>',
  music: '<path d="M3 12h2M7 8v8M11 4v16M15 8v8M19 10.500v3"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>',
  left: '<path d="m15 5-7 7 7 7"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  lock: '<rect x="5.500" y="10.500" width="13" height="9.500"/><path d="M8.500 10.500V8a3.500 3.500 0 0 1 7 0v2.500"/>',
  check: '<path d="m4.500 12.500 5 5L19.500 7"/>',
  warn: '<path d="M12 3.500 21.500 20h-19zM12 10v4.500M12 17v.3"/>',
} as const;
export type IconName = keyof typeof I;
export const icon = (n: IconName) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${I[n]}</svg>`;
