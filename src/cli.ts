/**
 * Command line for making videos.
 *
 *   npm run yts -- <command> [options]
 *
 * The video half of the Youtubeshorts_Automation command line, with the same command names and options. It has no
 * command that uploads, publishes, schedules or approves anything, and the code that could is not in this repository.
 *
 * Only `produce` without --silent or --cached spends ElevenLabs credits.
 *
 * Heavy modules are imported inside each command so that `--help` and the cheap commands start instantly.
 */
import fs from 'node:fs';
import path from 'node:path';
import {Command, InvalidArgumentError} from 'commander';
import {ensureProxyAwareNode} from './bootstrap';
import {TEMPLATE_IDS, type TemplateId} from './core/brand';
import {FORMAT_IDS, VIDEO_FORMAT_IDS, isFormatId, isVideoFormatId, type FormatId, type VideoFormatId} from './core/format';
import {LANGUAGES, isLanguage, type Language} from './core/languages';
import {requireVoice} from './voice-slot';

ensureProxyAwareNode();
if (fs.existsSync('.env')) process.loadEnvFile('.env');
// In a Claude Code cloud session the proxy adds the real key to each request. The client only needs some value to start.
if (process.env.CLAUDE_CODE_REMOTE === 'true') process.env.ELEVENLABS_API_KEY ||= 'proxy-injected';

const parseLanguage = (value: string): Language => {
  if (!isLanguage(value)) throw new InvalidArgumentError(`Use one of: ${LANGUAGES.join(', ')}`);
  return value;
};
const collectLanguages = (value: string, previous: Language[]): Language[] => [...previous, ...value.split(',').map(parseLanguage)];
const parseTemplate = (value: string): TemplateId => {
  const found = TEMPLATE_IDS.find((id) => id === value);
  if (!found) throw new InvalidArgumentError(`Unknown template "${value}". Use one of: ${TEMPLATE_IDS.join(', ')}`);
  return found;
};
const parseTemplates = (value: string): TemplateId[] => value.split(',').map((part) => parseTemplate(part.trim()));
const parseFormat = (value: string): FormatId => {
  if (!isFormatId(value)) throw new InvalidArgumentError(`Unknown format "${value}". Use one of: ${FORMAT_IDS.join(', ')}`);
  return value;
};
const parseVideoFormat = (value: string): VideoFormatId => {
  if (!isVideoFormatId(value)) throw new InvalidArgumentError(`Unknown format "${value}". Use one of: ${VIDEO_FORMAT_IDS.join(', ')}`);
  return value;
};
const parseTopics = (value: string): string[] => value.split(',').map((part) => part.trim()).filter(Boolean);
const FORMAT_HELP = 'which of a topic\'s storyboards: short59 (content/storyboards, the default) or short3, the 3-minute Short (content/shorts3)';
const parseFrames = (value: string): number[] => value.split(',').map((part) => {
  const frame = Number(part);
  if (!Number.isInteger(frame) || frame < 0) throw new InvalidArgumentError(`"${part}" is not a frame number`);
  return frame;
});
const parseFrameCount = (value: string): number => {
  const frames = Number(value);
  if (!Number.isInteger(frames) || frames <= 0) throw new InvalidArgumentError(`"${value}" is not a number of frames`);
  return frames;
};
/** A whole number: commander hands the next argument to this option whatever it is, so `--concurrency --silent` must not pass. */
const parseConcurrency = (value: string): number => {
  const frames = Number(value);
  if (!Number.isInteger(frames) || frames <= 0) throw new InvalidArgumentError(`"${value}" is not a number of frames rendered in parallel`);
  return frames;
};
/** Says how far a render is, once every ten percent. */
const progress = (label: string): ((fraction: number) => void) => {
  let last = -10;
  return (fraction) => {
    const percent = Math.floor(fraction * 100);
    if (percent < last + 10) return;
    last = percent;
    console.log(`[${label}] render ${percent}%`);
  };
};

const program = new Command();
program.name('yts').description('Make videos: storyboard, voice, animation, mix, verification').showHelpAfterError();

