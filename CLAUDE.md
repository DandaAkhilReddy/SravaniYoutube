# Working in this repository

This repository makes the channel's videos, with the presenter's own voice, cloned in ElevenLabs. There are two kinds: a **drawn** video, from a storyboard, and a **reel**, cut from camera footage. One JSON file per video holds the words and the picture plan; the code turns it into a finished, checked MP4. It uploads nothing: the owner posts the videos.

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
npm run yts -- reel <name> --cached --4k                  # the same in 2160x3840 and 1080x1920: free, about 40 minutes the first time
npm run yts -- reel <name> --cached --no-voice --4k       # timed to the voice but without it, with its script: for the owner's own voiceover
npm run yts -- reel <name> --cached --music <track> --4k  # with another of the plan's composed tracks: free
npm run yts -- reel <name> --cached --no-sound --4k       # only the picture, with no sound track, at a size a phone opens: free
npm run yts -- voices                                     # the voices in the ElevenLabs account
npm run yts -- credits                                    # the credits left
npm run yts -- pace                                       # how fast the recorded voice speaks
```

Two formats: exactly 59 seconds (`content/storyboards/`, the default) and 150 to 179 seconds (`content/shorts3/`, `--format short3`). Both are 1080x1920. `lesson` joins three 3-minute ones, listed in `content/lessons.json` (not there yet), into a 1920x1080 video.

## Reels

A reel's plan is `content/reels/<name>.json`; `src/footage/plan.ts` says what may be in it, and `nine-minutes.json` is a model. It is written in lines: what the voice says, and the shots, texts and sounds that land on its `{cues}`. Every cut follows the voice, so the same plan works before it is recorded and after.

- The recording goes in `footage/`, which git ignores. Its own sound is never used: a phone also records the music playing in the room, and YouTube's copyright check finds it. The beat and the effects are made in `src/footage/sound.ts`.
- **Music.** Nobody here can hear it, so the owner chooses it by ear, before it goes under a video: send short numbered samples, or let the owner add a real song in the YouTube app. The owner did not like either composed track of `nine-minutes`, nor the built-in beat, and wants real Telugu songs, so its plan names no track (commit `7b37a1e` has it with two, as an example). For those give the picture alone (next point). A composed track is `music` in the plan. It comes from ElevenLabs Music, as a composition plan in whole bars at the reel's tempo (571 credits for 41.5 seconds, 27 December 2026; the draft of a plan is free). Ask before you spend, as for a voice. Then measure the first beat and the tempo in the file, lay its big moments on the video's beats (`parts`), listen for a voice in an instrumental, and have the words of a song written down by the transcriber: a swallowed word is left out. A song with words takes turns with the voice (`sings`). The files are in `.cache/music`, never in git: give the owner a zip of them. A film song, or any recording without a licence, never goes in: YouTube claims or blocks the video. In YouTube's own library, in the app, it is licensed.
- **The sound is the owner's.** The owner called the sound of `nine-minutes` disgusting and asked for the video without any (28 December 2026). It was the cloned voice with the code-made whooshes and knocks, and no music; which of them was meant, the owner did not say. So the first file of a reel to give is the picture alone (`--no-sound`: no sound track at all, about 53 MB for 37 seconds of 4K), cut to the recorded voice all the same, and the owner adds a song in the app. A voice or an effect goes under a video only after the owner has heard a short sample of it. The `no-music` file has the whole voiceover and no effect with a note of its own: only when the owner asks for the voice.
- When only the sound changes, the drawn picture is used again, and even 4K takes less than a minute.
- Watch all of the footage before writing a word: one frame a second, tiled with ffmpeg. Every number and every claim in the script is measured in the footage, not guessed.
- The clock on screen shows the time really left in the recording. Never make it show another.
- **A reel looks like the cover of a magazine.** The owner rejected remarks on small cards, stamps and confetti as unimportant and not professional (28 December 2026). On screen are only the step's name, in tall narrow capitals across the top, behind the person's head (`title`), and a small clock. A remark is said, never written. White on a wall, `dark` on something white. Word-by-word captions (`"captions": true`) are for a reel that has to be understood without its sound.
- **Frame a shot for its title.** The head covers the lower third of the letters at most, and stays at the same height from shot to shot of a step. Where it was filmed close to the edge, `above` continues the plain wall upwards; nothing else may touch the footage's top edge there, not even hair. A word that a face hides is no title: end it sooner (`reach`), or take it away with an empty one.
- The picture does not move with the beat: a song that is added later has another speed.
- What stands behind the person needs a matte of them in each frame (`src/footage/matte.py`), about half a second of work for each. Look at every shot with a title: the letters must not shine through a sleeve. Its network is GPL-3.0: it is fetched when it is needed and never committed.
- `"onBeat": true` starts every line on an eighth note of the music and makes the video whole bars long, so that it loops. A line with `"beats": true` also puts the word at each of its cues on one ("Pat, pat, pat"), and a shot with `"early"` comes in before its word.
- A person in the footage is only cropped, lit, colour-corrected and, for 4K, enlarged: `src/footage/cut.ts` and `src/footage/enlarge.py`. The enlarger puts back whatever its network changed at the footage's own size, except faint noise and patches of colour from the compression. Never reshape, smooth or repaint anyone, and never use a network that restores or beautifies faces: it draws another face.
- 4K from a small recording is sharper and cleaner, but it holds no more detail than was filmed. YouTube shows a Short in 1080p at most. For real 4K, ask for the original file from the phone and not a copy sent through a messenger.
- The person in the footage is real and the video is public. Leave out any second they would not want strangers to pause on: a gaping mouth, a squashed cheek, a view from below. There is always another second of the same step.
- **Look for a level head first.** The phone stands low, so every time the person tilts their head back they are seen from below. Most steps also have a second where they look straight ahead: a drop of serum before the patting, a dot under the eye before the one on the chin.
- **Every frame of a fast shot is a moment of its own.** In a shot that runs faster than about four times, or backwards, lay out all of its frames and look at each. End a fast shot before an unkind stretch, and give a backwards one the moments it passes (`via`): an even run lands on blinks and half faces.
- A Shorts, Reels or TikTok player covers the right edge and the bottom quarter with its own buttons (`PLACE` in `src/footage/look.ts`). Look at a frame of every shot: the clock must not cover the face or what the hands are doing (`"clock": false` leaves it out of one).
- `"enter": "whip"` or `"zoom"` moves the camera into a shot. Use one where the subject changes, with a `whoosh`; a joke is told with a plain cut and silence.
- To check that every spoken line is understood, have a strong recogniser hear the finished file (Whisper large-v3 turbo; sherpa-onnx has it on GitHub). A small one mishears clear words: it took "Serum first" for "See you on first".
- The voice is only finished as a narrator's is (`POLISH` in `src/footage/voice.ts`): soft words lifted, a little clearer on a phone.
- With a voice there are two files of each size: one with the beat, and one with `no-music` in its name, for a sound picked in the app.

## Samples

`load-balancing` and `what-is-mcp` are samples from the other repository, not this channel's videos. Remotion Studio loads them, so leave them there.

## Rules

- **Spending needs the owner's OK, for each video, in this conversation.** Only `produce` and `reel` without `--silent` or `--cached` spend: in the other repository about 850 ElevenLabs credits for 59 seconds and about 1,000 for 3 minutes; a reel at most one for each character of its script, and a composed track about 600. Say the estimate before you ask. No agent ever records.
- **The voice.** English is spoken by `Sravani India female Voice`: the voice of the channel's own presenter, cloned in the owner's ElevenLabs account on 27 December 2026 from two minutes of their speech, with their consent, as the owner confirmed. The owner wants only this voice: no stock or library voice, not even as a stand-in. Its id is in `voice.voices` in `config/channel.json`. Hindi and Telugu still hold `VOICE_ID_NOT_SET`, and `produce` refuses to record in them until the owner asks for them. It is a clone of a real person, so it is marked `"clone": true`: tell the owner to answer Yes to altered or synthetic content on YouTube for a video it speaks in. A video without it needs no such answer: cropping, light, colour and enlarging are not what YouTube asks about. Use it only for this channel's videos, and never for words the presenter would not want to have said. Make no other clone without the consent of the person whose voice it is. After the first drawn video, run `pace` and give the voice the `pace` it prints, so that later scripts are written to the right length; a reel is mostly pauses and says nothing about it.
- **Recorded takes cost money and are not in git.** They are in `.cache/tts`, and a cloud session's machine is temporary. In the turn a voice is recorded, give the owner the MP4 and a zip of its take folder.
- **This repository is public.** No keys, email addresses, private details or unreleased footage in it. `out/`, `.cache/` and `footage/` are ignored by git.
- **Look before you say it is done.** Open the rendered frames with the Read tool. Never weaken a check in `src/render/verify.ts` or in the validator to make a video pass.
- **The look is the owner's choice:** `brand` in `config/channel.json`. The channel's name on screen, its colours and its template wait for the owner; `SRAVANI` is only the repository's name.
- **Photos and clips behind a drawn video** are drawn in the `sketch` and `blackboard` looks only, and only in a 3-minute Short; the other looks leave them out without a warning.

## In a Claude Code cloud session

The ElevenLabs key is a network secret of the environment, for `api.elevenlabs.io`: the proxy adds it to each request, and it is never in the session. The command line sets the placeholder its client needs. If `npm run yts -- credits` answers `fetch failed` or that the key was rejected, the secret is missing from the environment: ask for it with the credential form, never in the chat. On your own computer the key goes in `.env` (`.env.example`).
