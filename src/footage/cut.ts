/**
 * Cuts the shots of a reel out of the recording and joins them into one picture: 1080x1920 or twice that, 30 frames a
 * second, exactly as many frames as planned. Each shot is cropped, played at its speed, corrected and enlarged.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {ffmpeg, ffprobeJson} from '../audio/ffmpeg';
import {FPS, HEIGHT, WIDTH} from '../core/constants';
import {PATHS} from '../pipeline/paths';
import {ENLARGED, ENLARGER_STEP, enlargeFrames, enlargerKey, prepareEnlarger} from './enlarge';
import type {Framing, Shot} from './timeline';

export type Footage = {file: string; width: number; height: number; seconds: number};

/** What a recording is, as it is seen: a phone writes a tall video lying down and says to turn it. */
export async function probeFootage(file: string): Promise<Footage> {
  if (!fs.existsSync(file)) throw new Error(`There is no footage at ${file}. Footage is never committed: put the recording there first.`);
  type Probe = {streams: Array<{width: number; height: number; side_data_list?: Array<{rotation?: number}>}>; format: {duration: string}};
  const probe = await ffprobeJson<Probe>(['-select_streams', 'v:0', '-show_entries', 'stream=width,height:stream_side_data=rotation:format=duration', file]);
  const stream = probe.streams[0];
  if (!stream) throw new Error(`${file} has no picture`);
  const turned = Math.abs(stream.side_data_list?.find((each) => each.rotation !== undefined)?.rotation ?? 0) % 180 === 90;
  return {file, width: turned ? stream.height : stream.width, height: turned ? stream.width : stream.height, seconds: Number(probe.format.duration)};
}

const even = (value: number): number => Math.round(value / 2) * 2;

/**
 * The part of the footage that fills a frame of `width`x`height`, around the centre asked for but never past an edge.
 * Its sides are multiples of what the enlarger takes, so that a shot shows exactly the same at both sizes. Where wall is
 * added `above` the footage, that many rows of it, `y` counts from the top of the wall.
 */
export function cropFor(footage: Pick<Footage, 'width' | 'height'>, framing: Framing, width = WIDTH, height = HEIGHT, step = ENLARGER_STEP): {w: number; h: number; x: number; y: number; above: number} {
  const aspect = width / height;
  const side = (value: number, whole: number): number => Math.min(Math.floor(whole / step), Math.round(value / step)) * step;
  const w = side(Math.min(footage.width, footage.height * aspect) / framing.zoom, footage.width);
  const h = side(Math.min(footage.height, w / aspect), footage.height);
  const above = even((framing.above ?? 0) * footage.height);
  const inside = (centre: number, size: number, whole: number, first = 0): number => even(Math.min(whole - size, Math.max(first, centre * whole - size / 2)));
  return {w, h, x: inside(framing.x, w, footage.width), y: inside(framing.y, h, footage.height, -above) + above, above};
}

/** Continues the wall `rows` upwards from the top edge of the footage, softened so that no speck of noise becomes a streak. */
const wall = (rows: number, id = 0): string =>
  rows === 0 ? '' : `split[edge${id}][all${id}];[edge${id}]crop=iw:4:0:0,scale=iw:${rows}:flags=bilinear,gblur=sigma=14:sigmaV=4[wall${id}];[wall${id}][all${id}]vstack,`;

/**
 * The correction every shot gets: a phone's compression noise smoothed before enlarging, the yellow of a bathroom lamp
 * taken out, a little light and contrast, and the edges the enlarging softened brought back. It is colour and light
 * only: nothing in the picture is redrawn.
 */
const CLEAN = 'hqdn3d=1.2:1.2:3:3';
const GRADE = 'eq=brightness=0.035:contrast=1.06:saturation=1.08,colorbalance=rm=-0.02:bm=0.05:rh=-0.02:bh=0.05';
const SHARPEN = 'unsharp=5:5:0.45:3:3:0';