program
  .command('validate')
  .description('Check storyboards for schema errors, broken references, layout that does not fit, missing cues, narration length and missing languages')
  .argument('[topic...]', 'topic ids (default: every storyboard in content/storyboards, or with --format short3, in content/shorts3)')
  .option('--format <format>', FORMAT_HELP, parseFormat, 'short59')
  .action(async (topics: string[], options: {format: FormatId}) => {
    const {formatIssues} = await import('./core/validate');
    const {LANGUAGE_INFO} = await import('./core/languages');
    const {loadConfig} = await import('./pipeline/config');
    const {inspectStoryboard, publishedNarrations} = await import('./pipeline/inspect');
    const {storyboardDir, storyboardPath} = await import('./pipeline/paths');
    const {voicedAlready} = await import('./pipeline/produce');
    const {withPersonaProblems} = await import('./tts/persona');
    const config = loadConfig();
    // A folder is not there until its first storyboard is written.
    const folder = storyboardDir(options.format);
    const ids = topics.length > 0 ? topics : fs.existsSync(folder) ? fs.readdirSync(folder).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, '')).sort() : [];
    if (ids.length === 0) console.log(`No storyboards in ${path.relative(process.cwd(), folder)}.`);
    // A narration recorded already is held to its take, which says itself how long its video plays, not to the estimate.
    const voiced = voicedAlready([], 'silent', config);
    let failed = 0;
    for (const id of ids) {
      const file = storyboardPath(id, options.format);
      if (!fs.existsSync(file)) {
        console.log(`FAIL ${id}: no storyboard at ${path.relative(process.cwd(), file)}`);
        failed++;
        continue;
      }
      const inspection = inspectStoryboard(JSON.parse(fs.readFileSync(file, 'utf8')), config.languages, {voiced, ...(options.format !== 'short59' ? {format: options.format} : {})});
      const result = withPersonaProblems(inspection, config, publishedNarrations());
      console.log(`${result.ok ? 'ok  ' : 'FAIL'} ${id}`);
      if (result.issues.length > 0) console.log(formatIssues(result.issues).replace(/^/gm, '     '));
      if (result.missingLanguages.length > 0) console.log(`     NOTE no ${result.missingLanguages.map((language) => LANGUAGE_INFO[language].name).join(', ')} narration: only the languages it has can be produced.`);
      if (!result.ok) failed++;
    }
    if (failed > 0) process.exitCode = 1;
  });

program
  .command('stills')
  .description('Render preview frames of a storyboard (free: uses the timing of the recorded voice take when the narration still matches it, otherwise an estimate)')
  .argument('<topic>', 'topic id')
  .option('-l, --language <code>', 'en, hi or te', parseLanguage, 'en')
  .option('-f, --frames <list>', 'comma-separated frame numbers (default: the middle of each scene)', parseFrames)
  .option('-t, --template <name>', `draw them in this template instead of the channel's: ${TEMPLATE_IDS.join(', ')}`, parseTemplate)
  .option('--captions', 'draw them with burned-in captions, whatever the channel says')
  .option('--format <format>', FORMAT_HELP, parseFormat, 'short59')
  .option('--sheet', 'draw contact sheets instead: the frames tiled 4 by 3 to a picture, each with its scene, its cue and its frame number, in out/<topic>/<lang>/sheets. Without --frames, one frame 12 frames after every cue')
  .action(async (topic: string, options: {language: Language; frames?: number[]; template?: TemplateId; captions?: boolean; format: FormatId; sheet?: boolean}) => {
    const {loadConfig} = await import('./pipeline/config');
    const {stills} = await import('./pipeline/stills');
    const {renderSheets, renderStills} = await import('./render/render');
    const {episodeOf} = await import('./pipeline/topics');
    const files = await stills(topic, options, loadConfig(), episodeOf(topic, options.format), {renderStills, renderSheets, log: (line) => console.log(line)});
    for (const file of files) console.log(path.relative(process.cwd(), file));
  });

