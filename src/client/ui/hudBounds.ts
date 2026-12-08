// The ring of buttons around a selected building, the game medallions and the Studio notice are controls too:
// a roof label must never sit on top of them. The spotlight caption counts too: no bubble may cover the name it gives.
const controls = '.tag,.purse,.moods,.clock__menu,.stats,.books,.dock,.guide,.guide-pill,.card,.daily,.income,.saved,.cinema-exit,.craft-site__pin,.act__btn,.event,.ws-chip,.crown-spot';

/** Bounds of the HUD elements that should never cover an island label. */
export function watchHudBounds(hud: HTMLElement, includeRoofLabels = false) {
  const selector = includeRoofLabels ? controls + ',.place-tag' : controls;
  let nodes: HTMLElement[] = [];
  let bounds: DOMRect[] | null = null;
  let lastProjection = -1;
  const invalidate = (): void => { bounds = null; };
  const sizes = new ResizeObserver(invalidate);
  const collect = (): void => {
    sizes.disconnect();
    nodes = Array.from(hud.querySelectorAll<HTMLElement>(selector));
    nodes.forEach(node => sizes.observe(node));
    invalidate();
  };
  const changes = new MutationObserver(records => {
    if (records.some(r => r.target === hud || (r.target instanceof Element && r.target.closest(selector + ',.place-labels')))) collect();
  });
  changes.observe(hud, { childList: true, subtree: true });
  if (includeRoofLabels) hud.addEventListener('rooflayout', invalidate);
  hud.addEventListener('craftlayout', invalidate);
  window.addEventListener('resize', invalidate);
  hud.addEventListener('animationend', invalidate);
  hud.addEventListener('transitionend', invalidate);
  collect();
  return {
    read(projection = 0): DOMRect[] {
      if (!bounds || lastProjection !== projection) {
        lastProjection = projection;
        const cinematic = hud.classList.contains('hud--cinematic');
        bounds = nodes.filter(node => cinematic ? node.matches('.cinema-exit') : node.style.visibility !== 'hidden')
          .map(node => node.getBoundingClientRect()).filter(r => r.width && r.height);
      }
      return bounds;
    },
    dispose(): void {
      if (includeRoofLabels) hud.removeEventListener('rooflayout', invalidate);
      hud.removeEventListener('craftlayout', invalidate);
      changes.disconnect();
      sizes.disconnect();
      window.removeEventListener('resize', invalidate);
      hud.removeEventListener('animationend', invalidate);
      hud.removeEventListener('transitionend', invalidate);
    },
  };
}
