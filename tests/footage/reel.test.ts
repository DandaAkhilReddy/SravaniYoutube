import fs from 'node:fs';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {FPS, SAMPLE_RATE} from '../../src/core/constants';
import {cropFor, whiteGains, whiteOf} from '../../src/footage/cut';
import {ENLARGED, ENLARGER_STEP} from '../../src/footage/enlarge';
import {reelSchema, type Reel} from '../../src/footage/plan';
import {beat, layTrack, mixReel, type Track} from '../../src/footage/sound';
import {CLOCK_ROLL, captionPages, clockAt, estimateSpeech, footageAt, gridOf, isBehind, lineStarts, planReel} from '../../src/footage/timeline';
import {hearTake, heardStarts, matchWords, placeLines} from '../../src/footage/voice';
import {PATHS} from '../../src/pipeline/paths';
import {buildNarrationScript} from '../../src/tts/take';

const line = (id: string, say: string, shots: object[], more: object = {}) => ({id, say, shots, ...more});
const reel = (...lines: object[]): Reel => reelSchema.parse({name: 'a-test', footage: 'footage/x.mp4', clock: {seconds: 540}, lines});
const planned = (plan: Reel, footage = 533) => planReel(plan, plan.lines.map((each) => estimateSpeech(each)), footage);
const pages = (say: string): string[] => captionPages(estimateSpeech({say}).words).map((page) => page.map((word) => word.text).join(' '));

