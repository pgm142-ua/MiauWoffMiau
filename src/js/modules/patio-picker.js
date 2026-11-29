import { $, all } from '../core/dom.js';
import { applyTranslations, onLanguageChange, t } from '../services/i18n.js';

const SPOT_KEYS = new Map([
  ['court', 'patio_court'],
  ['benches', 'patio_benches'],
  ['gate', 'patio_gate'],
]);

export function patioSpotLabel(spot) {
  return SPOT_KEYS.has(spot) ? t(SPOT_KEYS.get(spot)) : '';
}

export function mountPatioPicker(id) {
  const host = $(id);
  host.append($('patio-picker-template').content.cloneNode(true));
  applyTranslations(host);

  const buttons = all('[data-patio-spot]', host);
  const status = host.querySelector('[data-patio-status]');
  let spot = '';

  function render() {
    for (const button of buttons) {
      const selected = button.dataset.patioSpot === spot;
      button.setAttribute('aria-pressed', String(selected));
    }
    const label = patioSpotLabel(spot);
    if (status.textContent !== label) status.textContent = label;
  }

  for (const button of buttons) {
    button.addEventListener('click', () => {
      spot = button.dataset.patioSpot;
      render();
    });
  }
  onLanguageChange(render);

  return {
    get spot() { return spot; },
    clear() {
      spot = '';
      render();
    },
  };
}
