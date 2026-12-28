/**
 * The sound under a reel's voice: a beat and a few effects, all made here from sine waves and noise. No recording and no
 * sample is used, so nothing in it can be claimed by anyone. The same video always gets the same sound. A track composed
 * for the video can take the beat's place.
 */
import {SAMPLE_RATE} from '../core/constants';
import type {SoundName} from './plan';
import {beatLength, type ReelTimeline} from './timeline';

export type Stereo = [Float32Array, Float32Array];
const TAU = 2 * Math.PI;
const hz = (note: number): number => 440 * 2 ** ((note - 69) / 12);
const db = (value: number): number => 10 ** (value / 20);
const samplesOf = (seconds: number): number => Math.max(1, Math.round(seconds * SAMPLE_RATE));

/** Noise that is the same on every run. */
const noise = (seed: number): (() => number) => {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x80000000 - 1;
  };
};

/** A filter whose frequency can move while it runs (a state variable filter). */
const filter = (): ((x: number, cutoff: number, q: number) => {low: number; band: number; high: number}) => {
  let low = 0;
  let band = 0;
  return (x, cutoff, q) => {
    const g = Math.tan(Math.PI * Math.min(0.45, cutoff / SAMPLE_RATE));
    const k = 1 / q;
    const a = 1 / (1 + g * (g + k));
    const v1 = a * (band + g * (x - low));
    const v2 = low + g * v1;
    band = 2 * v1 - band;
    low = 2 * v2 - low;
    return {low: v2, band: v1, high: x - k * v1 - v2};
  };
};

/** One sound: what it is worth at each of its samples, given the second it is at. */
const render = (seconds: number, wave: (t: number, i: number) => number): Float32Array => Float32Array.from({length: samplesOf(seconds)}, (_, i) => wave(i / SAMPLE_RATE, i));

function add(to: Stereo, sound: Float32Array, at: number, gain: number, pan = 0): void {
  const start = Math.round(at * SAMPLE_RATE);
  const left = gain * Math.cos(((pan + 1) * Math.PI) / 4) * Math.SQRT2;
  const right = gain * Math.sin(((pan + 1) * Math.PI) / 4) * Math.SQRT2;
  for (let i = Math.max(0, -start); i < sound.length && start + i < to[0].length; i++) {
    to[0][start + i]! += sound[i]! * left;
    to[1][start + i]! += sound[i]! * right;
  }
}

// ---------------------------------------------------------------------------
// The beat
// ---------------------------------------------------------------------------

function kick(): Float32Array {
  let phase = 0;
  return render(0.3, (t) => {
    phase += (TAU * (48 + 110 * Math.exp(-t / 0.026))) / SAMPLE_RATE;
    return Math.sin(phase) * Math.exp(-t / 0.1) * Math.min(1, t / 0.001);
  });
}
function clap(): Float32Array {
  const next = noise(11);
  const band = filter();
  return render(0.26, (t) => {
    const hits = [0, 0.011, 0.023].reduce((sum, at) => sum + (t >= at ? Math.exp(-(t - at) / 0.006) : 0), 0) * 0.6 + (t >= 0.023 ? Math.exp(-(t - 0.023) / 0.055) : 0);
    return band(next(), 1700, 1.1).band * hits * 1.5;
  });
}
function hat(decay: number, seed: number): Float32Array {
  const next = noise(seed);
  const band = filter();
  return render(decay * 6, (t) => band(next(), 8600, 0.8).high * Math.exp(-t / decay) * Math.min(1, t / 0.0008));
}
/** An electric piano note: one sine bending another, brighter as it is struck and mellow as it rings. */
const keys = (note: number, seconds: number, detune: number): Float32Array => {
  const f = hz(note) * detune;
  return render(seconds + 0.12, (t) => {
    const ring = Math.exp(-t / 0.95) * Math.min(1, t / 0.004) * (t > seconds ? Math.max(0, 1 - (t - seconds) / 0.12) : 1);
    return (Math.sin(TAU * f * t + (0.9 * Math.exp(-t / 0.22) + 0.16) * Math.sin(TAU * f * t)) + 0.1 * Math.sin(TAU * f * 4 * t) * Math.exp(-t / 0.045)) * ring;
  });
};
const bass = (note: number, seconds: number): Float32Array => {
  const f = hz(note);
  return render(seconds, (t) => Math.tanh(1.5 * (Math.sin(TAU * f * t) + 0.34 * Math.sin(TAU * 2 * f * t) + 0.1 * Math.sin(TAU * 3 * f * t))) * Math.min(1, t / 0.006) * Math.min(1, (seconds - t) / 0.05) * Math.exp(-t / 1.3));
};
const pluck = (note: number): Float32Array => {
  const f = hz(note);
  return render(0.7, (t) => (Math.sin(TAU * f * t) + 0.35 * Math.sin(TAU * 2 * f * t) * Math.exp(-t / 0.07) + 0.12 * Math.sin(TAU * 4 * f * t) * Math.exp(-t / 0.03)) * Math.exp(-t / 0.17) * Math.min(1, t / 0.002));
};

