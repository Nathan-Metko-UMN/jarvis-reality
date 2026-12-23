// Timers in a dedicated worker keep ticking when the window is hidden or the main thread's timers are throttled.
let id: ReturnType<typeof setInterval> | undefined;
self.onmessage = (e: MessageEvent<number>) => {
  clearInterval(id); id = undefined;
  if (e.data > 0) id = setInterval(() => self.postMessage(0), e.data);
};
export {};
