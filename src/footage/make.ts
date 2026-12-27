/**
 * One reel, made: plan -> voice -> timeline -> cut footage -> picture with its overlays -> sound -> checked MP4.
 *
 * A preview (`silent`) guesses how long each line takes from its text and has the beat but no voice. It is free, and lands
 * in a folder of its own. With the voice, every cut and caption moves to where the words really are.
 *
 * In 4K (`large`) everything is drawn once at 2160x3840, over footage that was enlarged for it, and the 1080x1920 files are
 * that same picture made smaller.
 */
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
import {mixReel} from './sound';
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
  const timeline = planReel(reel, spoken?.speech ?? reel.lines.map((line) => estimateSpeech(line, gridOf(reel, line))), footage.seconds);

  const dir = path.join(PATHS.out, 'reels', name, ...(voice === 'silent' ? ['preview'] : []));
  const served = path.join(dir, 'served');
  fs.mkdirSync(served, {recursive: true});
  stage(`cut: ${timeline.shots.length} shots, ${(timeline.frames / FPS).toFixed(1)} s`);
  const picture = options.large ? 'picture.4k.mp4' : 'picture.mp4';
  await cutPicture(footage, timeline.shots, path.join(served, picture), {times, onStage: stage});

  // A title on the wall needs to know where the person is, in every frame of the shots it is seen in.
  const covered = (from: number, until: number): boolean => timeline.texts.some((text) => isBehind(text) && text.at < until && text.until > from);
  // Behind these two a person comes or goes: they stand in the middle, and not on the free side of the wall.
  const crossed = (from: number, until: number): boolean => timeline.texts.some((text) => (text.kind === 'title' || text.place === 'across') && text.at < until && text.until > from);
  const drawn = (from: number, until: number): boolean => !options.frames || options.frames.some((frame) => frame >= from && frame < until);
  const withTitles = timeline.shots.filter((shot) => covered(shot.at, shot.at + shot.frames) && drawn(shot.at, shot.at + shot.frames));
  await cutOut(path.join(served, picture), withTitles.map((shot) => ({at: shot.at, frames: shot.frames, key: shotKey(footage, shot), moving: crossed(shot.at, shot.at + shot.frames)})), served, stage);

  const {frames, shots, captions, texts, quiet, clock, beat} = timeline;
  const props: ReelProps = {frames, shots, captions, texts, quiet, clock, beat, picture};
  fs.writeFileSync(path.join(dir, 'timeline.json'), JSON.stringify(timeline, null, 2));

  stage('draw');
  const browser = browserOptions();
  if (browser.browserExecutable === null) await ensureBrowser({chromeMode: browser.chromeMode, logLevel: 'error'});
  const site = path.join(dir, 'site');
  fs.rmSync(site, {recursive: true, force: true});
  const serveUrl = await bundle({entryPoint: path.join(PATHS.root, 'src', 'footage', 'index.tsx'), publicDir: served, outDir: site});
  const stem = path.join(dir, `${name}${voice === 'silent' ? '.preview' : options.unvoiced ? '.no-voice' : ''}`);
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
    await renderMedia({serveUrl, composition, inputProps: props, codec: 'h264', outputLocation: silent, muted: true, scale: times, imageFormat: 'jpeg', jpegQuality: 95, crf: options.large ? 18 : 17, ...(options.large ? {x264Preset: 'faster' as const} : {}), pixelFormat: 'yuv420p', colorSpace: 'bt709', concurrency: 4, overwrite: true, logLevel: 'error', onProgress: ({progress}) => options.onProgress?.(progress), ...browser});

    const sizes: Array<{silent: string; suffix: string; times: 1 | 2}> = [];
    if (options.large) {
      stage('1080p from the 4K picture');
      const small = path.join(dir, 'video-silent.mp4');
      await ffmpeg(['-i', silent, '-vf', `scale=${WIDTH}:${HEIGHT}:flags=lanczos`, '-c:v', 'libx264', '-preset', 'medium', '-crf', '17', '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-video_track_timescale', '15360', small]);
      sizes.push({silent, suffix: '.4k', times: 2}, {silent: small, suffix: '', times: 1});
    } else sizes.push({silent, suffix: '', times: 1});

    stage('sound');
    const placed = spoken && !options.unvoiced ? placeLines({...spoken, take: await polish(spoken.take)}, timeline) : null;
    const videos: string[] = [];
    const checks: string[] = [];
    const finish = async (music: boolean): Promise<MixReport> => {
      const track = path.join(dir, music ? 'track.wav' : 'track-no-music.wav');
      const mixed = track.replace(/\.wav$/, '.mix.wav');
      writeWav(track, mixReel(timeline, reel.bpm, placed, {music}));
      const report = await mixTrack({voice: track, music: null, musicGainDb: 0, targetLufs: config.audio.targetLufs, output: mixed, totalSamples: timeline.samples});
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
      fs.writeFileSync(words, srtText(timeline.subtitles.map((page) => ({start: page.at / FPS, end: page.until / FPS, text: page.words.map((word) => word.text).join(' ')}))));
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
  const wrong = checks.filter(([, ok]) => !ok);
  if (wrong.length > 0) throw new Error(`The finished video is not right: ${wrong.map(([what, , was]) => `${what} is ${was}`).join('; ')}`);
  return checks.map(([what, , was]) => `${what}: ${was}`);
}
