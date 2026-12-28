/**
 * From a reel's lines and when each word is said, to the frame everything happens on. Pure: the same plan and the same
 * voice give the same video. No Node APIs, so that the composition can use what is here.
 */
import {FPS, SAMPLE_RATE} from '../core/constants';
import {codePointLength, parseNarration, splitWords, tagPauses} from '../core/narration';
import type {Reel, ReelLine, SoundName} from './plan';

/** When a line is said, in seconds from its own first word. */
export type LineSpeech = {
  seconds: number;
  cues: Record<string, number>;
  words: Array<{text: string; start: number; end: number}>;
};

/** A guess at how fast the voice reads, in characters per second, until it is recorded. */
const CHARS_PER_SECOND = 14.5;
/** What punctuation adds, in seconds. */
const BREATH: Record<string, number> = {'.': 0.32, '!': 0.32, '?': 0.32, ',': 0.16, ':': 0.2, '…': 0.4};

/** A beat of the music under a video this long: whole bars of four, at the speed nearest to `bpm` that fills it. */
export const beatLength = (seconds: number, bpm: number): number => seconds / (Math.max(1, Math.round((seconds * bpm) / 240)) * 4);
/** An eighth note, in seconds. */
export const eighth = (bpm: number): number => 30 / bpm;

/** The grid the words at a line's cues are placed on: how far apart its points are, and how long before the first word it starts. */
export type Grid = {every: number; lead: number};
export const gridOf = (reel: Pick<Reel, 'bpm'>, line: Pick<ReelLine, 'beats' | 'lead'>): Grid | undefined => (line.beats ? {every: eighth(reel.bpm), lead: line.lead} : undefined);
/** A word this little after a beat is on it, to the ear. */
const ON_BEAT_S = 0.025;

/**
 * Moves the words at a line's cues to the grid, a point each, with every word after them. `shifts` says how much later
 * each word is. A word only ever moves back, into a longer silence, so only one that `opens` says follows a silence can.
 */
export function openBeats(said: LineSpeech, grid: Grid | undefined, opens: (word: number) => boolean = () => true): {speech: LineSpeech; shifts: number[]} {
  const shifts = said.words.map(() => 0);
  if (grid === undefined) return {speech: said, shifts};
  const wordAt = (t: number): number => said.words.findLastIndex((word) => word.start <= t + 1e-6);
  const beats = [...new Set(Object.values(said.cues).map(wordAt))].filter((k) => k >= 0).sort((a, b) => a - b);
  let earliest = 0;
  for (const k of beats) {
    const start = said.words[k]!.start + shifts[k]!;
    const point = Math.ceil((Math.max(start, earliest) + grid.lead - ON_BEAT_S) / grid.every) * grid.every - grid.lead;
    const placed = opens(k) ? Math.max(start, point) : start;
    for (let j = k; j < shifts.length; j++) shifts[j]! += placed - start;
    earliest = placed + grid.every;
  }
  const last = shifts.at(-1) ?? 0;
  return {
    shifts,
    speech: {
      seconds: said.seconds + last,
      cues: Object.fromEntries(Object.entries(said.cues).map(([id, t]) => [id, t + (t >= said.seconds ? last : (shifts[wordAt(t)] ?? 0))])),
      words: said.words.map((word, k) => ({text: word.text, start: word.start + shifts[k]!, end: word.end + shifts[k]!})),
    },
  };
}

/** How a line would be said, from its text alone: for a preview before there is a voice. */
export function estimateSpeech(line: Pick<ReelLine, 'say'>, grid?: Grid): LineSpeech {
  const say = parseNarration(line.say);
  const tagSeconds = tagPauses(say).within;
  const pauseTags = say.tags.filter((tag) => tag.name.endsWith('pause') && tag.at > 0 && tag.at < codePointLength(say.text));
  const words: LineSpeech['words'] = [];
  const cues: Record<string, number> = {};
  let t = 0;
  for (const word of splitWords(say.text)) {
    for (const tag of pauseTags) if (tag.at === word.start) t += tagSeconds / pauseTags.length;
    for (const [id, at] of Object.entries(say.cues)) if (at >= word.start && at < word.end) cues[id] = t;
    const letters = word.text.replace(/[^\p{L}\p{N}\p{M}]/gu, '');
    const end = t + Math.max(0.16, (codePointLength(letters) + 1) / CHARS_PER_SECOND);
    words.push({text: word.text, start: t, end});
    t = end + (BREATH[word.text.at(-1)!] ?? 0);
  }
  const seconds = words.at(-1)?.end ?? 0;
  for (const id of say.order) cues[id] ??= seconds;
  return openBeats({seconds, cues, words}, grid).speech;
}

