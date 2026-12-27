# SravaniYoutube

Makes the channel's videos: a storyboard goes in, a finished vertical MP4 with a voice, animation, music bed and captions file comes out. It uploads nothing; you post the videos yourself.

## Before the first video

1. **The voice.** English is set: Suzie Sogam, an Indian English voice from the ElevenLabs Voice Library, added to your account. Telugu and Hindi have no voice yet: put an id in `config/channel.json`, under `voice.voices.te.id` or `hi.id`. Until then everything works in them except recording.
2. **The ElevenLabs key.** In a Claude Code cloud session it is a network secret of the environment. On your own computer, copy `.env.example` to `.env` and fill it in.
3. **The channel.** Its name, colours and look are under `brand` in `config/channel.json`.

## Making a video

Give Claude Code the topic, script or notes, or a video from your phone to cut into a Short. Four agents do the work, and nothing is recorded until you have seen the free preview and said yes:

storyboard-writer → art-director → video-producer (free silent preview) → video-judge → **your OK** → voice and final video

## On your own computer

Needs Node 22 and ffmpeg.

```bash
npm ci
```

```bash
npm run yts -- produce load-balancing --silent -l en
```

That makes a free sample in `out/load-balancing/en/preview/`. `CLAUDE.md` lists every command, and which one spends credits.

The code is the video-making half of [Youtubeshorts_Automation](https://github.com/DandaAkhilReddy/Youtubeshorts_Automation).
