/**
 * The edit of a reel: a video cut from camera footage. One JSON file, content/reels/<name>.json.
 *
 * It is written in lines. A line is what the voice says, and the shots, texts and sounds that go with it. Each of those
 * names a cue, a marker such as {dot} in the line's words, and lands on the word after it. So the cut follows the voice:
 * record it again, faster or slower, and every cut, caption and sound moves with it.
 *
 * No Node APIs: the composition reads these types.
 */
import {z} from 'zod';
import {parseNarration} from '../core/narration';

/** As far as speech stays natural to the ear, the same as for a voice in src/tts/persona.ts. */
const TEMPO_RANGE = {min: 0.8, max: 1.25} as const;

/** The effects src/footage/sound.ts can make. None of them is a recording. A whoosh and a riser lead up to their cue. */
export const SOUNDS = ['whoosh', 'pop', 'ding', 'thud', 'tick', 'riser', 'crickets', 'rewind', 'shutter'] as const;
export type SoundName = (typeof SOUNDS)[number];

/** "@start" is the line's first frame, and "@3" its third eighth note after that. Any other cue is a {marker} in its words. */
const cue = z.string().regex(/^(@start|@[1-9][0-9]?|[a-z][a-z0-9_-]{0,23})$/, 'a cue is "@start", "@" and a number of eighth notes, or a {marker} of the line');

/** Which part of the footage fills the frame: a centre, as shares of its width and height, and how far it is zoomed in. */
const framing = {
  x: z.number().min(0).max(1).default(0.5),
  y: z.number().min(0).max(1).default(0.5),
  zoom: z.number().min(1).max(2).default(1),
  /**
   * Wall that is added above the footage, as a share of its height: its top edge is continued upwards, so that a head that
   * was filmed close to the edge has room for a title. Only where nothing but plain wall touches that edge.
   */
  above: z.number().min(0).max(0.3).optional(),
};

const shotSchema = z.strictObject({
  at: cue.default('@start'),
  /** The second of the footage its first frame shows. */
  from: z.number().min(0),
  /** How fast the footage plays. Not with `to`. */
  speed: z.number().min(0.4).max(12).optional(),
  /** Play from `from` to exactly here in however long the shot lasts. Earlier than `from`, it runs backwards. */
  to: z.number().min(0).optional(),
  /**
   * The seconds a shot that runs backwards stops at between `from` and `to`, a frame or so on each. Every frame of such a
   * shot is a moment of its own, and an even run lands on ones nobody chose: a blink, a squashed cheek, half a face.
   */
  via: z.array(z.number().min(0)).min(1).max(60).optional(),
  ...framing,
  /** How much closer the picture creeps in over the shot, as a share of its size. */
  push: z.number().min(0).max(0.3).default(0.05),
  /** Seconds the shot comes in before its cue's word: into a pause, for something that takes a moment to see. */
  early: z.number().min(0).max(1).default(0),
  /** How the shot comes in: a plain cut, a white flash, a bump of the camera, a fast pan or a fast zoom from the last one. */
  enter: z.enum(['cut', 'flash', 'bump', 'whip', 'zoom']).default('cut'),
  /** Without the clock, where it would cover the person's face. */
  clock: z.boolean().default(true),
  /** A second moment in the right half of the frame, for a before and after. The shot then fills the left half. */
  beside: z.strictObject({from: z.number().min(0), to: z.number().min(0).optional(), ...framing}).optional(),
});

const textSchema = z.strictObject({
  at: cue.default('@start'),
  /**
   * title: a word in tall capitals across the top of the frame, behind the person, as on the cover of a magazine. It stays
   * until the next one, or until an empty one takes it away. halves: one over each half of a before and after. finish: the
   * clock stops, comes to the middle, and this stands after its time: "0:07 to spare".
   */
  kind: z.enum(['title', 'halves', 'finish']),
  text: z.string().max(24),
  /** The line of small capitals over a title, which can stand alone, or the title of the right half. */
  small: z.string().max(32).optional(),
  /** How many times a title is written, one under the other. Nine fill the frame. */
  times: z.number().int().min(1).max(9).default(1),
  /** Where a title stands: across the top, or on a door nobody is in front of. */
  place: z.enum(['top', 'door']).default('top'),
  /** How far across the frame a title reaches, as a share of its width: less when someone stands at the right of it. */
  reach: z.number().min(0.4).max(1).default(1),
  /** Dark red instead of white, for a title in front of something white. */
  dark: z.boolean().default(false),
});

const lineSchema = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9-]*$/),
  /** What the voice says, with {cues} and [delivery tags] (src/core/narration.ts). */
  say: z.string().min(1),
  shots: z.array(shotSchema).min(1),
  texts: z.array(textSchema).default([]),
  /** `every`: again after so many beats of the music, to the end of the line. */
  sounds: z.array(z.strictObject({at: cue.default('@start'), sound: z.enum(SOUNDS), every: z.number().min(0.25).max(8).optional()})).default([]),
  /** Seconds the picture has before the first word, and after the last. */
  lead: z.number().min(0).max(3).default(0),
  pause: z.number().min(0).max(3).default(0.12),
  /**
   * The word at each cue lands on the music's eighth notes, one each, for "Pat, pat, pat": the silences before them are
   * opened up. A quick voice would otherwise leave each beat a picture too short to see.
   */
  beats: z.boolean().default(false),
  /** Whether this line's words are written on screen as they are said, when it is not as in the rest of the reel. "high" where something is shown in their place. */
  captions: z.union([z.boolean(), z.literal('high')]).optional(),
  /** The music stops from this cue to the end of the line. */
  quietFrom: cue.optional(),
});

