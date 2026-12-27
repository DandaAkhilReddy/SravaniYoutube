/**
 * A reel as it is drawn: the cut footage, and over it the clock, the words and the labels. Every piece is a function of
 * the frame number and the props, so a render is the same every time.
 */
import React from 'react';
import {AbsoluteFill, Easing, OffthreadVideo, interpolate, staticFile, useCurrentFrame} from 'remotion';
import {COLOR, FACE, PLACE} from './look';
import {clockAt, shotAt, type Caption, type OnScreen, type ReelProps} from './timeline';

const clamp = {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'} as const;
/** Grows from small, a little past full size, and settles: how a sticker is put down. */
const pop = (into: number, frames = 6): number => interpolate(into, [0, frames * 0.6, frames], [0.55, 1.08, 1], clamp);

const Picture: React.FC<{props: ReelProps; frame: number}> = ({props, frame}) => {
  const shot = shotAt(props.shots, frame);
  const into = frame - shot.at;
  const creep = shot.push * interpolate(into, [0, Math.max(1, shot.frames - 1)], [0, 1], {...clamp, easing: Easing.out(Easing.quad)});
  const bump = shot.enter === 'bump' ? 0.07 * interpolate(into, [0, 8], [1, 0], {...clamp, easing: Easing.out(Easing.cubic)}) : 0;
  const flash = shot.enter === 'flash' ? interpolate(into, [0, 6], [0.85, 0], clamp) : 0;
  return (
    <AbsoluteFill style={{backgroundColor: COLOR.ink, overflow: 'hidden'}}>
      <AbsoluteFill style={{transform: `scale(${1 + creep + bump})`, transformOrigin: shot.beside ? '50% 35%' : '50% 40%'}}>
        <OffthreadVideo src={staticFile(props.picture)} muted style={{width: '100%', height: '100%'}} />
      </AbsoluteFill>
      {shot.beside ? <div style={{position: 'absolute', left: 535, top: 0, width: 10, height: 1920, backgroundColor: COLOR.cream}} /> : null}
      {shot.backwards ? <Rewind into={into} /> : null}
      {flash > 0 ? <AbsoluteFill style={{backgroundColor: COLOR.cream, opacity: flash}} /> : null}
      {/* The clock is read against the top of the frame, and the captions against her dress: both a little darker. */}
      <AbsoluteFill style={{background: 'linear-gradient(180deg, rgba(43,24,32,0.34) 0%, rgba(43,24,32,0) 22%, rgba(43,24,32,0) 58%, rgba(43,24,32,0.30) 100%)'}} />
    </AbsoluteFill>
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
  const beat = made ? pop(frame - last.at, 8) : 1;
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

const Text: React.FC<{text: OnScreen; frame: number}> = ({text, frame}) => {
  const into = frame - text.at;
  const gone = interpolate(frame, [text.until - 4, text.until], [1, 0], clamp);
  switch (text.kind) {
    case 'title':
      // Whole on its first frame: that frame is also what the video looks like before anyone plays it.
      return (
        <div style={{position: 'absolute', left: PLACE.title.centre - 540, width: 1080, top: PLACE.title.y, transform: `translateY(-50%) scale(${interpolate(into, [0, 5, 9], [1.06, 0.99, 1], clamp)})`, textAlign: 'center', opacity: gone}}>
          <div style={{fontFamily: FACE.loud, fontWeight: 800, fontSize: 194, lineHeight: 0.9, letterSpacing: -4, color: COLOR.cream, WebkitTextStroke: `22px ${COLOR.ink}`, paintOrder: 'stroke fill', textShadow: `0 12px 0 ${COLOR.rose}`}}>{text.text}</div>
          {text.small ? <div style={{marginTop: 6, fontFamily: FACE.quiet, fontStyle: 'italic', fontSize: 150, lineHeight: 1, color: COLOR.cream, WebkitTextStroke: `14px ${COLOR.ink}`, paintOrder: 'stroke fill'}}>{text.small}</div> : null}
        </div>
      );
    case 'aside':
      return (
        <div style={{position: 'absolute', left: 0, width: 1080, top: PLACE.aside.y, textAlign: 'center', fontFamily: FACE.quiet, fontStyle: 'italic', fontSize: 104, lineHeight: 1, color: COLOR.ink, opacity: interpolate(into, [0, 8], [0, 1], clamp)}}>{text.text}</div>
      );
    case 'tag':
      return (
        <div style={{position: 'absolute', ...PLACE.tag, transform: `rotate(-3deg) scale(${pop(into)})`, transformOrigin: 'left center', padding: '14px 26px 4px', borderRadius: 18, backgroundColor: COLOR.leaf, color: COLOR.cream, fontFamily: FACE.loud, fontWeight: 800, fontSize: 62, lineHeight: 1.05, boxShadow: '0 8px 22px rgba(43,24,32,0.30)'}}>{text.text}</div>
      );
    case 'stamp': {
      const slam = interpolate(into, [0, 5, 8], [2.1, 0.95, 1], {...clamp, easing: Easing.in(Easing.quad)});
      return (
        <div style={{position: 'absolute', left: 0, width: 1080, top: PLACE.stamp.y, transform: `translateY(-50%) rotate(-7deg) scale(${slam})`, textAlign: 'center', opacity: interpolate(into, [0, 2], [0, 1], clamp)}}>
          <div style={{display: 'inline-block', padding: '30px 54px 22px', borderRadius: 34, backgroundColor: COLOR.leaf, border: `12px solid ${COLOR.cream}`, boxShadow: '0 16px 40px rgba(43,24,32,0.40)', color: COLOR.cream}}>
            <div style={{fontFamily: FACE.loud, fontWeight: 800, fontSize: 158, lineHeight: 0.9}}>{text.text}</div>
            {text.small ? <div style={{fontFamily: FACE.quiet, fontStyle: 'italic', fontSize: 122, lineHeight: 1}}>{text.small}</div> : null}
          </div>
        </div>
      );
    }
    case 'halves':
      return (
        <>
          {[text.text, text.small ?? ''].map((label, half) => (
            <div key={half} style={{position: 'absolute', left: half * 540, width: 540, top: PLACE.halves.y, textAlign: 'center', transform: `scale(${pop(into - half * 3)})`, opacity: into < half * 3 ? 0 : 1}}>
              <span style={{display: 'inline-block', padding: '12px 30px 2px', borderRadius: 20, backgroundColor: half ? COLOR.leaf : COLOR.ink, color: COLOR.cream, fontFamily: FACE.loud, fontWeight: 800, fontSize: 76, lineHeight: 1.08}}>{label}</span>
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
      <Picture props={props} frame={frame} />
      {props.texts.filter((text) => frame >= text.at && frame < text.until).map((text) => <Text key={`${text.kind}-${text.at}`} text={text} frame={frame} />)}
      <Captions captions={props.captions} frame={frame} />
      {/* The hook shows what is to come, so its time would only confuse: the clock starts after it. */}
      {props.texts.some((text) => text.kind === 'title' && frame >= text.at && frame < text.until) ? null : <Clock props={props} frame={frame} />}
    </AbsoluteFill>
  );
};