program
  .command('produce')
  .description('Make the finished video of a topic: voice, animation, mix, verification. SPENDS ElevenLabs credits unless --silent or --cached')
  .argument('<topic>', 'topic id')
  .option('-l, --language <code>', 'language to produce; repeat or comma-separate (default: all in config)', collectLanguages, [])
  .option('--silent', 'skip the voice-over: free, for checking visuals only. Writes a preview to out/<topic>/<lang>/preview/ and leaves the narrated video alone')
  .option('--cached', 'reuse the voice take already recorded for this narration and fail if there is none: free, for re-rendering')
  .option('--concurrency <n>', 'frames rendered in parallel', parseConcurrency)
  .option('--format <format>', `${FORMAT_HELP}. A 3-minute Short is as long as its narration (150 to 179 s) and lands in out/<topic>/<lang>/short3/`, parseFormat, 'short59')
  .action(async (topic: string, options: {language: Language[]; silent?: boolean; cached?: boolean; concurrency?: number; format: FormatId}) => {
    if (options.silent && options.cached) throw new Error('Use either --silent or --cached, not both');
    const {loadConfig} = await import('./pipeline/config');
    const {produceShort} = await import('./pipeline/produce');
    const {episodeOf} = await import('./pipeline/topics');
    const {formatReport} = await import('./render/verify');
    const config = loadConfig();
    const languages = options.language.length > 0 ? options.language : config.languages;
    const voice = options.silent ? 'silent' : options.cached ? 'cached' : 'tts';
    // Asked before anything is made or paid for.
    if (voice !== 'silent') requireVoice(config, languages);
    const episode = episodeOf(topic, options.format);
    // One language failing must not leave the others unmade: each is attempted, and the outcome of every one is listed at the end.
    const outcomes: string[] = [];
    let failures = 0;
    for (const language of languages) {
      const started = Date.now();
      try {
        const result = await produceShort({
          topicId: topic,
          language,
          config,
          episode,
          voice,
          ...(options.format !== 'short59' ? {format: options.format} : {}),
          concurrency: options.concurrency ?? null,
          onStage: (stage) => console.log(`[${language}] ${stage}`),
          onRenderProgress: progress(language),
        });
        console.log(formatReport(result.verify));
        if (result.narration) {
          const n = result.narration;
          console.log(
            `[${language}] voice ${n.voice} (${n.model}): ${n.characters} chars, ${n.rawSpeechSeconds.toFixed(1)} s of speech, ${n.charsPerSecond.toFixed(1)} chars/s, ` +
              `fitted x${n.tempo.toFixed(3)}, ends at ${n.voiceEndSeconds.toFixed(1)} s, ${n.cached ? 'cached take (0 credits)' : `${n.creditsCharged ?? '?'} credits`}`,
          );
        }
        if (result.mix) console.log(`[${language}] mix ${result.mix.integratedLufs} LUFS, true peak ${result.mix.truePeakDb} dBFS (${result.mix.normalization})`);
        for (const warning of result.warnings) console.log(`[${language}] warning: ${warning}`);
        const file = path.relative(process.cwd(), result.video);
        console.log(`[${language}] done in ${((Date.now() - started) / 1000).toFixed(0)} s -> ${file}`);
        outcomes.push(`[${language}] ${voice === 'silent' ? 'preview without a voice' : 'ok'}: ${file}`);
      } catch (error) {
        failures++;
        const text = error instanceof Error ? error.message : String(error);
        console.error(`[${language}] FAILED: ${text}`);
        outcomes.push(`[${language}] FAILED: ${text.split('\n')[0]}`);
      }
    }
    if (languages.length > 1 || failures > 0) {
      console.log(`Summary: ${languages.length - failures} of ${languages.length} made`);
      for (const outcome of outcomes) console.log(`  ${outcome}`);
    }
    if (failures > 0) process.exitCode = 1;
  });

program
  .command('templates')
  .description('Render one video in every template, to choose the look of the channel by (free: uses the recorded voice take, or no voice when there is none)')
  .argument('<topic>', 'topic id')
  .option('-l, --language <code>', 'en, hi or te', parseLanguage, 'en')
  .option('--only <names>', `comma-separated templates (default: all): ${TEMPLATE_IDS.join(', ')}`, parseTemplates)
  .option('--silent', 'render without a voice even when a take is recorded')
  .option('--captions', 'burn captions into the samples, to see them before switching them on; they go to templates/<name>-captions/')
  .option('--concurrency <n>', 'frames rendered in parallel', parseConcurrency)
  .action(async (topic: string, options: {language: Language; only?: TemplateId[]; silent?: boolean; captions?: boolean; concurrency?: number}) => {
    const {loadConfig} = await import('./pipeline/config');
    const {produceShort} = await import('./pipeline/produce');
    const {episodeOf} = await import('./pipeline/topics');
    const {IncompleteTakeError} = await import('./tts/narrate');
    const {TEMPLATES} = await import('./video/templates');
    const config = loadConfig();
    const made: string[] = [];
    let voice: 'cached' | 'silent' = options.silent ? 'silent' : 'cached';
    for (const template of options.only ?? TEMPLATE_IDS) {
      const started = Date.now();
      const run = (mode: 'cached' | 'silent') =>
        produceShort({
          topicId: topic,
          language: options.language,
          config,
          episode: episodeOf(topic),
          voice: mode,
          sample: template,
          captions: options.captions === true,
          concurrency: options.concurrency ?? null,
        });
      let result;
      try {
        result = await run(voice);
      } catch (error) {
        // No take recorded for this narration: the samples are made without a voice rather than paying for one.
        if (!(error instanceof IncompleteTakeError) || voice === 'silent') throw error;
        console.log(`No recorded voice take for "${topic}" in ${options.language}: rendering the samples without a voice.`);
        voice = 'silent';
        result = await run(voice);
      }
      const file = path.relative(process.cwd(), result.video);
      console.log(`[${template}] ${TEMPLATES[template].title} in ${((Date.now() - started) / 1000).toFixed(0)} s -> ${file}`);
      made.push(`  ${template.padEnd(10)} ${TEMPLATES[template].about}\n             ${file}`);
    }
    console.log(`Samples ${voice === 'cached' ? 'with the recorded voice' : 'without a voice'}. The channel uses "${config.brand.template}".`);
    for (const line of made) console.log(line);
    console.log('To choose one, set "template" under "brand" in config/channel.json.');
  });

