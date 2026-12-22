//! A network written as the package CoreML reads, on the viewer's own machine.
//!
//! CoreML takes only its own format, and the authors of the networks publish ONNX. Converting one is
//! theirs to allow, and a converted copy could not be handed out (docs/ROADMAP.md, 42), so the player
//! writes the package itself out of the file the viewer downloaded: an "ML program" of one function, its
//! weights in the file beside it. The format is protobuf by Apple's published schema (`Model.proto`,
//! `MIL.proto` of coremltools), of which this needs a dozen messages.
//!
//! The picture's size is part of the program: the neural engine takes no other kind quickly.

use std::io;
use std::path::Path;

use crate::onnx::{Blob, Net, Op};

pub const INPUT: &str = "x";

/// MIL's numbers for what a tensor holds.
#[derive(Clone, Copy)]
enum Kind {
    Bool = 1,
    Text = 2,
    Half = 10,
    Int = 23,
    Unsigned = 33,
}

/// A message being written.
#[derive(Default)]
struct Msg(Vec<u8>);

impl Msg {
    fn varint(&mut self, mut v: u64) {
        while v >= 0x80 {
            self.0.push(v as u8 | 0x80);
            v >>= 7;
        }
        self.0.push(v as u8);
    }
    fn int(mut self, field: u32, v: u64) -> Self {
        self.varint(u64::from(field) << 3);
        self.varint(v);
        self
    }
    fn bytes(mut self, field: u32, b: &[u8]) -> Self {
        self.varint(u64::from(field) << 3 | 2);
        self.varint(b.len() as u64);
        self.0.extend_from_slice(b);
        self
    }
    fn text(self, field: u32, s: &str) -> Self {
        self.bytes(field, s.as_bytes())
    }
    fn msg(self, field: u32, m: Msg) -> Self {
        self.bytes(field, &m.0)
    }
    /// An entry of a map from text.
    fn entry(self, field: u32, key: &str, value: Msg) -> Self {
        self.msg(field, Msg::default().text(1, key).msg(2, value))
    }
}

fn tensor_type(kind: Kind, shape: &[usize]) -> Msg {
    let mut t = Msg::default().int(1, kind as u64).int(2, shape.len() as u64);
    for &d in shape {
        t = t.msg(3, Msg::default().msg(1, Msg::default().int(1, d as u64)));
    }
    Msg::default().msg(1, t)
}

fn named(name: &str, kind: Kind, shape: &[usize]) -> Msg {
    Msg::default().text(1, name).msg(2, tensor_type(kind, shape))
}

/// A value written in the program itself; `field` is the kind's place in `TensorValue`.
fn immediate(kind: Kind, shape: &[usize], field: u32, values: Msg) -> Msg {
    Msg::default().msg(2, tensor_type(kind, shape)).msg(3, Msg::default().msg(1, Msg::default().msg(field, values)))
}

fn string(s: &str) -> Msg {
    immediate(Kind::Text, &[], 4, Msg::default().text(1, s))
}

fn whole(shape: &[usize], v: &[i32]) -> Msg {
    let mut packed = Msg::default();
    for &i in v {
        packed.varint(i64::from(i) as u64);
    }
    immediate(Kind::Int, shape, 2, Msg::default().bytes(1, &packed.0))
}

#[derive(Default)]
struct Program {
    block: Msg,
    weights: Vec<u8>,
    blobs: u32,
    constants: u32,
}

impl Program {
    fn constant(&mut self, kind: Kind, shape: &[usize], value: Msg) -> String {
        let name = format!("c{}", self.constants);
        self.constants += 1;
        let op = Msg::default().text(1, "const").msg(3, named(&name, kind, shape)).entry(5, "name", string(&name)).entry(5, "val", value);
        self.block = std::mem::take(&mut self.block).msg(3, op);
        name
    }

    fn ints(&mut self, v: &[i32]) -> String {
        self.constant(Kind::Int, &[v.len()], whole(&[v.len()], v))
    }

    fn int(&mut self, v: i32) -> String {
        self.constant(Kind::Int, &[], whole(&[], &[v]))
    }

    fn half(&mut self, bits: u16) -> String {
        self.constant(Kind::Half, &[], immediate(Kind::Half, &[], 7, Msg::default().bytes(1, &bits.to_le_bytes())))
    }

