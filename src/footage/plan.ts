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

/** The effects src/footage/sound.ts can make. None of them is a recording. */
export const SOUNDS = ['whoosh', 'pop', 'ding', 'thud', 'crickets', 'rewind'] as const;
export type SoundName = (typeof SOUNDS)[number];

/** "@start" is the line's first frame. Any other cue is a {marker} in its words. */
const cue = z.string().regex(/^(@start|[a-z][a-z0-9_-]{0,23})$/, 'a cue is "@start" or a {marker} of the line');

/** Which part of the footage fills the frame: a centre, as shares of its width and height, and how far it is zoomed in. */
const framing = {
  x: z.number().min(0).max(1).default(0.5),
  y: z.number().min(0).max(1).default(0.5),
  zoom: z.number().min(1).max(2).default(1),
};

const shotSchema = z.strictObject({
  at: cue.default('@start'),
  /** The second of the footage its first frame shows. */
  from: z.number().min(0),
  /** How fast the footage plays. Not with `to`. */
  speed: z.number().min(0.4).max(12).optional(),
  /** Play from `from` to exactly here in however long the shot lasts. Earlier than `from`, it runs backwards. */
  to: z.number().min(0).optional(),
  ...framing,
  /** How much closer the picture creeps in over the shot, as a share of its size. */
  push: z.number().min(0).max(0.3).default(0.05),
  /** How the shot comes in: a plain cut, a white flash, or a bump of the camera. */
  enter: z.enum(['cut', 'flash', 'bump']).default('cut'),
  /** A second moment in the right half of the frame, for a before and after. The shot then fills the left half. */
  beside: z.strictObject({from: z.number().min(0), to: z.number().min(0).optional(), ...framing}).optional(),
});

const textSchema = z.strictObject({
  at: cue.default('@start'),
  /**
   * title: the hook, very large. aside: a quiet remark in italics. tag: a label over the captions, until the next one.
   * stamp: slammed on at an angle. halves: a label for each half of a before and after.
   */
  kind: z.enum(['title', 'aside', 'tag', 'stamp', 'halves']),
  /** What it says. An empty tag takes the label away. */
  text: z.string().max(40),
  /** The second, smaller part: under a title or a stamp, or the right half's label. */
  small: z.string().max(40).optional(),
});

const lineSchema = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9-]*$/),
  /** What the voice says, with {cues} and [delivery tags] (src/core/narration.ts). */
  say: z.string().min(1),
  shots: z.array(shotSchema).min(1),
  texts: z.array(textSchema).default([]),
  sounds: z.array(z.strictObject({at: cue.default('@start'), sound: z.enum(SOUNDS)})).default([]),
  /** Seconds the picture has before the first word, and after the last. */
  lead: z.number().min(0).max(3).default(0),
  pause: z.number().min(0).max(3).default(0.12),
  /** Whether the words are written on screen as they are said, and "high" where something is shown in their place. */
  captions: z.union([z.boolean(), z.literal('high')]).default(true),
  /** The music stops from this cue to the end of the line. */
  quietFrom: cue.optional(),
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
    /** How much faster than it was recorded the voice is played, its pitch kept. Changing it records nothing again. */
    tempo: z.number().min(TEMPO_RANGE.min).max(TEMPO_RANGE.max).default(1),
    lines: z.array(lineSchema).min(1),
  })
  .superRefine((reel, ctx) => {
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
      const known = (id: string): boolean => id === '@start' || id in say.cues;
      if (line.shots[0]!.at !== '@start') problem('its first shot has to start "@start"', 'shots', 0, 'at');
      const used = [...line.shots, ...line.texts, ...line.sounds].map((each) => each.at).concat(line.quietFrom ?? []);
      for (const id of new Set(used)) if (!known(id)) problem(`nothing in its words is marked {${id}}`);
      const order = line.shots.map((shot) => (shot.at === '@start' ? -1 : (say.cues[shot.at] ?? -1)));
      if (order.some((at, k) => k > 0 && at <= order[k - 1]!)) problem('its shots are not in the order their cues are said', 'shots');
      line.shots.forEach((shot, k) => {
        if (shot.to !== undefined && shot.speed !== undefined) problem('a shot has a speed, or a second to end on, not both', 'shots', k);
      });
    });
  });

export type Reel = z.infer<typeof reelSchema>;
export type ReelLine = Reel['lines'][number];
