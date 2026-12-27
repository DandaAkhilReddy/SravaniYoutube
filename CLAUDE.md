# Working in this repository

This repository makes the channel's videos, with a woman's voice from ElevenLabs. One storyboard per video holds the words and the picture plan; the code turns it into a finished, checked MP4. It uploads nothing: the owner posts the videos.

The code is the video half of the Youtubeshorts_Automation repository, at commit `5ead679` of its branch `claude/confident-cori-lhocjj`. Every file in `src/` is an exact copy of that one, except `src/cli.ts` (only the video commands) and `src/voice-slot.ts` (new). Change a copied file only when the owner asks for something it cannot do, so that a newer version can still be copied over it. The tests came with the code, except those pinned to the other channel's voice, branding or list of videos.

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
npm run yts -- voices                                     # the voices in the ElevenLabs account
npm run yts -- credits                                    # the credits left
npm run yts -- pace                                       # how fast the recorded voice speaks
```

Two formats: exactly 59 seconds (`content/storyboards/`, the default) and 150 to 179 seconds (`content/shorts3/`, `--format short3`). Both are 1080x1920. `lesson` joins three 3-minute ones, listed in `content/lessons.json` (not there yet), into a 1920x1080 video.

`load-balancing` and `what-is-mcp` are samples from the other repository, not this channel's videos. Remotion Studio loads them, so leave them there.

## Rules

- **Spending needs the owner's OK, for each video, in this conversation.** Only `produce` without `--silent` or `--cached` spends: in the other repository about 850 ElevenLabs credits for 59 seconds and about 1,000 for 3 minutes. Say the estimate before you ask. No agent ever records.
- **The voice.** English is spoken by the owner's choice, Suzie Sogam: a young woman's Indian English from the ElevenLabs Voice Library (`voice.voices` in `config/channel.json`). It is in the owner's account, which a library voice has to be before it can record: `npm run yts -- voices` lists those that are. ElevenLabs has verified it in English only, so Hindi and Telugu still hold `VOICE_ID_NOT_SET`, and `produce` refuses to record in them until the owner names a voice. It is a professional clone of a real person's voice, so it is marked `"clone": true`: tell the owner to answer Yes to altered or synthetic content on YouTube. After the first take, run `pace` and give the voice the `pace` it prints, so that later scripts are written to the right length.
- **Recorded takes cost money and are not in git.** They are in `.cache/tts`, and a cloud session's machine is temporary. In the turn a voice is recorded, give the owner the MP4 and a zip of its take folder.
- **This repository is public.** No keys, email addresses, private details or unreleased footage in it. `out/`, `.cache/` and `footage/` are ignored by git.
- **Look before you say it is done.** Open the rendered frames with the Read tool. Never weaken a check in `src/render/verify.ts` or in the validator to make a video pass.
- **The look is the owner's choice:** `brand` in `config/channel.json`. The channel's name on screen, its colours and its template wait for the owner; `SRAVANI` is only the repository's name.
- **What this cannot do yet:** cut camera footage. The renderer draws videos from a storyboard, and can put a muted clip or a photo behind the scenes of a 3-minute Short, in the `sketch` and `blackboard` looks only (the other looks leave it out without a warning). Editing recorded clips would be new work with ffmpeg, which is installed.

## In a Claude Code cloud session

The ElevenLabs key is a network secret of the environment, for `api.elevenlabs.io`: the proxy adds it to each request, and it is never in the session. The command line sets the placeholder its client needs. If `npm run yts -- credits` answers `fetch failed` or that the key was rejected, the secret is missing from the environment: ask for it with the credential form, never in the chat. On your own computer the key goes in `.env` (`.env.example`).
