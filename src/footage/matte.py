"""
Where the person is in each frame of a shot, so that a title can stand behind them. Raw rgb24 frames come in on stdin, and
one PNG for each goes to a folder: white, as opaque as the person is there. Nothing in the picture is changed by it.

    python -I matte.py <model.onnx> <width> <height> <folder> [moving]

The network is Robust Video Matting, which follows a person from frame to frame, hair and motion blur included. It is
fetched when it is first needed and is no part of this repository. Only numpy and openvino are needed.
"""
import itertools
import os
import struct
import sys
import zlib

import numpy as np
import openvino as ov

# The network looks at the whole frame at this share of its size, and at the edges in full.
SHARE = 0.3
# It remembers the frames before, and is unsure of a person it has just met. So it first sees this many frames of the shot
# backwards, and knows them when it comes to the first one.
WARM_UP = 12
# Even so it can miss a part of them in the first frames. What is the person in all of these frames, once it is sure, was
# the person before them too. Not in a shot where they cross the frame ("moving"): there it would open a gap ahead of them.
SURE = (10, 17)
# White cloth in front of a white door is half taken for the door. A place is filled where this wide a square around it is
# mostly the person: inside them, that is, and never at an edge, where half of the square is the wall.
SQUARE = 97


def filled(alpha):
    side = SQUARE // 2
    sums = np.pad(np.pad(alpha, side, mode='edge'), ((1, 0), (1, 0))).cumsum(0, np.float64).cumsum(1)
    around = (sums[SQUARE:, SQUARE:] - sums[:-SQUARE, SQUARE:] - sums[SQUARE:, :-SQUARE] + sums[:-SQUARE, :-SQUARE]) / SQUARE**2
    share = ((around - 0.62) / 0.16).clip(0, 1)
    return np.maximum(alpha, share * share * (3 - 2 * share))


def png(alpha):
    height, width = alpha.shape
    rows = np.empty((height, 1 + width * 2), np.uint8)
    rows[:, 0] = 0
    rows[:, 1::2] = 255
    rows[:, 2::2] = alpha
    chunk = lambda kind, data: struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 4, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(rows.tobytes(), 2)) + chunk(b'IEND', b'')


def main():
    file, width, height, folder = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), sys.argv[4]
    core = ov.Core()
    model = core.read_model(file)
    model.reshape({'src': [1, 3, height, width], **{f'r{i}i': [1, -1, -1, -1] for i in (1, 2, 3, 4)}, 'downsample_ratio': [1]})
    run = core.compile_model(model, 'CPU', {'PERFORMANCE_HINT': 'LATENCY'})
    alpha_out, memory_out = run.output('pha'), [run.output(f'r{i}o') for i in (1, 2, 3, 4)]
    memory = [np.zeros([1, 1, 1, 1], np.float32)] * 4
    share = np.array([SHARE], np.float32)
    size = width * height * 3

    def frames():
        while data := sys.stdin.buffer.read(size):
            if len(data) != size:
                sys.exit(f'a frame of {len(data)} bytes came in, not {size}')
            yield (np.frombuffer(data, np.uint8).reshape(height, width, 3).transpose(2, 0, 1)[None] / 255).astype(np.float32)

    def look(frame):
        made = run({'src': frame, 'r1i': memory[0], 'r2i': memory[1], 'r3i': memory[2], 'r4i': memory[3], 'downsample_ratio': share})
        memory[:] = [made[out].copy() for out in memory_out]
        return made[alpha_out][0, 0].clip(0, 1)

    coming = frames()
    first = list(itertools.islice(coming, WARM_UP))
    for frame in reversed(first):
        look(frame)
    mattes = (filled(look(frame)) for frame in itertools.chain(first, coming))
    start = list(itertools.islice(mattes, SURE[1]))
    sure = np.min(start[min(SURE[0], len(start) - 1):], axis=0)
    if sys.argv[5:] != ['moving']:
        start = [np.maximum(alpha, sure) if number < SURE[0] else alpha for number, alpha in enumerate(start)]
    for number, alpha in enumerate(itertools.chain(start, mattes)):
        with open(os.path.join(folder, f'{number:04d}.png'), 'wb') as out:
            out.write(png((alpha * 255 + 0.5).astype(np.uint8)))


if __name__ == '__main__':
    main()
