// Na čo sa pozeráš počas dychu. Brána aj ukážky (úvod, nastavenia) majú tú istú postavičku a ten istý dych.
import { breath } from './core.js';

const figureSvg = fetch('figure.svg').then((r) => r.text());

export async function addFigure(stage) {
  stage.insertAdjacentHTML('afterbegin', await figureSvg);
}

// Ukážka zrkadla bez zapnutia kamery: silueta namiesto obrazu, okraj dýcha rovnako.
export const MIRROR = `<div class="mirror"><svg viewBox="0 0 160 120" aria-hidden="true">
  <circle cx="80" cy="50" r="21"/><path d="M30 120c3-27 22-40 50-40s47 13 50 40z"/></svg></div>`;

// Ukážky dýchajú dokola. Pri obmedzenom pohybe stoja v polovici nádychu.
export function breathe(stages) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    for (const s of stages) s.style.setProperty('--b', '0.5');
    return;
  }
  const t0 = performance.now();
  requestAnimationFrame(function frame(now) {
    const { b } = breath(now - t0);
    for (const s of stages) s.style.setProperty('--b', b.toFixed(3));
    requestAnimationFrame(frame);
  });
}