    /// Weights go to the file beside the program: a header of 64 bytes each, everything on a 64-byte
    /// boundary.
    fn weight(&mut self, b: &Blob) -> String {
        if self.weights.is_empty() {
            self.weights.resize(64, 0);
        }
        let at = self.weights.len() as u64;
        let size = (b.data.len() * 2) as u64;
        self.weights.extend(0xDEAD_BEEFu32.to_le_bytes());
        self.weights.extend(1u32.to_le_bytes());
        self.weights.extend(size.to_le_bytes());
        self.weights.extend((at + 64).to_le_bytes());
        self.weights.resize(at as usize + 64, 0);
        self.weights.extend(b.data.iter().flat_map(|v| v.to_le_bytes()));
        self.weights.resize(self.weights.len().next_multiple_of(64), 0);
        self.blobs += 1;
        let file = Msg::default().text(1, "@model_path/weights/weight.bin").int(2, at);
        self.constant(Kind::Half, &b.shape, Msg::default().msg(2, tensor_type(Kind::Half, &b.shape)).msg(5, file))
    }

    fn op(&mut self, kind: &str, inputs: &[(&str, &[String])], out: &str, shape: &[usize]) {
        let mut op = Msg::default().text(1, kind);
        for (name, values) in inputs {
            let mut a = Msg::default();
            for v in *values {
                a = a.msg(1, Msg::default().text(1, v));
            }
            op = op.entry(2, name, a);
        }
        op = op.msg(3, named(out, Kind::Half, shape)).entry(5, "name", string(out));
        self.block = std::mem::take(&mut self.block).msg(3, op);
    }
}

fn feature(name: &str, shape: &[usize]) -> Msg {
    let mut a = Msg::default();
    let mut dims = Msg::default();
    for &d in shape {
        dims.varint(d as u64);
    }
    a = a.bytes(1, &dims.0).int(2, 65552);
    Msg::default().text(1, name).msg(3, Msg::default().msg(5, a))
}

/// The name the picture comes out under.
pub fn output(net: &Net) -> String {
    format!("v{}", net.output)
}

/// The program and its weights for a picture of `w`×`h`, both a multiple of `net.multiple`.
fn write(net: &Net, w: usize, h: usize) -> (Vec<u8>, Vec<u8>) {
    let mut p = Program::default();
    let widths = net.widths();
    let shape = |v: usize| {
        let s = net.scale(v).unwrap_or(1.0);
        [1, widths[v], (h as f32 * s) as usize, (w as f32 * s) as usize]
    };
    let name = |v: usize| if v == 0 { INPUT.to_string() } else { format!("v{v}") };
    for (i, op) in net.ops.iter().enumerate() {
        let (out, dims) = (name(i + 1), shape(i + 1));
        let mut simple = |kind: &str, inputs: &[(&str, &[String])]| p.op(kind, inputs, &out, &dims);
        match op {
            Op::Relu { x } => simple("relu", &[("x", &[name(*x)])]),
            Op::Tanh { x } => simple("tanh", &[("x", &[name(*x)])]),
            Op::Sigmoid { x } => simple("sigmoid", &[("x", &[name(*x)])]),
            Op::Add { x, y } => simple("add", &[("x", &[name(*x)]), ("y", &[name(*y)])]),
            Op::Mul { x, y } => simple("mul", &[("x", &[name(*x)]), ("y", &[name(*y)])]),
            Op::Conv { x, weight, bias } => {
                let pad = (weight.shape[2] / 2) as i32;
                let (weight, bias) = (p.weight(weight), p.weight(bias));
                let custom = p.constant(Kind::Text, &[], string("custom"));
                let (pads, ones, groups) = (p.ints(&[pad; 4]), p.ints(&[1, 1]), p.int(1));
                p.op(
                    "conv",
                    &[("x", &[name(*x)]), ("weight", &[weight]), ("bias", &[bias]), ("pad_type", &[custom]), ("pad", &[pads]), ("strides", std::slice::from_ref(&ones)), ("dilations", std::slice::from_ref(&ones)), ("groups", &[groups])],
                    &out,
                    &dims,
                );
            }
            Op::PRelu { x, slope } => {
                let alpha = p.weight(slope);
                p.op("prelu", &[("x", &[name(*x)]), ("alpha", &[alpha])], &out, &dims);
            }
            Op::Clamp { x } => {
                let (low, high) = (p.half(0), p.half(0x3c00));
                p.op("clip", &[("x", &[name(*x)]), ("alpha", &[low]), ("beta", &[high])], &out, &dims);
            }
            Op::Concat { xs } => {
                let axis = p.int(1);
                let interleave = p.constant(Kind::Bool, &[], immediate(Kind::Bool, &[], 3, Msg::default().bytes(1, &[0])));
                let xs: Vec<String> = xs.iter().map(|&v| name(v)).collect();
                p.op("concat", &[("values", &xs), ("axis", &[axis]), ("interleave", &[interleave])], &out, &dims);
            }
            Op::Unshuffle { x } => {
                let by = p.constant(Kind::Unsigned, &[], immediate(Kind::Unsigned, &[], 7, Msg::default().bytes(1, &2u32.to_le_bytes())));
                p.op("pixel_unshuffle", &[("x", &[name(*x)]), ("downscale_factor", &[by])], &out, &dims);
            }
            Op::Shuffle { x, by } => {
                let by = p.int(*by as i32);
                p.op("pixel_shuffle", &[("x", &[name(*x)]), ("upscale_factor", &[by])], &out, &dims);
            }
            // The motion network goes another way (`macos/motion.m`): CoreML takes three times as long for it.
            Op::Halve { .. } | Op::Double { .. } | Op::Leaky { .. } => unreachable!("not a step of an ONNX file"),
            Op::Nearest { x } => {
                let two = p.int(2);
                p.op("upsample_nearest_neighbor", &[("x", &[name(*x)]), ("scale_factor_height", std::slice::from_ref(&two)), ("scale_factor_width", std::slice::from_ref(&two))], &out, &dims);
            }
        }
    }
    let out = output(net);
    let block = std::mem::take(&mut p.block).text(2, &out);
    let function = Msg::default().msg(1, named(INPUT, Kind::Half, &shape(0))).text(2, "CoreML8").entry(3, "CoreML8", block);
    let program = Msg::default().int(1, 1).entry(2, "main", function);
    let about = Msg::default().msg(1, feature(INPUT, &shape(0))).msg(10, feature(&out, &shape(net.output)));
    let model = Msg::default().int(1, 9).msg(2, about).msg(502, program);
    if p.weights.len() >= 8 {
        p.weights[..4].copy_from_slice(&p.blobs.to_le_bytes());
        p.weights[4..8].copy_from_slice(&2u32.to_le_bytes());
    }
    (model.0, p.weights)
}

