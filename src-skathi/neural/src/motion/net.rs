//! RIFE 4.22-lite taken apart into what the systems' backends run: five short chains of convolutions, and between
//! them the small arithmetic a shader does (`Stage`).
//!
//! As PyTorch runs it, each block reads a picture-sized stack of the two frames moved by the motion found so far,
//! shrinks it, and enlarges its answer again. Nothing here keeps such a stack: a shader works out each block's input
//! at the size the block reads it at, and adds the blocks' answers up where they are asked for. That took a frame from
//! 20 ms (the whole network in CoreML) to a third of it.

use crate::onnx::{Blob, Net, Op};

/// `scripts/convert-rife.py` made it. MIT, so it is part of the player (THIRD-PARTY-NOTICES).
static WEIGHTS: &[u8] = include_bytes!("../../models/rife-4.22-lite.f16");

/// The features of one frame the blocks read beside its colours: 4 channels, as large as the frame.
pub const FEATURES: usize = 4;
/// What a block answers for the next one: the motion to each frame (2 + 2), the mask, and 8 of its own.
pub const ANSWER: usize = 13;
/// The last block's: nothing reads the 8.
pub const LAST: usize = 5;
/// By how much each block's picture is smaller than the frame.
pub const SCALES: [usize; 4] = [8, 4, 2, 1];
/// The frame's sides must be multiples of this: the first block halves its eighth twice.
pub const MULTIPLE: usize = 32;

/// Channels a block reads: the frames, their features and the time, then also the mask, the last answer's own 8 and the
/// motion.
pub fn reads(block: usize) -> usize {
    if block == 0 { 3 + 3 + 2 * FEATURES + 1 } else { 3 + 3 + 2 * FEATURES + 1 + 1 + 8 + 4 }
}

struct Reader(&'static [u8]);

impl Reader {
    fn blob(&mut self, shape: &[usize]) -> Blob {
        let n = shape.iter().product::<usize>() * 2;
        let (a, b) = self.0.split_at(n);
        self.0 = b;
        Blob { shape: shape.to_vec(), data: a.as_chunks().0.iter().map(|&c| u16::from_le_bytes(c)).collect() }
    }

    fn conv(&mut self, x: usize, from: usize, to: usize, stride: usize) -> Op {
        let (weight, bias) = (self.blob(&[to, from, 3, 3]), self.blob(&[to]));
        if stride == 2 { Op::Halve { x, weight, bias } } else { Op::Conv { x, weight, bias } }
    }

    fn double(&mut self, x: usize, from: usize, to: usize) -> Op {
        Op::Double { x, weight: self.blob(&[from, to, 4, 4]), bias: self.blob(&[to]) }
    }

    fn encoder(&mut self) -> Net {
        let ops = vec![
            self.conv(0, 3, 16, 2),
            Op::Leaky { x: 1 },
            self.conv(2, 16, 16, 1),
            Op::Leaky { x: 3 },
            self.conv(4, 16, 16, 1),
            Op::Leaky { x: 5 },
            self.double(6, 16, FEATURES),
        ];
        Net { channels: 3, output: ops.len(), ops, multiple: 2 }
    }

    fn block(&mut self, block: usize) -> Net {
        let c = [192, 128, 64, 32][block];
        let answer = if block == 3 { LAST } else { ANSWER };
        let mut ops = vec![self.conv(0, reads(block), c / 2, 2), Op::Leaky { x: 1 }, self.conv(2, c / 2, c, 2), Op::Leaky { x: 3 }];
        for _ in 0..8 {
            let x = ops.len();
            ops.push(self.conv(x, c, c, 1));
            ops.push(Op::Add { x: x + 1, y: x });
            ops.push(Op::Leaky { x: x + 2 });
        }
        let last = self.double(ops.len(), c, answer * 4);
        ops.push(last);
        ops.push(Op::Shuffle { x: ops.len(), by: 2 });
        Net { channels: reads(block), output: ops.len(), ops, multiple: 4 }
    }
}

/// The encoder, and the four blocks in their order.
pub fn nets() -> (Net, [Net; 4]) {
    let mut r = Reader(WEIGHTS);
    let encoder = r.encoder();
    let blocks = std::array::from_fn(|b| r.block(b));
    debug_assert!(r.0.is_empty());
    (encoder, blocks)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_file_is_the_network() {
        let mut r = Reader(WEIGHTS);
        let encoder = r.encoder();
        assert_eq!((encoder.scale(encoder.output), encoder.widths()[encoder.output]), (Some(1.0), FEATURES));
        for b in 0..4 {
            let n = r.block(b);
            assert_eq!(n.scale(n.output), Some(1.0));
            assert_eq!(n.widths()[n.output], if b == 3 { LAST } else { ANSWER });
        }
        assert!(r.0.is_empty());
    }
}
