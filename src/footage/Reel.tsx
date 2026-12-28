/**
 * A reel as it is drawn: the cut footage, a title across the top of it that stands behind the person, and a clock.
 * Every piece is a function of the frame number and the props, so a render is the same every time.
 */
import React, {useCallback, useLayoutEffect, useRef, useState} from 'react';
import {AbsoluteFill, Easing, OffthreadVideo, continueRender, delayRender, cancelRender, interpolate, spring, staticFile, useCurrentFrame} from 'remotion';
import {FPS} from '../core/constants';
import {COLOR, FACE, PLACE, TITLE} from './look';
import {clockAt, isBehind, matteName, shotAt, type Caption, type OnScreen, type ReelProps} from './timeline';

const clamp = {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'} as const;
const settle = (into: number, frames: number): number => interpolate(into, [0, frames], [1, 0], {...clamp, easing: Easing.out(Easing.cubic)});

/** Frames a fast pan or zoom takes: the end of one shot and the start of the next. */
const FAST = {out: 3, in: 5} as const;

/** What the camera does at a frame: how close it is, how far aside, and how blurred by its own movement. */
function camera(props: ReelProps, frame: number): {scale: number; aside: number; blur: {x: number; y: number}} {
  const shot = shotAt(props.shots, frame);
  const next = props.shots[props.shots.indexOf(shot) + 1];
  const into = frame - shot.at;
  const creep = shot.push * interpolate(into, [0, Math.max(1, shot.frames - 1)], [0, 1], {...clamp, easing: Easing.out(Easing.quad)});
  const bump = shot.enter === 'bump' ? 0.05 * settle(into, 9) : 0;
  const leaving = next && frame >= next.at - FAST.out ? (frame - (next.at - FAST.out) + 1) / FAST.out : 0;
  const arriving = into < FAST.in ? (1 - into / FAST.in) ** 2 : 0;
  const pan = (next?.enter === 'whip' ? -(leaving ** 2) : 0) + (shot.enter === 'whip' ? arriving : 0);
  const dive = (next?.enter === 'zoom' ? leaving ** 2 : 0) + (shot.enter === 'zoom' ? arriving : 0);
  return {
    // Wide enough that a pan never shows the edge of the picture.
    scale: (1 + creep + bump + 0.42 * dive) * (1 + 0.36 * Math.abs(pan)),
    aside: 0.17 * pan,
    blur: {x: 46 * Math.abs(pan) + 12 * dive, y: 12 * dive},
  };
}

/** The person again, over what is behind them: the picture, cut out by its matte. */
function usePerson(wanted: boolean, frame: number): {ready: boolean; canvas: React.ReactNode; onVideoFrame?: (picture: CanvasImageSource) => void} {
  const [matte, setMatte] = useState<HTMLImageElement | null>(null);
  const [handle] = useState(() => (wanted ? delayRender(`the matte of frame ${frame}`) : null));
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    if (handle === null) return;
    const image = new Image();
    image.src = staticFile(matteName(frame));
    image.decode().then(() => setMatte(image), (error: Error) => cancelRender(error));
  }, [frame, handle]);
  const onVideoFrame = useCallback((picture: CanvasImageSource) => {
    const at = canvas.current;
    const {naturalWidth: width, naturalHeight: height} = picture as HTMLImageElement;
    if (!at || !matte || handle === null) return;
    [at.width, at.height] = [width, height];
    const pen = at.getContext('2d')!;
    pen.imageSmoothingQuality = 'high';
    pen.drawImage(matte, 0, 0, width, height);
    pen.globalCompositeOperation = 'source-in';
    pen.drawImage(picture, 0, 0, width, height);
    continueRender(handle);
  }, [matte, handle]);
  if (!wanted) return {ready: true, canvas: null};
  return {ready: matte !== null, canvas: <canvas ref={canvas} style={{position: 'absolute', inset: 0, width: '100%', height: '100%'}} />, onVideoFrame};
}

/**
 * Made anew for every frame (its key is the frame's number), so that a frame never waits with the matte of another. The
 * camera moves the room and the person; a title keeps its place between them.
 */
