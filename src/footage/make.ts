/**
 * One reel, made: plan -> voice -> timeline -> cut footage -> picture with its overlays -> sound -> checked MP4.
 *
 * A preview (`silent`) guesses how long each line takes from its text and has the beat but no voice. It is free, and lands
 * in a folder of its own. With the voice, every cut and caption moves to where the words really are.
 *
 * In 4K (`large`) everything is drawn once at 2160x3840, over footage that was enlarged for it, and the 1080x1920 files are
 * that same picture made smaller.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {bundle} from '@remotion/bundler';
import {ensureBrowser, openBrowser, renderMedia, renderStill, selectComposition} from '@remotion/renderer';
import {ffmpeg, ffprobeJson} from '../audio/ffmpeg';
import {mixTrack, type MixReport} from '../audio/mix';
import {writeWav} from '../audio/pcm';
import {FPS, HEIGHT, SAMPLE_RATE, WIDTH} from '../core/constants';
import {codePointLength, parseNarration} from '../core/narration';
import {srtText} from '../core/srt';
import type {Config} from '../pipeline/config';
import {PATHS} from '../pipeline/paths';
import {browserOptions} from '../render/render';
import {muxShort} from '../render/mux';
import {findCachedTake, narrationRequest} from '../tts/cache';
import {DEFAULT_PERSONA, narratorFor} from '../tts/persona';
import {playTake} from '../tts/played';
import {buildNarrationScript} from '../tts/take';
import {cutPicture, framesIn, probeFootage, shotKey} from './cut';
import {cutOut} from './matte';
import {reelSchema, type Reel} from './plan';
import {mixReel, type Track} from './sound';
import {estimateSpeech, gridOf, isBehind, planReel, type ReelProps, type ReelTimeline} from './timeline';
import {hearTake, placeLines, polish, type Spoken} from './voice';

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

/** The composed track of a reel, if it has one: the one asked for, or its first. */
async function loadTrack(reel: Reel, name?: string): Promise<Track | undefined> {
  const names = Object.keys(reel.music ?? {});
  if (name !== undefined && !names.includes(name)) throw new Error(`The reel has no music called "${name}". It has: ${names.join(', ') || 'none'}`);
  const music = reel.music?.[name ?? names[0] ?? ''];
  if (!music) return undefined;
  const file = path.resolve(PATHS.root, music.file);
  if (!fs.existsSync(file)) throw new Error(`The music of this reel is not here: ${music.file}. It is never committed: put your copy of it there.`);
  const {stdout} = await ffmpeg(['-i', file, '-f', 'f32le', '-ar', String(SAMPLE_RATE), '-ac', '2', '-']);
  const both = new Float32Array(new Uint8Array(stdout).buffer);
  const side = (which: 0 | 1): Float32Array => Float32Array.from({length: both.length / 2}, (_, i) => both[i * 2 + which]!);
  return {sound: [side(0), side(1)], firstBeat: music.firstBeat, bpm: music.bpm, tonic: music.tonic, parts: music.parts, sings: music.sings};
}

/** Everything the drawn picture is made from. When none of it changed, neither did the picture: only the sound is made again. */
function drawnKey(props: ReelProps, large: boolean, served: string): string {
  const hash = crypto.createHash('sha256').update(JSON.stringify([props, large]));
  for (const name of ['Reel.tsx', 'index.tsx', 'look.ts', 'timeline.ts', 'matte.py']) hash.update(fs.readFileSync(path.join(PATHS.root, 'src', 'footage', name)));
  return hash.update(fs.readFileSync(path.join(served, `${props.picture}.key`))).digest('hex');
}

/**
 * How the picture alone is written: about 1.4 MB a second in 4K, a third of what it is drawn at, which a phone opens and
 * a messenger sends. Against the drawn picture nothing is lost that a screen shows (SSIM 0.993 at crf 25).
 */
const PHONE = ['-c:v', 'libx264', '-preset', 'medium', '-crf', '26', '-maxrate', '22M', '-bufsize', '44M', '-g', '60', '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-video_track_timescale', '15360', '-movflags', '+faststart'];

