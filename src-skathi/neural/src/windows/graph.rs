//! A network as one DirectML graph, compiled for one size and recorded once.

use std::mem::ManuallyDrop;
use std::ptr::null;
use std::sync::Mutex;

use windows::core::{Interface, PCSTR};
use windows::Win32::AI::MachineLearning::DirectML::*;
use windows::Win32::Graphics::Direct3D12::*;

use super::gpu::{said, transition, written, Gpu, List};
use crate::onnx::{Blob, Net, Op};

type Sizes = [u32; 4];

/// A tensor of half floats as DirectML is told of it, with what the description points to.
struct Tensor {
    _sizes: Box<Sizes>,
    _strides: Option<Box<Sizes>>,
    _buffer: Box<DML_BUFFER_TENSOR_DESC>,
    desc: Box<DML_TENSOR_DESC>,
}

fn tensor(sizes: Sizes, strides: Option<Sizes>, weights: bool) -> Tensor {
    let (sizes, strides) = (Box::new(sizes), strides.map(Box::new));
    let count = match &strides {
        Some(s) => (0..4).map(|i| u64::from(sizes[i] - 1) * u64::from(s[i])).sum::<u64>() + 1,
        None => sizes.iter().map(|&n| u64::from(n)).product(),
    };
    let buffer = Box::new(DML_BUFFER_TENSOR_DESC {
        DataType: DML_TENSOR_DATA_TYPE_FLOAT16,
        // DirectML takes the weights in once and keeps them in the order the card likes best.
        Flags: if weights { DML_TENSOR_FLAG_OWNED_BY_DML } else { DML_TENSOR_FLAG_NONE },
        DimensionCount: 4,
        Sizes: sizes.as_ptr(),
        Strides: strides.as_ref().map_or(null(), |s| s.as_ptr()),
        TotalTensorSizeInBytes: (count * 2).next_multiple_of(4),
        GuaranteedBaseOffsetAlignment: 0,
    });
    let desc = Box::new(DML_TENSOR_DESC { Type: DML_TENSOR_TYPE_BUFFER, Desc: (&raw const *buffer).cast() });
    Tensor { _sizes: sizes, _strides: strides, _buffer: buffer, desc }
}

impl Tensor {
    fn at(&self) -> *const DML_TENSOR_DESC {
        &*self.desc
    }
}

/// Where a node's input comes from: a tensor bound to the graph, or another node.
#[derive(Debug, Clone, Copy, PartialEq)]
enum From {
    Bound(u32),
    Node(u32),
}

/// An activation that is part of the convolution before it.
#[derive(Debug, Clone, Copy, PartialEq)]
enum After {
    Relu,
    Leaky,
}

/// A node of the graph: the step it is, the activation after it that is part of it, and what it reads.
#[derive(Debug, PartialEq)]
struct Node {
    op: usize,
    after: Option<After>,
    reads: Vec<From>,
}

/// The graph without DirectML: which nodes there are and what goes where.
#[derive(Debug, Default, PartialEq)]
struct Shape {
    nodes: Vec<Node>,
    /// The weights in the order they are bound, from input 1 on: the byte each begins at, and its length.
    weights: Vec<(u64, u64)>,
    data: Vec<u8>,
    output: u32,
}

/// Where the weights of a tensor may begin.
const ALIGN: usize = 256;

fn reads(op: &Op) -> Vec<usize> {
    match op {
        Op::Conv { x, .. } | Op::Halve { x, .. } | Op::Double { x, .. } | Op::Leaky { x } | Op::Relu { x } | Op::Tanh { x } | Op::Sigmoid { x } | Op::Clamp { x } | Op::PRelu { x, .. } | Op::Unshuffle { x } | Op::Shuffle { x, .. } | Op::Nearest { x } => vec![*x],
        Op::Add { x, y } | Op::Mul { x, y } => vec![*x, *y],
        Op::Concat { xs } => xs.clone(),
    }
}

fn activation(op: &Op) -> Option<After> {
    match op {
        Op::Relu { .. } => Some(After::Relu),
        Op::Leaky { .. } => Some(After::Leaky),
        _ => None,
    }
}

/// What a `Leaky` keeps of what is below zero.
const LEAK: f32 = 0.2;