const Picture: React.FC<{props: ReelProps; frame: number}> = ({props, frame}) => {
  const shot = shotAt(props.shots, frame);
  const into = frame - shot.at;
  const behind = props.texts.filter((text) => isBehind(text) && frame >= text.at && frame < text.until);
  const {ready, canvas, onVideoFrame} = usePerson(behind.length > 0, frame);
  const {scale, aside, blur} = camera(props, frame);
  // The wall is a little darker at the top, behind white letters. It darkens slowly with the first of them that comes in the
  // middle of a shot, or the room would seem to flicker.
  const white = props.texts.filter((text) => isBehind(text) && !text.dark);
  const comes = (text: OnScreen): boolean => text.at > shot.at && !white.some((other) => other.until === text.at);
  const shade = Math.max(0, ...behind.filter((text) => !text.dark).map((text) => (comes(text) ? interpolate(frame - text.at, [-1, 8], [0, 1], clamp) : 1)));
  const flash = shot.enter === 'flash' ? interpolate(into, [0, 6], [0.9, 0], {...clamp, easing: Easing.out(Easing.quad)}) : 0;
  const moved: React.CSSProperties = {
    transform: `translateX(${(aside * 100).toFixed(3)}%) scale(${scale.toFixed(5)})`,
    transformOrigin: shot.beside ? '50% 35%' : '50% 40%',
    ...(blur.x + blur.y > 0.5 ? {filter: 'url(#moving)'} : {}),
  };
  return (
    <AbsoluteFill style={{backgroundColor: COLOR.night, overflow: 'hidden'}}>
      <svg width={0} height={0} style={{position: 'absolute'}}>
        <filter id="moving" x="-10%" y="-10%" width="120%" height="120%">
          <feGaussianBlur stdDeviation={`${blur.x.toFixed(1)} ${blur.y.toFixed(1)}`} edgeMode="duplicate" />
        </filter>
      </svg>
      <AbsoluteFill style={moved}>
        {ready ? <OffthreadVideo src={staticFile(props.picture)} muted style={{width: '100%', height: '100%'}} {...(onVideoFrame ? {onVideoFrame} : {})} /> : null}
      </AbsoluteFill>
      {shade > 0 ? <AbsoluteFill style={{opacity: shade, background: 'linear-gradient(180deg, rgba(30,18,22,0.36) 0%, rgba(30,18,22,0.2) 16%, rgba(30,18,22,0) 38%)'}} /> : null}
      {behind.map((text) => <Behind key={`${text.kind}-${text.at}`} text={text} frame={frame} />)}
      {canvas ? <AbsoluteFill style={moved}>{canvas}</AbsoluteFill> : null}
      {shot.beside ? <div style={{position: 'absolute', left: 538, top: 0, width: 4, height: 1920, backgroundColor: COLOR.white}} /> : null}
      {shot.backwards ? <Rewind into={into} /> : null}
      {flash > 0 ? <AbsoluteFill style={{backgroundColor: COLOR.white, opacity: flash}} /> : null}
    </AbsoluteFill>
  );
};

/** Tape running back: fine lines that roll up the picture, and a band of light. */
const Rewind: React.FC<{into: number}> = ({into}) => (
  <AbsoluteFill>
    <AbsoluteFill style={{backgroundImage: 'repeating-linear-gradient(180deg, rgba(24,14,18,0.24) 0px, rgba(24,14,18,0.24) 3px, rgba(24,14,18,0) 3px, rgba(24,14,18,0) 12px)', backgroundPositionY: -into * 41}} />
    <div style={{position: 'absolute', left: 0, width: 1080, height: 420, top: 1920 - ((into * 260) % 2340), background: 'linear-gradient(180deg, rgba(255,255,255,0) 0%, rgba(255,255,255,0.22) 50%, rgba(255,255,255,0) 100%)'}} />
  </AbsoluteFill>
);

type SetWord = {
  /** Its width at a size of one pixel, and where each letter starts: where the typeface puts it next to the one before. */
  width: number;
  letters: Array<{letter: string; at: number}>;
};
const words = new Map<string, SetWord>();
function setWord(text: string, style: 'normal' | 'italic' = 'normal'): SetWord {
  const key = `${style} ${text}`;
  const known = words.get(key);
  if (known) return known;
  const pen = document.createElement('canvas').getContext('2d')!;
  pen.font = `${style} ${TITLE.weight} 1000px ${FACE.title}`;
  pen.fontStretch = TITLE.stretchName;
  const long = (part: string): number => pen.measureText(part).width / 1000;
  const word = {width: long(text), letters: Array.from(text, (letter, i) => ({letter, at: long(text.slice(0, i + 1)) - long(letter)}))};
  words.set(key, word);
  return word;
}
const titleFace: React.CSSProperties = {fontFamily: FACE.title, fontWeight: TITLE.weight, fontStretch: TITLE.stretch, lineHeight: 1, whiteSpace: 'pre'};

/** Frames a letter takes to rise, and all of a word's letters to start. */
const RISE = {letter: 9, word: 5} as const;

