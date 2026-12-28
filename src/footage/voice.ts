/**
 * A recorded take, heard: where each line and each word of it really starts.
 *
 * The voice service says when each character is spoken, but roughly: in steps of some 80 ms, and up to 0.16 s late at the
 * start of a line in the first take recorded here. Cut by that alone, the first consonant of a line is lost and a cut on a
 * short beat lands three frames off. So wherever the voice comes back after a silence, the sound decides.
 */
import {ffmpeg} from '../audio/ffmpeg';
import {findCuts, quietRuns, voicePauses} from '../audio/quiet';
import {SAMPLE_RATE} from '../core/constants';
import {splitWords} from '../core/narration';
import type {Alignment} from '../tts/cache';
import {alignmentLookup, speechOf, type NarrationScript} from '../tts/take';
import {openBeats, type Grid, type LineSpeech, type ReelTimeline} from './timeline';

export type Spoken = {
  speech: LineSpeech[];
  /** The stretches of the take, and where each goes: seconds after its line's first word. A line is one, unless its beats were opened up. */
  pieces: Array<{line: number; from: number; to: number; at: number}>;
  take: Float32Array;
};

/** The shortest silence a word is heard to start after. */
const SILENCE_S = 0.04;
/** In quick speech there is no silence between two words, only the stop of a "p" or a "d", this far under the voice. */
const STOP_DB = 16;
/** How far from the time given for a word its sound may be. Further off, it is another word's. */
const REACH_S = 0.2;
/** The same for a word that follows a stop: there are stops inside words too. */
const STOP_REACH_S = 0.1;
/** The given times are late more often than early, by about this much. */
const LATE_S = 0.04;
/** What it costs to leave a word without a sound, or a sound without a word, against a second of distance between them. */
const UNHEARD = 0.15;
const UNNAMED = 0.05;
/** What is kept of the take before a line's first word and after its last, so that neither is clipped. */
const BEFORE_S = 0.05;
const AFTER_S = 0.16;
/** The same for a word inside a line whose beats are opened up. */
const BEFORE_BEAT_S = 0.02;

/** A second-order low-pass or high-pass filter over the samples. */
function pass(samples: Float32Array, hz: number, high: boolean): Float32Array {
  const w = (2 * Math.PI * hz) / SAMPLE_RATE;
  const alpha = Math.sin(w) / Math.SQRT2;
  const cos = Math.cos(w);
  const a0 = 1 + alpha;
  const b1 = high ? -(1 + cos) / a0 : (1 - cos) / a0;
  const b0 = high ? -b1 / 2 : b1 / 2;
  const a1 = (-2 * cos) / a0;
  const a2 = (1 - alpha) / a0;
  const out = new Float32Array(samples.length);
  let [x1, x2, y1, y2] = [0, 0, 0, 0];
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i]!;
    const y = b0 * x + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2;
    [x2, x1, y2, y1] = [x1, x, y1, y];
    out[i] = y;
  }
  return out;
}

/** The level a voice is at for half of the time it is heard, over windows of `window` samples. */
function usualLevel(take: Float32Array, window: number): number {
  const loud: number[] = [];
  for (let at = 0; at + window <= take.length; at += window) {
    let sum = 0;
    for (let i = at; i < at + window; i++) sum += take[i]! ** 2;
    if (sum / window > 1e-6) loud.push(Math.sqrt(sum / window));
  }
  return loud.sort((a, b) => a - b)[Math.floor(loud.length / 2)] ?? 1;
}

/**
 * The seconds at which a word can be heard to start: where the voice comes back after a silence, or after a stop, and a
 * vowel is in the sound that follows. The puff that closes "pat" also comes after a stop, but it is only air.
 */