export type Framing = {x: number; y: number; zoom: number; /** Wall added above the footage, as a share of its height. */ above?: number | undefined};
export type Shot = Framing & {
  /** Its first frame in the video, and how many it has. */
  at: number;
  frames: number;
  /** The second of the footage its first and its last frame show. */
  from: number;
  to: number;
  push: number;
  enter: 'cut' | 'flash' | 'bump' | 'whip' | 'zoom';
  backwards: boolean;
  /** Every moment a backwards shot stops at, its first and last included. */
  via?: number[];
  /** Without the clock. */
  unclocked?: true;
  beside?: Framing & {from: number; to?: number | undefined};
};
export type Caption = {at: number; until: number; high?: true; words: Array<{text: string; at: number; until: number}>};
export type OnScreen = {
  at: number;
  until: number;
  kind: 'title' | 'halves' | 'finish';
  text: string;
  small?: string;
  /** How many times a title is written, and how many of those were there before it, because the last one said the same. */
  times?: number;
  kept?: number;
  door?: true;
  dark?: true;
  reach?: number;
};
/** What is drawn behind the person, so that the frames under it need a matte. */
export const isBehind = (text: Pick<OnScreen, 'kind'>): boolean => text.kind !== 'finish';
/** The file with the matte of a frame, where the composition finds it. */
export const matteName = (frame: number): string => `matte/${String(frame).padStart(5, '0')}.png`;
export type SoundCue = {seconds: number; sound: SoundName};

export type ReelTimeline = {
  frames: number;
  samples: number;
  /** Where each line's voice goes, in seconds from the start of the video. */
  speech: Array<{id: string; at: number; until: number}>;
  shots: Shot[];
  /** All that is said, page by page, for the captions file, and the pages that are drawn as well. */
  subtitles: Caption[];
  captions: Caption[];
  texts: OnScreen[];
  sounds: SoundCue[];
  /** Stretches without music, in seconds. */
  quiet: Array<{from: number; to: number}>;
  /** Seconds on the clock when the recording starts. */
  clock: {seconds: number};
};

/** What the composition is given. */
export type ReelProps = Omit<ReelTimeline, 'samples' | 'speech' | 'sounds' | 'subtitles' | 'quiet'> & {picture: string};

const toFrame = (seconds: number): number => Math.round(seconds * FPS);
/** A cut lands a frame before its word: on the same frame it is felt as late. */
const CUT_EARLY = 1;
/** The shortest a shot may be. Anything shorter is a flicker. */
export const MIN_SHOT_FRAMES = 5;

type Words = LineSpeech['words'];
const lettersOf = (page: Words): number => page.reduce((sum, word) => sum + codePointLength(word.text) + 1, -1);
const PAGE = {words: 3, letters: 18} as const;

/** The most even way to share a phrase's words over pages of up to three short ones, so that none is left alone. */
function sharePhrase(phrase: Words): Words[] {
  if (phrase.length <= 1 || (phrase.length <= PAGE.words && lettersOf(phrase) <= PAGE.letters)) return [phrase];
  let best: Words[] | null = null;
  const cost = (pages: Words[]): number => pages.length * 1000 + Math.max(...pages.map(lettersOf)) - Math.min(...pages.map(lettersOf));
  for (let first = 1; first <= Math.min(PAGE.words, phrase.length - 1); first++) {
    const page = phrase.slice(0, first);
    if (first > 1 && lettersOf(page) > PAGE.letters) break;
    const pages = [page, ...sharePhrase(phrase.slice(first))];
    if (best === null || cost(pages) < cost(best)) best = pages;
  }
  return best!;
}

/**
 * Splits a line's words into what is on screen together. A page ends with a sentence, and with a comma once it holds
 * a long word; short beats ("Dot, dot, dot.") build up side by side.
 */
export function captionPages(words: Words): Words[] {
  const phrases: Words[] = [];
  let phrase: Words = [];
  for (const word of words) {
    phrase.push(word);
    if (/[.!?…]$/u.test(word.text) || (word.text.endsWith(',') && lettersOf(phrase) >= 10)) {
      phrases.push(phrase);
      phrase = [];
    }
  }
  if (phrase.length > 0) phrases.push(phrase);
  return phrases.flatMap(sharePhrase);
}