/** F, G, E minor, A minor, a bar each: bright, and it always wants to go round again. Bass note, then the chord. */
const BARS: ReadonlyArray<{root: number; chord: readonly number[]}> = [
  {root: 41, chord: [57, 60, 64, 67]},
  {root: 43, chord: [59, 62, 64, 69]},
  {root: 40, chord: [59, 62, 64, 67]},
  {root: 45, chord: [60, 64, 67, 71]},
];
/** A small tune over every four bars: the bar, the beat, the note. Every other time round it rests, so it never nags. */
const TUNE: ReadonlyArray<readonly [number, number, number]> = [[0, 0.5, 79], [0, 1, 81], [0, 2, 84], [1, 0.5, 83], [1, 1.5, 81], [1, 2.5, 79], [2, 0.5, 79], [2, 1, 76], [2, 2, 79], [3, 0.5, 76], [3, 1.5, 74], [3, 2.5, 72]];

/**
 * The beat for a video of `samples` samples: whole bars, at the tempo nearest to `bpm` that fills it. The last bar leads
 * back into the first, and what still rings at the end is laid over the beginning, so a video that loops does not skip.
 */
export function beat(samples: number, bpm: number): Stereo {
  const seconds = samples / SAMPLE_RATE;
  const beatS = beatLength(seconds, bpm);
  const bars = Math.round(seconds / (beatS * 4));
  const tail = samplesOf(1.4);
  const dry: Stereo = [new Float32Array(samples + tail), new Float32Array(samples + tail)];
  const wet: Stereo = [new Float32Array(samples + tail), new Float32Array(samples + tail)];
  const sounds = {kick: kick(), clap: clap(), closed: hat(0.02, 23), open: hat(0.05, 29)};
  const swing = beatS * 0.045;
  for (let bar = 0; bar < bars; bar++) {
    const {root, chord} = BARS[bar % BARS.length]!;
    const at = (beats: number): number => (bar * 4 + beats) * beatS + ((beats * 4) % 2 === 1 ? swing : 0);
    for (const [b, gain] of [[0, 0.95], [1.75, 0.45], [2.5, 0.8]] as const) add(dry, sounds.kick, at(b), gain);
    for (const b of [1, 3]) {
      add(dry, sounds.clap, at(b), 0.5);
      add(wet, sounds.clap, at(b), 0.16);
    }
    for (let eighth = 0; eighth < 8; eighth++) add(dry, eighth % 2 ? sounds.open : sounds.closed, at(eighth / 2), eighth % 2 ? 0.15 : 0.1, 0.25);
    for (const [b, length, gain] of [[0, 1.3, 1], [1.5, 0.8, 0.7], [3, 0.8, 0.55]] as const) {
      chord.forEach((note, i) => {
        for (const side of [-1, 1] as const) {
          const sound = keys(note, length * beatS, 1 + side * 0.0016);
          add(dry, sound, at(b) + i * 0.006, 0.105 * gain, side * 0.55);
          add(wet, sound, at(b) + i * 0.006, 0.05 * gain, -side * 0.4);
        }
      });
    }
    for (const [b, length, step] of [[0, 1.3, 0], [1.75, 0.6, 0], [2.5, 1.2, bar % 2 ? 7 : 12]] as const) add(dry, bass(root + step, length * beatS), at(b), 0.34);
    if (Math.floor(bar / 4) % 2 === 0) {
      for (const [tuneBar, b, note] of TUNE) {
        if (tuneBar !== bar % 4) continue;
        add(dry, pluck(note), at(b), 0.085, -0.3);
        add(wet, pluck(note), at(b), 0.09, 0.3);
      }
    }
  }
  const room = reverb(wet);
  return [0, 1].map((side) => {
    const out = new Float32Array(samples);
    for (let i = 0; i < samples + tail; i++) out[i % samples]! += dry[side as 0 | 1][i]! + room[side as 0 | 1][i]!;
    return out;
  }) as Stereo;
}

