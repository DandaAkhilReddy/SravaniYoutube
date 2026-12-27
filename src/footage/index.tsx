import React from 'react';
import {Composition, registerRoot} from 'remotion';
import {FPS, HEIGHT, WIDTH} from '../core/constants';
import {ReelVideo} from './Reel';
import './look';
import type {ReelProps} from './timeline';

const EMPTY: ReelProps = {frames: 1, picture: '', shots: [], captions: [], texts: [], quiet: [], beat: null, clock: {seconds: 60}};

registerRoot(() => (
  <Composition id="Reel" component={ReelVideo} width={WIDTH} height={HEIGHT} fps={FPS} durationInFrames={1} defaultProps={EMPTY} calculateMetadata={({props}) => ({durationInFrames: props.frames})} />
));
