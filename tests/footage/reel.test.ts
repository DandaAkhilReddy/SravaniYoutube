import fs from 'node:fs';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {FPS, SAMPLE_RATE} from '../../src/core/constants';
import {cropFor, whiteGains, whiteOf} from '../../src/footage/cut';
import {reelSchema, type Reel} from '../../src/footage/plan';
import {beat, mixReel} from '../../src/footage/sound';
import {CLOCK_ROLL, captionPages, clockAt, estimateSpeech, footageAt, planReel} from '../../src/footage/timeline';
import {PATHS} from '../../src/pipeline/paths';

const line = (id: string, say: string, shots: object[], more: object = {}) => ({id, say, shots, ...more});
const reel = (...lines: object[]): Reel => reelSchema.parse({name: 'a-test', footage: 'footage/x.mp4', clock: {seconds: 540}, lines});
const planned = (plan: Reel, footage = 533) => planReel(plan, plan.lines.map(estimateSpeech), footage);
const pages = (say: string): string[] => captionPages(estimateSpeech({say}).words).map((page) => page.map((word) => word.text).join(' '));

describe('a reel follows its voice', () => {
  const plan = reel(line('dots', 'Concealer. {a}Dot, {b}dot.', [{from: 84}, {at: 'a', from: 87}, {at: 'b', from: 91}], {sounds: [{at: 'a', sound: 'pop'}]}), line('end', 'Done.', [{from: 200}]));

  it('cuts a frame before the word a shot is marked on, wherever the voice says it', () => {
    for (const slower of [1, 1.7]) {
      const speech = plan.lines.map(estimateSpeech).map((said) => ({seconds: said.seconds * slower, cues: Object.fromEntries(Object.entries(said.cues).map(([id, t]) => [id, t * slower])), words: said.words.map((word) => ({...word, start: word.start * slower, end: word.end * slower}))}));
      const timeline = planReel(plan, speech, 533);
      const dot = timeline.captions.flatMap((page) => page.words).find((word) => word.text === 'Dot,')!;
      expect(timeline.shots[1]!.at).toBe(dot.at - 1);
      expect(Math.round(timeline.sounds[0]!.seconds * FPS)).toBe(dot.at);
    }
  });

  it('has a shot on every frame, one after the other', () => {
    const {shots, frames, samples} = planned(plan);
    let next = 0;
    for (const shot of shots) {
      expect(shot.at).toBe(next);
      next += shot.frames;
    }
    expect(next).toBe(frames);
    expect(samples).toBe((frames * SAMPLE_RATE) / FPS);
  });

  it('refuses a shot too short to see, and one that runs past the end of the footage', () => {
    expect(() => planned(reel(line('x', 'So {a}a {b}b then.', [{from: 1}, {at: 'a', from: 2}, {at: 'b', from: 3}])))).not.toThrow();
    const quick = reel(line('x', 'Go {a}on.', [{from: 1}, {at: 'a', from: 2}]));
    expect(() => planReel(quick, [{seconds: 1, cues: {a: 0.1}, words: []}], 533)).toThrow(/too short to see/);
    expect(() => planned(reel(line('x', 'A long enough line of words.', [{from: 532.9}])))).toThrow(/past the end of the footage/);
  });
});

describe('the plan of a reel', () => {
  const bad = (...lines: object[]) => reelSchema.safeParse({name: 'a-test', footage: 'x', clock: {seconds: 60}, lines}).error?.issues.map((issue) => issue.message).join(' ') ?? '';
  it('says what is wrong with it', () => {
    expect(bad(line('x', 'Hello.', [{from: 1}, {at: 'nope', from: 2}]))).toMatch(/nothing in its words is marked \{nope\}/);
    expect(bad(line('x', '{a}One {b}two.', [{from: 1}, {at: 'b', from: 2}, {at: 'a', from: 3}]))).toMatch(/not in the order/);
    expect(bad(line('x', 'In 9 minutes.', [{from: 1}]))).toMatch(/numbers as words/);
    expect(bad(line('x', 'Hello.', [{from: 1, to: 4, speed: 2}]))).toMatch(/not both/);
    expect(bad(line('x', 'Hello.', [{from: 1}]), line('x', 'Again.', [{from: 1}]))).toMatch(/two lines have this id/);
  });
});

describe('captions', () => {
  it('never leave a word alone, and let short beats build up', () => {
    expect(pages('Get ready with me.')).toEqual(['Get ready', 'with me.']);
    expect(pages('Dot, dot, dot. Blend.')).toEqual(['Dot, dot, dot.', 'Blend.']);
    expect(pages('Moisturiser, both hands.')).toEqual(['Moisturiser,', 'both hands.']);
    expect(pages('For twenty-two seconds.')).toEqual(['For twenty-two', 'seconds.']);
  });
});

