/** How a reel looks: its colours, its two faces, and where on the frame things go. */
import {loadFont} from '@remotion/fonts';
import baloo from '@fontsource/baloo-2/files/baloo-2-latin-800-normal.woff2';
import serif from '@fontsource/instrument-serif/files/instrument-serif-latin-400-italic.woff2';

export const COLOR = {
  cream: '#FFF4E8',
  ink: '#2B1820',
  rose: '#E0426F',
  roseDeep: '#A92750',
  leaf: '#2F6B4C',
} as const;

export const FACE = {loud: '"Baloo 2", sans-serif', quiet: '"Instrument Serif", serif'} as const;

/**
 * Where things go, in px of a 1080x1920 frame. A Shorts, Reels or TikTok player draws its own buttons over the right edge
 * and its title over the bottom quarter, so nothing that has to be read is there.
 */
export const PLACE = {
  clock: {left: 56, top: 168},
  tag: {left: 92, top: 1062},
  captions: {centre: 505, y: 1300, high: 1090, width: 870},
  title: {centre: 505, y: 1235},
  aside: {y: 905},
  stamp: {y: 1345},
  halves: {y: 1010},
} as const;

/** Holds every frame back until both faces are decoded, so none is drawn in another one. */
export const facesLoaded = Promise.all([
  loadFont({family: 'Baloo 2', url: baloo, weight: '800', style: 'normal', format: 'woff2'}),
  loadFont({family: 'Instrument Serif', url: serif, weight: '400', style: 'italic', format: 'woff2'}),
]);
