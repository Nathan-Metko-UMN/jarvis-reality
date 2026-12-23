/** 24-unit stroke icons; colour and weight come from CSS. */
const I = {
  open: '<path d="M3 18V6h6l2 2.5h9V11M3 18l3-7h16l-3 7z"/>',
  reactor: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3.2"/><path d="M12 3v4M12 17v4M4.2 7.5l3.5 2M16.3 14.5l3.5 2M4.2 16.5l3.5-2M16.3 9.5l3.5-2"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M10.4 3h3.2l.5 2.6 1.9.8 2.2-1.5 2.2 2.3-1.4 2.2.7 1.8 2.6.5v3.2l-2.6.5-.7 1.8 1.4 2.2-2.2 2.3-2.2-1.5-1.9.8-.5 2.6h-3.2l-.5-2.6-1.9-.8-2.2 1.5-2.2-2.3L5 17.2l-.7-1.8-2.6-.5v-3.2l2.6-.5.7-1.8-1.4-2.2 2.2-2.3L8 6.4l1.9-.8z" transform="translate(1.3 .7) scale(.9)"/>',
  drone: '<rect x="9" y="9" width="6" height="6"/><path d="M9 9 6 6M15 9l3-3M9 15l-3 3M15 15l3 3"/><circle cx="5" cy="5" r="2.6"/><circle cx="19" cy="5" r="2.6"/><circle cx="5" cy="19" r="2.6"/><circle cx="19" cy="19" r="2.6"/>',
  cube: '<path d="M12 2.8 20 7.4v9.2l-8 4.6-8-4.6V7.4zM4 7.4l8 4.6 8-4.6M12 12v9.2"/>',
  duplicate: '<path d="M8 8h12v12H8zM4 16V4h12"/>',
  reset: '<path d="M5 12a7 7 0 1 0 2.2-5.1M4 4l3 3.2L10.4 4.4"/>',
  undo: '<path d="M8.5 5 4 9.5 8.5 14M4 9.5h10a5.5 5.5 0 0 1 0 11h-4"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13M10.2 10.5v6M13.8 10.5v6"/>',
  style: '<path d="M12 3a9 9 0 0 0 0 18z" fill="currentColor"/><circle cx="12" cy="12" r="9"/><path d="M12 7.5h7.6M12 12h9M12 16.5h7.6"/>',
  play: '<path d="M7 4.5v15l12-7.5z" fill="currentColor"/>',
  stop: '<path d="M6 6h12v12H6z" fill="currentColor"/>',
  rec: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4" fill="currentColor"/>',
  overdub: '<circle cx="12" cy="12" r="8.5"/><path d="M12 8v8M8 12h8"/>',
  recenter: '<circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/><path d="M12 2.5V8M12 16v5.5M2.5 12H8M16 12h5.5"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.3 9.5a2.8 2.8 0 1 1 4 2.5c-.9.5-1.3 1-1.3 2M12 16.8v.3"/>',
  settings: '<path d="M3 7h9M17 7h4M3 17h4M12 17h9"/><circle cx="14.5" cy="7" r="2.5"/><circle cx="9.5" cy="17" r="2.5"/>',
  fullscreen: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>',
  camera: '<path d="M3 7h12v10H3zM15 11l6-3.5v9L15 13z"/>',
  mouse: '<rect x="6.5" y="3" width="11" height="18" rx="5.5"/><path d="M12 7v3.5"/>',
  chevron: '<path d="m8 5 7 7-7 7"/>',
  left: '<path d="m15 5-7 7 7 7"/>',
  close: '<path d="m5.5 5.5 13 13M18.5 5.5l-13 13"/>',
  hand: '<path d="M7.5 12V6.2a1.4 1.4 0 0 1 2.8 0V11M10.3 10V4.4a1.4 1.4 0 0 1 2.8 0V11M13.1 10.5V5.6a1.4 1.4 0 0 1 2.8 0V12M15.9 11.5V8.4a1.4 1.4 0 0 1 2.7 0v6.2c0 4-2.300 6.600-6 6.600-3 0-4.500-1.500-5.700-3.600L4.600 13.700c-.9-1.600 1-2.700 2.100-1.400l.8 1"/>',
  face: '<path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4"/><path d="M9.200 9.500v1M14.800 9.500v1M9 14.500c1.700 1.500 4.300 1.500 6 0"/>',
  lock: '<rect x="5.500" y="10.500" width="13" height="9.500"/><path d="M8.500 10.500V8a3.500 3.500 0 0 1 7 0v2.500M12 14v2.500"/>',
  check: '<path d="m4.500 12.500 5 5L19.500 7"/>',
  warn: '<path d="M12 3.500 21.500 20h-19zM12 10v4.500M12 17v.3"/>',
  file: '<path d="M6 3h8l4 4v14H6zM14 3v4h4"/>',
  music: '<path d="M3 12h2M7 8v8M11 4v16M15 8v8M19 10.500v3"/>',
} as const;
export type IconName = keyof typeof I;
export const icon = (n: IconName) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${I[n]}</svg>`;

/** Larger drawings for the instrument dock, 48 units. `.a` parts take the accent colour. */
export const instrumentIcon = {
  stretch: '<svg class="ic" viewBox="0 0 48 48"><path class="a" d="M8 24c5.300-13 10.700-13 16 0s10.700 13 16 0"/><circle cx="6" cy="24" r="3.200"/><circle cx="42" cy="24" r="3.200"/><path d="M8 24h32" stroke-dasharray="2 3" opacity=".5"/></svg>',
  harmonics: '<svg class="ic" viewBox="0 0 48 48"><path d="M5 41h38"/><path class="a" d="M9 41V8M16 41V17M23 41V25M30 41v-9M37 41v-5"/><path d="M9 6v.1M16 15v.1M23 23v.1M30 30v.1M37 34v.1" stroke-width="4"/></svg>',
  time: '<svg class="ic" viewBox="0 0 48 48"><path d="M4 24v0M9 20v8M14 14v20"/><path class="a" d="M21 9v30M29 12v24M37 17v14M44 22v4"/><path d="m17 5-4 0M31 5h4" opacity=".6"/></svg>',
  sculpt: '<svg class="ic" viewBox="0 0 48 48"><path d="M4 40h40" opacity=".6"/><path class="a" d="M4 33c7 0 8-6 13-6s5-18 10-18 5 21 9 21 4 3 8 3"/><circle cx="27" cy="9" r="3.200"/></svg>',
  beat: '<svg class="ic" viewBox="0 0 48 48"><path d="M6 8h8v8H6zM20 8h8v8h-8zM34 22h8v8h-8zM6 36h8v0M20 22h8v8h-8z"/><path class="a" d="M6 22h8v8H6zM34 8h8v8h-8zM20 36h8v6h-8zM6 36h8v6H6zM34 36h8v6h-8z"/></svg>',
} as const;
