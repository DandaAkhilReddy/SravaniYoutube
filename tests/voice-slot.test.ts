import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {loadConfig} from '../src/pipeline/config';
import {PATHS} from '../src/pipeline/paths';
import {VOICE_NOT_SET, requireVoice} from '../src/voice-slot';

const voices = (en: string, te: string, hi: string) => ({voice: {...loadConfig().voice, voices: {en: {id: en, name: 'a'}, te: {id: te, name: 'b'}, hi: {id: hi, name: 'c'}}}});

describe('the voice slot', () => {
  it('stops a voiced run while the language has no voice', () => {
    expect(() => requireVoice(voices(VOICE_NOT_SET, VOICE_NOT_SET, VOICE_NOT_SET), ['en'])).toThrow(/No voice is set for English.*nothing was spent/s);
  });

  it('asks only about the languages being made', () => {
    const config = voices('a-real-id', VOICE_NOT_SET, VOICE_NOT_SET);
    expect(() => requireVoice(config, ['en'])).not.toThrow();
    expect(() => requireVoice(config, ['en', 'te'])).toThrow(/No voice is set for Telugu/);
  });

  it('is written in config/channel.json exactly as the guard reads it, or holds a voice', () => {
    // A placeholder spelled another way would pass the guard and be sent to ElevenLabs as a voice.
    for (const voice of Object.values(loadConfig().voice.voices)) expect(voice.id === VOICE_NOT_SET || /^[A-Za-z0-9]{20}$/.test(voice.id)).toBe(true);
  });

  it('stops `produce` itself before it writes or sends anything', () => {
    // The real command, in a copy of the project whose voice is not set, with a key that no request may ever carry.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-slot-'));
    try {
      for (const entry of ['src', 'content', 'package.json', 'tsconfig.json']) fs.cpSync(path.join(PATHS.root, entry), path.join(root, entry), {recursive: true});
      fs.symlinkSync(path.join(PATHS.root, 'node_modules'), path.join(root, 'node_modules'));
      const config = JSON.parse(fs.readFileSync(PATHS.config, 'utf8'));
      config.voice.voices.en = {id: VOICE_NOT_SET, name: 'Not set yet'};
      fs.mkdirSync(path.join(root, 'config'));
      fs.writeFileSync(path.join(root, 'config', 'channel.json'), JSON.stringify(config));
      const run = () => execFileSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'produce', 'load-balancing', '-l', 'en'], {cwd: root, stdio: 'pipe', env: {...process.env, ELEVENLABS_API_KEY: 'not-a-key'}});
      expect(run).toThrow(/No voice is set for English/);
      expect(fs.existsSync(path.join(root, 'out'))).toBe(false);
      expect(fs.existsSync(path.join(root, '.cache'))).toBe(false);
    } finally {
      fs.rmSync(root, {recursive: true, force: true});
    }
  });
});
