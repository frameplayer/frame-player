//! A network read from an ONNX file, as the short list of steps the two backends know how to run.
//!
//! The upscaling networks the player offers are chains of a dozen kinds of step (convolutions,
//! activations, a pixel shuffle), so a whole inference runtime is not needed to read them: this takes the
//! file apart, folds away what an exporter writes round the network for sizes it cannot know (shapes,
//! padding to an even size and the crop that undoes it), and refuses anything it does not recognise. The
//! file is somebody else's, so nothing in it is trusted: every length is checked, and an unknown step is
//! an error rather than a guess.

use std::collections::{HashMap, HashSet};

/// Weights as half floats, whatever precision the file holds them in.
#[derive(Debug, Clone, PartialEq)]
pub struct Blob {
    pub shape: Vec<usize>,
    pub data: Vec<u16>,
}

/// One step. `x` and `y` name the values it reads: 0 is the input, `n` what step `n - 1` made.
#[derive(Debug, Clone, PartialEq)]
pub enum Op {
    /// `weight` is output channels, input channels, height, width; the stride is 1 and the padding
    /// keeps the size.
    Conv { x: usize, weight: Blob, bias: Blob },
    Relu { x: usize },
    Tanh { x: usize },
    Sigmoid { x: usize },
    /// Into 0 to 1.
    Clamp { x: usize },
    /// One slope for each channel.
    PRelu { x: usize, slope: Blob },
    Add { x: usize, y: usize },
    Mul { x: usize, y: usize },
    /// Along the channels.
    Concat { xs: Vec<usize> },
    /// Each 2×2 block of pixels into four times the channels.
    Unshuffle { x: usize },
    /// The reverse, by `by` on each side, a colour's channels lying together (PyTorch's order).
    Shuffle { x: usize, by: usize },
    /// Twice the size, each pixel repeated.
    Nearest { x: usize },
    // The rest is the motion network's (`motion::net`), and no file is read into it.
    /// A convolution of 3 by 3 with a stride of 2.
    Halve { x: usize, weight: Blob, bias: Blob },
    /// The transposed one of 4 by 4 with a stride of 2, one pixel cut off round it: twice the size. `weight` is input
    /// channels, output channels, height, width.
    Double { x: usize, weight: Blob, bias: Blob },
    /// A ReLU that keeps a fifth of what is below zero.
    Leaky { x: usize },
}

#[derive(Debug, Clone, PartialEq)]
pub struct Net {
    /// 3 (RGB) for every network the player offers.
    pub channels: usize,
    pub ops: Vec<Op>,
    /// The value that is the picture.
    pub output: usize,
    /// The input's sides must be a multiple of this.
    pub multiple: usize,
}

/// The largest file read. The networks the player offers are 1 to 3 MB.
pub const MAX_FILE: usize = 64 << 20;

// --- protobuf ------------------------------------------------------------------------------------

enum Field<'a> {
    Int(u64),
    Bytes(&'a [u8]),
    Fixed32(u32),
    Fixed64,
}

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn varint(&mut self) -> Result<u64, String> {
        let mut v = 0u64;
        for i in 0..10 {
            let (&b, rest) = self.0.split_first().ok_or("the file ends inside a number")?;
            self.0 = rest;
            v |= u64::from(b & 0x7f) << (7 * i);
            if b & 0x80 == 0 {
                return Ok(v);
            }
        }
        Err("a number is too long".into())
    }

    fn take(&mut self, n: usize) -> Result<&'a [u8], String> {
        if n > self.0.len() {
            return Err("the file ends inside a field".into());
        }
        let (a, b) = self.0.split_at(n);
        self.0 = b;
        Ok(a)
    }

    fn next(&mut self) -> Result<Option<(u32, Field<'a>)>, String> {
        if self.0.is_empty() {
            return Ok(None);
        }
        let key = self.varint()?;
        let field = match key & 7 {
            0 => Field::Int(self.varint()?),
            1 => {
                self.take(8)?;
                Field::Fixed64
            }
            2 => {
                let n = usize::try_from(self.varint()?).map_err(|_| "a field is too long")?;
                Field::Bytes(self.take(n)?)
            }
            5 => {
                let b = self.take(4)?;
                Field::Fixed32(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
            }
            _ => return Err("not an ONNX file".into()),
        };
        Ok(Some(((key >> 3) as u32, field)))
    }
}

