export function detectMobileRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  const coarse = Boolean(window.matchMedia?.('(pointer: coarse)').matches);
  const noHover = Boolean(window.matchMedia?.('(hover: none)').matches);
  return (coarse && noHover) || (coarse && window.innerWidth <= 720);
}
