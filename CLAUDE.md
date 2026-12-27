# Working in this repository

This repository makes the channel's videos, with a woman's voice from ElevenLabs. There are two kinds: a **drawn** video, from a storyboard, and a **reel**, cut from camera footage. One JSON file per video holds the words and the picture plan; the code turns it into a finished, checked MP4. It uploads nothing: the owner posts the videos.

The code is the video half of the Youtubeshorts_Automation repository, at commit `5ead679` of its branch `claude/confident-cori-lhocjj`. Every file in `src/` is an exact copy of that one, except `src/cli.ts` (only the video commands), and `src/voice-slot.ts` and `src/footage/` (this repository's own). Change a copied file only when the owner asks for something it cannot do, so that a newer version can still be copied over it. The tests came with the code, except those pinned to the other channel's voice, branding or list of videos.

## The team

Only agents that make or check the video, in `.claude/agents/`. Give one agent one storyboard at a time, in this order:

| Agent | Does | May change |
|---|---|---|
| `storyboard-writer` | the words, the scenes, which word each change lands on | the storyboard |
| `art-director` | layout, movement, first frame, photos | the picture fields of the storyboard |
| `video-producer` | contact sheets, silent previews, re-renders, `verify` | nothing |
| `video-judge` | the independent last look | nothing |

A fix goes back to the author the judge names, then to the judge again. Then the owner sees the silent preview. Only after the owner's OK is the voice recorded, by the main session.

## Commands

```bash
npm run check                                             # typecheck and tests: free, no network
npm run yts -- validate [topic]                           # check storyboards
npm run yts -- stills <topic> -l en --sheet               # contact sheets, one frame after every cue
npm run yts -- produce <topic> --silent -l en             # free preview without a voice -> out/<topic>/en/preview/
npm run yts -- templates <topic> -l en --silent           # free samples of every look
npm run yts -- produce <topic> -l en                      # the finished video with its voice: SPENDS credits
npm run yts -- produce <topic> --cached -l en             # render again from the recorded voice: free
npm run yts -- verify <file>                              # the technical gate
npm run yts -- reel <name> --silent                       # free preview of a reel -> out/reels/<name>/preview/
npm run yts -- reel <name> --silent -f 0,30,400           # only these frames of it, as pictures
npm run yts -- reel <name>                                # the reel with its voice: SPENDS credits (--cached is free)
npm run yts -- voices                                     # the voices in the ElevenLabs account
npm run yts -- credits                                    # the credits left
npm run yts -- pace                                       # how fast the recorded voice speaks
```

Two formats: exactly 59 seconds (`content/storyboards/`, the default) and 150 to 179 seconds (`content/shorts3/`, `--format short3`). Both are 1080x1920. `lesson` joins three 3-minute ones, listed in `content/lessons.json` (not there yet), into a 1920x1080 video.

## Reels

A reel's plan is `content/reels/<name>.json`; `src/footage/plan.ts` says what may be in it, and `nine-minutes.json` is a model. It is written in lines: what the voice says, and the shots, texts and sounds that land on its `{cues}`. Every cut follows the voice, so the same plan works before it is recorded and after.

- The recording goes in `footage/`, which git ignores. Its own sound is never used: a phone also records the music playing in the room, and YouTube's copyright check finds it. The beat and the effects are made in `src/footage/sound.ts`.
- Watch all of the footage before writing a word: one frame a second, tiled with ffmpeg. Every number and every claim in the script is measured in the footage, not guessed.
- The clock on screen shows the time really left in the recording. Never make it show another.
- A person in the footage is only cropped, lit and colour-corrected, all of it in `src/footage/cut.ts`. Never reshape, smooth or repaint anyone.
- The person in the footage is real and the video is public. Leave out any second they would not want strangers to pause on: a gaping mouth, a squashed cheek, a view from below. There is always another second of the same step.
- A Shorts, Reels or TikTok player covers the right edge and the bottom quarter with its own buttons (`PLACE` in `src/footage/look.ts`). Look at a frame of every shot: the clock and the labels must not cover an eye or what the hands are doing.
- With a voice there are two files: one with the beat, and one with `no-music` in its name, for a sound picked in the app.

## Samples

`load-balancing` and `what-is-mcp` are samples from the other repository, not this channel's videos. Remotion Studio loads them, so leave them there.

## Rules

- **Spending needs the owner's OK, for each video, in this conversation.** Only `produce` and `reel` without `--silent` or `--cached` spend: in the other repository about 850 ElevenLabs credits for 59 seconds and about 1,000 for 3 minutes; a reel at most one for each character of its script. Say the estimate before you ask. No agent ever records.
- **The voice.** English is spoken by the owner's choice, Suzie Sogam: a young woman's Indian English from the ElevenLabs Voice Library (`voice.voices` in `config/channel.json`). It is in the owner's account, which a library voice has to be before it can record: `npm run yts -- voices` lists those that are. ElevenLabs has verified it in English only, so Hindi and Telugu still hold `VOICE_ID_NOT_SET`, and `produce` refuses to record in them until the owner names a voice. It is a professional clone of a real person's voice, so it is marked `"clone": true`: tell the owner to answer Yes to altered or synthetic content on YouTube. After the first take, run `pace` and give the voice the `pace` it prints, so that later scripts are written to the right length.
- **Recorded takes cost money and are not in git.** They are in `.cache/tts`, and a cloud session's machine is temporary. In the turn a voice is recorded, give the owner the MP4 and a zip of its take folder.
- **This repository is public.** No keys, email addresses, private details or unreleased footage in it. `out/`, `.cache/` and `footage/` are ignored by git.
- **Look before you say it is done.** Open the rendered frames with the Read tool. Never weaken a check in `src/render/verify.ts` or in the validator to make a video pass.
- **The look is the owner's choice:** `brand` in `config/channel.json`. The channel's name on screen, its colours and its template wait for the owner; `SRAVANI` is only the repository's name.
- **Photos and clips behind a drawn video** are drawn in the `sketch` and `blackboard` looks only, and only in a 3-minute Short; the other looks leave them out without a warning.

## In a Claude Code cloud session

The ElevenLabs key is a network secret of the environment, for `api.elevenlabs.io`: the proxy adds it to each request, and it is never in the session. The command line sets the placeholder its client needs. If `npm run yts -- credits` answers `fetch failed` or that the key was rejected, the secret is missing from the environment: ask for it with the credential form, never in the chat. On your own computer the key goes in `.env` (`.env.example`).