const MANIFEST: &str = r#"{
  "fileFormatVersion": "1.0.0",
  "itemInfoEntries": {
    "00000000-0000-4000-8000-000000000001": { "author": "com.apple.CoreML", "description": "CoreML Model Weights", "name": "weights", "path": "com.apple.CoreML/weights" },
    "00000000-0000-4000-8000-000000000002": { "author": "com.apple.CoreML", "description": "CoreML Model Specification", "name": "model.mlmodel", "path": "com.apple.CoreML/model.mlmodel" }
  },
  "rootModelIdentifier": "00000000-0000-4000-8000-000000000002"
}
"#;

/// Writes the package at `dir` (a folder by CoreML's rules, its name ending in `.mlpackage`).
pub fn save(net: &Net, w: usize, h: usize, dir: &Path) -> io::Result<()> {
    let (model, weights) = write(net, w, h);
    let data = dir.join("Data/com.apple.CoreML");
    std::fs::create_dir_all(data.join("weights"))?;
    std::fs::write(dir.join("Manifest.json"), MANIFEST)?;
    std::fs::write(data.join("weights/weight.bin"), weights)?;
    std::fs::write(data.join("model.mlmodel"), model)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::onnx::{parse, tests as onnx};

    #[test]
    fn weights_lie_on_boundaries_and_say_where_they_are() {
        let net = parse(&onnx::model(&onnx::small())).unwrap();
        let (model, w) = write(&net, 64, 48);
        assert_eq!(w[..8], [2, 0, 0, 0, 2, 0, 0, 0]);
        assert_eq!(w[64..72], [0xEF, 0xBE, 0xAD, 0xDE, 1, 0, 0, 0]);
        assert_eq!(u64::from_le_bytes(w[72..80].try_into().unwrap()), 324 * 2);
        assert_eq!(u64::from_le_bytes(w[80..88].try_into().unwrap()), 128);
        assert_eq!(w[128..130], 0x3400u16.to_le_bytes());
        let second = (128 + 648usize).next_multiple_of(64);
        assert_eq!(w[second..second + 4], 0xDEAD_BEEFu32.to_le_bytes());
        assert_eq!(w.len(), second + 128);
        // Specification 9, which macOS 15 reads.
        assert_eq!(model[..2], [8, 9]);
    }
}
