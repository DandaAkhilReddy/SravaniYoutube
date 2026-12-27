/**
 * Where the person is in the shots that have a title behind them (matte.py), a PNG for each frame. The footage itself is
 * not changed by it: the title is drawn over the picture, and the person is drawn again over the title.
 */
import {spawn} from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {pipeline} from 'node:stream/promises';
import {FFMPEG} from '../audio/ffmpeg';
import {FPS, HEIGHT, WIDTH} from '../core/constants';
import {PATHS} from '../pipeline/paths';
import {matteName} from './timeline';
import {finished, getFile, HOME, preparePython, PYTHON, type Fetched} from './enlarge';

const SCRIPT = path.join(PATHS.root, 'src', 'footage', 'matte.py');
const KEPT = path.join(PATHS.root, '.cache', 'mattes');
/** Made another way, they are other mattes: count this up when matte.py changes what comes out of it. */
const VERSION = 'v3';
const MODEL: Fetched = {url: 'https://github.com/PeterL1n/RobustVideoMatting/releases/download/v1.0.0/rvm_mobilenetv3_fp32.onnx', sha256: '88d4531297118f595bf2fd60f6f566aec2e559393802d1f436c380f0cbbd2828'};

/** `key` names what the shot shows, whatever the size of the picture it is read from (`shotKey` in cut.ts). `moving`: the person crosses the frame. */
export type MatteShot = {at: number; frames: number; key: string; moving: boolean};

/** Makes the mattes of these shots of a cut picture, and puts them in `served`. Those made before are used again. */
export async function cutOut(picture: string, shots: readonly MatteShot[], served: string, onStage?: (text: string) => void): Promise<void> {
  const folder = path.join(served, 'matte');
  fs.rmSync(folder, {recursive: true, force: true});
  fs.mkdirSync(folder, {recursive: true});
  if (shots.length === 0) return;
  await preparePython(onStage);
  const model = await getFile(MODEL);
  for (const [i, shot] of shots.entries()) {
    const kept = path.join(KEPT, crypto.createHash('sha256').update(VERSION + MODEL.sha256 + shot.key + (shot.moving ? 'moving' : '')).digest('hex').slice(0, 32));
    if (!fs.existsSync(kept)) {
      onStage?.(`cut out: shot ${i + 1} of ${shots.length}, ${shot.frames} frames`);
      const part = `${kept}.part`;
      fs.rmSync(part, {recursive: true, force: true});
      fs.mkdirSync(part, {recursive: true});
      const reader = spawn(FFMPEG, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-ss', Math.max(0, (shot.at - 0.5) / FPS).toFixed(4), '-i', picture, '-frames:v', String(shot.frames), '-vf', `scale=${WIDTH}:${HEIGHT}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], {stdio: ['ignore', 'pipe', 'pipe']});
      const matting = spawn(PYTHON, ['-I', SCRIPT, model, String(WIDTH), String(HEIGHT), part, ...(shot.moving ? ['moving'] : [])], {stdio: ['pipe', 'ignore', 'pipe']});
      await finished([['reading the picture', reader], ['cutting out the person', matting]], [pipeline(reader.stdout, matting.stdin)]);
      const made = fs.readdirSync(part).length;
      if (made !== shot.frames) throw new Error(`The shot at frame ${shot.at} has ${shot.frames} frames, and ${made} were cut out`);
      fs.renameSync(part, kept);
    }
    for (let k = 0; k < shot.frames; k++) fs.copyFileSync(path.join(kept, `${String(k).padStart(4, '0')}.png`), path.join(served, matteName(shot.at + k)));
  }
}