fn shape(net: &Net) -> Result<Shape, String> {
    // Who reads each value the picture is made of. Steps nothing reads are left out: DirectML refuses them.
    let mut readers: Vec<Vec<usize>> = vec![Vec::new(); net.ops.len() + 1];
    let mut needed = vec![false; net.ops.len() + 1];
    needed[net.output] = true;
    for (i, op) in net.ops.iter().enumerate().rev() {
        if needed[i + 1] {
            for x in reads(op) {
                needed[x] = true;
                readers[x].push(i);
            }
        }
    }
    let mut s = Shape::default();
    let mut from: Vec<Option<From>> = vec![None; net.ops.len() + 1];
    from[0] = Some(From::Bound(0));
    for (i, op) in net.ops.iter().enumerate().filter(|(i, _)| needed[i + 1]) {
        let mut r = Vec::new();
        for x in reads(op) {
            r.push(from[x].ok_or("a step before what it reads")?);
        }
        if let (Some(_), From::Node(n)) = (activation(op), r[0]) {
            // It is in there already.
            if s.nodes[n as usize].after.is_some() && s.nodes[n as usize].op + 1 == reads(op)[0] {
                from[i + 1] = Some(r[0]);
                continue;
            }
        }
        let mut bind = |b: &Blob| {
            s.data.resize(s.data.len().next_multiple_of(ALIGN), 0);
            s.weights.push((s.data.len() as u64, (b.data.len() as u64 * 2).next_multiple_of(4)));
            s.data.extend(b.data.iter().flat_map(|v| v.to_le_bytes()));
            r.push(From::Bound(s.weights.len() as u32));
        };
        let mut after = None;
        match op {
            Op::Conv { weight, bias, .. } | Op::Halve { weight, bias, .. } | Op::Double { weight, bias, .. } => {
                bind(weight);
                bind(bias);
                if let ([one], true) = (&readers[i + 1][..], i + 1 != net.output) {
                    after = activation(&net.ops[*one]);
                }
            }
            Op::PRelu { slope, .. } => bind(slope),
            _ => {}
        }
        from[i + 1] = Some(From::Node(s.nodes.len() as u32));
        s.nodes.push(Node { op: i, after, reads: r });
    }
    s.data.resize(s.data.len().next_multiple_of(ALIGN), 0);
    let Some(From::Node(output)) = from[net.output] else { return Err("a network that does nothing".into()) };
    s.output = output;
    Ok(s)
}

/// The size of every value for a picture of this size.
fn sizes(net: &Net, w: usize, h: usize) -> Result<Vec<Sizes>, String> {
    let widths = net.widths();
    (0..widths.len())
        .map(|v| {
            let s = net.scale(v).ok_or("sizes that do not meet")?;
            let side = |n: usize| Some(n as f32 * s).filter(|x| x.fract() == 0.0 && *x >= 1.0).map(|x| x as u32).ok_or("a size the network does not take");
            Ok([1, widths[v] as u32, side(h)?, side(w)?])
        })
        .collect()
}

/// How a picture lies whose channels are together, each pixel taking `lanes` numbers.
fn together(size: &Sizes, lanes: u32) -> Sizes {
    [0, 1, size[3] * lanes, lanes]
}