export function heardStarts(take: Float32Array, after: 'silence' | 'stop' = 'silence'): number[] {
  const window = Math.round(0.03 * SAMPLE_RATE);
  const usual = usualLevel(take, window);
  const runs = after === 'silence' ? voicePauses(take) : quietRuns(take, 0, take.length / SAMPLE_RATE, 20 * Math.log10(usual) - STOP_DB);
  const pauses = runs.filter((pause) => pause.end - pause.start >= SILENCE_S);
  const low = pass(pass(pass(pass(take, 900, false), 900, false), 90, true), 90, true);
  const level = (samples: Float32Array, from: number): number => {
    let sum = 0;
    for (let i = from; i < Math.min(samples.length, from + window); i++) sum += samples[i]! ** 2;
    return Math.sqrt(sum / window);
  };
  const vowel = usual * 10 ** (-14 / 20);
  return pauses.flatMap((pause, i) => {
    const until = Math.round((pauses[i + 1]?.start ?? take.length / SAMPLE_RATE) * SAMPLE_RATE);
    for (let at = Math.round(pause.end * SAMPLE_RATE); at < until; at += Math.round(window / 3)) if (level(low, at) >= vowel) return [pause.end];
    return [];
  });
}

/**
 * Which word starts at which sound: in order, each at most once, as near as possible to the times given. A word with no
 * sound of its own, run together with the one before it, gets no sound.
 */
export function matchWords(given: readonly number[], heard: readonly number[]): Array<number | null> {
  const best = Array.from({length: given.length + 1}, () => new Array<number>(heard.length + 1).fill(Infinity));
  const away = (k: number, j: number): number => {
    const distance = Math.abs(heard[j - 1]! - (given[k - 1]! - LATE_S));
    return distance <= REACH_S ? distance : Infinity;
  };
  for (let k = 0; k <= given.length; k++) {
    for (let j = 0; j <= heard.length; j++) {
      if (k === 0 && j === 0) best[k]![j] = 0;
      else best[k]![j] = Math.min(k > 0 ? best[k - 1]![j]! + UNHEARD : Infinity, j > 0 ? best[k]![j - 1]! + UNNAMED : Infinity, k > 0 && j > 0 ? best[k - 1]![j - 1]! + away(k, j) : Infinity);
    }
  }
  const matched = new Array<number | null>(given.length).fill(null);
  for (let k = given.length, j = heard.length; k > 0; ) {
    if (j > 0 && best[k]![j] === best[k - 1]![j - 1]! + away(k, j)) matched[--k] = heard[--j]!;
    else if (j > 0 && best[k]![j] === best[k]![j - 1]! + UNNAMED) j--;
    else k--;
  }
  return matched;
}

/** `grids`: for a line whose words at its cues go on the beat, that beat. */
export function hearTake(script: NarrationScript, alignment: Alignment, take: Float32Array, grids: ReadonlyArray<Grid | undefined> = []): Spoken {
  const {startAt, endAt} = alignmentLookup(script, alignment);
  const {segments} = speechOf(script, startAt, endAt);
  const takeEnd = Math.max(take.length / SAMPLE_RATE, segments.at(-1)!.speechEnd);
  const cuts = findCuts(take, segments, takeEnd);
  const pauses = voicePauses(take).filter((pause) => pause.end - pause.start >= SILENCE_S);
  const heard = heardStarts(take);
  const stops = heardStarts(take, 'stop');
  const around = (t: number) => pauses.find((pause) => pause.start - 0.01 <= t && t <= pause.end + 0.01);

  const lines = segments.map((given, i) => {
    // A line is what is heard between the silence before it and the silence after it.
    const before = around(cuts[i]!);
    const after = around(cuts[i + 1]!);
    const start = before && Math.abs(before.end - given.speechStart) < 0.3 ? before.end : given.speechStart;
    const end = Math.max(start + 0.05, after && after.start > start ? after.start : given.speechEnd);
    return {start, end};
  });

  const pieces: Spoken['pieces'] = [];
  const speech = script.scenes.map((scene, i): LineSpeech => {
    const {start, end} = lines[i]!;
    const time = (offset: number): number => startAt(scene.start + scene.parsed.requestAt[offset]!);
    const words = splitWords(scene.parsed.text);
    // The first word starts the line. The others are matched with the sounds inside it.
    const matched = matchWords(words.slice(1).map((word) => time(word.start)), heard.filter((at) => at > start + 0.06 && at < end));
    const starts = [start];
    words.slice(1).forEach((word, k) => {
      const next = matched.slice(k + 1).find((at) => at !== null) ?? end;
      const given = time(word.start) - LATE_S;
      const far = (at: number): number => Math.abs(at - given);
      matched[k] ??= stops.filter((at) => at > starts[k]! + 0.06 && at < next - 0.06 && far(at) <= STOP_REACH_S).sort((a, b) => far(a) - far(b))[0] ?? null;
      starts.push(matched[k] ?? Math.max(starts[k]! + 0.06, Math.min(given, next - 0.06)));
    });
    const wordAt = (offset: number): number => {
      const k = words.findIndex((word) => offset < word.end);
      return k < 0 ? end : starts[k]!;
    };
    const said: LineSpeech = {
      seconds: end - start,
      cues: Object.fromEntries(Object.entries(scene.parsed.cues).map(([id, offset]) => [id, wordAt(offset) - start])),
      words: words.map((word, k) => ({text: word.text, start: starts[k]! - start, end: Math.max(starts[k]! + 0.05, Math.min(starts[k + 1] ?? end, end)) - start})),
    };
    const {speech: opened, shifts} = openBeats(said, grids[i], (k) => k > 0 && matched[k - 1] !== null);
    // The line is cut in front of every word that moves away from the one before it.
    const joints = shifts.flatMap((shift, k) => (k > 0 && shift > shifts[k - 1]! ? [{from: starts[k]! - BEFORE_BEAT_S, shift}] : []));
    const from = Math.max(cuts[i]!, start - BEFORE_S);
    const to = Math.max(end, Math.min(cuts[i + 1]!, end + AFTER_S));
    [{from, shift: 0}, ...joints].forEach((piece, k) => pieces.push({line: i, from: piece.from, to: joints[k]?.from ?? to, at: piece.from - start + piece.shift}));
    return opened;
  });
  return {speech, pieces, take};
}