export type ReelOptions = {
  name: string;
  voice: ReelVoice;
  config: Config;
  /** Draw only these frames, as pictures. No sound and no video. */
  frames?: number[];
  /** Make it in 4K as well. */
  large?: boolean;
  /** Timed to the recorded voice, but without it: for a voiceover that is added later. Its script is written out as well. */
  unvoiced?: boolean;
  /** Which of the plan's composed tracks. The first when it is left out. */
  music?: string;
  /** Only the picture, in a file with no sound track at all: for a sound the owner adds. It is still cut to the voice. */
  soundless?: boolean;
  onStage?: (stage: string) => void;
  onProgress?: (fraction: number) => void;
};
export type ReelResult = {timeline: ReelTimeline; videos: string[]; stills: string[]; /** The captions file, or the script when there is no voice. */ words: string | null; mix: MixReport | null; checks: string[]; credits: number | null; dir: string};

export async function makeReel(options: ReelOptions): Promise<ReelResult> {
  const {name, voice, config} = options;
  const times = options.large ? 2 : 1;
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
    spoken = hearTake(script, played.alignment, played.samples, reel.lines.map((line) => gridOf(reel, line)));
  }
  const track = options.soundless ? undefined : await loadTrack(reel, options.music);
  const timeline = planReel(reel, spoken?.speech ?? reel.lines.map((line) => estimateSpeech(line, gridOf(reel, line))), footage.seconds);

  const dir = path.join(PATHS.out, 'reels', name, ...(voice === 'silent' ? ['preview'] : []));
  const served = path.join(dir, 'served');
  fs.mkdirSync(served, {recursive: true});
  stage(`cut: ${timeline.shots.length} shots, ${(timeline.frames / FPS).toFixed(1)} s`);
  const picture = options.large ? 'picture.4k.mp4' : 'picture.mp4';
  await cutPicture(footage, timeline.shots, path.join(served, picture), {times, onStage: stage});

  // A title on the wall needs to know where the person is, in every frame of the shots it is seen in.
  const covered = (from: number, until: number): boolean => timeline.texts.some((text) => isBehind(text) && text.at < until && text.until > from);
  const drawn = (from: number, until: number): boolean => !options.frames || options.frames.some((frame) => frame >= from && frame < until);
  const withTitles = timeline.shots.filter((shot) => covered(shot.at, shot.at + shot.frames) && drawn(shot.at, shot.at + shot.frames));
  await cutOut(path.join(served, picture), withTitles.map((shot) => ({at: shot.at, frames: shot.frames, key: shotKey(footage, shot)})), served, stage);

  const {frames, shots, captions, texts, clock} = timeline;
  const props: ReelProps = {frames, shots, captions, texts, clock, picture};
  fs.writeFileSync(path.join(dir, 'timeline.json'), JSON.stringify(timeline, null, 2));

  stage('draw');
  const browser = browserOptions();
  if (browser.browserExecutable === null) await ensureBrowser({chromeMode: browser.chromeMode, logLevel: 'error'});
  const site = path.join(dir, 'site');
  fs.rmSync(site, {recursive: true, force: true});
  const serveUrl = await bundle({entryPoint: path.join(PATHS.root, 'src', 'footage', 'index.tsx'), publicDir: served, outDir: site});
  const kind = options.soundless ? '.no-sound' : `${options.unvoiced ? '.no-voice' : ''}${options.music ? `.${options.music}` : ''}`;
  const stem = path.join(dir, `${name}${voice === 'silent' ? '.preview' : ''}${kind}`);
  const empty = {timeline, dir, stills: [], videos: [], words: null, mix: null, checks: [], credits};
  try {
    const composition = await selectComposition({serveUrl, id: 'Reel', inputProps: props, ...browser, logLevel: 'error'});
    if (options.frames) {
      const stills: string[] = [];
      const instance = await openBrowser('chrome', {...browser});
      try {
        for (const frame of options.frames) {
          const output = path.join(dir, 'stills', `frame-${String(frame).padStart(4, '0')}.png`);
          await renderStill({serveUrl, composition, inputProps: props, output, frame, scale: times, imageFormat: 'png', puppeteerInstance: instance, overwrite: true, logLevel: 'error'});
          stills.push(output);
        }
      } finally {
        await instance.close({silent: true});
      }
      return {...empty, stills};
    }

    const silent = path.join(dir, options.large ? 'video-silent.4k.mp4' : 'video-silent.mp4');
    const key = drawnKey(props, options.large === true, served);
    const keyFile = `${silent}.key`;
    const small = path.join(dir, 'video-silent.mp4');
    const same = fs.existsSync(silent) && (!options.large || fs.existsSync(small)) && fs.existsSync(keyFile) && fs.readFileSync(keyFile, 'utf8') === key;
    if (same) stage(options.soundless ? 'the picture is as it was' : 'the picture is as it was: only the sound is made again');
    else {
      fs.rmSync(keyFile, {force: true});
      await renderMedia({serveUrl, composition, inputProps: props, codec: 'h264', outputLocation: silent, muted: true, scale: times, imageFormat: 'jpeg', jpegQuality: 95, crf: options.large ? 18 : 17, ...(options.large ? {x264Preset: 'faster' as const} : {}), pixelFormat: 'yuv420p', colorSpace: 'bt709', concurrency: 4, overwrite: true, logLevel: 'error', onProgress: ({progress}) => options.onProgress?.(progress), ...browser});
    }

    const sizes: Array<{silent: string; suffix: string; times: 1 | 2}> = [];
    if (options.large) {
      if (!same) stage('1080p from the 4K picture');
      if (!same) await ffmpeg(['-i', silent, '-vf', `scale=${WIDTH}:${HEIGHT}:flags=lanczos`, '-c:v', 'libx264', '-preset', 'medium', '-crf', '17', '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-video_track_timescale', '15360', small]);
      sizes.push({silent, suffix: '.4k', times: 2}, {silent: small, suffix: '', times: 1});
    } else sizes.push({silent, suffix: '', times: 1});
    if (!same) fs.writeFileSync(keyFile, key);

    if (options.soundless) {
      stage('the picture alone');
      const videos: string[] = [];
      const checks: string[] = [];
      for (const size of sizes) {
        const output = `${stem}${size.suffix}.mp4`;
        await ffmpeg(['-i', size.silent, '-an', ...PHONE, output]);
        videos.push(output);
        checks.push(...(await checkPicture(output, timeline.frames, size.times)).map((check) => `${path.basename(output)}: ${check}`));
      }
      return {...empty, videos, checks};
    }

    stage('sound');
    const placed = spoken && !options.unvoiced ? placeLines({...spoken, take: await polish(spoken.take)}, timeline, track?.sings) : null;
    const videos: string[] = [];
    const checks: string[] = [];
    const finish = async (music: boolean): Promise<MixReport> => {
      const wav = path.join(dir, music ? 'track.wav' : 'track-no-music.wav');
      const mixed = wav.replace(/\.wav$/, '.mix.wav');
      writeWav(wav, mixReel(timeline, reel.bpm, placed, {music, track}));
      const report = await mixTrack({voice: wav, music: null, musicGainDb: 0, targetLufs: config.audio.targetLufs, output: mixed, totalSamples: timeline.samples});
      for (const size of sizes) {
        const output = `${stem}${size.suffix}${music ? '' : '.no-music'}.mp4`;
        await muxShort(size.silent, mixed, output, {seconds: timeline.frames / FPS, samples: timeline.samples});
        videos.push(output);
        checks.push(...(await checkReel(output, timeline.frames, report, size.times)).map((check) => `${path.basename(output)}: ${check}`));
      }
      return report;
    };
    const mix = await finish(true);
    // For a sound chosen in the YouTube or Instagram app: the same video with the voice and the effects only.
    if (spoken) await finish(false);

    let words: string | null = null;
    if (spoken && options.unvoiced) {
      words = `${stem}.script.txt`;
      const clockTime = (seconds: number): string => `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(1).padStart(4, '0')}`;
      fs.writeFileSync(words, reel.lines.map((line, i) => `${clockTime(timeline.speech[i]!.at)}  ${parseNarration(line.say).text}\n`).join(''));
    } else if (spoken) {
      words = `${stem}.srt`;
      fs.writeFileSync(words, srtText(timeline.subtitles.filter((page) => !timeline.speech.some((line) => track?.sings?.includes(line.id) && page.at / FPS >= line.at - 0.05 && page.at / FPS < line.until)).map((page) => ({start: page.at / FPS, end: page.until / FPS, text: page.words.map((word) => word.text).join(' ')}))));
    }
    fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify({checks, mix, frames: timeline.frames, seconds: timeline.frames / FPS, voice, credits}, null, 2));
    return {...empty, videos, words, mix, checks};
  } finally {
    fs.rmSync(site, {recursive: true, force: true});
  }
}

