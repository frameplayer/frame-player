"""The motion network's weights, as `src/motion/net.rs` reads them.

    python convert-rife.py flownet_v4.22.lite.pkl models/rife-4.22-lite.f16

RIFE 4.22-lite by hzwer (Practical-RIFE, MIT), the file as HolyWu/vs-rife publishes it (release `model`), sha256
8f6fb9105ba9e946762ee7190acbca3ca1cf14193eb81ca0955d492fb8558692. Half floats one after another, in the order of the
network's steps, a weight before its bias. Left out: the teacher, the time map, and what the last block draws for a next
one. A block's `beta` is a number for each channel its convolution's result is multiplied with, so it is folded in.
"""
import hashlib, sys
import torch

SHA = '8f6fb9105ba9e946762ee7190acbca3ca1cf14193eb81ca0955d492fb8558692'
data = open(sys.argv[1], 'rb').read()
assert hashlib.sha256(data).hexdigest() == SHA, 'another file'
d = {k.removeprefix('module.'): v for k, v in torch.load(sys.argv[1], map_location='cpu', weights_only=True).items()}
out = bytearray()


def put(t):
    h = t.contiguous().half()
    assert torch.isfinite(h).all()
    out.extend(h.numpy().astype('<f2').tobytes())


for i in range(4):
    put(d[f'encode.cnn{i}.weight'])
    put(d[f'encode.cnn{i}.bias'])
for b in range(4):
    n = f'block{b}.'
    for i in range(2):
        put(d[f'{n}conv0.{i}.0.weight'])
        put(d[f'{n}conv0.{i}.0.bias'])
    for i in range(8):
        beta = d[f'{n}convblock.{i}.beta'].flatten()
        put(d[f'{n}convblock.{i}.conv.weight'] * beta[:, None, None, None])
        put(d[f'{n}convblock.{i}.conv.bias'] * beta)
    # Four channels of the shuffle for each of flow (4), mask (1) and what the next block reads (8).
    keep = 4 * (5 if b == 3 else 13)
    put(d[f'{n}lastconv.0.weight'][:, :keep])
    put(d[f'{n}lastconv.0.bias'][:keep])
open(sys.argv[2], 'wb').write(out)
print(len(out), hashlib.sha256(out).hexdigest())