const picture = (footage: Footage, framing: Framing, width: number, white = 'null', times = 1, id = 0): string => {
  const {w, h, x, y, above} = cropFor(footage, framing, width);
  // Coloured before it is enlarged: the same picture, for a quarter of the pixels.
  return `${CLEAN},${wall(above, id)}crop=${w}:${h}:${x}:${y},${white},${GRADE},scale=${width * times}:${HEIGHT * times}:flags=lanczos,${SHARPEN},setsar=1`;
};

/** What white is made to be in every shot, before the correction above: red and blue against green, and how bright. */
const WHITE = {red: 1.075, blue: 0.935, green: 200} as const;
const within = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

/** The gains that turn a shot's white into the common one. Held to a few percent: a picture without white is left alone. */
export function whiteGains([r, g, b]: readonly [number, number, number]): {red: number; green: number; blue: number} {
  if (g < 60) return {red: 1, green: 1, blue: 1};
  const level = within(WHITE.green / g, 0.95, 1.1);
  return {red: level * within(WHITE.red / (r / g), 0.9, 1.1), green: level, blue: level * within(WHITE.blue / (b / g), 0.9, 1.1)};
}

/** The colour of the brightest things in a frame that are not a reflection: a white door, a white dress. */
export function whiteOf(rgb: Uint8Array): [number, number, number] {
  const pixels = Array.from({length: Math.floor(rgb.length / 3)}, (_, i) => [rgb[i * 3]!, rgb[i * 3 + 1]!, rgb[i * 3 + 2]!] as const);
  const light = ([r, g, b]: readonly [number, number, number]): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;
  pixels.sort((a, b) => light(a) - light(b));
  const white = pixels.slice(Math.floor(pixels.length * 0.8), Math.ceil(pixels.length * 0.97));
  return [0, 1, 2].map((channel) => white.reduce((sum, pixel) => sum + pixel[channel]!, 0) / Math.max(1, white.length)) as [number, number, number];
}