/** A word in capitals whose tops are at `top`. Its letters rise from behind their own line, one just after the other. */
const Word: React.FC<{text: string; left: number; width: number; top: number; tallest?: number; into: number; dark?: boolean}> = ({text, left, width, top, tallest = PLACE.title.tallest, into, dark = false}) => {
  const word = setWord(text);
  const size = Math.min(width / word.width, tallest / TITLE.capital);
  const tall = TITLE.capital * size;
  // Room for what a letter has above its capital's height and below the line. Only until it stands is it cut off there.
  const room = 0.05 * size;
  const step = RISE.word / Math.max(1, word.letters.length - 1);
  const stands = into >= RISE.word + RISE.letter;
  return (
    <div style={{position: 'absolute', left: left + (width - word.width * size) / 2 - room, top: top - room, width: word.width * size + 2 * room, height: tall + 2 * room, overflow: stands ? 'visible' : 'hidden', color: dark ? COLOR.wine : COLOR.white, ...(dark ? {mixBlendMode: 'multiply' as const} : {})}}>
      {word.letters.map(({letter, at}, i) => (
        <span key={i} style={{...titleFace, position: 'absolute', left: room + at * size, top: room - (TITLE.line - TITLE.capital) * size, fontSize: size, transform: `translateY(${stands ? 0 : ((tall + 2 * room) * interpolate(into - i * step, [0, RISE.letter], [1, 0], {...clamp, easing: Easing.out(Easing.poly(4))})).toFixed(2)}px)`}}>
          {letter}
        </span>
      ))}
    </div>
  );
};

/** The line of small, widely spaced capitals over a title. */
const Small: React.FC<{text: string; into: number; dark: boolean}> = ({text, into, dark}) => {
  const {size, spacing} = PLACE.small;
  // A long line is spaced less, to stay inside the frame. An Inter capital is about 0.68 of the size wide.
  const spaced = Math.min(spacing, (1080 - 2 * PLACE.title.side) / (text.length * size) - 0.68);
  return (
    <div style={{position: 'absolute', left: 0, width: 1080, top: PLACE.title.top - 0.137 * size, textAlign: 'center', fontFamily: FACE.plain, fontWeight: 600, fontSize: size, lineHeight: 1, letterSpacing: `${spaced}em`, textIndent: `${spaced}em`, whiteSpace: 'nowrap', textTransform: 'uppercase', color: dark ? COLOR.wine : COLOR.white, opacity: interpolate(into, [0, 7], [0, 1], clamp)}}>
      {text}
    </div>
  );
};

/** What stands between the wall and the person. */
const Behind: React.FC<{text: OnScreen; frame: number}> = ({text, frame}) => {
  // Whole on the video's first frame, which is also what it looks like before anyone plays it. Elsewhere a frame ahead:
  // on the cut itself the first letters are already on their way.
  const into = text.at === 0 ? 1000 : frame - text.at + 1;
  const {side, top, gap} = PLACE.title;
  const dark = text.dark === true;
  const name = text.text.toUpperCase();
  if (text.kind === 'halves') {
    const halves = [name, (text.small ?? '').toUpperCase()];
    // Both as tall as the longer one can be.
    const tall = Math.min(...halves.map((half) => (TITLE.capital * (540 - 2 * side)) / setWord(half).width));
    return (
      <>
        {halves.map((half, i) => (
          <Word key={i} text={half} left={side + i * 540} width={540 - 2 * side} top={top} tallest={tall} into={into - i * 3} dark={dark} />
        ))}
      </>
    );
  }
  if (text.door) {
    const {x, y, width} = PLACE.door;
    return <Word text={name} left={x - width / 2} width={width} top={y - (TITLE.capital * width) / setWord(name).width / 2} into={into} dark={dark} />;
  }
  const width = 1080 * (text.reach ?? 1) - 2 * side;
  const first = top + (text.small ? 0.727 * PLACE.small.size + PLACE.small.gap : 0);
  const pitch = name === '' ? 0 : TITLE.capital * Math.min(width / setWord(name).width, PLACE.title.tallest / TITLE.capital) + gap;
  return (
    <>
      {text.small ? <Small text={text.small} into={into} dark={dark} /> : null}
      {name === '' ? null : Array.from({length: text.times ?? 1}, (_, k) => {
        const added = k - (text.kept ?? 0);
        return <Word key={k} text={name} left={side} width={width} top={first + k * pitch} into={added < 0 ? 1000 : into - added * 1.5} dark={dark} />;
      })}
    </>
  );
};