/** What a finished file has to be. Throws on the first thing that is not. */
async function checkReel(file: string, frames: number, mix: MixReport, times: 1 | 2): Promise<string[]> {
  type Probe = {streams: Array<{codec_type: string; width?: number; height?: number; avg_frame_rate?: string; duration?: string; sample_rate?: string; channels?: number; pix_fmt?: string}>; format: {duration: string}};
  const probe = await ffprobeJson<Probe>(['-show_entries', 'stream=codec_type,width,height,avg_frame_rate,duration,sample_rate,channels,pix_fmt:format=duration', file]);
  const video = probe.streams.find((each) => each.codec_type === 'video');
  const audio = probe.streams.find((each) => each.codec_type === 'audio');
  const seconds = frames / FPS;
  const found = await framesIn(file);
  const checks: Array<[string, boolean, string]> = [
    ['frames', found === frames, `${found} of ${frames}`],
    ['size', video?.width === WIDTH * times && video.height === HEIGHT * times, `${video?.width}x${video?.height}`],
    ['frame rate', video?.avg_frame_rate === `${FPS}/1`, String(video?.avg_frame_rate)],
    ['pixels', video?.pix_fmt === 'yuv420p', String(video?.pix_fmt)],
    ['picture length', Math.abs(Number(video?.duration) - seconds) < 0.001, `${video?.duration} s`],
    ['sound length', Math.abs(Number(audio?.duration) - seconds) < 0.03, `${audio?.duration} s`],
    ['sound', audio?.sample_rate === String(SAMPLE_RATE) && audio.channels === 2, `${audio?.sample_rate} Hz, ${audio?.channels} channels`],
    ['loudness', mix.integratedLufs >= -17 && mix.integratedLufs <= -12, `${mix.integratedLufs} LUFS`],
    ['peak', mix.truePeakDb <= -0.5, `${mix.truePeakDb} dBFS`],
    ['a Short', seconds <= 180, `${seconds.toFixed(2)} s`],
  ];
  return passed(checks);
}