program
  .command('verify')
  .description('Check that a video file is exactly 59.000 s, 1080x1920, 30 fps with a full audio track')
  .argument('<file>', 'path to an MP4')
  .option('--quick', 'skip decoding the whole file and measuring loudness')
  .option('--format <format>', 'the format the file is held to: short59 (the default), short3, a 3-minute Short of 150 to 179 s, or lesson, a 1920x1080 long video', parseVideoFormat, 'short59')
  .option('--frames <n>', 'with --format short3 or lesson: the frames planned for this video, which it must have exactly; left out, "frames" of the report.json beside the file', parseFrameCount)
  .action(async (file: string, options: {quick?: boolean; format: VideoFormatId; frames?: number}) => {
    if (options.format === 'short59' && options.frames !== undefined) throw new Error('--frames goes with --format short3 or lesson. A 59-second Short always has 1770 frames.');
    const {formatReport, plannedFramesBeside, verifyShort} = await import('./render/verify');
    const recorded = options.format !== 'short59' && options.frames === undefined ? plannedFramesBeside(file, options.format) : null;
    const frames = options.frames ?? recorded ?? undefined;
    const report = await verifyShort(file, options.format === 'short59' ? {deep: !options.quick} : {deep: !options.quick, format: options.format, ...(frames !== undefined ? {frames} : {})});
    console.log(formatReport(report));
    if (recorded !== null) console.log(`Held to the ${recorded} frames planned in the report.json beside it.`);
    else if (options.format !== 'short59' && frames === undefined) console.log('The number of frames was NOT checked against a plan: there is no report.json of this format beside the file. Pass --frames <n>.');
    if (!report.ok) process.exitCode = 1;
  });

program
  .command('lesson')
  .description('Make a long widescreen video (1920x1080) of three 3-minute Shorts, from the takes they were recorded with. Free: it never records a voice, and refuses when a chapter has no take')
  .argument('<lesson>', 'lesson id from content/lessons.json')
  .option('-l, --language <code>', 'en, hi or te', parseLanguage, 'en')
  .option('--silent', 'a free preview without a voice, timed from the text, in out/lessons/<lesson>/preview/')
  .option('--topics <ids>', "make it of these 3-minute Shorts instead of the lesson's own, in this order: topic ids, or storyboard files", parseTopics)
  .option('-f, --frames <list>', 'only draw these frames of it as pictures, into its stills folder (free; no sound, no video)', parseFrames)
  .option('--concurrency <n>', 'frames rendered in parallel', parseConcurrency)
  .action(async (lessonId: string, options: {language: Language; silent?: boolean; topics?: string[]; frames?: number[]; concurrency?: number}) => {
    const {loadConfig} = await import('./pipeline/config');
    const {produceLesson} = await import('./pipeline/lesson');
    const {formatReport} = await import('./render/verify');
    const started = Date.now();
    const result = await produceLesson({
      lessonId,
      language: options.language,
      config: loadConfig(),
      voice: options.silent ? 'silent' : 'cached',
      ...(options.topics ? {topics: options.topics} : {}),
      ...(options.frames ? {frames: options.frames} : {}),
      concurrency: options.concurrency ?? null,
      onStage: (stage) => console.log(`[lesson] ${stage}`),
      onRenderProgress: progress('lesson'),
    });
    for (const warning of result.warnings) console.log(`[lesson] warning: ${warning}`);
    for (const file of result.stills) console.log(path.relative(process.cwd(), file));
    console.log(path.relative(process.cwd(), result.thumbnail));
    if (result.report) {
      console.log(formatReport(result.report.verify));
      console.log(`[lesson] ${result.plan.length.frames} frames, ${result.plan.length.seconds.toFixed(1)} s, done in ${((Date.now() - started) / 1000).toFixed(0)} s`);
      for (const file of [result.video, result.captions, result.post]) if (file) console.log(path.relative(process.cwd(), file));
    }
  });