/** A small room: four echoes that fade into each other, smeared by two all-pass filters. */
function reverb(input: Stereo): Stereo {
  return input.map((channel, side) => {
    const out = new Float32Array(channel.length);
    for (const delayMs of [29.7, 37.1, 41.1, 43.7]) {
      const line = new Float32Array(samplesOf((delayMs + side * 0.7) / 1000));
      let soft = 0;
      for (let i = 0; i < channel.length; i++) {
        const heard = line[i % line.length]!;
        soft = heard * 0.72 + soft * 0.28;
        line[i % line.length] = channel[i]! + soft * 0.76;
        out[i]! += heard * 0.25;
      }
    }
    for (const delayMs of [5, 1.7]) {
      const line = new Float32Array(samplesOf(delayMs / 1000));
      for (let i = 0; i < out.length; i++) {
        const late = line[i % line.length]!;
        const x = out[i]!;
        line[i % line.length] = x + late * 0.7;
        out[i] = late - x * 0.7;
      }
    }
    return out;
  }) as Stereo;
}

// ---------------------------------------------------------------------------
// The effects
// ---------------------------------------------------------------------------

/** Each effect, with how long before its cue it starts (a whoosh is loudest as the cut lands) and its level. */
/** The three notes of a ding when nothing says which key the music is in: C, E, G. */
const DING = [84, 88, 91] as const;

const EFFECTS: Record<SoundName, {make: (ding: readonly number[]) => Float32Array; early: number; gain: number}> = {
  whoosh: {
    early: 0.2,
    gain: 0.55,
    make: () => {
      const next = noise(41);
      const band = filter();
      return render(0.44, (t) => band(next(), 350 + 3600 * Math.sin((Math.PI * t) / 0.44) ** 2, 1.3).band * Math.sin(Math.PI * Math.min(1, t / 0.44)) ** 2);
    },
  },
  pop: {
    early: 0,
    gain: 0.42,
    make: () => {
      let phase = 0;
      return render(0.09, (t) => {
        phase += (TAU * (430 + 620 * Math.min(1, t / 0.05))) / SAMPLE_RATE;
        return Math.sin(phase) * Math.exp(-t / 0.026) * Math.min(1, t / 0.002);
      });
    },
  },
  ding: {
    early: 0,
    gain: 0.3,
    make: (ding) =>
      render(1.5, (t) =>
        ding.reduce((sum, note, i) => {
          const s = t - i * 0.075;
          return s < 0 ? sum : sum + (Math.sin(TAU * hz(note) * s) + 0.32 * Math.sin(TAU * hz(note) * 2.76 * s) * Math.exp(-s / 0.08)) * Math.exp(-s / 0.42) * Math.min(1, s / 0.002) * 0.6;
        }, 0),
      ),
  },
  thud: {
    early: 0,
    gain: 0.9,
    make: () => {
      const next = noise(53);
      const band = filter();
      let phase = 0;
      return render(0.4, (t) => {
        phase += (TAU * (58 + 90 * Math.exp(-t / 0.03))) / SAMPLE_RATE;
        return Math.sin(phase) * Math.exp(-t / 0.12) + band(next(), 900, 0.8).low * Math.exp(-t / 0.03) * 0.7;
      });
    },
  },
  // A camera: the mirror goes up, and comes down again.
  shutter: {
    early: 0,
    gain: 0.6,
    make: () => {
      const next = noise(67);
      const [body, edge] = [filter(), filter()];
      const click = (t: number, long: number): number => (t < 0 ? 0 : Math.exp(-t / long) * Math.min(1, t / 0.0008));
      return render(0.2, (t) => {
        const shake = click(t, 0.012) + 0.7 * click(t - 0.075, 0.02);
        const x = next();
        return (body(x, 1500, 1.2).band + 0.8 * edge(x, 5200, 0.9).band) * shake * 1.4;
      });
    },
  },
  tick: {
    early: 0,
    gain: 0.3,
    make: () => {
      const next = noise(83);
      const band = filter();
      return render(0.06, (t) => (band(next(), 3100, 4).band * 1.6 + Math.sin(TAU * 1900 * t) * 0.5) * Math.exp(-t / 0.009) * Math.min(1, t / 0.0006));
    },
  },
  riser: {
    early: 1.2,
    gain: 0.34,
    make: () => {
      const next = noise(97);
      const band = filter();
      let phase = 0;
      return render(1.2, (t) => {
        const up = t / 1.2;
        phase += (TAU * (220 + 700 * up * up)) / SAMPLE_RATE;
        return (band(next(), 700 + 6500 * up * up, 1.1).band * 0.9 + Math.sin(phase) * 0.22 + Math.sin(phase * 1.5) * 0.12) * up ** 2 * Math.min(1, (1.2 - t) / 0.012);
      });
    },
  },
  crickets: {
    early: 0,
    gain: 0.16,
    make: () =>
      render(2.6, (t) => {
        const chirp = t % 0.62;
        const pulse = chirp < 0.21 ? Math.max(0, Math.sin((TAU * chirp) / 0.07)) ** 0.8 : 0;
        return Math.sin(TAU * 4350 * t) * pulse * Math.min(1, t / 0.15) * Math.min(1, (2.6 - t) / 0.4);
      }),
  },
  rewind: {
    early: 0,
    gain: 0.3,
    make: () => {
      const next = noise(67);
      const band = filter();
      let phase = 0;
      return render(0.6, (t) => {
        const f = 700 + 2300 * (t / 0.6);
        phase += (TAU * f * (1 + 0.1 * Math.sin(TAU * 27 * t))) / SAMPLE_RATE;
        const flutter = 0.55 + 0.45 * Math.sign(Math.sin(TAU * 31 * t));
        return (band(next(), f * 1.4, 2.5).band * 1.1 + 0.34 * Math.sin(phase)) * flutter * Math.min(1, t / 0.02) * Math.min(1, (0.6 - t) / 0.05);
      });
    },
  },
};