/** What a file of the picture alone has to be: every frame, at its size, and no sound track at all. */
async function checkPicture(file: string, frames: number, times: 1 | 2): Promise<string[]> {
  type Probe = {streams: Array<{codec_type: string; width?: number; height?: number; avg_frame_rate?: string; pix_fmt?: string}>};
  const probe = await ffprobeJson<Probe>(['-show_entries', 'stream=codec_type,width,height,avg_frame_rate,pix_fmt', file]);
  const video = probe.streams.find((each) => each.codec_type === 'video');
  const tracks = probe.streams.filter((each) => each.codec_type === 'audio').length;
  const found = await framesIn(file);
  return passed([
    ['frames', found === frames, `${found} of ${frames}`],
    ['size', video?.width === WIDTH * times && video.height === HEIGHT * times, `${video?.width}x${video?.height}`],
    ['frame rate', video?.avg_frame_rate === `${FPS}/1`, String(video?.avg_frame_rate)],
    ['pixels', video?.pix_fmt === 'yuv420p', String(video?.pix_fmt)],
    ['sound tracks', tracks === 0, String(tracks)],
  ]);
}

/** Every check as a line to print. Throws on what is not as it has to be. */
function passed(checks: ReadonlyArray<readonly [what: string, ok: boolean, was: string]>): string[] {
  const wrong = checks.filter(([, ok]) => !ok);
  if (wrong.length > 0) throw new Error(`The finished video is not right: ${wrong.map(([what, , was]) => `${what} is ${was}`).join('; ')}`);
  return checks.map(([what, , was]) => `${what}: ${was}`);
}