fn text(b: &[u8]) -> Result<String, String> {
    String::from_utf8(b.to_vec()).map_err(|_| "a name is not text".into())
}

/// A repeated integer field, packed or not.
fn ints(f: &Field, out: &mut Vec<i64>) -> Result<(), String> {
    match f {
        Field::Int(v) => out.push(*v as i64),
        Field::Bytes(b) => {
            let mut r = Reader(b);
            while !r.0.is_empty() {
                out.push(r.varint()? as i64);
            }
        }
        _ => return Err("a list of integers is malformed".into()),
    }
    Ok(())
}

#[derive(Debug, Clone, Default)]
struct Tensor {
    dims: Vec<usize>,
    /// ONNX's own numbers: 1 is float, 7 is int64, 10 is half.
    kind: i64,
    raw: Vec<u8>,
    ints: Vec<i64>,
    floats: Vec<f32>,
}

impl Tensor {
    fn read(bytes: &[u8]) -> Result<(String, Self), String> {
        let (mut name, mut t) = (String::new(), Tensor::default());
        let mut r = Reader(bytes);
        let mut dims = Vec::new();
        while let Some((n, f)) = r.next()? {
            match (n, &f) {
                (1, _) => ints(&f, &mut dims)?,
                (2, Field::Int(v)) => t.kind = *v as i64,
                (4, Field::Bytes(b)) => t.floats.extend(b.as_chunks().0.iter().map(|&c| f32::from_le_bytes(c))),
                (4, Field::Fixed32(v)) => t.floats.push(f32::from_bits(*v)),
                (5 | 7, _) => ints(&f, &mut t.ints)?,
                (8, Field::Bytes(b)) => name = text(b)?,
                (9, Field::Bytes(b)) => t.raw = b.to_vec(),
                (13 | 14, _) => return Err("the weights are in another file".into()),
                _ => {}
            }
        }
        t.dims = dims.into_iter().map(|d| usize::try_from(d).map_err(|_| "a size is negative".to_string())).collect::<Result<_, _>>()?;
        Ok((name, t))
    }

    fn count(&self) -> Result<usize, String> {
        self.dims.iter().try_fold(1usize, |a, &d| a.checked_mul(d)).filter(|&n| n <= MAX_FILE).ok_or_else(|| "a size is too large".into())
    }

    fn halves(&self) -> Result<Vec<u16>, String> {
        let v: Vec<u16> = match self.kind {
            1 if self.raw.is_empty() => self.floats.iter().map(|&f| to_half(f)).collect(),
            1 => self.raw.as_chunks().0.iter().map(|&c| to_half(f32::from_le_bytes(c))).collect(),
            10 if self.raw.is_empty() => self.ints.iter().map(|&i| i as u16).collect(),
            10 => self.raw.as_chunks().0.iter().map(|&c| u16::from_le_bytes(c)).collect(),
            _ => return Err("weights of a kind the player does not read".into()),
        };
        if v.len() != self.count()? {
            return Err("weights are missing".into());
        }
        Ok(v)
    }
}

#[derive(Debug, Default)]
struct Node {
    op: String,
    inputs: Vec<String>,
    output: String,
    ints: HashMap<String, Vec<i64>>,
    strings: HashMap<String, String>,
    value: Option<Tensor>,
}

impl Node {
    fn read(bytes: &[u8]) -> Result<Self, String> {
        let mut node = Node::default();
        let mut r = Reader(bytes);
        while let Some((n, f)) = r.next()? {
            let Field::Bytes(b) = f else { continue };
            match n {
                1 => node.inputs.push(text(b)?),
                2 if node.output.is_empty() => node.output = text(b)?,
                2 => return Err("a step with two results".into()),
                4 => node.op = text(b)?,
                5 => node.attribute(b)?,
                _ => {}
            }
        }
        Ok(node)
    }