unsafe fn operator(dml: &IDMLDevice, net: &Net, node: &Node, sizes: &[Sizes], lanes: Option<u32>) -> Result<IDMLOperator, String> {
    let op = &net.ops[node.op];
    let size = sizes[node.op + 1];
    let out = tensor(size, lanes.filter(|_| node.op + 1 == net.output).map(|n| together(&size, n)), false);
    let ins: Vec<Tensor> = reads(op).iter().map(|&x| tensor(sizes[x], None, false)).collect();
    let (x, o) = (ins[0].at(), out.at());
    let make = |kind: DML_OPERATOR_TYPE, desc: *const std::ffi::c_void| {
        let mut made: Option<IDMLOperator> = None;
        dml.CreateOperator(&DML_OPERATOR_DESC { Type: kind, Desc: desc }, &mut made).map_err(|e| format!("step {}: {}", node.op, said(e)))?;
        made.ok_or_else(|| format!("step {}: nothing came", node.op))
    };
    match op {
        Op::Conv { weight, bias, .. } | Op::Halve { weight, bias, .. } | Op::Double { weight, bias, .. } => {
            let f: Vec<u32> = weight.shape.iter().map(|&n| n as u32).collect();
            let filter = tensor([f[0], f[1], f[2], f[3]], None, true);
            let bias = tensor([1, bias.data.len() as u32, 1, 1], None, true);
            // The transposed one is the way back through a convolution, whose weights lie as that one's would.
            let double = matches!(op, Op::Double { .. });
            let stride = if matches!(op, Op::Conv { .. }) { [1u32; 2] } else { [2; 2] };
            let pad = if double { [1; 2] } else { [f[2] / 2, f[3] / 2] };
            let (one, none) = ([1u32; 2], [0u32; 2]);
            let relu = DML_ACTIVATION_RELU_OPERATOR_DESC { InputTensor: null(), OutputTensor: null() };
            let relu = DML_OPERATOR_DESC { Type: DML_OPERATOR_ACTIVATION_RELU, Desc: (&raw const relu).cast() };
            let leaky = DML_ACTIVATION_LEAKY_RELU_OPERATOR_DESC { InputTensor: null(), OutputTensor: null(), Alpha: LEAK };
            let leaky = DML_OPERATOR_DESC { Type: DML_OPERATOR_ACTIVATION_LEAKY_RELU, Desc: (&raw const leaky).cast() };
            let d = DML_CONVOLUTION_OPERATOR_DESC {
                InputTensor: x,
                FilterTensor: filter.at(),
                BiasTensor: bias.at(),
                OutputTensor: o,
                Mode: DML_CONVOLUTION_MODE_CROSS_CORRELATION,
                Direction: if double { DML_CONVOLUTION_DIRECTION_BACKWARD } else { DML_CONVOLUTION_DIRECTION_FORWARD },
                DimensionCount: 2,
                Strides: stride.as_ptr(),
                Dilations: one.as_ptr(),
                StartPadding: pad.as_ptr(),
                EndPadding: pad.as_ptr(),
                OutputPadding: none.as_ptr(),
                GroupCount: 1,
                FusedActivation: match node.after {
                    Some(After::Relu) => &relu,
                    Some(After::Leaky) => &leaky,
                    None => null(),
                },
            };
            make(DML_OPERATOR_CONVOLUTION, (&raw const d).cast())
        }
        Op::PRelu { slope, .. } => {
            // One number for a channel, read again for every pixel of it.
            let slope = tensor(sizes[node.op + 1], Some([0, u32::from(slope.data.len() > 1), 0, 0]), true);
            let d = DML_ACTIVATION_PARAMETERIZED_RELU_OPERATOR_DESC { InputTensor: x, SlopeTensor: slope.at(), OutputTensor: o };
            make(DML_OPERATOR_ACTIVATION_PARAMETERIZED_RELU, (&raw const d).cast())
        }
        Op::Relu { .. } => {
            let d = DML_ACTIVATION_RELU_OPERATOR_DESC { InputTensor: x, OutputTensor: o };
            make(DML_OPERATOR_ACTIVATION_RELU, (&raw const d).cast())
        }
        Op::Leaky { .. } => {
            let d = DML_ACTIVATION_LEAKY_RELU_OPERATOR_DESC { InputTensor: x, OutputTensor: o, Alpha: LEAK };
            make(DML_OPERATOR_ACTIVATION_LEAKY_RELU, (&raw const d).cast())
        }
        Op::Tanh { .. } => {
            let d = DML_ACTIVATION_TANH_OPERATOR_DESC { InputTensor: x, OutputTensor: o };
            make(DML_OPERATOR_ACTIVATION_TANH, (&raw const d).cast())
        }
        Op::Sigmoid { .. } => {
            let d = DML_ACTIVATION_SIGMOID_OPERATOR_DESC { InputTensor: x, OutputTensor: o };
            make(DML_OPERATOR_ACTIVATION_SIGMOID, (&raw const d).cast())
        }
        Op::Clamp { .. } => {
            let d = DML_ELEMENT_WISE_CLIP_OPERATOR_DESC { InputTensor: x, OutputTensor: o, ScaleBias: null(), Min: 0.0, Max: 1.0 };
            make(DML_OPERATOR_ELEMENT_WISE_CLIP, (&raw const d).cast())
        }
        Op::Add { .. } => {
            let d = DML_ELEMENT_WISE_ADD_OPERATOR_DESC { ATensor: x, BTensor: ins[1].at(), OutputTensor: o };
            make(DML_OPERATOR_ELEMENT_WISE_ADD, (&raw const d).cast())
        }
        Op::Mul { .. } => {
            let d = DML_ELEMENT_WISE_MULTIPLY_OPERATOR_DESC { ATensor: x, BTensor: ins[1].at(), OutputTensor: o };
            make(DML_OPERATOR_ELEMENT_WISE_MULTIPLY, (&raw const d).cast())
        }
        Op::Concat { .. } => {
            let all: Vec<DML_TENSOR_DESC> = ins.iter().map(|t| *t.desc).collect();
            let d = DML_JOIN_OPERATOR_DESC { InputCount: all.len() as u32, InputTensors: all.as_ptr(), OutputTensor: o, Axis: 1 };
            make(DML_OPERATOR_JOIN, (&raw const d).cast())
        }
        Op::Unshuffle { .. } => {
            let d = DML_SPACE_TO_DEPTH1_OPERATOR_DESC { InputTensor: x, OutputTensor: o, BlockSize: 2, Order: DML_DEPTH_SPACE_ORDER_COLUMN_ROW_DEPTH };
            make(DML_OPERATOR_SPACE_TO_DEPTH1, (&raw const d).cast())
        }
        Op::Shuffle { by, .. } => {
            let d = DML_DEPTH_TO_SPACE1_OPERATOR_DESC { InputTensor: x, OutputTensor: o, BlockSize: *by as u32, Order: DML_DEPTH_SPACE_ORDER_COLUMN_ROW_DEPTH };
            make(DML_OPERATOR_DEPTH_TO_SPACE1, (&raw const d).cast())
        }
        Op::Nearest { .. } => {
            let d = DML_UPSAMPLE_2D_OPERATOR_DESC { InputTensor: x, OutputTensor: o, ScaleSize: DML_SIZE_2D { Width: 2, Height: 2 }, InterpolationMode: DML_INTERPOLATION_MODE_NEAREST_NEIGHBOR };
            make(DML_OPERATOR_UPSAMPLE_2D, (&raw const d).cast())
        }
    }
}