/**
 * What a narrator gets in any studio, and nothing that makes it another voice: rumble taken out, a little less box and a
 * little more edge for the speaker of a phone, and the soft words lifted towards the loud ones.
 */
const POLISH = ['highpass=f=80', 'equalizer=f=320:t=q:w=1.1:g=-2.5', 'equalizer=f=3400:t=q:w=1.4:g=3', 'acompressor=threshold=0.05:ratio=3:attack=6:release=140:knee=4:makeup=2', 'highshelf=f=6500:g=-5'].join();

export async function polish(take: Float32Array): Promise<Float32Array> {
  const raw = ['-f', 'f32le', '-ar', String(SAMPLE_RATE), '-ac', '1'];
  const {stdout} = await ffmpeg([...raw, '-i', 'pipe:0', '-af', POLISH, ...raw, 'pipe:1'], Buffer.from(take.buffer, take.byteOffset, take.byteLength));
  const out = new Float32Array(new Uint8Array(stdout).buffer);
  if (out.length !== take.length) throw new Error(`The voice went in with ${take.length} samples and came out with ${out.length}`);
  return out;
}

/** The voice, line by line, where the timeline has it, at the level the mix is made for. Not the lines in `unsaid`. */
export function placeLines({pieces, take}: Spoken, timeline: Pick<ReelTimeline, 'samples' | 'speech'>, unsaid: readonly string[] = []): Float32Array {
  const out = new Float32Array(timeline.samples);
  const fade = Math.round(0.008 * SAMPLE_RATE);
  let sum = 0;
  let loud = 0;
  for (const x of take) if (Math.abs(x) > 0.01) [sum, loud] = [sum + x * x, loud + 1];
  const gain = loud === 0 ? 1 : 10 ** (-17 / 20) / Math.sqrt(sum / loud);
  pieces.filter((piece) => !unsaid.includes(timeline.speech[piece.line]!.id)).forEach((piece) => {
    const from = Math.round(piece.from * SAMPLE_RATE);
    const length = Math.min(take.length, Math.round(piece.to * SAMPLE_RATE)) - from;
    const target = Math.round((timeline.speech[piece.line]!.at + piece.at) * SAMPLE_RATE);
    for (let k = 0; k < length; k++) {
      const to = target + k;
      if (to < 0 || to >= out.length) continue;
      out[to]! += take[from + k]! * gain * Math.min(1, k / fade, (length - 1 - k) / fade);
    }
  });
  return out;
}