describe('the clock', () => {
  const plan = reel(
    line('one', 'Now the first of the lines.', [{from: 40}]),
    line('two', 'Then a much later one.', [{from: 300, to: 330}]),
    line('last', 'Made it.', [{from: 1}], {texts: [{kind: 'stamp', text: 'made it'}]}),
  );
  const timeline = planned(plan);
  const [, second, last] = timeline.shots;

  it('reads the time that is really left in the recording', () => {
    expect(clockAt(timeline, 0)).toBe(500);
    for (let frame = second!.at + CLOCK_ROLL; frame < last!.at; frame++) expect(clockAt(timeline, frame)).toBe(Math.round(540 - footageAt(timeline.shots, frame)));
    expect(clockAt(timeline, last!.at - 1)).toBe(210);
  });
  it('runs through the time a cut leaves out, and never back up', () => {
    const run = Array.from({length: CLOCK_ROLL + 1}, (_, k) => clockAt(timeline, second!.at - 1 + k));
    expect(run).toEqual([...run].sort((a, b) => b - a));
  });
  it('stops when the stamp comes down', () => {
    for (const frame of [last!.at, last!.at + 5, timeline.frames - 1]) expect(clockAt(timeline, frame)).toBe(210);
  });
});

describe('the picture and the sound', () => {
  it('crops inside the footage, in the shape of the frame, at even places', () => {
    for (const zoom of [1, 1.35, 1.6]) for (const at of [0, 0.3, 1]) for (const width of [1080, 540]) {
      const {w, h, x, y} = cropFor({width: 576, height: 1024}, {x: at, y: at, zoom}, width);
      expect(x >= 0 && y >= 0 && x + w <= 576 && y + h <= 1024).toBe(true);
      expect(w / h).toBeCloseTo(width / 1920, 1);
      expect([w, h, x, y].every((value) => value % 2 === 0)).toBe(true);
    }
  });
  it('gives every shot the same white, by a few percent at most, and leaves a picture without any alone', () => {
    const seen = [[209, 183, 161], [217, 203, 191], [211, 185, 163]] as const;
    const made = seen.map((white) => {
      const {red, green, blue} = whiteGains(white);
      for (const gain of [red, green, blue]) expect(Math.abs(gain - 1)).toBeLessThan(0.2);
      return [(white[0] * red) / (white[1] * green), (white[2] * blue) / (white[1] * green)];
    });
    for (const [redToGreen, blueToGreen] of made) {
      expect(redToGreen).toBeCloseTo(made[0]![0]!, 2);
      expect(blueToGreen).toBeCloseTo(made[0]![1]!, 2);
    }
    expect(whiteGains([30, 25, 20])).toEqual({red: 1, green: 1, blue: 1});
    // One bright reflection in a frame does not count as its white.
    const frame = new Uint8Array(300).fill(200);
    frame.set([255, 255, 0], 0);
    expect(whiteOf(frame)).toEqual([200, 200, 200]);
  });
  it('has a beat of exactly the length asked for that comes round without a click', () => {
    const samples = SAMPLE_RATE * 9 + 1600;
    const [left] = beat(samples, 104);
    expect(left).toHaveLength(samples);
    expect(Math.abs(left[0]! - left[samples - 1]!)).toBeLessThan(0.05);
    expect(beat(samples, 104)[0]).toEqual(left);
  });
  it('is silent where the plan asks for quiet, and ducks under the voice', () => {
    const samples = SAMPLE_RATE * 8;
    const power = (sound: Float32Array, from: number, to: number) => sound.slice(from * SAMPLE_RATE, to * SAMPLE_RATE).reduce((sum, x) => sum + x * x, 0);
    const [gap] = mixReel({samples, sounds: [], quiet: [{from: 2, to: 4}]}, 104, null);
    expect(power(gap, 2.1, 3.9)).toBe(0);
    expect(power(gap, 5, 7)).toBeGreaterThan(1);
    const voice = new Float32Array(samples).map((_, i) => (i > samples / 2 ? 0.2 * Math.sin(i / 20) : 0));
    const spoken = mixReel({samples, sounds: [], quiet: []}, 104, voice)[0].map((x, i) => x - voice[i]!);
    const alone = mixReel({samples, sounds: [], quiet: []}, 104, null)[0];
    expect(power(spoken, 5, 7) / power(alone, 5, 7)).toBeLessThan(0.3);
  });
});

describe('every reel in content/reels', () => {
  const dir = path.join(PATHS.root, 'content', 'reels');
  for (const file of fs.readdirSync(dir).filter((name) => name.endsWith('.json'))) {
    it(`${file} can be planned`, () => {
      const plan = reelSchema.parse(JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')));
      expect(`${plan.name}.json`).toBe(file);
      expect(planned(plan, 1e6).frames / FPS).toBeLessThanOrEqual(180);
    });
  }
});
