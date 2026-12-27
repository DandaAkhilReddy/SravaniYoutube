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

/** How a line would be said, from its text alone: for a preview before there is a voice. */
export function estimateSpeech(line: Pick<ReelLine, 'say'>): LineSpeech {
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
  return {seconds, cues, words};
}

export type Framing = {x: number; y: number; zoom: number};
export type Shot = Framing & {
  /** Its first frame in the video, and how many it has. */
  at: number;
  frames: number;
  /** The second of the footage its first and its last frame show. */
  from: number;
  to: number;
  push: number;
  enter: 'cut' | 'flash' | 'bump';
  backwards: boolean;
  beside?: Framing & {from: number; to?: number};
};
export type Caption = {at: number; until: number; high?: true; words: Array<{text: string; at: number; until: number}>};
export type OnScreen = {at: number; until: number; kind: 'title' | 'aside' | 'tag' | 'stamp' | 'halves'; text: string; small?: string};
export type SoundCue = {seconds: number; sound: SoundName};

export type ReelTimeline = {
  frames: number;
  samples: number;
  /** Where each line's voice goes, in seconds from the start of the video. */
  speech: Array<{id: string; at: number; until: number}>;
  shots: Shot[];
  captions: Caption[];
  texts: OnScreen[];
  sounds: SoundCue[];
  /** Stretches without music, in seconds. */
  quiet: Array<{from: number; to: number}>;
  /** Seconds on the clock when the recording starts, and when the video's last shot ends. */
  clock: {seconds: number};
};

/** What the composition is given. */
export type ReelProps = Omit<ReelTimeline, 'samples' | 'speech' | 'sounds' | 'quiet'> & {picture: string};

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

export function planReel(reel: Reel, speech: readonly LineSpeech[], footageSeconds: number): ReelTimeline {
  if (speech.length !== reel.lines.length) throw new Error(`The reel has ${reel.lines.length} lines and the voice ${speech.length}`);
  const shots: Shot[] = [];
  const captions: Caption[] = [];
  const texts: OnScreen[] = [];
  const sounds: SoundCue[] = [];
  const quiet: ReelTimeline['quiet'] = [];
  const spoken: ReelTimeline['speech'] = [];
  let t = 0;

  reel.lines.forEach((line, index) => {
    const said = speech[index]!;
    const start = t;
    const voice = start + line.lead;
    const end = voice + said.seconds + line.pause;
    const when = (cue: string): number => (cue === '@start' ? start : voice + said.cues[cue]!);
    spoken.push({id: line.id, at: voice, until: voice + said.seconds});

    const frameOf = (cue: string): number => (cue === '@start' ? toFrame(start) : Math.max(toFrame(start), toFrame(when(cue)) - CUT_EARLY));
    line.shots.forEach((shot, k) => {
      const at = frameOf(shot.at);
      const next = line.shots[k + 1];
      const frames = (next ? frameOf(next.at) : toFrame(end)) - at;
      if (frames < MIN_SHOT_FRAMES) throw new Error(`Line "${line.id}": the shot at ${shot.at} lasts ${frames} frames, too short to see. Move its cue, or the next one's.`);
      const last = shot.to ?? shot.from + ((shot.speed ?? 1) * (frames - 1)) / FPS;
      if (last > footageSeconds + 0.05) throw new Error(`Line "${line.id}": the shot at ${shot.at} runs to ${last.toFixed(1)} s, past the end of the footage (${footageSeconds.toFixed(1)} s).`);
      shots.push({at, frames, from: shot.from, to: Math.min(last, footageSeconds), x: shot.x, y: shot.y, zoom: shot.zoom, push: shot.push, enter: shot.enter, backwards: last < shot.from, ...(shot.beside ? {beside: shot.beside} : {})});
    });

    for (const text of line.texts) {
      const at = frameOf(text.at);
      // A label stays until the next one. It is closed when that one comes, or at the end of the video.
      if (text.kind === 'tag') {
        for (const open of texts) if (open.kind === 'tag' && open.until < 0) open.until = at;
        if (text.text === '') continue;
        texts.push({kind: 'tag', text: text.text, at, until: -1});
        continue;
      }
      texts.push({kind: text.kind, text: text.text, ...(text.small !== undefined ? {small: text.small} : {}), at, until: toFrame(end)});
    }
    for (const {at, sound} of line.sounds) sounds.push({seconds: when(at), sound});
    if (line.quietFrom !== undefined) quiet.push({from: when(line.quietFrom), to: end});

    if (line.captions) {
      const pages = captionPages(said.words);
      pages.forEach((page, k) => {
        const next = pages[k + 1]?.[0];
        const until = next ? toFrame(voice + next.start) : toFrame(Math.min(end, voice + said.seconds + 0.35));
        captions.push({
          at: toFrame(voice + page[0]!.start),
          until,
          ...(line.captions === 'high' ? {high: true as const} : {}),
          words: page.map((word, w) => ({text: word.text, at: toFrame(voice + word.start), until: page[w + 1] ? toFrame(voice + page[w + 1]!.start) : until})),
        });
      });
    }
    t = end;
  });

  const frames = toFrame(t);
  for (const text of texts) if (text.until < 0) text.until = frames;
  return {frames, samples: (frames * SAMPLE_RATE) / FPS, speech: spoken, shots, captions, texts, sounds, quiet, clock: {seconds: reel.clock.seconds}};
}

/** The shot on screen at a frame. */
export const shotAt = (shots: readonly Shot[], frame: number): Shot => shots.findLast((shot) => shot.at <= frame) ?? shots[0]!;

/** The second of the footage that is on screen at a frame. */
export function footageAt(shots: readonly Shot[], frame: number): number {
  const shot = shotAt(shots, frame);
  const share = shot.frames <= 1 ? 0 : Math.min(1, Math.max(0, (frame - shot.at) / (shot.frames - 1)));
  return shot.from + (shot.to - shot.from) * share;
}

/** Frames the clock's digits take to run from one shot's time to the next one's. */
export const CLOCK_ROLL = 7;

/**
 * What the clock reads at a frame, in whole seconds: the time really left in the recording, run through at each cut. It
 * stops when the stamp comes down, on what it read just before.
 */
export function clockAt(props: Pick<ReelTimeline, 'shots' | 'clock' | 'texts'>, frame: number): number {
  const stopped = props.texts.find((text) => text.kind === 'stamp');
  if (stopped !== undefined && stopped.at > 0 && frame >= stopped.at) return clockAt(props, stopped.at - 1);
  const shot = shotAt(props.shots, frame);
  const left = props.clock.seconds - footageAt(props.shots, frame);
  const into = frame - shot.at;
  if (shot.at === 0 || into >= CLOCK_ROLL || shot.backwards) return Math.max(0, Math.round(left));
  const before = props.clock.seconds - footageAt(props.shots, shot.at - 1);
  const share = 1 - (1 - (into + 1) / CLOCK_ROLL) ** 2;
  return Math.max(0, Math.round(before + (left - before) * share));
}