/** The shortest silence between two lines. */
const TIGHT_S = 0.06;
/** How far a title or a sound is moved to be on the beat, when no cut comes with it. */
const DRAWN_S = 0.1;

/**
 * When each line starts, and last, when the video ends. On the beat, the whole is made the nearest number of bars, and each
 * line goes to the eighth note nearest to where it would be, or to the next one if the line before is still being said.
 */
export function lineStarts(reel: Pick<Reel, 'bpm' | 'onBeat' | 'lines'>, speech: readonly LineSpeech[]): number[] {
  const starts = [0];
  reel.lines.forEach((line, i) => starts.push(starts[i]! + line.lead + speech[i]!.seconds + line.pause));
  if (!reel.onBeat) return starts;
  const every = eighth(reel.bpm);
  const natural = starts.at(-1)!;
  const said = (i: number): number => reel.lines[i]!.lead + speech[i]!.seconds;
  // A bar more when the nearest number is too few for the pauses to make up.
  for (let bars = Math.max(1, Math.round(natural / (8 * every))); ; bars++) {
    const whole = bars * 8 * every;
    const placed = [0];
    for (let i = 1; i < reel.lines.length; i++) {
      const nearest = Math.round((starts[i]! + ((whole - natural) * i) / reel.lines.length) / every);
      placed.push(Math.max(nearest, Math.ceil((placed[i - 1]! + said(i - 1) + TIGHT_S) / every - 1e-6)) * every);
    }
    if (placed.at(-1)! + said(reel.lines.length - 1) <= whole + 0.02) return [...placed, whole];
  }
}

export function planReel(reel: Reel, speech: readonly LineSpeech[], footageSeconds: number): ReelTimeline {
  if (speech.length !== reel.lines.length) throw new Error(`The reel has ${reel.lines.length} lines and the voice ${speech.length}`);
  const shots: Shot[] = [];
  const captions: Caption[] = [];
  const subtitles: Caption[] = [];
  const texts: OnScreen[] = [];
  const sounds: SoundCue[] = [];
  const quiet: ReelTimeline['quiet'] = [];
  const spoken: ReelTimeline['speech'] = [];
  const starts = lineStarts(reel, speech);

  reel.lines.forEach((line, index) => {
    const said = speech[index]!;
    const start = starts[index]!;
    const voice = start + line.lead;
    const end = starts[index + 1]!;
    const when = (cue: string): number => (cue === '@start' ? start : cue.startsWith('@') ? start + Number(cue.slice(1)) * eighth(reel.bpm) : voice + said.cues[cue]!);
    spoken.push({id: line.id, at: voice, until: voice + said.seconds});

    const frameOf = (cue: string): number => (cue === '@start' ? toFrame(start) : Math.max(toFrame(start), toFrame(when(cue)) - CUT_EARLY));
    // With a cut, everything at its cue comes together. A title or a sound without one belongs to the music.
    const drawn = (cue: string): number => {
      const t = when(cue);
      if (!reel.onBeat || cue === '@start' || line.shots.some((shot) => shot.at === cue)) return t;
      const beat = Math.round(t / eighth(reel.bpm)) * eighth(reel.bpm);
      return Math.abs(beat - t) <= DRAWN_S ? beat : t;
    };
    const cutAt = (shot: ReelLine['shots'][number]): number => Math.max(toFrame(start), frameOf(shot.at) - toFrame(shot.early));
    line.shots.forEach((shot, k) => {
      const at = cutAt(shot);
      const next = line.shots[k + 1];
      const frames = (next ? cutAt(next) : toFrame(end)) - at;
      if (frames < MIN_SHOT_FRAMES) throw new Error(`Line "${line.id}": the shot at ${shot.at} lasts ${frames} frames, too short to see. Move its cue, or the next one's.`);
      const last = shot.to ?? shot.from + ((shot.speed ?? 1) * (frames - 1)) / FPS;
      if (last > footageSeconds + 0.05) throw new Error(`Line "${line.id}": the shot at ${shot.at} runs to ${last.toFixed(1)} s, past the end of the footage (${footageSeconds.toFixed(1)} s).`);
      shots.push({at, frames, from: shot.from, to: Math.min(last, footageSeconds), x: shot.x, y: shot.y, zoom: shot.zoom, ...(shot.above ? {above: shot.above} : {}), push: shot.push, enter: shot.enter, backwards: last < shot.from, ...(shot.clock ? {} : {unclocked: true as const}), ...(shot.via ? {via: [shot.from, ...shot.via, last]} : {}), ...(shot.beside ? {beside: shot.beside} : {})});
    });

    for (const text of line.texts) {
      const at = text.at === '@start' ? toFrame(start) : Math.max(toFrame(start), toFrame(drawn(text.at)) - CUT_EARLY);
      const small = text.small !== undefined ? {small: text.small} : {};
      if (text.kind !== 'title') {
        texts.push({kind: text.kind, text: text.text, ...small, at, until: toFrame(end)});
        continue;
      }
      const last = texts.findLast((each) => each.kind === 'title');
      const open = last !== undefined && last.until < 0;
      if (open) last.until = at;
      if (text.text === '' && text.small === undefined) continue;
      const kept = open && last.text === text.text ? Math.min(last.times!, text.times) : 0;
      texts.push({kind: 'title', text: text.text, ...small, times: text.times, kept, ...(text.place === 'door' ? {door: true as const} : {}), ...(text.dark ? {dark: true as const} : {}), ...(text.reach < 1 ? {reach: text.reach} : {}), at, until: -1});
    }
    for (const {at, sound, every} of line.sounds) {
      if (every === undefined) sounds.push({seconds: drawn(at), sound});
      else for (let t = drawn(at); t < end - 0.05; t += every * 2 * eighth(reel.bpm)) sounds.push({seconds: t, sound});
    }
    if (line.quietFrom !== undefined) quiet.push({from: when(line.quietFrom), to: end});

    const pages = captionPages(said.words);
    pages.forEach((page, k) => {
      const next = pages[k + 1]?.[0];
      const until = next ? toFrame(voice + next.start) : toFrame(Math.min(end, voice + said.seconds + 0.35));
      const shown: Caption = {
        at: toFrame(voice + page[0]!.start),
        until,
        ...(line.captions === 'high' ? {high: true as const} : {}),
        words: page.map((word, w) => ({text: word.text, at: toFrame(voice + word.start), until: page[w + 1] ? toFrame(voice + page[w + 1]!.start) : until})),
      };
      subtitles.push(shown);
      if (line.captions ?? reel.captions) captions.push(shown);
    });
  });

  const frames = toFrame(starts.at(-1)!);
  for (const text of texts) if (text.until < 0) text.until = frames;
  return {frames, samples: (frames * SAMPLE_RATE) / FPS, speech: spoken, shots, subtitles, captions, texts, sounds, quiet, clock: {seconds: reel.clock.seconds}};
}

