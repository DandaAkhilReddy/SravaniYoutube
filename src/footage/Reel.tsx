/**
 * A reel as it is drawn: the cut footage, the titles on the wall behind the person, and over it the clock and the remarks.
 * Every piece is a function of the frame number and the props, so a render is the same every time.
 */
import React, {useCallback, useLayoutEffect, useRef, useState} from 'react';
import {AbsoluteFill, Easing, OffthreadVideo, continueRender, delayRender, cancelRender, interpolate, random, staticFile, useCurrentFrame} from 'remotion';
import {FPS} from '../core/constants';
import {COLOR, FACE, PLACE} from './look';
import {clockAt, isBehind, matteName, shotAt, type Caption, type OnScreen, type ReelProps} from './timeline';

const clamp = {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'} as const;
/** Grows from small, a little past full size, and settles: how a sticker is put down. */
const pop = (into: number, frames = 6): number => interpolate(into, [0, frames * 0.6, frames], [0.55, 1.08, 1], clamp);
const settle = (into: number, frames: number): number => interpolate(into, [0, frames], [1, 0], {...clamp, easing: Easing.out(Easing.cubic)});

/** Frames a fast pan or zoom takes: the end of one shot and the start of the next. */
const FAST = {out: 3, in: 5} as const;

/** What the camera does at a frame: how close it is, how far aside, and how blurred by its own movement. */
function camera(props: ReelProps, frame: number): {scale: number; aside: number; blur: {x: number; y: number}} {
  const shot = shotAt(props.shots, frame);
  const next = props.shots[props.shots.indexOf(shot) + 1];
  const into = frame - shot.at;
  const creep = shot.push * interpolate(into, [0, Math.max(1, shot.frames - 1)], [0, 1], {...clamp, easing: Easing.out(Easing.quad)});
  const bump = shot.enter === 'bump' ? 0.07 * settle(into, 8) : 0;
  // A small push on every beat. None where the music rests.
  const t = frame / FPS;
  const rests = props.quiet.some((gap) => t >= gap.from && t < gap.to);
  const beat = props.beat && !rests && !shot.backwards ? 0.013 * Math.exp(-(t % props.beat) / 0.09) : 0;
  const leaving = next && frame >= next.at - FAST.out ? (frame - (next.at - FAST.out) + 1) / FAST.out : 0;
  const arriving = into < FAST.in ? (1 - into / FAST.in) ** 2 : 0;
  const pan = (next?.enter === 'whip' ? -(leaving ** 2) : 0) + (shot.enter === 'whip' ? arriving : 0);
  const dive = (next?.enter === 'zoom' ? leaving ** 2 : 0) + (shot.enter === 'zoom' ? arriving : 0);
  return {
    // Wide enough that a pan never shows the edge of the picture.
    scale: (1 + creep + bump + beat + 0.42 * dive) * (1 + 0.36 * Math.abs(pan)),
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

/** Made anew for every frame (its key is the frame's number), so that a frame never waits with the matte of another. */
const Picture: React.FC<{props: ReelProps; frame: number}> = ({props, frame}) => {
  const shot = shotAt(props.shots, frame);
  const into = frame - shot.at;
  const behind = props.texts.filter((text) => isBehind(text) && frame >= text.at && frame < text.until);
  const {ready, canvas, onVideoFrame} = usePerson(behind.length > 0, frame);
  const {scale, aside, blur} = camera(props, frame);
  const flash = shot.enter === 'flash' ? interpolate(into, [0, 6], [0.85, 0], clamp) : 0;
  const moving = blur.x + blur.y > 0.5;
  return (
    <AbsoluteFill style={{backgroundColor: COLOR.ink, overflow: 'hidden'}}>
      <svg width={0} height={0} style={{position: 'absolute'}}>
        <filter id="moving" x="-10%" y="-10%" width="120%" height="120%">
          <feGaussianBlur stdDeviation={`${blur.x.toFixed(1)} ${blur.y.toFixed(1)}`} edgeMode="duplicate" />
        </filter>
      </svg>
      <AbsoluteFill style={{transform: `translateX(${(aside * 100).toFixed(3)}%) scale(${scale.toFixed(5)})`, transformOrigin: shot.beside ? '50% 35%' : '50% 40%', ...(moving ? {filter: 'url(#moving)'} : {})}}>
        {ready ? <OffthreadVideo src={staticFile(props.picture)} muted style={{width: '100%', height: '100%'}} {...(onVideoFrame ? {onVideoFrame} : {})} /> : null}
        {behind.map((text) => <Behind key={`${text.kind}-${text.at}`} text={text} frame={frame} />)}
        {canvas}
      </AbsoluteFill>
      {shot.beside ? <div style={{position: 'absolute', left: 535, top: 0, width: 10, height: 1920, backgroundColor: COLOR.cream}} /> : null}
      {shot.backwards ? <Rewind into={into} /> : null}
      {flash > 0 ? <AbsoluteFill style={{backgroundColor: COLOR.cream, opacity: flash}} /> : null}
      {/* The clock is read against the top of the frame, and the remarks against the clothes: both a little darker. */}
      <AbsoluteFill style={{background: 'linear-gradient(180deg, rgba(43,24,32,0.26) 0%, rgba(43,24,32,0) 20%, rgba(43,24,32,0) 60%, rgba(43,24,32,0.26) 100%)'}} />
    </AbsoluteFill>
  );
};

const measured = new Map<string, number>();
/** How long a word is in the titles' face, at a size of one pixel. */
function lengthOf(text: string): number {
  const known = measured.get(text);
  if (known !== undefined) return known;
  const pen = document.createElement('canvas').getContext('2d')!;
  pen.font = `1000px ${FACE.serif}`;
  const length = pen.measureText(text).width / 1000;
  measured.set(text, length);
  return length;
}

/** A word that runs down the wall, its letters lying on their left side. `left` is the edge its feet stand on. */
const Down: React.FC<{text: string; left: number; top: number; size: number; shift?: number; opacity?: number}> = ({text, left, top, size, shift = 0, opacity = 1}) => (
  <div style={{position: 'absolute', left, top, transformOrigin: '0 0', transform: `translate(${size * 0.74}px, ${shift}px) rotate(90deg)`, height: size * 0.74, fontFamily: FACE.serif, fontSize: size, lineHeight: 0.74, letterSpacing: '-0.015em', whiteSpace: 'nowrap', color: COLOR.rose, opacity}}>{text}</div>
);

/** What stands on the wall, behind the person. */
const Behind: React.FC<{text: OnScreen; frame: number}> = ({text, frame}) => {
  const into = frame - text.at;
  const {label, figure, across} = PLACE;
  if (text.kind === 'confetti') return <Confetti into={into} half={0} />;
  if (text.kind === 'title') {
    // Whole on its first frame: that frame is also what the video looks like before anyone plays it.
    return <div style={{position: 'absolute', right: figure.right, top: figure.top, fontFamily: FACE.serif, fontSize: figure.size, lineHeight: 0.72, color: COLOR.rose}}>{text.text}</div>;
  }
  if (text.place === 'across') {
    return <div style={{position: 'absolute', left: across.x, top: across.y, transform: `translate(-50%, -50%) scale(${pop(into, 8)})`, fontFamily: FACE.serif, fontSize: across.size, lineHeight: 0.8, whiteSpace: 'nowrap', color: COLOR.rose}}>{text.text}</div>;
  }
  if (text.place === 'wall') {
    const size = 236;
    const line = `${text.text} `.repeat(5);
    const step = lengthOf(`${text.text} `) * size;
    return (
      <>
        {[0, 1, 2, 3, 4, 5].map((column) => {
          const from = into - column * 1.5;
          const way = column % 2 ? 1 : -1;
          // Each column is always moving, one up and the next down, and starts from outside the frame.
          return <Down key={column} text={line} left={18 + column * 180} top={-step * (1 + (column * 0.37) % 1)} size={size} shift={way * into * 3.2 + way * settle(from, 9) * -2100} />;
        })}
      </>
    );
  }
  const size = Math.min(label.size, label.length / lengthOf(text.text));
  // Written down the wall from the top, so that it never passes over anyone. Room at the sides for what hangs over a line.
  const written = (left: number, top: number, wait: number): React.ReactNode => (
    <div style={{position: 'absolute', left: left - 50, top, width: size * 0.74 + 100, height: (label.length + 40) * (1 - settle(into - wait, 9)), overflow: 'hidden'}}>
      <Down text={text.text} left={50} top={0} size={size} />
    </div>
  );
  return (
    <>
      {/* A "g" hangs below its line, which is to the left here: the line moves over by as much. */}
      {text.place === 'right' ? null : written(label.left + (/[gjpqy]/.test(text.text) ? size * 0.2 : 0), label.top, 0)}
      {text.place === 'left' ? null : written(1080 - label.right - size * 0.74, label.top - 150, text.place === 'both' ? 3 : 0)}
    </>
  );
};

/** Paper thrown up from both sides. Most of it falls behind the person. What is in front stays at the sides, off the face. */
const Confetti: React.FC<{into: number; half: 0 | 1}> = ({into, half}) => {
  const t = into / FPS;
  const colours = [COLOR.rose, COLOR.leaf, COLOR.gold, COLOR.cream, COLOR.rose];
  return (
    <>
      {Array.from({length: half ? 30 : 64}, (_, i) => {
        const roll = (what: string): number => random(`${half}-${i}-${what}`);
        const side = i % 2 ? 1 : -1;
        const speed = 3300 + roll('speed') * 3000;
        const angle = (48 + roll('angle') * 36) * (Math.PI / 180);
        const drag = (1 - Math.exp(-2.9 * t)) / 2.9;
        const x = (side < 0 ? -60 : 1140) - side * Math.cos(angle) * speed * drag * (half ? 0.24 : 0.8) + Math.sin(t * 5 + roll('sway') * 6) * 26;
        const y = 1480 - Math.sin(angle) * speed * drag + 330 * t * t;
        // What is in front is nearer, so it is larger.
        const width = (half ? 40 : 30) + roll('width') * (half ? 44 : 26);
        return <div key={i} style={{position: 'absolute', left: x, top: y, width, height: width * (0.45 + roll('height') * 0.5), borderRadius: roll('round') > 0.72 ? width : 5, backgroundColor: colours[i % colours.length], transform: `rotate(${(roll('turn') * 360 + t * 420 * (roll('way') - 0.5)).toFixed(1)}deg) scaleY(${Math.cos(t * (7 + roll('flip') * 7) + i).toFixed(3)})`}} />;
      })}
    </>
  );
};

/** Tape running back: lines that roll up the picture, and the two arrows of the button. */
const Rewind: React.FC<{into: number}> = ({into}) => (
  <AbsoluteFill>
    <AbsoluteFill style={{backgroundImage: 'repeating-linear-gradient(180deg, rgba(43,24,32,0.30) 0px, rgba(43,24,32,0.30) 5px, rgba(43,24,32,0) 5px, rgba(43,24,32,0) 14px)', backgroundPositionY: -into * 37}} />
    {[0, 1, 2].map((band) => (
      <div key={band} style={{position: 'absolute', left: 0, width: 1080, height: 46 + band * 22, top: (((band * 760 - into * 173) % 2100) + 2100) % 2100 - 90, backgroundColor: COLOR.cream, opacity: 0.34}} />
    ))}
    <svg viewBox="0 0 220 120" style={{position: 'absolute', left: 390, top: 800, width: 300}}>
      <path d="M106 8 L106 112 L10 60 Z M210 8 L210 112 L114 60 Z" fill={COLOR.cream} stroke={COLOR.ink} strokeWidth={8} strokeLinejoin="round" />
    </svg>
  </AbsoluteFill>
);

/** Digits that keep their place: each in a cell of its own, so a 1 next to a 0 does not make the clock shake. */
const Digits: React.FC<{text: string; size: number}> = ({text, size}) => (
  <span style={{display: 'inline-flex', fontFamily: FACE.loud, fontWeight: 800, fontSize: size, lineHeight: 1, height: size * 0.78, alignItems: 'center'}}>
    {Array.from(text).map((ch, i) => (
      <span key={i} style={{display: 'inline-block', width: size * (ch === ':' ? 0.3 : 0.58), textAlign: 'center', transform: ch === ':' ? 'translateY(-4%)' : undefined}}>
        {ch}
      </span>
    ))}
  </span>
);

const Clock: React.FC<{props: ReelProps; frame: number}> = ({props, frame}) => {
  const left = clockAt(props, frame);
  const last = props.texts.find((text) => text.kind === 'stamp');
  const made = last !== undefined && frame >= last.at;
  const hurry = !made && left <= 60;
  const ground = made ? COLOR.leaf : hurry ? COLOR.rose : COLOR.cream;
  const ink = made || hurry ? COLOR.cream : COLOR.ink;
  const share = left / props.clock.seconds;
  const round = 2 * Math.PI * 27;
  // In the last minute it jumps on every half beat.
  const urge = hurry && props.beat ? 0.06 * Math.exp(-((frame / FPS) % (props.beat / 2)) / 0.07) : 0;
  const beat = made ? pop(frame - last.at, 8) : 1 + urge;
  return (
    <div style={{position: 'absolute', ...PLACE.clock, display: 'flex', alignItems: 'center', gap: 20, padding: '20px 32px 20px 24px', borderRadius: 74, backgroundColor: ground, color: ink, boxShadow: '0 10px 30px rgba(43,24,32,0.30)', transform: `scale(${beat})`, transformOrigin: 'left center'}}>
      <svg viewBox="0 0 72 72" width={84} height={84}>
        <circle cx={36} cy={36} r={27} fill="none" stroke={ink} strokeOpacity={0.2} strokeWidth={11} />
        {made ? (
          <path d="M23 37 L33 47 L50 27" fill="none" stroke={ink} strokeWidth={9} strokeLinecap="round" strokeLinejoin="round" />
        ) : (
          <circle cx={36} cy={36} r={27} fill="none" stroke={hurry ? ink : COLOR.rose} strokeWidth={11} strokeLinecap="round" strokeDasharray={`${round * share} ${round}`} transform="rotate(-90 36 36)" />
        )}
      </svg>
      <Digits text={`${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`} size={104} />
    </div>
  );
};

/** A word on a paper sticker: rose while it is said, cream after. It appears as the voice says it. */
const Sticker: React.FC<{text: string; into: number; spoken: boolean; size: number}> = ({text, into, spoken, size}) => (
  <span style={{display: 'inline-block', opacity: into < 0 ? 0 : 1, transform: `scale(${into < 0 ? 1 : pop(into)})`, padding: `${size * 0.1}px ${size * 0.26}px ${size * 0.02}px`, borderRadius: size * 0.26, backgroundColor: spoken ? COLOR.rose : COLOR.cream, color: spoken ? COLOR.cream : COLOR.ink, fontFamily: FACE.loud, fontWeight: 800, fontSize: size, lineHeight: 1.08, whiteSpace: 'nowrap', boxShadow: '0 8px 22px rgba(43,24,32,0.32)'}}>
    {text}
  </span>
);

const Captions: React.FC<{captions: Caption[]; frame: number}> = ({captions, frame}) => {
  const page = captions.find((each) => frame >= each.at && frame < each.until);
  if (!page) return null;
  // One long word takes the whole width; three short ones share it.
  const longest = Math.max(...page.words.map((word) => word.text.length));
  const size = longest > 11 ? 100 : 112;
  return (
    <div style={{position: 'absolute', left: PLACE.captions.centre - PLACE.captions.width / 2, top: page.high ? PLACE.captions.high : PLACE.captions.y, width: PLACE.captions.width, transform: 'translateY(-50%)', display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: '16px 14px'}}>
      {page.words.map((word, i) => (
        <Sticker key={i} text={word.text} into={frame - word.at} spoken={frame < word.until} size={size} />
      ))}
    </div>
  );
};

/** A small card with a remark on it. */
const Card: React.FC<{children: React.ReactNode; size?: number; ground?: string; ink?: string; style?: React.CSSProperties}> = ({children, size = 108, ground = COLOR.cream, ink = COLOR.ink, style}) => (
  <div style={{padding: `${size * 0.13}px ${size * 0.33}px ${size * 0.2}px`, borderRadius: size * 0.24, backgroundColor: ground, color: ink, fontFamily: FACE.serif, fontStyle: 'italic', fontSize: size, lineHeight: 1, whiteSpace: 'nowrap', boxShadow: '0 10px 30px rgba(43,24,32,0.28)', ...style}}>{children}</div>
);

/** What is in front of everything. */
const Text: React.FC<{text: OnScreen; frame: number}> = ({text, frame}) => {
  const into = frame - text.at;
  switch (text.kind) {
    case 'label':
      return null;
    case 'confetti':
      return <Confetti into={into} half={1} />;
    case 'title':
      return text.small ? (
        <div style={{position: 'absolute', left: PLACE.aside.centre - 540, width: 1080, top: PLACE.aside.y, transform: 'translateY(-50%)', display: 'flex', justifyContent: 'center'}}>
          <Card size={124}>{text.small}</Card>
        </div>
      ) : null;
    case 'aside':
      return (
        <div style={{position: 'absolute', left: PLACE.aside.centre - PLACE.aside.width / 2, width: PLACE.aside.width, top: text.high ? PLACE.aside.high : PLACE.aside.y, transform: 'translateY(-50%)', display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 16}}>
          {text.parts!.map((part) => (
            <Card key={part.at} style={{opacity: frame < part.at ? 0 : 1, transform: `scale(${frame < part.at ? 1 : pop(frame - part.at)})`}}>{part.text}</Card>
          ))}
        </div>
      );
    case 'stamp': {
      const slam = interpolate(into, [0, 5, 8], [2.1, 0.95, 1], {...clamp, easing: Easing.in(Easing.quad)});
      return (
        <div style={{position: 'absolute', left: 0, width: 1080, top: PLACE.stamp.y, transform: `translateY(-50%) rotate(-6deg) scale(${slam})`, textAlign: 'center', opacity: interpolate(into, [0, 2], [0, 1], clamp)}}>
          <div style={{display: 'inline-block', padding: '26px 60px 40px', borderRadius: 34, backgroundColor: COLOR.leaf, boxShadow: '0 16px 40px rgba(43,24,32,0.40)', color: COLOR.cream, fontFamily: FACE.serif}}>
            <div style={{fontSize: 206, lineHeight: 0.92, whiteSpace: 'nowrap'}}>{text.text}</div>
            {text.small ? <div style={{fontStyle: 'italic', fontSize: 128, lineHeight: 0.95}}>{text.small}</div> : null}
          </div>
        </div>
      );
    }
    case 'halves':
      return (
        <>
          {[text.text, text.small ?? ''].map((label, half) => (
            <div key={half} style={{position: 'absolute', left: half * 540, width: 540, top: PLACE.halves.y, display: 'flex', justifyContent: 'center', transform: `scale(${pop(into - half * 3)})`, opacity: into < half * 3 ? 0 : 1}}>
              <Card size={84} {...(half ? {ground: COLOR.rose, ink: COLOR.cream} : {})}>{label}</Card>
            </div>
          ))}
        </>
      );
  }
};

export const ReelVideo: React.FC<ReelProps> = (props) => {
  const frame = useCurrentFrame();
  return (
    <AbsoluteFill>
      <Picture key={frame} props={props} frame={frame} />
      {props.texts.filter((text) => frame >= text.at && frame < text.until).map((text) => <Text key={`${text.kind}-${text.at}`} text={text} frame={frame} />)}
      <Captions captions={props.captions} frame={frame} />
      {/* The hook shows what is to come, so its time would only confuse: the clock starts after it. */}
      {props.texts.some((text) => text.kind === 'title' && frame >= text.at && frame < text.until) ? null : <Clock props={props} frame={frame} />}
    </AbsoluteFill>
  );
};
