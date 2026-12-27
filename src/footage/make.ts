/**
 * One reel, made: plan -> voice -> timeline -> cut footage -> picture with its overlays -> sound -> checked MP4.
 *
 * A preview (`silent`) guesses how long each line takes from its text and has the beat but no voice. It is free, and lands
 * in a folder of its own. With the voice, every cut and caption moves to where the words really are.
 */
import fs from 'node:fs';
import path from 'node:path';
import {bundle} from '@remotion/bundler';
import {ensureBrowser, openBrowser, renderMedia, renderStill, selectComposition} from '@remotion/renderer';
import {ffprobeJson} from '../audio/ffmpeg';
import {mixTrack, type MixReport} from '../audio/mix';
import {writeWav} from '../audio/pcm';
import {findCuts} from '../audio/quiet';
import {FPS, HEIGHT, SAMPLE_RATE, WIDTH} from '../core/constants';
import {codePointLength, splitWords} from '../core/narration';
import {srtText} from '../core/srt';
import type {Config} from '../pipeline/config';
import {PATHS} from '../pipeline/paths';
import {browserOptions} from '../render/render';
import {muxShort} from '../render/mux';
import {findCachedTake, narrationRequest, type TtsTake} from '../tts/cache';
import {DEFAULT_PERSONA, narratorFor} from '../tts/persona';
import {playTake} from '../tts/played';
import {alignmentLookup, buildNarrationScript, speechOf} from '../tts/take';
import {cutPicture, framesIn, probeFootage} from './cut';
import {reelSchema, type Reel} from './plan';
import {mixReel} from './sound';
import {estimateSpeech, planReel, type LineSpeech, type ReelProps, type ReelTimeline} from './timeline';

export type ReelVoice = 'tts' | 'cached' | 'silent';

export const reelFile = (name: string): string => path.join(PATHS.root, 'content', 'reels', `${name}.json`);

export function loadReel(name: string): Reel {
  const file = reelFile(name);
  if (!fs.existsSync(file)) throw new Error(`There is no reel at ${path.relative(PATHS.root, file)}`);
  const parsed = reelSchema.safeParse(JSON.parse(fs.readFileSync(file, 'utf8')));
  if (!parsed.success) throw new Error(`${path.relative(PATHS.root, file)}:\n${parsed.error.issues.map((issue) => `  ${issue.path.join('.')}: ${issue.message}`).join('\n')}`);
  if (parsed.data.name !== name) throw new Error(`${path.relative(PATHS.root, file)} is named "${parsed.data.name}"; its file is "${name}"`);
  return parsed.data;
}

/** What the voice is asked to say, and how many characters it is charged for at most. */
export function reelRequest(reel: Reel, config: Config) {
  const script = buildNarrationScript({topicId: reel.name, scenes: reel.lines.map((line) => ({id: line.id, narration: {[reel.language]: line.say}}))}, reel.language);
  return {script, request: narrationRequest(script.text, reel.language, narratorFor(config, DEFAULT_PERSONA, reel.language), config), characters: codePointLength(script.text)};
}

type Spoken = {speech: LineSpeech[]; pieces: Array<{from: number; to: number; speechStart: number}>; take: Float32Array};

/** When every word of a recorded take is said, and which stretch of it is each line. */
function readTake(reel: Reel, script: ReturnType<typeof reelRequest>['script'], alignment: TtsTake['alignment'], take: Float32Array): Spoken {
  const {startAt, endAt} = alignmentLookup(script, alignment);
  const {segments} = speechOf(script, startAt, endAt);
  const takeEnd = Math.max(take.length / SAMPLE_RATE, segments.at(-1)!.speechEnd);
  const cuts = findCuts(take, segments, takeEnd);
  const speech = script.scenes.map((scene, i): LineSpeech => {
    const {speechStart, speechEnd} = segments[i]!;
    const at = (offset: number): number => Math.min(speechEnd, Math.max(speechStart, startAt(scene.start + scene.parsed.requestAt[offset]!))) - speechStart;
    const spokenLength = scene.parsed.requestAt.length - 1;
    return {
      seconds: speechEnd - speechStart,
      cues: Object.fromEntries(Object.entries(scene.parsed.cues).map(([id, offset]) => [id, offset >= spokenLength ? speechEnd - speechStart : at(offset)])),
      words: splitWords(scene.parsed.text).map((word) => {
        const start = at(word.start);
        return {text: word.text, start, end: Math.max(start + 0.05, Math.min(speechEnd, endAt(scene.start + scene.parsed.requestAt[word.end - 1]!)) - speechStart)};
      }),
    };
  });
  // Each line keeps a breath before its first word and the ring after its last, but nothing of its neighbours.
  const pieces = segments.map(({speechStart, speechEnd}, i) => ({from: Math.max(cuts[i]!, speechStart - 0.07), to: Math.min(cuts[i + 1]!, speechEnd + Math.max(0.18, reel.lines[i]!.pause)), speechStart}));
  return {speech, pieces, take};
}