/** The countdown, as on a phone: dark glass, a ring for the time that is left, and the time. */
const Clock: React.FC<{props: ReelProps; frame: number}> = ({props, frame}) => {
  const left = clockAt(props, frame);
  const finish = props.texts.find((text) => text.kind === 'finish');
  const over = finish !== undefined && frame >= finish.at;
  const hurry = !over && left <= 60;
  const share = left / props.clock.seconds;
  const round = 2 * Math.PI * 19;
  // At the finish it is in the middle, and larger, and opens to say what is left. It does not travel there, over a face.
  const since = over ? frame - finish.at : 0;
  const grown = PLACE.finish.scale * (0.8 + 0.2 * spring({frame: since + 1, fps: FPS, config: {damping: 13, stiffness: 140, mass: 0.8}}));
  const place: React.CSSProperties = over
    ? {left: PLACE.finish.x, top: PLACE.finish.y, transform: `translate(-50%, -50%) scale(${grown.toFixed(4)})`, opacity: interpolate(since, [-1, 4], [0, 1], clamp)}
    : PLACE.clock;
  const opened = interpolate(since, [2, 13], [0, 1], {...clamp, easing: Easing.out(Easing.cubic)});
  const after = over ? ` ${finish.text}` : '';
  const afterSize = 60;
  return (
    <div style={{position: 'absolute', ...place, height: 92, boxSizing: 'border-box', padding: '0 30px 0 22px', borderRadius: 46, display: 'flex', alignItems: 'center', backgroundColor: hurry ? 'rgba(142,31,67,0.86)' : over ? 'rgba(24,14,18,0.72)' : 'rgba(24,14,18,0.58)', backdropFilter: 'blur(26px) saturate(1.5)', boxShadow: 'inset 0 0 0 1.5px rgba(255,255,255,0.16)', color: COLOR.white, whiteSpace: 'pre'}}>
      <svg viewBox="0 0 48 48" width={48} height={48} style={{marginRight: 16, flex: 'none'}}>
        <circle cx={24} cy={24} r={19} fill="none" stroke={COLOR.white} strokeOpacity={0.24} strokeWidth={5} />
        {over ? (
          <path d="M15.5 24.5 L21.8 30.6 L32.8 18.6" fill="none" stroke={COLOR.white} strokeWidth={4.6} strokeLinecap="round" strokeLinejoin="round" />
        ) : (
          <circle cx={24} cy={24} r={19} fill="none" stroke={hurry ? COLOR.white : COLOR.rose} strokeWidth={5} strokeLinecap="round" strokeDasharray={`${round * share} ${round}`} transform="rotate(-90 24 24)" />
        )}
      </svg>
      <span style={{fontFamily: FACE.plain, fontWeight: 600, fontSize: 58, lineHeight: 1, letterSpacing: '-0.01em', fontVariantNumeric: 'tabular-nums'}}>{`${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`}</span>
      {over ? (
        <span style={{display: 'block', overflow: 'hidden', width: setWord(after, 'italic').width * afterSize * opened, height: 92}}>
          <span style={{...titleFace, display: 'block', fontStyle: 'italic', fontSize: afterSize, lineHeight: '88px', opacity: opened}}>{after}</span>
        </span>
      ) : null}
    </div>
  );
};

/** What is said, for a reel that shows it: plain white words that come as the voice says them. */
const Captions: React.FC<{captions: Caption[]; frame: number}> = ({captions, frame}) => {
  const page = captions.find((each) => frame >= each.at && frame < each.until);
  if (!page) return null;
  const {centre, y, high, width} = PLACE.captions;
  return (
    <div style={{position: 'absolute', left: centre - width / 2, top: page.high ? high : y, width, transform: 'translateY(-50%)', textAlign: 'center', fontFamily: FACE.plain, fontWeight: 700, fontSize: 82, lineHeight: 1.12, letterSpacing: '-0.02em', color: COLOR.white, textShadow: '0 2px 24px rgba(24,14,18,0.6), 0 0 4px rgba(24,14,18,0.5)'}}>
      {page.words.map((word, i) => <span key={i} style={{opacity: frame < word.at ? 0 : 1}}>{i ? ' ' : ''}{word.text}</span>)}
    </div>
  );
};

export const ReelVideo: React.FC<ReelProps> = (props) => {
  const frame = useCurrentFrame();
  // A title with a small line over it opens the video or closes it. The time of what is only shown ahead would confuse.
  const clocked = !shotAt(props.shots, frame).unclocked && !props.texts.some((text) => text.kind === 'title' && text.small !== undefined && frame >= text.at && frame < text.until);
  return (
    <AbsoluteFill>
      <Picture key={frame} props={props} frame={frame} />
      <Captions captions={props.captions} frame={frame} />
      {clocked ? <Clock props={props} frame={frame} /> : null}
    </AbsoluteFill>
  );
};