describe('a reel follows its voice', () => {
  const plan = reel(line('dots', 'Concealer. {a}Dot, {b}dot.', [{from: 84}, {at: 'a', from: 87}, {at: 'b', from: 91}], {sounds: [{at: 'a', sound: 'pop'}]}), line('end', 'Done.', [{from: 200}]));

  it('cuts a frame before the word a shot is marked on, wherever the voice says it', () => {
    for (const slower of [1, 1.7]) {
      const speech = plan.lines.map((each) => estimateSpeech(each)).map((said) => ({seconds: said.seconds * slower, cues: Object.fromEntries(Object.entries(said.cues).map(([id, t]) => [id, t * slower])), words: said.words.map((word) => ({...word, start: word.start * slower, end: word.end * slower}))}));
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

describe('a recorded take', () => {
  // Three beats and a second line, each word a tone, with the times a voice service gives: up to 0.12 s off.
  const script = buildNarrationScript({topicId: 't', scenes: [{id: 'a', narration: {en: 'Dot, {b}dot, {c}dot.'}}, {id: 'b', narration: {en: 'So, done.'}}]}, 'en');
  const said: Array<[string, number, number, number]> = [['Dot,', 0.4, 0.55, 0.51], ['dot,', 0.8, 0.95, 0.7], ['dot.', 1.2, 1.35, 1.27], ['So,', 2.2, 2.4, 2.32], ['done.', 2.7, 2.95, 2.65]];
  const take = new Float32Array(SAMPLE_RATE * 3.4);
  for (const [, from, to] of said) for (let i = from * SAMPLE_RATE; i < to * SAMPLE_RATE; i++) take[Math.round(i)] = 0.3 * Math.sin(i / 25);
  const characters = Array.from(script.text);
  const starts = characters.map(() => 0);
  const ends = characters.map(() => 0);
  let at = 0;
  for (const [word, from, to, given] of said) {
    const first = script.text.indexOf(word, at);
    for (let k = at; k < first; k++) starts[k] = ends[k] = given;
    Array.from(word).forEach((_, k) => {
      starts[first + k] = given + ((to - from) * k) / word.length;
      ends[first + k] = given + ((to - from) * (k + 1)) / word.length;
    });
    at = first + word.length;
  }
  const spoken = hearTake(script, {characters, starts, ends}, take);

  it('starts each line and each word where it is heard, not where it is said to be', () => {
    const starts = spoken.pieces.map((piece) => piece.from - piece.at);
    expect(starts).toEqual([expect.closeTo(0.4, 1), expect.closeTo(2.2, 1)]);
    const heard = spoken.speech.flatMap((line, i) => line.words.map((word) => starts[i]! + word.start));
    heard.forEach((time, k) => expect(Math.abs(time - said[k]![1])).toBeLessThan(0.025));
    expect(Math.abs(starts[0]! + spoken.speech[0]!.cues.c! - 1.2)).toBeLessThan(0.025);
  });

  it('does not take the puff that closes a word for the start of the next', () => {
    const next = ((state) => () => (state = (state * 16807) % 2147483647) / 1073741823.5 - 1)(7);
    const withPuff = take.slice();
    for (let i = 1.42 * SAMPLE_RATE, last = 0; i < 1.47 * SAMPLE_RATE; i++) {
      const air = next();
      withPuff[Math.round(i)] = 0.06 * (air - last);
      last = air;
    }
    expect(heardStarts(withPuff)).toHaveLength(said.length);
  });

  it('hears a word after a stop that is not quite silent, but not as a silence', () => {
    const quick = take.slice();
    for (let i = 0.95 * SAMPLE_RATE; i < 1.2 * SAMPLE_RATE; i++) quick[Math.round(i)] = (i > 1.13 * SAMPLE_RATE ? 0.02 : 0.3) * Math.sin(i / 25);
    expect(heardStarts(quick).some((at) => Math.abs(at - 1.2) < 0.03)).toBe(false);
    expect(heardStarts(quick, 'stop').some((at) => Math.abs(at - 1.2) < 0.03)).toBe(true);
  });

  it('matches words and sounds in order, and leaves a word run into the last one without a sound', () => {
    expect(matchWords([0.6, 0.9, 1.2], [0.5, 0.74, 1.0])).toEqual([0.5, 0.74, 1.0]);
    expect(matchWords([0.6, 0.7, 1.2], [0.55, 1.16])).toEqual([0.55, null, 1.16]);
    expect(matchWords([0.6], [])).toEqual([null]);
  });

  it('opens up the silences so that each marked word is on a beat, and moves nothing else', () => {
    const open = hearTake(script, {characters, starts, ends}, take, [{every: 0.45, lead: 0}, undefined]);
    const [a, b] = open.speech;
    expect(a!.cues.b).toBeCloseTo(0.45, 5);
    expect(a!.cues.c).toBeCloseTo(0.9, 5);
    expect(b).toEqual(spoken.speech[1]);
    // What is heard at each word is that word: a tone where it is placed, silence in the space that was opened.
    const track = placeLines(open, {samples: SAMPLE_RATE * 5, speech: [{id: 'a', at: 0.5, until: 2}, {id: 'b', at: 3, until: 3.75}]});
    const level = (from: number, to: number) => Math.sqrt(track.slice(Math.round(from * SAMPLE_RATE), Math.round(to * SAMPLE_RATE)).reduce((sum, x) => sum + x * x, 0) / ((to - from) * SAMPLE_RATE));
    for (const word of a!.words) expect(level(0.5 + word.start + 0.02, 0.5 + word.start + 0.12)).toBeGreaterThan(0.05);
    expect(level(0.5 + a!.cues.b! + 0.2, 0.5 + a!.cues.c! - 0.04)).toBeLessThan(0.002);
  });

  it('leaves out the lines a song has for itself', () => {
    const lines = {samples: SAMPLE_RATE * 4, speech: [{id: 'a', at: 0.5, until: 1.45}, {id: 'b', at: 3, until: 3.75}]};
    const power = (sound: Float32Array) => sound.reduce((sum, x) => sum + x * x, 0);
    const track = placeLines(spoken, lines, ['a']);
    expect(power(track.slice(0, 2.5 * SAMPLE_RATE))).toBe(0);
    expect(power(track)).toBeCloseTo(power(placeLines(spoken, lines).slice(2.5 * SAMPLE_RATE)), 6);
  });

  it('keeps the whole of every line when it is moved to its place', () => {
    const track = placeLines(spoken, {samples: SAMPLE_RATE * 4, speech: [{id: 'a', at: 0.5, until: 1.45}, {id: 'b', at: 3, until: 3.75}]});
    const power = (sound: Float32Array) => sound.reduce((sum, x) => sum + x * x, 0);
    const peak = (sound: Float32Array) => sound.reduce((most, x) => Math.max(most, x), 0);
    const gain = peak(track) / peak(take);
    expect(power(track) / (power(take) * gain ** 2)).toBeGreaterThan(0.99);
    expect(power(track.slice(0, Math.round(0.47 * SAMPLE_RATE)))).toBeLessThan(0.01);
  });
});

describe('a reel on the beat', () => {
  const shot = [{from: 10}];
  const plan = reelSchema.parse({name: 'a-test', footage: 'footage/x.mp4', clock: {seconds: 540}, bpm: 100, onBeat: true, lines: [line('a', 'Nine minutes.', shot), line('b', 'Get ready with me.', shot, {pause: 0.4}), line('c', 'Pat, {x}pat, {y}pat.', [{from: 10}, {at: 'x', from: 20}, {at: 'y', from: 30, early: 0.1}], {beats: true}), line('d', 'So, could you?', shot, {pause: 0.3})]});
  const speech = plan.lines.map((each) => estimateSpeech(each, gridOf(plan, each)));
  const starts = lineStarts(plan, speech);

  it('starts every line on an eighth note, never before the last one is said, and is whole bars long', () => {
    for (const start of starts) expect(start / 0.3).toBeCloseTo(Math.round(start / 0.3), 6);
    expect(starts.at(-1)! / 2.4).toBeCloseTo(Math.round(starts.at(-1)! / 2.4), 6);
    plan.lines.forEach((_, i) => expect(starts[i + 1]! - starts[i]!).toBeGreaterThan(speech[i]!.seconds - 0.021));
  });

  it('puts the marked words of a line on the beat, and a shot marked early before its word', () => {
    const {x, y} = speech[2]!.cues;
    expect(x! / 0.3).toBeCloseTo(Math.round(x! / 0.3), 6);
    expect(y! - x!).toBeGreaterThan(0.299);
    const shots = planReel(plan, speech, 533).shots;
    expect(shots[4]!.at).toBe(Math.round((starts[2]! + y!) * FPS) - 1 - 3);
  });

  it('draws a title or a sound to the beat when no cut comes with it, and only a little', () => {
    const at = (x: number) => {
      const own = reelSchema.parse({...plan, lines: [line('a', 'And, {yes}done!', [{from: 10}], {texts: [{at: 'yes', kind: 'title', text: 'done'}], sounds: [{at: 'yes', sound: 'ding'}]})]});
      const said = {seconds: 1.8, cues: {yes: x}, words: [{text: 'And,', start: 0, end: 0.4}, {text: 'done!', start: x, end: 1.8}]};
      const {sounds, texts} = planReel(own, [said], 533);
      return [sounds[0]!.seconds, texts[0]!.at];
    };
    expect(at(0.53)).toEqual([expect.closeTo(0.6, 6), 17]);
    expect(at(0.45)).toEqual([expect.closeTo(0.45, 6), Math.round(0.45 * FPS) - 1]);
  });

  it('cuts on a note of the music where no word marks the place', () => {
    const own = (more: object) => reelSchema.safeParse({...plan, ...more, lines: [line('a', 'Nine minutes to get ready, so go.', [{from: 10}, {at: '@2', from: 50}])]});
    const {shots} = planReel(own({}).data!, own({}).data!.lines.map((each) => estimateSpeech(each)), 533);
    expect(shots[1]!.at).toBe(Math.round(0.6 * FPS) - 1);
    expect(own({onBeat: false}).success).toBe(false);
  });

  it('is not on the beat unless it is asked to be', () => {
    expect(reelSchema.safeParse({...plan, onBeat: false}).success).toBe(false);
    const loose = lineStarts({...plan, onBeat: false}, speech);
    expect(loose[1]).toBeCloseTo(speech[0]!.seconds + plan.lines[0]!.pause, 6);
  });
});

describe('a file for a song that is added later', () => {
  it('has no effect with a note of its own, only the ones that are air or a knock', () => {
    const samples = SAMPLE_RATE * 6;
    const power = (sound: string, music: boolean): number => mixReel({samples, sounds: [{seconds: 3, sound: sound as 'pop'}], quiet: [{from: 0, to: 6}]}, 100, null, {music})[0].slice(SAMPLE_RATE, SAMPLE_RATE * 5).reduce((sum, x) => sum + x * x, 0);
    for (const sound of ['pop', 'ding', 'tick', 'riser', 'crickets']) {
      expect(power(sound, false), sound).toBe(0);
      expect(power(sound, true), sound).toBeGreaterThan(0.01);
    }
    for (const sound of ['whoosh', 'thud', 'rewind', 'shutter']) expect(power(sound, false), sound).toBeGreaterThan(0.01);
  });
});

describe('a composed track', () => {
  // A click on every beat, each louder than the last, at a tempo a little off the video's and starting 0.03 s in.
  const own = 60 / 101;
  const sound = new Float32Array(SAMPLE_RATE * 20);
  for (let k = 0; k < 32; k++) for (let i = 0; i < 200; i++) sound[Math.round((0.03 + k * own) * SAMPLE_RATE) + i] = 0.02 * (k + 1);
  const track: Track = {sound: [sound, sound], firstBeat: 0.03, bpm: 101, parts: [{at: 0, from: 4}, {at: 8, from: 20}]};
  const beatS = 0.6;
  const samples = SAMPLE_RATE * beatS * 16;
  const clickAt = (out: Float32Array, second: number): number => Math.max(...out.slice(Math.round(second * SAMPLE_RATE) + 20, Math.round(second * SAMPLE_RATE) + 120));

  it('has its own beats on the beats of the video, from where each part says', () => {
    const [left] = layTrack(samples, beatS, track, []);
    // The first three also have the end of the track ringing over them.
    for (let b = 3; b < 16; b++) expect(clickAt(left, b * beatS)).toBeCloseTo(0.02 * ((b < 8 ? 4 + b : 12 + b) + 1), 3);
    // Between two beats there is nothing.
    expect(clickAt(left, 3.5 * beatS)).toBe(0);
  });

  it('rings on over the beginning, so that the video loops', () => {
    const [left] = layTrack(samples, beatS, track, []);
    // Beat 0 has the first part's click, and under it the one that would have come next at the end.
    expect(clickAt(left, 0)).toBeCloseTo(0.02 * 5 + 0.02 * 29, 3);
  });

  it('runs down to nothing before a stop', () => {
    const steady: Track = {...track, sound: [sound.map(() => 0.5), sound.map(() => 0.5)]};
    const [left] = layTrack(samples, beatS, steady, [3]);
    const at = (second: number): number => left[Math.round(second * SAMPLE_RATE)]!;
    expect(at(2.4)).toBeCloseTo(0.5, 3);
    expect(at(2.75)).toBeLessThan(0.4);
    expect(at(2.998)).toBeLessThan(0.05);
  });

  it('needs a reel on the beat, and parts in order from the start', () => {
    const plan = (music: object, onBeat = true) => reelSchema.safeParse({name: 'a-test', footage: 'footage/x.mp4', clock: {seconds: 540}, onBeat, music: {song: {file: 'x.mp3', firstBeat: 0, bpm: 104, ...music}}, lines: [line('a', 'Go.', [{from: 1}])]}).success;
    expect(plan({parts: [{at: 0, from: 4}]})).toBe(true);
    expect(plan({parts: [{at: 0, from: 4}]}, false)).toBe(false);
    expect(plan({parts: [{at: 2, from: 4}]})).toBe(false);
    expect(plan({parts: [{at: 0, from: 4}, {at: 0, from: 8}]})).toBe(false);
    expect(plan({parts: [{at: 0, from: 4}], sings: ['a']})).toBe(true);
    expect(plan({parts: [{at: 0, from: 4}], sings: ['b']})).toBe(false);
  });

  it('is well under the voice while it speaks, and as loud as the voice in its own turn', () => {
    const tone = (hz: number, size: number) => Float32Array.from({length: samples}, (_, i) => size * Math.sin((2 * Math.PI * hz * i) / SAMPLE_RATE));
    const long = tone(150, 0.4);
    const voice = Float32Array.from({length: samples}, (_, i) => (i < samples / 2 ? 0.2 * Math.sin((2 * Math.PI * 900 * i) / SAMPLE_RATE) : 0));
    const song: Track = {sound: [long, long], firstBeat: 0, bpm: 100, parts: [{at: 0, from: 0}]};
    const [left] = mixReel({samples, sounds: [], quiet: []}, 100, voice, {music: true, track: song});
    // What is at 150 Hz is the song. How much of it there is, over a second.
    const level = (from: number): number => {
      let [re, im] = [0, 0];
      for (let i = from * SAMPLE_RATE; i < (from + 1) * SAMPLE_RATE; i++) [re, im] = [re + left[i]! * Math.cos((2 * Math.PI * 150 * i) / SAMPLE_RATE), im + left[i]! * Math.sin((2 * Math.PI * 150 * i) / SAMPLE_RATE)];
      return 20 * Math.log10(Math.hypot(re, im) / SAMPLE_RATE + 1e-9);
    };
    expect(level(7) - level(2)).toBeGreaterThan(12);
    expect(level(7) - level(2)).toBeLessThan(17);
  });
});

describe('the titles of a reel', () => {
  const shot = [{from: 10}];
  const plan = reelSchema.parse({
    name: 'a-test', footage: 'footage/x.mp4', clock: {seconds: 540}, bpm: 100, onBeat: true, captions: false,
    lines: [
      line('a', 'Serum first. {x}Pat, {y}pat. {z}Good.', shot, {texts: [{kind: 'title', text: 'serum'}, {at: 'x', kind: 'title', text: 'more', times: 2}, {at: 'y', kind: 'title', text: 'more', times: 9, dark: true}]}),
      line('b', 'And then I disappear.', shot, {sounds: [{sound: 'tick', every: 1}]}),
      line('c', "I'm back.", shot, {texts: [{kind: 'title', text: ''}, {kind: 'finish', text: 'to spare'}, {at: '@2', kind: 'title', text: '', small: 'could you'}]}),
    ],
  });
  const timeline = planReel(plan, plan.lines.map((each) => estimateSpeech(each)), 533);
  const at = timeline.speech.map((said) => Math.round(said.at * FPS));

  const titles = timeline.texts.filter((text) => text.kind === 'title');

  it('keeps a title up until the next one, or until an empty one takes it away', () => {
    expect(titles.map(({text, small}) => text || small)).toEqual(['serum', 'more', 'more', 'could you']);
    expect(titles[0]).toEqual({kind: 'title', text: 'serum', times: 1, kept: 0, at: 0, until: titles[1]!.at});
    expect(titles[2]!.until).toBe(at[2]);
    // A small line alone is a title too, and the last one stays to the end.
    expect(titles[3]!.at).toBeGreaterThan(at[2]!);
    expect(titles[3]!.until).toBe(timeline.frames);
  });

  it('keeps the rows that are there already when a title says the same again', () => {
    expect(titles.map(({times, kept}) => [times, kept])).toEqual([[1, 0], [2, 0], [9, 2], [1, 0]]);
  });

  it('asks for the person only where something stands behind them', () => {
    expect(timeline.texts.filter((text) => !isBehind(text)).map((text) => text.kind)).toEqual(['finish']);
  });

  it('repeats a sound on the beat to the end of its line', () => {
    const ticks = timeline.sounds.map((sound) => sound.seconds);
    expect(ticks.length).toBeGreaterThan(1);
    ticks.forEach((tick, k) => expect(tick).toBeCloseTo(timeline.speech[1]!.at + k * 0.6, 6));
    expect(ticks.at(-1)!).toBeLessThan(timeline.speech[2]!.at);
  });

  it('writes every word in the captions file, whether or not it is drawn', () => {
    expect(timeline.captions).toEqual([]);
    expect(timeline.subtitles.flatMap((page) => page.words.map((word) => word.text)).join(' ')).toBe("Serum first. Pat, pat. Good. And then I disappear. I'm back.");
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
    expect(bad(line('x', 'Hello.', [{from: 1, to: 9, via: [5]}]))).toMatch(/runs backwards/);
    expect(bad(line('x', 'Hello.', [{from: 9, to: 1, via: [5, 6]}]))).toMatch(/go back in time/);
    expect(bad(line('x', 'Hello.', [{from: 9, to: 1, via: [5, 3]}]))).toBe('');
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
    line('last', 'Made it.', [{from: 1}], {texts: [{kind: 'finish', text: 'to spare'}]}),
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
  it('is left out of a shot that asks for it, and of no other', () => {
    const {shots} = planned(reel(line('flip', 'Brush, and {b}flip.', [{from: 386}, {at: 'b', from: 403, clock: false}])));
    expect(shots.map((shot) => shot.unclocked === true)).toEqual([false, true]);
  });
  it('stops at chosen moments on the way back, and reads the time of each', () => {
    const back = planned(reel(line('back', 'And now all the way back to the start.', [{from: 500, to: 2, via: [400, 300, 100]}])));
    const [shot] = back.shots;
    expect(shot!.via).toEqual([500, 400, 300, 100, 2]);
    const seen = Array.from({length: shot!.frames}, (_, k) => footageAt(back.shots, k));
    expect([...new Set(seen)]).toEqual([500, 400, 300, 100, 2]);
    expect(seen).toEqual([...seen].sort((a, b) => b - a));
    expect([clockAt(back, 0), clockAt(back, shot!.frames - 1)]).toEqual([40, 538]);
  });
  it('stops at the finish', () => {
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
  it('adds wall above the footage only as far as a shot reaches into it', () => {
    const footage = {width: 576, height: 1024};
    expect(cropFor(footage, {x: 0.5, y: 0, zoom: 1.25}).above).toBe(0);
    const high = cropFor(footage, {x: 0.5, y: 0, zoom: 1.25, above: 0.1});
    expect(high).toMatchObject({above: 102, y: 0});
    // With the same centre in the middle of the footage, the same part of it is shown, wall or not.
    const [plain, extended] = [cropFor(footage, {x: 0.5, y: 0.5, zoom: 1.25}), cropFor(footage, {x: 0.5, y: 0.5, zoom: 1.25, above: 0.1})];
    expect(extended.y - extended.above).toBe(plain.y);
    // It never reaches past the wall, nor past the bottom of the footage.
    for (const y of [0, 0.4, 1]) {
      const crop = cropFor(footage, {x: 0.5, y, zoom: 1.4, above: 0.13});
      expect(crop.y >= 0 && crop.y + crop.h <= 1024 + crop.above && crop.y % 2 === 0 && crop.above % 2 === 0).toBe(true);
    }
  });
  it('crops in sizes the enlarger takes, in footage of any size', () => {
    const script = fs.readFileSync(path.join(PATHS.root, 'src', 'footage', 'enlarge.py'), 'utf8');
    expect(script).toContain(`TIMES = ${ENLARGED}\n`);
    expect(script).toContain(`width % ${ENLARGER_STEP} or height % ${ENLARGER_STEP}`);
    for (const footage of [{width: 576, height: 1024}, {width: 1080, height: 1920}, {width: 478, height: 850}]) for (const zoom of [1, 1.15, 1.6]) for (const width of [1080, 540]) {
      const {w, h, x, y} = cropFor(footage, {x: 0.6, y: 0.3, zoom}, width);
      expect(w % ENLARGER_STEP + h % ENLARGER_STEP).toBe(0);
      expect(x >= 0 && y >= 0 && x + w <= footage.width && y + h <= footage.height).toBe(true);
      expect(Math.abs(w / h / (width / 1920) - 1)).toBeLessThan(0.02);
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