unsafe fn compile(dml: &IDMLDevice1, net: &Net, s: &Shape, sizes: &[Sizes], lanes: Option<u32>) -> Result<IDMLCompiledOperator, String> {
    let device: IDMLDevice = dml.cast().map_err(said)?;
    let made = s.nodes.iter().map(|n| operator(&device, net, n, sizes, lanes)).collect::<Result<Vec<_>, _>>()?;
    let (mut bound, mut between) = (Vec::new(), Vec::new());
    for (to, node) in s.nodes.iter().enumerate() {
        for (i, from) in node.reads.iter().enumerate() {
            let (to, i) = (to as u32, i as u32);
            match *from {
                From::Bound(n) => bound.push(DML_INPUT_GRAPH_EDGE_DESC { GraphInputIndex: n, ToNodeIndex: to, ToNodeInputIndex: i, Name: PCSTR::null() }),
                From::Node(n) => between.push(DML_INTERMEDIATE_GRAPH_EDGE_DESC { FromNodeIndex: n, FromNodeOutputIndex: 0, ToNodeIndex: to, ToNodeInputIndex: i, Name: PCSTR::null() }),
            }
        }
    }
    let out = [DML_OUTPUT_GRAPH_EDGE_DESC { FromNodeIndex: s.output, FromNodeOutputIndex: 0, GraphOutputIndex: 0, Name: PCSTR::null() }];
    let mut nodes: Vec<_> = made.into_iter().map(|o| DML_OPERATOR_GRAPH_NODE_DESC { Operator: ManuallyDrop::new(Some(o)), Name: PCSTR::null() }).collect();
    let node_descs: Vec<_> = nodes.iter().map(|n| DML_GRAPH_NODE_DESC { Type: DML_GRAPH_NODE_TYPE_OPERATOR, Desc: (&raw const *n).cast() }).collect();
    fn edges<T>(kind: DML_GRAPH_EDGE_TYPE, all: &[T]) -> Vec<DML_GRAPH_EDGE_DESC> {
        all.iter().map(|e| DML_GRAPH_EDGE_DESC { Type: kind, Desc: (&raw const *e).cast() }).collect()
    }
    let (ins, outs, mids) = (edges(DML_GRAPH_EDGE_TYPE_INPUT, &bound), edges(DML_GRAPH_EDGE_TYPE_OUTPUT, &out), edges(DML_GRAPH_EDGE_TYPE_INTERMEDIATE, &between));
    let graph = DML_GRAPH_DESC {
        InputCount: 1 + s.weights.len() as u32,
        OutputCount: 1,
        NodeCount: node_descs.len() as u32,
        Nodes: node_descs.as_ptr(),
        InputEdgeCount: ins.len() as u32,
        InputEdges: ins.as_ptr(),
        OutputEdgeCount: outs.len() as u32,
        OutputEdges: outs.as_ptr(),
        IntermediateEdgeCount: mids.len() as u32,
        IntermediateEdges: mids.as_ptr(),
    };
    let mut c: Option<IDMLCompiledOperator> = None;
    let made = dml.CompileGraph(&graph, DML_EXECUTION_FLAG_ALLOW_HALF_PRECISION_COMPUTATION, &mut c);
    for n in &mut nodes {
        ManuallyDrop::drop(&mut n.Operator);
    }
    super::gpu::got(made, c, "the network")
}