/** A phone sets its white again and again while it records, so cuts jump from yellow to grey. This sets every shot to one. */
async function matchWhite(footage: Footage, from: number, to: number): Promise<string> {
  const seen = await Promise.all([from, (from + to) / 2].map(async (t) => whiteOf((await ffmpeg(['-ss', Math.min(footage.seconds - 0.2, t).toFixed(3), '-i', footage.file, '-frames:v', '1', '-vf', 'scale=72:128', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'])).stdout)));
  const {red, green, blue} = whiteGains([0, 1, 2].map((channel) => (seen[0]![channel]! + seen[1]![channel]!) / 2) as [number, number, number]);
  return `colorchannelmixer=rr=${red.toFixed(4)}:gg=${green.toFixed(4)}:bb=${blue.toFixed(4)}`;
}
const ENCODE = ['-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '14', '-g', '10', '-pix_fmt', 'yuv420p', '-r', String(FPS), '-video_track_timescale', '15360', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709'];

/** Footage from one second to another, spread over exactly `frames` frames. The last frame is held if the footage ends. */
const played = (from: number, to: number, frames: number): string => {
  const seconds = Math.max(1, frames - 1) / FPS;
  const speed = Math.max(0.01, (to - from) / seconds);
  return `setpts=(PTS-STARTPTS)/${speed.toFixed(5)},fps=${FPS},tpad=stop_mode=clone:stop_duration=${(frames / FPS + 1).toFixed(2)},trim=end_frame=${frames},setpts=PTS-STARTPTS`;
};
const reads = (file: string, from: number, to: number): string[] => ['-ss', from.toFixed(3), '-t', Math.max(0.2, to - from + 0.2).toFixed(3), '-i', file];

/** A shot at twice the size, its footage enlarged by src/footage/enlarge.py. The same crop, white and colour as at the usual size. */
async function cutLarge(footage: Footage, shot: Shot, output: string): Promise<void> {
  // Half a second of tape running back, under its own stripes: no finer detail would be seen.
  if (shot.backwards) return cutBackwards(footage, shot, output, 2);
  const parts = [{...shot}, ...(shot.beside ? [{...shot.beside, to: Math.min(footage.seconds, shot.beside.to ?? shot.beside.from + (shot.frames - 1) / FPS)}] : [])];
  const width = WIDTH / parts.length;
  const files = parts.map((_, i) => `${output}.${i}.mp4`);
  try {
    for (const [i, part] of parts.entries()) {
      const {w, h, x, y, above} = cropFor(footage, part, width);
      const white = await matchWhite(footage, part.from, part.to);
      const correct = `${CLEAN},${played(part.from, part.to, shot.frames)},${wall(above)}crop=${w}:${h}:${x}:${y},${white},${GRADE}`;
      const decode = [...reads(footage.file, part.from, part.to), '-vf', correct, '-frames:v', String(shot.frames)];
      const encode = ['-vf', `scale=${width * 2}:${HEIGHT * 2}:flags=lanczos,setsar=1`, '-frames:v', String(shot.frames), ...ENCODE, files[i]!];
      await enlargeFrames(decode, {width: w, height: h}, encode);
    }
    if (files.length === 1) fs.renameSync(files[0]!, output);
    else await ffmpeg([...files.flatMap((file) => ['-i', file]), '-filter_complex', '[0:v][1:v]hstack[v]', '-map', '[v]', '-frames:v', String(shot.frames), ...ENCODE, output]);
  } finally {
    for (const file of files) fs.rmSync(file, {force: true});
  }
}

async function cutShot(footage: Footage, shot: Shot, output: string): Promise<void> {
  if (shot.backwards) return cutBackwards(footage, shot, output);
  if (shot.beside) {
    const end = Math.min(footage.seconds, shot.beside.to ?? shot.beside.from + (shot.frames - 1) / FPS);
    const [left, right] = await Promise.all([matchWhite(footage, shot.from, shot.to), matchWhite(footage, shot.beside.from, end)]);
    const graph =
      `[0:v]${played(shot.from, shot.to, shot.frames)},${picture(footage, shot, WIDTH / 2, left)}[l];` +
      `[1:v]${played(shot.beside.from, end, shot.frames)},${picture(footage, shot.beside, WIDTH / 2, right, 1, 1)}[r];[l][r]hstack[v]`;
    await ffmpeg([...reads(footage.file, shot.from, shot.to), ...reads(footage.file, shot.beside.from, end), '-filter_complex', graph, '-map', '[v]', '-frames:v', String(shot.frames), ...ENCODE, output]);
    return;
  }
  const white = await matchWhite(footage, shot.from, shot.to);
  await ffmpeg([...reads(footage.file, shot.from, shot.to), '-vf', `${played(shot.from, shot.to, shot.frames)},${picture(footage, shot, WIDTH, white)}`, '-frames:v', String(shot.frames), ...ENCODE, output]);
}

/** A shot that runs back through the recording: its frames are fetched one by one, since they can be minutes apart. */
async function cutBackwards(footage: Footage, shot: Shot, output: string, times = 1): Promise<void> {
  const dir = `${output}.frames`;
  fs.mkdirSync(dir, {recursive: true});
  try {
    const at = (k: number): number => Math.min(footage.seconds - 0.1, Math.max(0, shot.from + ((shot.to - shot.from) * k) / Math.max(1, shot.frames - 1)));
    await inParallel(Array.from({length: shot.frames}, (_, k) => () => ffmpeg(['-ss', at(k).toFixed(3), '-i', footage.file, '-frames:v', '1', '-vf', picture(footage, shot, WIDTH, 'null', times), path.join(dir, `${String(k).padStart(4, '0')}.png`)])));
    await ffmpeg(['-framerate', String(FPS), '-i', path.join(dir, '%04d.png'), '-frames:v', String(shot.frames), ...ENCODE, output]);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
}

/** Four at a time: ffmpeg uses more than one core by itself. */
async function inParallel(jobs: Array<() => Promise<unknown>>, width = 4): Promise<void> {
  const queue = [...jobs];
  await Promise.all(Array.from({length: width}, async () => {
    for (let job = queue.shift(); job; job = queue.shift()) await job();
  }));
}

export async function framesIn(file: string): Promise<number> {
  const probe = await ffprobeJson<{streams: Array<{nb_read_packets: string}>}>(['-select_streams', 'v:0', '-count_packets', '-show_entries', 'stream=nb_read_packets', file]);
  return Number(probe.streams[0]?.nb_read_packets ?? 0);
}

/** Names what a shot shows: the same for the same footage, seconds and framing, at any size. */
export function shotKey(footage: Footage, {from, to, frames, x, y, zoom, above, backwards, beside}: Shot): string {
  const {size, mtimeMs} = fs.statSync(footage.file);
  return crypto.createHash('sha256').update(JSON.stringify([size, mtimeMs, {from, to, frames, x, y, zoom, above, backwards, beside}])).digest('hex');
}

/** Large shots are kept one by one, by everything they are made from: changing one of them makes only that one again. */
const LARGE_SHOTS = path.join(PATHS.root, '.cache', 'large-shots');

export type CutOptions = {
  /** 2 for 4K: twice as wide and as tall, with the footage enlarged. Minutes of work the first time. */
  times?: 1 | 2;
  onStage?: (text: string) => void;
};

/**
 * Every shot, cut and joined. Fails rather than return a picture that is a frame off, which every later cut would be too.
 * Nothing is cut again when the shots, the footage and the way they are corrected are what `output` was made from.
 */
export async function cutPicture(footage: Footage, shots: readonly Shot[], output: string, {times = 1, onStage}: CutOptions = {}): Promise<void> {
  const {size, mtimeMs} = fs.statSync(footage.file);
  const recipe = [size, mtimeMs, CLEAN, GRADE, SHARPEN, WHITE, ENCODE, ...(times === 2 ? [ENLARGED, enlargerKey()] : [])];
  const keyOf = (what: unknown): string => crypto.createHash('sha256').update(JSON.stringify([...recipe, what])).digest('hex');
  const key = keyOf(shots);
  const keyFile = `${output}.key`;
  if (fs.existsSync(output) && fs.existsSync(keyFile) && fs.readFileSync(keyFile, 'utf8') === key) return;
  fs.rmSync(keyFile, {force: true});
  const dir = `${output}.shots`;
  fs.rmSync(dir, {recursive: true, force: true});
  fs.mkdirSync(dir, {recursive: true});
  try {
    const files = shots.map((_, i) => path.join(dir, `${String(i).padStart(3, '0')}.mp4`));
    if (times === 1) await inParallel(shots.map((shot, i) => () => cutShot(footage, shot, files[i]!)));
    else {
      await prepareEnlarger(onStage);
      fs.mkdirSync(LARGE_SHOTS, {recursive: true});
      // One after another: each uses the whole processor.
      for (const [i, shot] of shots.entries()) {
        const {from, to, frames, x, y, zoom, above, backwards, beside} = shot;
        const kept = path.join(LARGE_SHOTS, `${keyOf({from, to, frames, x, y, zoom, above, backwards, beside}).slice(0, 32)}.mp4`);
        if (!fs.existsSync(kept)) {
          onStage?.(`enlarge: shot ${i + 1} of ${shots.length}, ${frames} frames`);
          await cutLarge(footage, shot, `${kept}.part.mp4`);
          fs.renameSync(`${kept}.part.mp4`, kept);
        }
        files[i] = kept;
      }
    }
    for (const [i, shot] of shots.entries()) {
      const found = await framesIn(files[i]!);
      if (found !== shot.frames) throw new Error(`The shot at ${shot.from} s was cut to ${found} frames; ${shot.frames} were planned`);
    }
    const list = path.join(dir, 'list.txt');
    fs.writeFileSync(list, files.map((file) => `file '${path.resolve(file).replaceAll("'", "'\\''")}'`).join('\n'));
    await ffmpeg(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', output]);
    fs.writeFileSync(keyFile, key);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
}