    fn attribute(&mut self, bytes: &[u8]) -> Result<(), String> {
        let (mut name, mut list, mut string, mut r) = (String::new(), Vec::new(), None, Reader(bytes));
        while let Some((n, f)) = r.next()? {
            match (n, &f) {
                (1, Field::Bytes(b)) => name = text(b)?,
                (3 | 8, _) => ints(&f, &mut list)?,
                (4, Field::Bytes(b)) => string = Some(text(b)?),
                (5, Field::Bytes(b)) => self.value = Some(Tensor::read(b)?.1),
                _ => {}
            }
        }
        if let Some(s) = string {
            self.strings.insert(name, s);
        } else if !list.is_empty() {
            self.ints.insert(name, list);
        }
        Ok(())
    }

    fn all(&self, attribute: &str, want: i64) -> bool {
        self.ints.get(attribute).is_none_or(|v| v.iter().all(|&i| i == want))
    }
}

/// The nearest half float; what is too large becomes infinity, what is too small zero.
pub(crate) fn to_half(f: f32) -> u16 {
    let bits = f.to_bits();
    let sign = ((bits >> 16) & 0x8000) as u16;
    let exp = ((bits >> 23) & 0xff) as i32;
    let man = bits & 0x7f_ffff;
    if exp == 0xff {
        return sign | 0x7c00 | if man != 0 { 0x200 } else { 0 };
    }
    let e = exp - 112;
    if e >= 31 {
        return sign | 0x7c00;
    }
    // The bits kept, and how many are rounded away: a subnormal half loses more of them.
    let (kept, drop) = if e <= 0 {
        if e < -10 {
            return sign;
        }
        (man | 0x80_0000, (14 - e) as u32)
    } else {
        (((e as u32) << 23) | man, 13)
    };
    let half = 1u32 << (drop - 1);
    let mut v = kept >> drop;
    let rest = kept & ((1 << drop) - 1);
    if rest > half || (rest == half && v & 1 == 1) {
        v += 1;
    }
    sign | v as u16
}

// --- the graph -----------------------------------------------------------------------------------

/// What a name in the graph stands for while it is walked.
struct Walk {
    constants: HashMap<String, Tensor>,
    /// A value on the picture's way, by the names it goes under.
    values: HashMap<String, usize>,
    /// Names that hold only sizes.
    sizes: HashSet<String>,
}

impl Walk {
    fn value(&self, node: &Node, i: usize) -> Result<usize, String> {
        node.inputs.get(i).and_then(|n| self.values.get(n)).copied().ok_or_else(|| format!("{}: its input is not the picture", node.op))
    }

    fn weights(&self, node: &Node, i: usize) -> Result<Blob, String> {
        let t = node.inputs.get(i).and_then(|n| self.constants.get(n)).ok_or_else(|| format!("{}: its weights are missing", node.op))?;
        Ok(Blob { shape: t.dims.clone(), data: t.halves()? })
    }
}

pub fn parse(file: &[u8]) -> Result<Net, String> {
    if file.len() > MAX_FILE {
        return Err("the file is too large".into());
    }
    let mut graph = None;
    let mut r = Reader(file);
    while let Some((n, f)) = r.next()? {
        if let (7, Field::Bytes(b)) = (n, f) {
            graph = Some(b);
        }
    }
    let (mut nodes, mut constants, mut inputs, mut outputs) = (Vec::new(), HashMap::new(), Vec::new(), Vec::new());
    let mut r = Reader(graph.ok_or("not an ONNX file")?);
    let value_name = |b: &[u8]| -> Result<String, String> {
        let mut r = Reader(b);
        while let Some((n, f)) = r.next()? {
            if let (1, Field::Bytes(b)) = (n, f) {
                return text(b);
            }
        }
        Err("a value without a name".into())
    };
    while let Some((n, f)) = r.next()? {
        let Field::Bytes(b) = f else { continue };
        match n {
            1 => nodes.push(Node::read(b)?),
            5 => {
                let (name, t) = Tensor::read(b)?;
                constants.insert(name, t);
            }
            11 => inputs.push(value_name(b)?),
            12 => outputs.push(value_name(b)?),
            _ => {}
        }
    }
    inputs.retain(|n| !constants.contains_key(n));
    let ([input], [output]) = (&inputs[..], &outputs[..]) else {
        return Err("a network with more than one input or output".into());
    };
    lower(nodes, constants, input, output)
}

