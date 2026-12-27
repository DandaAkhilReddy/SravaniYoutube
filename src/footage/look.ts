/** How a reel looks: its colours, its faces, and where on the frame things go. */
import {loadFont} from '@remotion/fonts';
import baloo from '@fontsource/baloo-2/files/baloo-2-latin-800-normal.woff2';
import serif from '@fontsource/instrument-serif/files/instrument-serif-latin-400-normal.woff2';
import italic from '@fontsource/instrument-serif/files/instrument-serif-latin-400-italic.woff2';

export const COLOR = {
  cream: '#FFF4E8',
  ink: '#2B1820',
  rose: '#E0426F',
  roseDeep: '#A92750',
  leaf: '#2F6B4C',
  gold: '#F2B544',
} as const;

/** `serif` for the titles and the remarks, as on the cover of a magazine; `loud` for the clock and spoken captions. */
export const FACE = {loud: '"Baloo 2", sans-serif', serif: '"Instrument Serif", serif'} as const;

/**
 * Where things go, in px of a 1080x1920 frame. A Shorts, Reels or TikTok player draws its own buttons over the right edge
 * and its title over the bottom quarter, so nothing that has to be read is there.
 */
export const PLACE = {
  clock: {left: 56, top: 168},
  /** The strip of wall a label runs down, from under the clock to the shoulder. */
  label: {left: 50, right: 44, top: 336, length: 640, size: 300},
  across: {x: 540, y: 720, size: 520},
  captions: {centre: 505, y: 1300, high: 1090, width: 870},
  aside: {centre: 505, y: 1300, high: 1030, width: 900},
  figure: {right: 24, top: 250, size: 1290},
  stamp: {y: 1345},
  halves: {y: 1010},
} as const;

/** Holds every frame back until the faces are decoded, so none is drawn in another one. */
export const facesLoaded = Promise.all([
  loadFont({family: 'Baloo 2', url: baloo, weight: '800', style: 'normal', format: 'woff2'}),
  loadFont({family: 'Instrument Serif', url: serif, weight: '400', style: 'normal', format: 'woff2'}),
  loadFont({family: 'Instrument Serif', url: italic, weight: '400', style: 'italic', format: 'woff2'}),
]);