/** The voice, line by line, where the timeline has it, at a level the mix is made for. */
function placeLines({pieces, take}: Spoken, timeline: ReelTimeline): Float32Array {
  const out = new Float32Array(timeline.samples);
  const fade = Math.round(0.008 * SAMPLE_RATE);
  let sum = 0;
  let loud = 0;
  for (const x of take) if (Math.abs(x) > 0.01) [sum, loud] = [sum + x * x, loud + 1];
  const gain = loud === 0 ? 1 : 10 ** (-17 / 20) / Math.sqrt(sum / loud);
  pieces.forEach((piece, i) => {
    const from = Math.round(piece.from * SAMPLE_RATE);
    const length = Math.min(take.length, Math.round(piece.to * SAMPLE_RATE)) - from;
    const target = Math.round((timeline.speech[i]!.at - (piece.speechStart - piece.from)) * SAMPLE_RATE);
    for (let k = 0; k < length; k++) {
      const to = target + k;
      if (to < 0 || to >= out.length) continue;
      out[to]! += take[from + k]! * gain * Math.min(1, k / fade, (length - 1 - k) / fade);
    }
  });
  return out;
}

export type ReelOptions = {
  name: string;
  voice: ReelVoice;
  config: Config;
  /** Draw only these frames, as pictures. No sound and no video. */
  frames?: number[];
  onStage?: (stage: string) => void;
  onProgress?: (fraction: number) => void;
};
export type ReelResult = {timeline: ReelTimeline; video: string | null; withoutMusic: string | null; stills: string[]; captions: string | null; mix: MixReport | null; checks: string[]; credits: number | null; dir: string};

export async function makeReel(options: ReelOptions): Promise<ReelResult> {
  const {name, voice, config} = options;
  const stage = (text: string): void => options.onStage?.(text);
  const reel = loadReel(name);
  const footage = await probeFootage(path.resolve(PATHS.root, reel.footage));

  let spoken: Spoken | null = null;
  let credits: number | null = null;
  if (voice !== 'silent') {
    stage('voice');
    const {script, request, characters} = reelRequest(reel, config);
    let take = findCachedTake(request, PATHS.ttsCache);
    if (!take) {
      if (voice === 'cached') throw new Error(`These words have not been recorded in this voice. Recording them costs at most ${characters} ElevenLabs credits: run without --cached once the owner agrees.`);
      take = await (await import('../tts/elevenlabs')).synthesize(request, PATHS.ttsCache);
      credits = take.creditsCharged;
    }
    const played = await playTake(take, reel.tempo);
    spoken = readTake(reel, script, played.alignment, played.samples);
  }
  const timeline = planReel(reel, spoken?.speech ?? reel.lines.map(estimateSpeech), footage.seconds);

  const dir = path.join(PATHS.out, 'reels', name, ...(voice === 'silent' ? ['preview'] : []));
  const served = path.join(dir, 'served');
  fs.mkdirSync(served, {recursive: true});
  stage(`cut: ${timeline.shots.length} shots, ${(timeline.frames / FPS).toFixed(1)} s`);
  await cutPicture(footage, timeline.shots, path.join(served, 'picture.mp4'));

  const props: ReelProps = {frames: timeline.frames, shots: timeline.shots, captions: timeline.captions, texts: timeline.texts, clock: timeline.clock, picture: 'picture.mp4'};
  fs.writeFileSync(path.join(dir, 'timeline.json'), JSON.stringify(timeline, null, 2));

  stage('draw');
  const browser = browserOptions();
  if (browser.browserExecutable === null) await ensureBrowser({chromeMode: browser.chromeMode, logLevel: 'error'});
  const site = path.join(dir, 'site');
  fs.rmSync(site, {recursive: true, force: true});
  const serveUrl = await bundle({entryPoint: path.join(PATHS.root, 'src', 'footage', 'index.tsx'), publicDir: served, outDir: site});
  const stem = path.join(dir, voice === 'silent' ? `${name}.preview` : name);
  const empty = {timeline, dir, stills: [], video: null, withoutMusic: null, captions: null, mix: null, checks: [], credits};
  try {
    const composition = await selectComposition({serveUrl, id: 'Reel', inputProps: props, ...browser, logLevel: 'error'});
    if (options.frames) {
      const stills: string[] = [];
      const instance = await openBrowser('chrome', {...browser});
      try {
        for (const frame of options.frames) {
          const output = path.join(dir, 'stills', `frame-${String(frame).padStart(4, '0')}.png`);
          await renderStill({serveUrl, composition, inputProps: props, output, frame, imageFormat: 'png', puppeteerInstance: instance, overwrite: true, logLevel: 'error'});
          stills.push(output);
        }
      } finally {
        await instance.close({silent: true});
      }
      return {...empty, stills};
    }

    const silent = path.join(dir, 'video-silent.mp4');
    await renderMedia({serveUrl, composition, inputProps: props, codec: 'h264', outputLocation: silent, muted: true, imageFormat: 'jpeg', jpegQuality: 95, crf: 17, pixelFormat: 'yuv420p', colorSpace: 'bt709', concurrency: 4, overwrite: true, logLevel: 'error', onProgress: ({progress}) => options.onProgress?.(progress), ...browser});

    stage('sound');
    const placed = spoken ? placeLines(spoken, timeline) : null;
    const finish = async (music: boolean, output: string): Promise<MixReport> => {
      const track = path.join(dir, music ? 'track.wav' : 'track-no-music.wav');
      const mixed = track.replace(/\.wav$/, '.mix.wav');
      writeWav(track, mixReel(timeline, reel.bpm, placed, {music}));
      const report = await mixTrack({voice: track, music: null, musicGainDb: 0, targetLufs: config.audio.targetLufs, output: mixed, totalSamples: timeline.samples});
      await muxShort(silent, mixed, output, {seconds: timeline.frames / FPS, samples: timeline.samples});
      return report;
    };
    const video = `${stem}.mp4`;
    const mix = await finish(true, video);
    // For a sound chosen in the YouTube or Instagram app: the same video with the voice and the effects only.
    const withoutMusic = placed ? `${stem}.no-music.mp4` : null;
    if (withoutMusic) await finish(false, withoutMusic);

    let captions: string | null = null;
    if (spoken) {
      captions = `${stem}.srt`;
      fs.writeFileSync(captions, srtText(timeline.captions.map((page) => ({start: page.at / FPS, end: page.until / FPS, text: page.words.map((word) => word.text).join(' ')}))));
    }
    stage('check');
    const checks = await checkReel(video, timeline.frames, mix);
    fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify({checks, mix, frames: timeline.frames, seconds: timeline.frames / FPS, voice, credits}, null, 2));
    return {...empty, video, withoutMusic, captions, mix, checks};
  } finally {
    fs.rmSync(site, {recursive: true, force: true});
  }
}