fn lower(nodes: Vec<Node>, constants: HashMap<String, Tensor>, input: &str, output: &str) -> Result<Net, String> {
    let mut w = Walk { constants, values: HashMap::from([(input.to_string(), 0)]), sizes: HashSet::new() };
    let mut ops: Vec<Op> = Vec::new();
    // The channels of each value, to check what is joined to what.
    let mut width: Vec<usize> = vec![0];
    let mut multiple = 1;
    // Set once the picture was cut back to its size: nothing but the output may follow.
    let mut cut = false;
    // The two halves of an unshuffle an exporter writes as reshape, transpose, reshape.
    let mut folding: Option<(String, bool)> = None;

    for node in &nodes {
        if node.op == "Constant" {
            let t = node.value.clone().ok_or("a constant without a value")?;
            w.constants.insert(node.output.clone(), t);
            continue;
        }
        // Sizes worked out from the input's: all of it falls away once the size is known.
        let reads_picture = node.inputs.iter().any(|i| w.values.contains_key(i)) || folding.as_ref().is_some_and(|(n, _)| node.inputs.first() == Some(n));
        if node.op == "Shape" || !reads_picture {
            if node.op == "Unsqueeze" {
                // A PReLU's slopes, given the two sides a broadcast wants.
                if let Some(t) = node.inputs.first().and_then(|i| w.constants.get(i)).cloned().filter(|t| t.kind != 7) {
                    w.constants.insert(node.output.clone(), t);
                    continue;
                }
            }
            w.sizes.insert(node.output.clone());
            continue;
        }
        if let Some((name, turned)) = folding.take() {
            let first = node.inputs.first() == Some(&name);
            match node.op.as_str() {
                "Transpose" if first && !turned && node.ints.get("perm").is_some_and(|p| p[..] == [0, 1, 3, 5, 2, 4]) => folding = Some((node.output.clone(), true)),
                "Reshape" if first && turned => {
                    let x = w.values.remove("\0folded").ok_or("a reshape out of place")?;
                    if x != 0 {
                        return Err("an unshuffle inside the network".into());
                    }
                    multiple = 2;
                    ops.push(Op::Unshuffle { x });
                    width.push(0);
                    w.values.insert(node.output.clone(), ops.len());
                }
                _ => return Err(format!("{}: not in this place", node.op)),
            }
            continue;
        }
        if cut && node.op != "Slice" {
            return Err(format!("{}: after the picture was cut", node.op));
        }
        let x = w.value(node, 0)?;
        let mut channels = width[x];
        let op = match node.op.as_str() {
            // Padding to an even size: the caller gives an even one.
            "Pad" if x == 0 && ops.is_empty() => {
                w.values.insert(node.output.clone(), x);
                continue;
            }
            "Slice" => {
                cut = true;
                w.values.insert(node.output.clone(), x);
                continue;
            }
            "Reshape" => {
                w.values.insert("\0folded".into(), x);
                folding = Some((node.output.clone(), false));
                continue;
            }
            "Conv" => {
                let (weight, bias) = (w.weights(node, 1)?, w.weights(node, 2)?);
                let [out, inp, kh, kw] = weight.shape[..] else { return Err("Conv: weights of another shape".into()) };
                let same = node.strings.get("auto_pad").is_some_and(|p| p == "SAME_UPPER") || node.ints.get("pads").is_some_and(|p| p.iter().all(|&i| i == (kh / 2) as i64)) || (kh == 1 && node.all("pads", 0));
                if kh != kw || kh % 2 == 0 || kh > 7 || !same || !node.all("strides", 1) || !node.all("dilations", 1) || !node.all("group", 1) || bias.data.len() != out {
                    return Err("Conv: of a kind the player does not run".into());
                }
                let first = matches!((x, ops.first()), (0, _) | (1, Some(Op::Unshuffle { .. }))) && channels == 0;
                if first {
                    width[x] = inp;
                    width[0] = if x == 1 { inp / 4 } else { inp };
                    channels = inp;
                }
                if channels != inp {
                    return Err("Conv: the channels do not match".into());
                }
                channels = out;
                Op::Conv { x, weight, bias: Blob { shape: vec![out], data: bias.data } }
            }
            "PRelu" => {
                let slope = w.weights(node, 1)?;
                if slope.data.len() != channels {
                    return Err("PRelu: the channels do not match".into());
                }
                Op::PRelu { x, slope: Blob { shape: vec![channels], data: slope.data } }
            }
            "Relu" => Op::Relu { x },
            "Tanh" => Op::Tanh { x },
            "Sigmoid" => Op::Sigmoid { x },
            "Clip" => {
                // Only the picture's own range is written by these exporters.
                for (i, want) in [(1, 0u16), (2, 0x3c00)] {
                    if w.weights(node, i)?.data != [want] {
                        return Err("Clip: to another range".into());
                    }
                }
                Op::Clamp { x }
            }
            "Add" | "Mul" => {
                let y = w.value(node, 1)?;
                if width[y] != channels {
                    return Err(format!("{}: the channels do not match", node.op));
                }
                if node.op == "Add" { Op::Add { x, y } } else { Op::Mul { x, y } }
            }
            "Concat" => {
                if node.ints.get("axis").is_none_or(|a| a[..] != [1]) {
                    return Err("Concat: along another side".into());
                }
                let xs = (0..node.inputs.len()).map(|i| w.value(node, i)).collect::<Result<Vec<_>, _>>()?;
                channels = xs.iter().try_fold(0usize, |sum, &v| sum.checked_add(width[v])).ok_or("Concat: too many channels")?;
                Op::Concat { xs }
            }
            "DepthToSpace" => {
                let by = node.ints.get("blocksize").and_then(|b| b.first()).copied().unwrap_or(0) as usize;
                if !(2..=8).contains(&by) || channels == 0 || !channels.is_multiple_of(by * by) {
                    return Err("DepthToSpace: of another size".into());
                }
                if node.strings.get("mode").is_none_or(|m| m != "CRD") {
                    return Err("DepthToSpace: in another order".into());
                }
                channels /= by * by;
                Op::Shuffle { x, by }
            }
            "Resize" => {
                let twice = [0x3c00, 0x3c00, 0x4000, 0x4000];
                if node.strings.get("mode").is_some_and(|m| m != "nearest") || w.weights(node, 2)?.data != twice {
                    return Err("Resize: of another kind".into());
                }
                Op::Nearest { x }
            }
            other => return Err(format!("a step the player does not run: {other}")),
        };
        ops.push(op);
        width.push(channels);
        w.values.insert(node.output.clone(), ops.len());
    }
    let output = *w.values.get(output).filter(|&&o| o > 0).ok_or("the network has no output")?;
    if width[0] != 3 || width[output] != 3 {
        return Err("not a network for colour pictures".into());
    }
    let net = Net { channels: 3, ops, output, multiple };
    if net.scale(net.output) != Some(2.0) {
        return Err("a network that does not double the picture".into());
    }
    Ok(net)
}

