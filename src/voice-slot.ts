/**
 * The channel's voice, before there is one.
 *
 * config/channel.json has to name a voice for every language, so until the owner gives the ElevenLabs voice id it holds
 * this placeholder. A voiced run stops on it before it makes or pays for anything; previews (`--silent`) never need it.
 */
import {LANGUAGE_INFO, type Language} from './core/languages';
import type {Config} from './pipeline/config';

export const VOICE_NOT_SET = 'VOICE_ID_NOT_SET';

/** Throws, naming the languages, when one of them still has the placeholder instead of a voice. */
export function requireVoice(config: Pick<Config, 'voice'>, languages: readonly Language[]): void {
  const missing = languages.filter((language) => config.voice.voices[language].id === VOICE_NOT_SET);
  if (missing.length === 0) return;
  throw new Error(
    `No voice is set for ${missing.map((language) => LANGUAGE_INFO[language].name).join(', ')}, so nothing was recorded and nothing was spent.\n` +
      `  Put the ElevenLabs voice id in config/channel.json, under voice.voices.${missing[0]}.id. For a free preview without a voice, add --silent.`,
  );
}
