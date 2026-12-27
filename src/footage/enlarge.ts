/**
 * Footage enlarged three times for a 4K reel, by the small network in enlarge.py. It runs on the processor, about a second
 * for each frame, in a Python environment of its own under .cache/enlarger that is made the first time.
 */
import {spawn, type ChildProcess} from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {pipeline} from 'node:stream/promises';
import {FFMPEG, run} from '../audio/ffmpeg';
import {FPS} from '../core/constants';
import {PATHS} from '../pipeline/paths';

export const HOME = path.join(PATHS.root, '.cache', 'enlarger');
const SCRIPT = path.join(PATHS.root, 'src', 'footage', 'enlarge.py');
const VENV = path.join(HOME, 'venv');
export const PYTHON = process.platform === 'win32' ? path.join(VENV, 'Scripts', 'python.exe') : path.join(VENV, 'bin', 'python');
/** Installed without what they ask for besides: openvino works with numpy alone, and one of its other parts reports use to its maker. */
const PACKAGES = ['numpy==2.5.5', 'openvino==2026.5.1'];
const WEIGHTS: Fetched[] = [
  {url: 'https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesr-general-x4v3.pth', sha256: '8dc7edb9ac80ccdc30c3a5dca6616509367f05fbc184ad95b731f05bece96292'},
  {url: 'https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesr-general-wdn-x4v3.pth', sha256: '1641f8c4464b9f097c9fdda5589273713f67cf59f3d909e0bd688f0cee269dca'},
];
/** How much larger a frame comes out than it went in. The same as TIMES in enlarge.py. */
export const ENLARGED = 3;
/** Both sides of a frame that goes in are a multiple of this. */
export const ENLARGER_STEP = 4;

const sha256 = (data: Buffer): string => crypto.createHash('sha256').update(data).digest('hex');

/** What the enlarged picture depends on besides the frames: another network or another way to use it makes other pictures. */
export const enlargerKey = (): string => sha256(Buffer.from([sha256(fs.readFileSync(SCRIPT)), ...PACKAGES, ...WEIGHTS.map((file) => file.sha256)].join()));

/** A file that is fetched when it is first needed, and used only while it is the one it was when this was written. */
export type Fetched = {url: string; sha256: string};

export async function getFile({url, sha256: expected}: Fetched): Promise<string> {
  const file = path.join(HOME, path.basename(url));
  if (fs.existsSync(file) && sha256(fs.readFileSync(file)) === expected) return file;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  const data = Buffer.from(await response.arrayBuffer());
  if (sha256(data) !== expected) throw new Error(`${url} is not the file it was when this was written, so it is not used`);
  fs.mkdirSync(HOME, {recursive: true});
  fs.writeFileSync(file, data);
  return file;
}

/** Makes the Python environment the two networks run in. Does nothing when it is there. */
export async function preparePython(onStage?: (text: string) => void): Promise<void> {
  const ready = path.join(VENV, 'ready.txt');
  if (fs.existsSync(ready) && fs.readFileSync(ready, 'utf8') === PACKAGES.join()) return;
  onStage?.('getting Python ready for the picture: about 60 MB, once');
  fs.rmSync(VENV, {recursive: true, force: true});
  fs.mkdirSync(HOME, {recursive: true});
  const python = process.env.YTS_PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3');
  await run(python, ['-m', 'venv', VENV]).catch((error: Error) => {
    throw new Error(`A title behind a person, or 4K, needs Python 3.10 or newer, and "${python} -m venv" failed: ${error.message}`);
  });
  await run(PYTHON, ['-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', '--no-deps', ...PACKAGES]);
  fs.writeFileSync(ready, PACKAGES.join());
}

/** Gets the enlarger ready: does nothing when it already is. */
export async function prepareEnlarger(onStage?: (text: string) => void): Promise<void> {
  await preparePython(onStage);
  for (const file of WEIGHTS) await getFile(file);
}

/** Waits for programs that feed each other. When one fails the others are stopped, and what it said is the error. */
export async function finished(all: ReadonlyArray<readonly [string, ChildProcess]>, pipes: ReadonlyArray<Promise<unknown>>): Promise<void> {
  const ended = all.map(([what, child]) => new Promise<void>((resolve, reject) => {
    let said = '';
    child.stderr!.on('data', (chunk: Buffer) => (said = (said + chunk.toString('utf8')).slice(-2000)));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${what} failed (${code}): ${said.trim()}`))));
  }));
  // A program that fails breaks the pipes of the others as well. Its own words are the ones worth reading.
  const piped = Promise.allSettled(pipes);
  try {
    await Promise.all(ended);
    await piped;
  } finally {
    for (const [, child] of all) if (child.exitCode === null) child.kill('SIGKILL');
    await Promise.allSettled(ended);
  }
}

/**
 * Reads frames with one FFmpeg command, enlarges each, and writes them with another: `decode` is that command up to its
 * output, `encode` the other one after its input.
 */
export async function enlargeFrames(decode: string[], size: {width: number; height: number}, encode: string[]): Promise<void> {
  const quiet = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y'];
  const reader = spawn(FFMPEG, [...quiet, ...decode, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], {stdio: ['ignore', 'pipe', 'pipe']});
  const enlarger = spawn(PYTHON, ['-I', SCRIPT, HOME, String(size.width), String(size.height)], {stdio: ['pipe', 'pipe', 'pipe']});
  const writer = spawn(FFMPEG, [...quiet, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-video_size', `${size.width * ENLARGED}x${size.height * ENLARGED}`, '-framerate', String(FPS), '-i', '-', ...encode], {stdio: ['pipe', 'ignore', 'pipe']});
  await finished([['reading the footage', reader], ['enlarging', enlarger], ['writing the picture', writer]], [pipeline(reader.stdout, enlarger.stdin), pipeline(enlarger.stdout, writer.stdin)]);
}