/// A buffer as DirectML is told of it; a reference is held for as long as this is.
struct Binding(Box<DML_BUFFER_BINDING>);

impl Binding {
    fn new(buffer: &ID3D12Resource, at: u64, bytes: u64) -> Self {
        Self(Box::new(DML_BUFFER_BINDING { Buffer: ManuallyDrop::new(Some(buffer.clone())), Offset: at, SizeInBytes: bytes }))
    }

    fn desc(&self) -> DML_BINDING_DESC {
        DML_BINDING_DESC { Type: DML_BINDING_TYPE_BUFFER, Desc: (&raw const *self.0).cast() }
    }
}

impl Drop for Binding {
    fn drop(&mut self) {
        unsafe { ManuallyDrop::drop(&mut self.0.Buffer) }
    }
}

pub struct Graph {
    /// Half floats: the picture in planes, and the answer in planes or lanes.
    pub input: ID3D12Resource,
    pub output: ID3D12Resource,
    pub list: List,
    /// What the recorded list reads, which it holds no reference to.
    _held: (Vec<ID3D12Resource>, ID3D12DescriptorHeap, IDMLCompiledOperator, IDMLBindingTable),
}

/// Two networks made at the same moment, the upscaler's and the motion's, ended the process now and then when DirectML
/// was measured under another runtime; one made beside another that runs never did.
static MAKING: Mutex<()> = Mutex::new(());

