/** How a reel looks: its colours, its faces, and where on the frame things go. A cover of a magazine, not a wall of notes. */
import {loadFont} from '@remotion/fonts';
import plain from '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2';
import title from '@fontsource-variable/noto-serif-display/files/noto-serif-display-latin-standard-normal.woff2';
import italic from '@fontsource-variable/noto-serif-display/files/noto-serif-display-latin-standard-italic.woff2';

/** Two colours for the titles: white on a wall, wine on something white. `rose` is only the time that is left. */
export const COLOR = {white: '#FFFFFF', wine: '#8E1F43', rose: '#FF6F97', night: '#180E12'} as const;

/** `title` is always set narrow and in capitals; `plain` is for the clock and small lines, its figures all as wide. */
export const FACE = {title: '"Noto Serif Display", serif', plain: '"Inter", sans-serif'} as const;
/** The narrow cut of the titles' face, and how tall its capitals are and where their line is, in shares of the size. */
export const TITLE = {weight: 500, stretch: '62.5%', stretchName: 'extra-condensed', capital: 0.714, line: 0.888} as const;

/**
 * Where things go, in px of a 1080x1920 frame. A Shorts, Reels or TikTok player draws its own buttons over the right edge
 * and its title over the bottom quarter, so nothing that has to be read is there.
 */
export const PLACE = {
  /** From edge to edge of the frame, and never taller than this. `gap` is between a title and the same title under it. */
  title: {side: 48, top: 150, tallest: 300, gap: 44},
  /** On a door, in the middle of its upper panel. */
  door: {x: 540, y: 850, width: 560},
  small: {size: 44, spacing: 0.34, gap: 38},
  clock: {left: 48, top: 512},
  finish: {x: 540, y: 1196, scale: 1.8},
  captions: {centre: 540, y: 1300, high: 1090, width: 900},
} as const;

/** Holds every frame back until the faces are decoded, so none is drawn in another one. */
export const facesLoaded = Promise.all([
  loadFont({family: 'Inter', url: plain, weight: '100 900', style: 'normal', format: 'woff2'}),
  loadFont({family: 'Noto Serif Display', url: title, weight: '100 900', stretch: '62.5% 100%', style: 'normal', format: 'woff2'}),
  loadFont({family: 'Noto Serif Display', url: italic, weight: '100 900', stretch: '62.5% 100%', style: 'italic', format: 'woff2'}),
]);