impl Net {
    /// A value's size against the input's, or None where two sizes meet that differ.
    pub fn scale(&self, value: usize) -> Option<f32> {
        let mut s = vec![Some(1.0f32)];
        for op in &self.ops {
            let same = |a: usize, b: usize| s[a].filter(|_| s[a] == s[b]);
            let v = match op {
                Op::Conv { x, .. } | Op::Relu { x } | Op::Tanh { x } | Op::Sigmoid { x } | Op::Clamp { x } | Op::PRelu { x, .. } | Op::Leaky { x } => s[*x],
                Op::Add { x, y } | Op::Mul { x, y } => same(*x, *y),
                Op::Concat { xs } => xs.iter().map(|&v| s[v]).reduce(|a, b| a.filter(|_| a == b)).flatten(),
                Op::Unshuffle { x } | Op::Halve { x, .. } => s[*x].map(|v| v / 2.0),
                Op::Shuffle { x, by } => s[*x].map(|v| v * *by as f32),
                Op::Nearest { x } | Op::Double { x, .. } => s[*x].map(|v| v * 2.0),
            };
            s.push(v);
        }
        s.get(value).copied().flatten()
    }

    /// The channels of every value.
    pub fn widths(&self) -> Vec<usize> {
        let mut c = vec![self.channels];
        for op in &self.ops {
            let v = match op {
                Op::Conv { weight, .. } | Op::Halve { weight, .. } => weight.shape[0],
                Op::Double { weight, .. } => weight.shape[1],
                Op::Relu { x } | Op::Tanh { x } | Op::Sigmoid { x } | Op::Clamp { x } | Op::PRelu { x, .. } | Op::Add { x, .. } | Op::Mul { x, .. } | Op::Nearest { x } | Op::Leaky { x } => c[*x],
                Op::Concat { xs } => xs.iter().map(|&v| c[v]).sum(),
                Op::Unshuffle { x } => c[*x] * 4,
                Op::Shuffle { x, by } => c[*x] / (by * by),
            };
            c.push(v);
        }
        c
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    // --- a writer of small ONNX files, for the tests of this crate -------------------------------

    fn key(n: u32, wire: u8, out: &mut Vec<u8>) {
        varint(u64::from(n) << 3 | u64::from(wire), out);
    }

    fn varint(mut v: u64, out: &mut Vec<u8>) {
        while v >= 0x80 {
            out.push(v as u8 | 0x80);
            v >>= 7;
        }
        out.push(v as u8);
    }

    fn bytes(n: u32, b: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        key(n, 2, &mut out);
        varint(b.len() as u64, &mut out);
        out.extend(b);
        out
    }

    fn int(n: u32, v: i64) -> Vec<u8> {
        let mut out = Vec::new();
        key(n, 0, &mut out);
        varint(v as u64, &mut out);
        out
    }

    fn tensor(name: &str, dims: &[i64], data: &[f32]) -> Vec<u8> {
        let mut t: Vec<u8> = dims.iter().flat_map(|&d| int(1, d)).collect();
        t.extend(int(2, 1));
        t.extend(bytes(8, name.as_bytes()));
        t.extend(bytes(9, &data.iter().flat_map(|f| f.to_le_bytes()).collect::<Vec<_>>()));
        bytes(5, &t)
    }

    fn node(op: &str, inputs: &[&str], output: &str, attrs: &[(&str, &[i64])], strings: &[(&str, &str)]) -> Vec<u8> {
        let mut n: Vec<u8> = inputs.iter().flat_map(|i| bytes(1, i.as_bytes())).collect();
        n.extend(bytes(2, output.as_bytes()));
        n.extend(bytes(4, op.as_bytes()));
        for (name, v) in attrs {
            let mut a = bytes(1, name.as_bytes());
            a.extend(v.iter().flat_map(|&i| int(8, i)));
            n.extend(bytes(5, &a));
        }
        for (name, v) in strings {
            let mut a = bytes(1, name.as_bytes());
            a.extend(bytes(4, v.as_bytes()));
            n.extend(bytes(5, &a));
        }
        bytes(1, &n)
    }

    pub fn model(parts: &[Vec<u8>]) -> Vec<u8> {
        let mut g = parts.concat();
        g.extend(bytes(11, &bytes(1, b"in")));
        g.extend(bytes(12, &bytes(1, b"out")));
        bytes(7, &g)
    }

    /// Twelve channels out of three, straight into a picture of twice the size.
    pub fn small() -> Vec<Vec<u8>> {
        vec![
            tensor("w", &[12, 3, 3, 3], &[0.25; 324]),
            tensor("b", &[12], &[0.0; 12]),
            node("Conv", &["in", "w", "b"], "c", &[("pads", &[1, 1, 1, 1]), ("strides", &[1, 1])], &[]),
            node("DepthToSpace", &["c"], "out", &[("blocksize", &[2])], &[("mode", "CRD")]),
        ]
    }

    #[test]
    fn a_small_network_is_read() {
        let net = parse(&model(&small())).unwrap();
        assert_eq!((net.channels, net.output, net.multiple), (3, 2, 1));
        assert!(matches!(&net.ops[0], Op::Conv { x: 0, weight, .. } if weight.data[0] == 0x3400 && weight.shape == [12, 3, 3, 3]));
        assert_eq!(net.ops[1], Op::Shuffle { x: 1, by: 2 });
        assert_eq!(net.widths(), [3, 12, 3]);
    }

    #[test]
    fn padding_the_unshuffle_and_the_cut_fold_away() {
        let mut p = vec![tensor("w", &[48, 12, 3, 3], &vec![0.0; 48 * 12 * 9]), tensor("b", &[48], &[0.0; 48])];
        p.push(node("Shape", &["in"], "s", &[], &[]));
        p.push(node("Mod", &["s", "two"], "odd", &[], &[]));
        p.push(node("Pad", &["in", "odd"], "even", &[], &[("mode", "reflect")]));
        p.push(node("Reshape", &["even", "s"], "r1", &[], &[]));
        p.push(node("Transpose", &["r1"], "r2", &[("perm", &[0, 1, 3, 5, 2, 4])], &[]));
        p.push(node("Reshape", &["r2", "s"], "r3", &[], &[]));
        p.push(node("Conv", &["r3", "w", "b"], "c", &[("pads", &[1, 1, 1, 1])], &[]));
        p.push(node("DepthToSpace", &["c"], "d", &[("blocksize", &[4])], &[("mode", "CRD")]));
        p.push(node("Slice", &["d", "s"], "e", &[], &[]));
        p.push(node("Slice", &["e", "s"], "out", &[], &[]));
        let net = parse(&model(&p)).unwrap();
        assert_eq!((net.multiple, net.output, net.ops.len()), (2, 3, 3));
        assert_eq!(net.ops[0], Op::Unshuffle { x: 0 });
    }

    #[test]
    fn what_is_not_known_is_refused() {
        for (at, with, says) in [
            (3, node("Softmax", &["c"], "out", &[], &[]), "does not run"),
            (2, node("Conv", &["in", "w", "b"], "c", &[("pads", &[0, 0, 0, 0])], &[]), "kind"),
            (2, node("Conv", &["in", "w", "b"], "c", &[("pads", &[1, 1, 1, 1]), ("strides", &[2, 2])], &[]), "kind"),
            (0, tensor("w", &[12, 3, 3, 3], &[0.25; 300]), "missing"),
            (0, tensor("w", &[12, 1, 3, 3], &[0.25; 108]), "colour"),
            (3, node("DepthToSpace", &["c"], "out", &[("blocksize", &[3])], &[]), "size"),
            (3, node("DepthToSpace", &["c"], "out", &[("blocksize", &[2])], &[("mode", "DCR")]), "order"),
        ] {
            let mut p = small();
            p[at] = with;
            let e = parse(&model(&p)).unwrap_err();
            assert!(e.contains(says), "{e:?} does not say {says:?}");
        }
    }

    #[test]
    fn a_broken_file_is_an_error_and_never_a_panic() {
        let whole = model(&small());
        for n in 0..whole.len() {
            assert!(parse(&whole[..n]).is_err());
        }
        for i in 0..whole.len().min(400) {
            let mut b = whole.clone();
            b[i] ^= 0xff;
            let _ = parse(&b);
        }
    }

    #[test]
    fn halves_are_rounded_to_the_nearest() {
        for (f, h) in [(0.0, 0), (1.0, 0x3c00), (-2.0, 0xc000), (0.25, 0x3400), (65504.0, 0x7bff), (65520.0, 0x7c00), (1e9, 0x7c00), (5.960_464_5e-8, 1), (1e-9, 0), (0.333_333_34, 0x3555), (6.097_555e-5, 0x03ff), (6.103_515_6e-5, 0x0400)] {
            assert_eq!(to_half(f), h, "{f}");
        }
    }
}