/** The shot on screen at a frame. */
export const shotAt = (shots: readonly Shot[], frame: number): Shot => shots.findLast((shot) => shot.at <= frame) ?? shots[0]!;

/** The second of the footage that is on screen at a frame. */
export function footageAt(shots: readonly Shot[], frame: number): number {
  const shot = shotAt(shots, frame);
  return momentOf(shot, frame - shot.at);
}

/** The second of the footage that frame `k` of a shot shows. */
export function momentOf(shot: Pick<Shot, 'from' | 'to' | 'frames' | 'via'>, k: number): number {
  if (shot.via) return shot.via[Math.min(shot.via.length - 1, Math.max(0, Math.floor((k * shot.via.length) / shot.frames)))]!;
  const share = shot.frames <= 1 ? 0 : Math.min(1, Math.max(0, k / (shot.frames - 1)));
  return shot.from + (shot.to - shot.from) * share;
}

/** Frames the clock's digits take to run from one shot's time to the next one's. */
export const CLOCK_ROLL = 7;

/**
 * What the clock reads at a frame, in whole seconds: the time really left in the recording, run through at each cut. At
 * the finish it stops, on what it read just before.
 */
export function clockAt(props: Pick<ReelTimeline, 'shots' | 'clock' | 'texts'>, frame: number): number {
  const stopped = props.texts.find((text) => text.kind === 'finish');
  if (stopped !== undefined && stopped.at > 0 && frame >= stopped.at) return clockAt(props, stopped.at - 1);
  const shot = shotAt(props.shots, frame);
  const left = props.clock.seconds - footageAt(props.shots, frame);
  const into = frame - shot.at;
  if (shot.at === 0 || into >= CLOCK_ROLL || shot.backwards) return Math.max(0, Math.round(left));
  const before = props.clock.seconds - footageAt(props.shots, shot.at - 1);
  const share = 1 - (1 - (into + 1) / CLOCK_ROLL) ** 2;
  return Math.max(0, Math.round(before + (left - before) * share));
}