/**
 * A composed track. Its beats are laid on the video's: from beat `at` of the video it plays from beat `from` of its own, so
 * that its big moments land where the video has one. What comes after its last part's end rings on over the video's
 * beginning, for the loop. The file is never committed.
 */
const musicSchema = z.strictObject({
  file: z.string().min(1),
  /** Measured in the file, not taken from what it was asked to be: the second of its first beat, and its speed. */
  firstBeat: z.number().min(0),
  bpm: z.number().min(60).max(180),
  /** The note it rests on, 0 for C to 11 for B, so that a ding is in tune with it. */
  tonic: z.number().int().min(0).max(11).optional(),
  parts: z.array(z.strictObject({at: z.number().min(0), from: z.number().min(0)})).min(1),
  /** Lines the voice leaves to a song that has words of its own: one of the two is heard at a time. */
  sings: z.array(z.string()).default([]),
});

export const reelSchema = z
  .strictObject({
    name: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/),
    /** The recording, a path from the repository's root. Footage is never committed. */
    footage: z.string().min(1),
    language: z.enum(['en', 'hi', 'te']).default('en'),
    /** The countdown on screen: what it reads at the recording's first second. It shows the recording's own time. */
    clock: z.strictObject({seconds: z.number().positive()}),
    /** The beat's speed. It is bent slightly so that the video holds whole bars and loops without a seam. */
    bpm: z.number().min(60).max(180).default(104),
    /** Composed tracks in place of the built-in beat, by name. The first is used unless another is asked for. */
    music: z.record(z.string().regex(/^[a-z][a-z0-9-]{0,19}$/), musicSchema).optional(),
    /** Every line starts on the beat, on an eighth note, and the video is whole bars long. It moves a pause by 0.15 s or so. */
    onBeat: z.boolean().default(false),
    /** Whether the words are written on screen as they are said. */
    captions: z.boolean().default(true),
    /** How much faster than it was recorded the voice is played, its pitch kept. Changing it records nothing again. */
    tempo: z.number().min(TEMPO_RANGE.min).max(TEMPO_RANGE.max).default(1),
    lines: z.array(lineSchema).min(1),
  })
  .superRefine((reel, ctx) => {
    for (const [name, {parts, sings}] of Object.entries(reel.music ?? {})) {
      const wrong = (message: string): void => ctx.addIssue({code: 'custom', path: ['music', name], message});
      if (!reel.onBeat) wrong('a composed track is laid on the video\'s beats, which needs the reel to be "onBeat"');
      if (parts[0]!.at !== 0) wrong('its first part has to start at beat 0');
      for (const id of sings) if (!reel.lines.some((line) => line.id === id)) wrong(`it sings over a line "${id}", which the reel does not have`);
      if (parts.some((part, k) => k > 0 && part.at <= parts[k - 1]!.at)) wrong('its parts are not in order');
    }
    const seen = new Set<string>();
    reel.lines.forEach((line, i) => {
      const say = parseNarration(line.say);
      const problem = (message: string, ...path: (string | number)[]): void => ctx.addIssue({code: 'custom', path: ['lines', i, ...path], message: `line "${line.id}": ${message}`});
      if (seen.has(line.id)) problem('two lines have this id', 'id');
      seen.add(line.id);
      for (const id of say.duplicates) problem(`{${id}} is marked twice`, 'say');
      for (const bad of say.malformed) problem(`"${bad}" is not a cue marker`, 'say');
      for (const bad of say.tagProblems) problem(`"${'tag' in bad ? bad.tag : bad.fragment}" is not a delivery tag it can use here`, 'say');
      if (/[0-9]/.test(say.text)) problem('write numbers as words, or the voice may misread them', 'say');
      const known = (id: string): boolean => id === '@start' || id in say.cues || (id.startsWith('@') && reel.onBeat);
      if (line.shots[0]!.at !== '@start') problem('its first shot has to start "@start"', 'shots', 0, 'at');
      if (line.beats && !reel.onBeat) problem('"beats" needs the reel to be "onBeat": the line has to start on one as well', 'beats');
      const used = [...line.shots, ...line.texts, ...line.sounds].map((each) => each.at).concat(line.quietFrom ?? []);
      for (const id of new Set(used)) if (!known(id)) problem(id.startsWith('@') ? `"${id}" counts the music's notes, which needs the reel to be "onBeat"` : `nothing in its words is marked {${id}}`);
      const said = line.shots.filter((shot) => !shot.at.startsWith('@')).map((shot) => say.cues[shot.at] ?? -1);
      if (said.some((at, k) => k > 0 && at <= said[k - 1]!)) problem('its shots are not in the order their cues are said', 'shots');
      line.shots.forEach((shot, k) => {
        if (shot.to !== undefined && shot.speed !== undefined) problem('a shot has a speed, or a second to end on, not both', 'shots', k);
        if (shot.via !== undefined) {
          const moments = [shot.from, ...shot.via, shot.to ?? Number.NaN];
          if (!(shot.to !== undefined && shot.to < shot.from)) problem('"via" is for a shot that runs backwards: give it a `to` before its `from`', 'shots', k);
          else if (moments.some((t, i) => i > 0 && t >= moments[i - 1]!)) problem('the moments in "via" have to go back in time, between `from` and `to`', 'shots', k);
        }
      });
    });
  });

export type Reel = z.infer<typeof reelSchema>;
export type ReelLine = Reel['lines'][number];
