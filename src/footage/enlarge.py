"""
Enlarges frames three times, for a 4K reel. Raw rgb24 frames come in on stdin and go out on stdout.

    python -I enlarge.py <folder with the two weight files> <width> <height>

A small published network (Real-ESRGAN's "general" one, BSD-3-Clause) draws the finer edges that plain enlarging leaves
soft. A network like it also smooths skin, and it was not at the mirror: so whatever it changed at the footage's own size
is put back. Two things are not, because they are the phone's and not the person's: differences too faint to see, and the
patches of colour that a messenger's compression leaves. What is left is the footage, with sharper edges and less dirt.

Only numpy and openvino are needed. The weights are a pickle, which can run code when it is opened, so they are read by an
unpickler that can build tensors and dictionaries and nothing else.
"""
import collections
import io
import os
import pickle
import sys
import zipfile

import numpy as np
import openvino as ov
from openvino import opset13 as op

# The network comes in two versions: one that cleans strongly and one that hardly does. This is the even mix of the two.
WEIGHTS = ('realesr-general-x4v3.pth', 'realesr-general-wdn-x4v3.pth')
# The network enlarges four times. It is given three quarters of the footage's size: all the detail there is in a
# compressed recording, in half of the time.
SHARE = 0.75
TIMES = 3
# A difference of brightness under this, of 255, is noise and is left out.
FAINT = 1.6 / 255
# Colour is put back averaged over this many pixels: wider than a block of the compression, so no block comes back.
COLOUR_PATCH = 31
# The network leaves a dotted pattern of about one level in even areas. Detail as faint as that is evened out.
DOTS = 1.8 / 255


def weights(path):
    archive = zipfile.ZipFile(path)
    root = archive.namelist()[0].split('/')[0]

    def tensor(storage, offset, size, stride, *_):
        flat = storage[offset:]
        return np.lib.stride_tricks.as_strided(flat, size, [step * flat.itemsize for step in stride]).copy()

    class OnlyTensors(pickle.Unpickler):
        def find_class(self, module, name):
            known = {('collections', 'OrderedDict'): collections.OrderedDict, ('torch._utils', '_rebuild_tensor_v2'): tensor, ('torch', 'FloatStorage'): np.float32}
            if (module, name) not in known:
                raise pickle.UnpicklingError(f'{os.path.basename(path)} asks for {module}.{name}, which a weight file does not need')
            return known[(module, name)]

        def persistent_load(self, pid):
            return np.frombuffer(archive.read(f'{root}/data/{pid[2]}'), pid[1])

    loaded = OnlyTensors(io.BytesIO(archive.read(f'{root}/data.pkl'))).load()
    return loaded.get('params_ema', loaded.get('params', loaded))


def resized(x, height, width, mode='cubic'):
    return op.interpolate(x, np.array([height, width], np.int64), mode, 'sizes', antialias=mode != 'nearest' and height < x.get_output_partial_shape(0)[2].get_length(), cube_coeff=-0.5, axes=np.array([2, 3], np.int64))


def network(small, folder):
    clean, plain = (weights(os.path.join(folder, name)) for name in WEIGHTS)
    x = small
    for i in sorted({int(name.split('.')[1]) for name in clean}):
        w = ((clean[f'body.{i}.weight'] + plain[f'body.{i}.weight']) / 2).astype(np.float32)
        if w.ndim == 4:
            bias = ((clean[f'body.{i}.bias'] + plain[f'body.{i}.bias']) / 2).astype(np.float32)
            x = op.add(op.convolution(x, w, [1, 1], [1, 1], [1, 1], [1, 1]), bias.reshape(1, -1, 1, 1))
        else:
            x = op.prelu(x, w)
    height, width = (small.get_output_partial_shape(0)[axis].get_length() for axis in (2, 3))
    return op.add(op.depth_to_space(x, 'depth_first', 4), resized(small, height * 4, width * 4, 'nearest'))


def average(x, size):
    # Down the columns and then along the rows: the same average, for a fraction of the work.
    edge = (size - 1) // 2
    x = op.avg_pool(x, [1, 1], [edge, 0], [edge, 0], [size, 1], True)
    return op.avg_pool(x, [1, 1], [0, edge], [0, edge], [1, size], True)


def shrunk(x, times):
    return op.avg_pool(x, [times, times], [0, 0], [0, 0], [times, times], True)


def build(folder, width, height):
    frame = op.parameter([height, width, 3], np.uint8)
    x = op.divide(op.unsqueeze(op.transpose(op.convert(frame, np.float32), [2, 0, 1]), 0), np.float32(255))
    big = network(resized(x, round(height * SHARE), round(width * SHARE)), folder)
    luma = np.array([0.299, 0.587, 0.114], np.float32).reshape(1, 3, 1, 1)
    for turn in range(2):
        lost = op.subtract(x, shrunk(big, TIMES))
        light = op.reduce_sum(op.multiply(lost, luma), np.array([1], np.int64), True)
        back = op.multiply(op.sign(light), op.relu(op.subtract(op.abs(light), np.float32(FAINT))))
        if turn == 0:
            back = op.add(back, average(average(op.subtract(lost, light), COLOUR_PATCH), COLOUR_PATCH))
        big = op.add(big, resized(back, height * TIMES, width * TIMES))
    even = average(average(big, 5), 5)
    detail = op.subtract(big, even)
    big = op.add(even, op.multiply(op.sign(detail), op.relu(op.subtract(op.abs(detail), np.float32(DOTS)))))
    out = op.convert(op.round(op.multiply(op.clamp(big, 0.0, 1.0), np.float32(255)), 'half_to_even'), np.uint8)
    return ov.Model([op.transpose(op.squeeze(out, 0), [1, 2, 0])], [frame], 'enlarge')


def main():
    folder, width, height = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
    if width % 4 or height % 4:
        sys.exit(f'{width}x{height}: both sides have to be a multiple of 4')
    model = ov.Core().compile_model(build(folder, width, height), 'CPU', {'PERFORMANCE_HINT': 'LATENCY'})
    size = width * height * 3
    before = done = None
    while True:
        data = sys.stdin.buffer.read(size)
        if not data:
            return
        if len(data) != size:
            sys.exit(f'a frame of {len(data)} bytes came in, not {size}')
        # Slowed footage shows a frame more than once.
        if data != before:
            before, done = data, model([np.frombuffer(data, np.uint8).reshape(height, width, 3)])[0].tobytes()
        sys.stdout.buffer.write(done)


if __name__ == '__main__':
    main()