program
  .command('reel')
  .description('Make a video cut from camera footage, from its plan in content/reels/<name>.json. SPENDS ElevenLabs credits unless --silent or --cached')
  .argument('<name>', 'the plan, without .json')
  .option('--silent', 'a free preview: the edit with its captions and beat, without a voice, in out/reels/<name>/preview/')
  .option('--cached', 'use the voice already recorded for these words and fail if there is none: free, for editing again')
  .option('--no-voice', 'with --cached: timed to the recorded voice but without it, for a voiceover added later, with its script')
  .option('--music <name>', "one of the plan's composed tracks, when it is not to be the first")
  .option('--no-sound', 'with --cached or --silent: only the picture, in a file with no sound track, at a size a phone opens')
  .option('--4k', 'in 2160x3840 as well, from footage that is enlarged for it: about 40 minutes the first time, and then only for shots that changed')
  .option('-f, --frames <list>', 'only draw these frames, as pictures', parseFrames)
  .action(async (name: string, options: {silent?: boolean; cached?: boolean; voice: boolean; sound: boolean; music?: string; '4k'?: boolean; frames?: number[]}) => {
    if (!options.voice && !options.cached) throw new Error('--no-voice follows a voice that is recorded already: add --cached');
    if (!options.sound && !options.cached && !options.silent) throw new Error('--no-sound never pays for a voice: add --cached, to cut to the recorded one, or --silent');
    if (!options.sound && options.music) throw new Error('--no-sound has no music: leave --music out');
    if (options.silent && options.cached) throw new Error('Use either --silent or --cached, not both');
    const {loadConfig} = await import('./pipeline/config');
    const {loadReel, makeReel} = await import('./footage/make');
    const config = loadConfig();
    const voice = options.silent ? 'silent' : options.cached ? 'cached' : 'tts';
    if (voice !== 'silent') requireVoice(config, [loadReel(name).language]);
    if (voice === 'tts' && options.frames) throw new Error('Pictures never pay for a voice: add --silent or --cached');
    const started = Date.now();
    const result = await makeReel({name, voice, config, large: options['4k'] === true, unvoiced: !options.voice, soundless: !options.sound, ...(options.music ? {music: options.music} : {}), ...(options.frames ? {frames: options.frames} : {}), onStage: (stage) => console.log(`[reel] ${stage}`), onProgress: progress('reel')});
    for (const check of result.checks) console.log(`  ok   ${check}`);
    if (result.credits !== null) console.log(`[reel] the voice cost ${result.credits} credits`);
    for (const file of [...result.stills, ...result.videos, result.words]) if (file) console.log(path.relative(process.cwd(), file));
    console.log(`[reel] done in ${((Date.now() - started) / 1000).toFixed(0)} s`);
  });

program
  .command('credits')
  .description('Show how many ElevenLabs credits are left this period')
  .action(async () => {
    const {creditStatus} = await import('./tts/elevenlabs');
    const status = await creditStatus();
    console.log(`ElevenLabs plan "${status.tier}": ${status.remaining} of ${status.limit} credits left (${status.used} used)`);
  });

program
  .command('voices')
  .description('List the voices in your ElevenLabs account, to pick ids for config/channel.json')
  .action(async () => {
    const {listAccountVoices} = await import('./tts/elevenlabs');
    for (const voice of await listAccountVoices()) {
      console.log(`${voice.id}  ${voice.name}  [${[voice.category, voice.language, voice.accent, voice.gender, voice.useCase].filter(Boolean).join(', ')}]`);
    }
  });

program
  .command('pace')
  .description('Measure how fast each voice speaks from the takes in .cache/tts, to give a voice its own pace (free: reads files only, sends nothing)')
  .action(async () => {
    const {loadConfig} = await import('./pipeline/config');
    const {PATHS} = await import('./pipeline/paths');
    const {describePaces, measurePaces} = await import('./tts/pace');
    for (const line of describePaces(measurePaces(PATHS.ttsCache), loadConfig(), path.relative(process.cwd(), PATHS.ttsCache))) console.log(line);
  });

program.parseAsync().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