impl Graph {
    /// `lanes`: the answer's channels lie together, so many numbers to a pixel; without it, in planes.
    pub fn new(gpu: &Gpu, net: &Net, w: usize, h: usize, lanes: Option<u32>) -> Result<Graph, String> {
        let _alone = MAKING.lock().unwrap_or_else(|e| e.into_inner());
        if !w.is_multiple_of(net.multiple) || !h.is_multiple_of(net.multiple) {
            return Err("an odd size".into());
        }
        let (s, sizes) = (shape(net)?, sizes(net, w, h)?);
        let dml = &gpu.dml.device;
        let bytes = |v: usize| {
            let [_, channels, h, w] = sizes[v].map(u64::from);
            lanes.filter(|_| v == net.output).map_or(channels, u64::from) * h * w * 2
        };
        // As DirectML counts it, to the last number that is used.
        let answer = tensor(sizes[net.output], lanes.map(|n| together(&sizes[net.output], n)), false)._buffer.TotalTensorSizeInBytes;
        unsafe {
            let compiled = compile(dml, net, &s, &sizes, lanes)?;
            let first: IDMLOperatorInitializer = dml.CreateOperatorInitializer(Some(&[Some(compiled.clone())])).map_err(said)?;
            let (once, each) = (first.GetBindingProperties(), compiled.GetBindingProperties());
            let recorder: IDMLCommandRecorder = dml.CreateCommandRecorder().map_err(said)?;
            let memory = |n: u64| (n > 0).then(|| gpu.buffer(n, D3D12_HEAP_TYPE_DEFAULT)).transpose();
            let persistent = memory(each.PersistentResourceSize)?;
            let list = gpu.list()?;
            let table = |of: IDMLDispatchable, heap: &ID3D12DescriptorHeap, n: u32| {
                let mut d = DML_BINDING_TABLE_DESC {
                    Dispatchable: ManuallyDrop::new(Some(of)),
                    CPUDescriptorHandle: heap.GetCPUDescriptorHandleForHeapStart(),
                    GPUDescriptorHandle: heap.GetGPUDescriptorHandleForHeapStart(),
                    SizeInDescriptors: n,
                };
                let t: windows::core::Result<IDMLBindingTable> = dml.CreateBindingTable(Some(&d));
                ManuallyDrop::drop(&mut d.Dispatchable);
                t.map_err(said)
            };

            // Once: the weights go in, and what DirectML makes of them stays in `persistent`.
            {
                let heap = gpu.heap(once.RequiredDescriptorCount)?;
                let t = table(first.cast().map_err(said)?, &heap, once.RequiredDescriptorCount)?;
                let (sent, to) = gpu.upload(s.data.len() as u64)?;
                std::ptr::copy_nonoverlapping(s.data.as_ptr(), to, s.data.len());
                // DirectML reads only what it could also write, which memory the processor writes is not.
                let weights = gpu.buffer(s.data.len() as u64, D3D12_HEAP_TYPE_DEFAULT)?;
                let bound: Vec<Binding> = s.weights.iter().map(|&(at, n)| Binding::new(&weights, at, n)).collect();
                // The picture's place is left empty.
                let mut all = vec![DML_BUFFER_BINDING::default()];
                all.extend(bound.iter().map(|b| std::ptr::read(&*b.0)));
                let array = DML_BUFFER_ARRAY_BINDING { BindingCount: all.len() as u32, Bindings: all.as_ptr() };
                t.BindInputs(Some(&[DML_BINDING_DESC { Type: DML_BINDING_TYPE_BUFFER_ARRAY, Desc: (&raw const array).cast() }]));
                if let Some(p) = &persistent {
                    t.BindOutputs(Some(&[Binding::new(p, 0, each.PersistentResourceSize).desc()]));
                }
                let scratch = memory(once.TemporaryResourceSize)?;
                if let Some(r) = &scratch {
                    t.BindTemporaryResource(Some(&Binding::new(r, 0, once.TemporaryResourceSize).desc()));
                }
                list.record(|l| {
                    l.CopyBufferRegion(&weights, 0, &sent, 0, s.data.len() as u64);
                    transition(l, &[(&weights, D3D12_RESOURCE_STATE_COPY_DEST, D3D12_RESOURCE_STATE_UNORDERED_ACCESS)]);
                    l.SetDescriptorHeaps(&[Some(heap.clone())]);
                    recorder.RecordDispatch(&l.cast::<ID3D12CommandList>().map_err(said)?, &first, &t);
                    Ok(())
                })?;
                if let Err(e) = gpu.run(&[&list]) {
                    if !gpu.idle() {
                        std::mem::forget((heap, t, sent, weights, scratch, persistent, list, first, compiled));
                    }
                    return Err(e);
                }
            }

            let input = gpu.buffer(bytes(0), D3D12_HEAP_TYPE_DEFAULT)?;
            let output = gpu.buffer(bytes(net.output), D3D12_HEAP_TYPE_DEFAULT)?;
            let heap = gpu.heap(each.RequiredDescriptorCount)?;
            let t = table(compiled.cast().map_err(said)?, &heap, each.RequiredDescriptorCount)?;
            let picture = Binding::new(&input, 0, bytes(0).next_multiple_of(4));
            let mut ins = vec![picture.desc()];
            ins.extend(s.weights.iter().map(|_| DML_BINDING_DESC { Type: DML_BINDING_TYPE_NONE, Desc: null() }));
            t.BindInputs(Some(&ins));
            t.BindOutputs(Some(&[Binding::new(&output, 0, answer).desc()]));
            let scratch = memory(each.TemporaryResourceSize)?;
            if let Some(r) = &scratch {
                t.BindTemporaryResource(Some(&Binding::new(r, 0, each.TemporaryResourceSize).desc()));
            }
            if let Some(p) = &persistent {
                t.BindPersistentResource(Some(&Binding::new(p, 0, each.PersistentResourceSize).desc()));
            }
            list.record(|l| {
                l.SetDescriptorHeaps(&[Some(heap.clone())]);
                recorder.RecordDispatch(&l.cast::<ID3D12CommandList>().map_err(said)?, &compiled, &t);
                written(l);
                Ok(())
            })?;
            dml.GetDeviceRemovedReason().map_err(said)?;
            let held = scratch.into_iter().chain(persistent).collect();
            Ok(Graph { input, output, list, _held: (held, heap, compiled, t) })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn blob(shape: &[usize]) -> Blob {
        Blob { shape: shape.to_vec(), data: vec![0x3c00; shape.iter().product()] }
    }

    fn conv(x: usize, out: usize, from: usize) -> Op {
        Op::Conv { x, weight: blob(&[out, from, 3, 3]), bias: blob(&[out]) }
    }

    #[test]
    fn a_relu_joins_its_convolution_only_where_nothing_else_reads_it() {
        let ops = vec![conv(0, 12, 3), Op::Relu { x: 1 }, conv(2, 12, 12), Op::Relu { x: 3 }, Op::Add { x: 3, y: 4 }, Op::Tanh { x: 5 }, Op::Shuffle { x: 5, by: 2 }];
        let s = shape(&Net { channels: 3, ops, output: 7, multiple: 1 }).unwrap();
        // The unread tanh is gone, and so is the first ReLU, into the node before it.
        assert_eq!(s.nodes.iter().map(|n| (n.op, n.after)).collect::<Vec<_>>(), [(0, Some(After::Relu)), (2, None), (3, None), (4, None), (6, None)]);
        assert_eq!(s.nodes[1].reads, [From::Node(0), From::Bound(3), From::Bound(4)]);
        assert_eq!(s.nodes[3].reads, [From::Node(1), From::Node(2)]);
        assert_eq!(s.output, 4);
        assert_eq!(s.weights.len(), 4);
        assert!(s.weights.iter().all(|&(at, n)| at % 256 == 0 && n % 4 == 0 && at + n <= s.data.len() as u64));
    }

    #[test]
    fn the_motion_networks_steps_join_and_change_the_size() {
        let double = Op::Double { x: 4, weight: blob(&[12, 4, 4, 4]), bias: blob(&[4]) };
        let halve = Op::Halve { x: 0, weight: blob(&[12, 3, 3, 3]), bias: blob(&[12]) };
        let ops = vec![halve, Op::Leaky { x: 1 }, Op::Leaky { x: 2 }, conv(3, 12, 12), double];
        let net = Net { channels: 3, ops, output: 5, multiple: 2 };
        let s = shape(&net).unwrap();
        // The second activation is a step of its own: the first is not to swallow it.
        assert_eq!(s.nodes.iter().map(|n| (n.op, n.after)).collect::<Vec<_>>(), [(0, Some(After::Leaky)), (2, None), (3, None), (4, None)]);
        assert_eq!(sizes(&net, 64, 32).unwrap(), [[1, 3, 32, 64], [1, 12, 16, 32], [1, 12, 16, 32], [1, 12, 16, 32], [1, 12, 16, 32], [1, 4, 32, 64]]);
    }

    #[test]
    fn a_size_the_network_does_not_take_is_an_error() {
        let ops = vec![Op::Unshuffle { x: 0 }, conv(1, 48, 12), Op::Shuffle { x: 2, by: 4 }];
        let net = Net { channels: 3, ops, output: 3, multiple: 2 };
        assert_eq!(sizes(&net, 64, 32).unwrap(), [[1, 3, 32, 64], [1, 12, 16, 32], [1, 48, 16, 32], [1, 3, 64, 128]]);
        assert!(sizes(&net, 63, 32).is_err());
        let nothing = Net { channels: 3, ops: vec![], output: 0, multiple: 1 };
        assert!(shape(&nothing).is_err());
    }
}