/** How loud the voice is around each moment, 0 to 1: quick to rise, slow to fall, as a hand on a fader would be. */
export function voicePresence(voice: Float32Array): Float32Array {
  const out = new Float32Array(voice.length);
  const rise = 1 - Math.exp(-1 / (0.012 * SAMPLE_RATE));
  const fall = 1 - Math.exp(-1 / (0.28 * SAMPLE_RATE));
  let level = 0;
  for (let i = 0; i < voice.length; i++) {
    const now = Math.min(1, Math.abs(voice[i]!) / 0.06);
    level += (now - level) * (now > level ? rise : fall);
    out[i] = level;
  }
  return out;
}

const level = (sound: Stereo): number => {
  let sum = 0;
  for (const channel of sound) for (const x of channel) sum += x * x;
  return Math.sqrt(sum / (2 * sound[0].length)) || 1;
};

/** A composed track, read from its file, and where its beats are. */
export type Track = {sound: Stereo; firstBeat: number; bpm: number; tonic?: number | undefined; parts: ReadonlyArray<{at: number; from: number}>; sings?: readonly string[]};

/** Under the voice a composed track goes down by this much, and by this much more where words are understood, around 2 kHz. */
const UNDER_VOICE = {all: -14, words: -5} as const;

/** How long the music takes to run down before a silence, as a tape does when it is stopped. */
const RUN_DOWN_S = 0.5;
/** Two parts meet over this long, just before the beat, so that the beat itself hits in full. */
const MEET_S = 0.012;
/** How much of what follows the last part is laid over the beginning. */
const RING_S = 1.6;

/**
 * A composed track, laid on the beats of a video of `samples` samples. A part starts exactly on its beat. The few parts in
 * a thousand its tempo is off are made up by playing it that much faster or slower. Before each of `stops`, in seconds, it
 * runs down to nothing.
 */