/** What a finished file has to be. Throws on the first thing that is not. */
async function checkReel(file: string, frames: number, mix: MixReport): Promise<string[]> {
  type Probe = {streams: Array<{codec_type: string; width?: number; height?: number; avg_frame_rate?: string; duration?: string; sample_rate?: string; channels?: number; pix_fmt?: string}>; format: {duration: string}};
  const probe = await ffprobeJson<Probe>(['-show_entries', 'stream=codec_type,width,height,avg_frame_rate,duration,sample_rate,channels,pix_fmt:format=duration', file]);
  const video = probe.streams.find((each) => each.codec_type === 'video');
  const audio = probe.streams.find((each) => each.codec_type === 'audio');
  const seconds = frames / FPS;
  const found = await framesIn(file);
  const checks: Array<[string, boolean, string]> = [
    ['frames', found === frames, `${found} of ${frames}`],
    ['size', video?.width === WIDTH && video.height === HEIGHT, `${video?.width}x${video?.height}`],
    ['frame rate', video?.avg_frame_rate === `${FPS}/1`, String(video?.avg_frame_rate)],
    ['pixels', video?.pix_fmt === 'yuv420p', String(video?.pix_fmt)],
    ['picture length', Math.abs(Number(video?.duration) - seconds) < 0.001, `${video?.duration} s`],
    ['sound length', Math.abs(Number(audio?.duration) - seconds) < 0.03, `${audio?.duration} s`],
    ['sound', audio?.sample_rate === String(SAMPLE_RATE) && audio.channels === 2, `${audio?.sample_rate} Hz, ${audio?.channels} channels`],
    ['loudness', mix.integratedLufs >= -17 && mix.integratedLufs <= -12, `${mix.integratedLufs} LUFS`],
    ['peak', mix.truePeakDb <= -0.5, `${mix.truePeakDb} dBFS`],
    ['a Short', seconds <= 180, `${seconds.toFixed(2)} s`],
  ];
  const wrong = checks.filter(([, ok]) => !ok);
  if (wrong.length > 0) throw new Error(`The finished video is not right: ${wrong.map(([what, , was]) => `${what} is ${was}`).join('; ')}`);
  return checks.map(([what, , was]) => `${what}: ${was}`);
}