export function layTrack(samples: number, beatS: number, track: Track, stops: readonly number[]): Stereo {
  const out: Stereo = [new Float32Array(samples), new Float32Array(samples)];
  const own = 60 / track.bpm;
  const length = track.sound[0].length;
  const end = samples / SAMPLE_RATE;
  track.parts.forEach((part, k) => {
    const from = part.at * beatS;
    const next = track.parts[k + 1];
    const until = next ? next.at * beatS : end + RING_S;
    for (let i = Math.round((from - MEET_S) * SAMPLE_RATE); i < Math.round(until * SAMPLE_RATE); i++) {
      const t = i / SAMPLE_RATE;
      let heard = t;
      let gain = Math.sin((Math.PI / 2) * Math.min(1, Math.max(0, (t - from) / MEET_S + 1)));
      if (next) gain *= Math.cos((Math.PI / 2) * Math.max(0, 1 - (until - t) / MEET_S));
      else if (t > end) gain *= Math.min(1, (until - t) / 0.7);
      for (const stop of stops) {
        const u = (t - (stop - RUN_DOWN_S)) / RUN_DOWN_S;
        if (u <= 0 || u >= 1) continue;
        heard = stop - RUN_DOWN_S + RUN_DOWN_S * (u - (u * u) / 2);
        gain *= Math.sqrt(1 - u);
      }
      const at = (track.firstBeat + (part.from + heard / beatS - part.at) * own) * SAMPLE_RATE;
      const whole = Math.floor(at);
      if (whole < 0 || whole + 1 >= length) continue;
      const share = at - whole;
      // What is past the end of the video is heard at its beginning, when it plays again, and the other way round.
      const to = (i + samples) % samples;
      for (const side of [0, 1] as const) out[side][to]! += (track.sound[side][whole]! * (1 - share) + track.sound[side][whole + 1]! * share) * gain;
    }
  });
  return out;
}

/** Effects with a note of their own, or a rhythm. Under a song the owner adds later they would be out of tune, or out of time. */
const WITH_A_NOTE: readonly SoundName[] = ['pop', 'ding', 'tick', 'riser', 'crickets'];

/** The whole track of a reel: the voice where there is one, the beat under it, and the effects on their cues. */
export function mixReel(timeline: Pick<ReelTimeline, 'samples' | 'sounds' | 'quiet'>, bpm: number, voice: Float32Array | null, options: {music: boolean; track?: Track | undefined} = {music: true}): Stereo {
  const {samples} = timeline;
  const out: Stereo = [new Float32Array(samples), new Float32Array(samples)];
  if (options.music) {
    const {track} = options;
    const bed = track ? layTrack(samples, beatLength(samples / SAMPLE_RATE, bpm), track, timeline.quiet.map((gap) => gap.from)) : beat(samples, bpm);
    // A song that takes turns with the voice is as loud as the voice when it has its turn.
    const set = db(track && voice ? -15 : -19) / level(bed);
    const under = track ? UNDER_VOICE.all : -8.5;
    const presence = voice ? voicePresence(voice) : null;
    const words = [filter(), filter()] as const;
    const edge = 0.03;
    for (let i = 0; i < samples; i++) {
      const t = i / SAMPLE_RATE;
      const spoken = presence ? presence[i]! : 0;
      let gain = set * db(under * spoken);
      for (const gap of timeline.quiet) {
        if (t >= gap.from && t < gap.to) gain *= Math.max(0, 1 - Math.min((t - gap.from) / edge, 1)) + Math.max(0, 1 - (gap.to - t) / edge);
      }
      for (const side of [0, 1] as const) {
        const x = bed[side][i]!;
        const middle = track && voice ? words[side](x, 2000, 0.7).band * (db(UNDER_VOICE.words * spoken) - 1) : 0;
        out[side][i]! += (x + middle) * gain;
      }
    }
  }
  const made = new Map<SoundName, Float32Array>();
  // The note the music rests on, its fifth and its octave: in tune whether it is major or minor.
  const tonic = options.track?.tonic;
  const ding = tonic === undefined ? DING : [0, 7, 12].map((step) => 78 + ((tonic + 6) % 12) + step);
  for (const {seconds, sound} of timeline.sounds) {
    if (!options.music && WITH_A_NOTE.includes(sound)) continue;
    const {make, early, gain} = EFFECTS[sound];
    if (!made.has(sound)) made.set(sound, make(ding));
    add(out, made.get(sound)!, seconds - early, gain * 0.5);
  }
  if (voice) {
    for (let i = 0; i < Math.min(samples, voice.length); i++) {
      out[0][i]! += voice[i]!;
      out[1][i]! += voice[i]!;
    }
  }
  return out;
}
