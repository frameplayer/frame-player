//! The graphics card as Direct3D 12 and DirectML see it: the device, one queue, buffers, lists, and the
//! two fences that order its work after and before the player's Direct3D 11.

use std::ffi::c_void;
use std::mem::ManuallyDrop;
use std::path::Path;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};

use windows::core::{s, w, Interface, HSTRING, PCSTR, PCWSTR};
use windows::Win32::Foundation::{CloseHandle, FreeLibrary, GENERIC_ALL, HANDLE, HMODULE, WAIT_OBJECT_0};
use windows::Win32::Graphics::Direct3D::Fxc::{D3DCompile, D3DCOMPILE_OPTIMIZATION_LEVEL3};
use windows::Win32::Graphics::Direct3D::{ID3DBlob, D3D_FEATURE_LEVEL_11_0};
use windows::Win32::Graphics::Direct3D12::*;
use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_P010, DXGI_SAMPLE_DESC};
use windows::Win32::Graphics::Dxgi::IDXGIAdapter;
use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryExW, LOAD_LIBRARY_SEARCH_SYSTEM32, LOAD_WITH_ALTERED_SEARCH_PATH};
use windows::Win32::System::Threading::{CreateEventW, WaitForSingleObject};
use windows::Win32::AI::MachineLearning::DirectML::{IDMLDevice1, DML_CREATE_DEVICE_FLAGS, DML_CREATE_DEVICE_FLAG_NONE, DML_FEATURE_LEVEL, DML_FEATURE_LEVEL_2_1};

pub fn said(e: windows::core::Error) -> String {
    format!("{} ({:#010x})", e.message().trim(), e.code().0)
}

/// What a call that hands its result back through a pointer left there.
pub fn got<T>(made: windows::core::Result<()>, thing: Option<T>, what: &str) -> Result<T, String> {
    made.map_err(|e| format!("{what}: {}", said(e)))?;
    thing.ok_or_else(|| format!("{what}: nothing came"))
}

/// A DirectML library, let go of when the last object made with it is gone: the file of a loaded one cannot
/// be deleted.
struct Library(HMODULE);

impl Drop for Library {
    fn drop(&mut self) {
        let _ = unsafe { FreeLibrary(self.0) };
    }
}

pub struct Dml {
    pub device: IDMLDevice1,
    _library: Library,
}

type CreateDml = unsafe extern "system" fn(*mut c_void, DML_CREATE_DEVICE_FLAGS, DML_FEATURE_LEVEL, *const windows::core::GUID, *mut *mut c_void) -> windows::core::HRESULT;

impl Dml {
    /// From the system's library, or from the one at `file`. An error when it is missing or too old: whole
    /// graphs and the pixel shuffle in PyTorch's order came with feature level 2.1.
    pub fn new(device: &ID3D12Device, file: Option<&Path>) -> Result<Dml, String> {
        unsafe {
            let library = match file {
                Some(p) => LoadLibraryExW(&HSTRING::from(p), None, LOAD_WITH_ALTERED_SEARCH_PATH),
                None => LoadLibraryExW(w!("DirectML.dll"), None, LOAD_LIBRARY_SEARCH_SYSTEM32),
            };
            let library = Library(library.map_err(|e| format!("DirectML: {}", said(e)))?);
            // Looked up and not linked: a Windows without the library would not start the player.
            let create = GetProcAddress(library.0, s!("DMLCreateDevice1")).ok_or("DirectML: too old")?;
            let create: CreateDml = std::mem::transmute(create);
            let mut made = std::ptr::null_mut();
            create(device.as_raw(), DML_CREATE_DEVICE_FLAG_NONE, DML_FEATURE_LEVEL_2_1, &IDMLDevice1::IID, &mut made).ok().map_err(|e| format!("DirectML: {}", said(e)))?;
            Ok(Dml { device: IDMLDevice1::from_raw(made), _library: library })
        }
    }
}

/// A Direct3D 12 device on an adapter that can write the picture's planes.
pub fn device(adapter: &IDXGIAdapter) -> Result<ID3D12Device, String> {
    unsafe {
        let mut d: Option<ID3D12Device> = None;
        let made = D3D12CreateDevice(adapter, D3D_FEATURE_LEVEL_11_0, &mut d);
        let d = got(made, d, "Direct3D 12")?;
        let mut p010 = D3D12_FEATURE_DATA_FORMAT_SUPPORT { Format: DXGI_FORMAT_P010, ..Default::default() };
        let asked = d.CheckFeatureSupport(D3D12_FEATURE_FORMAT_SUPPORT, (&raw mut p010).cast(), size_of_val(&p010) as u32);
        if asked.is_err() || !p010.Support1.contains(D3D12_FORMAT_SUPPORT1_TYPED_UNORDERED_ACCESS_VIEW) {
            return Err("the graphics card cannot write 10-bit pictures".into());
        }
        Ok(d)
    }
}

/// How long the card is waited for. Windows takes a card that is stuck on one piece of work back after two
/// seconds; this is for whatever that does not catch. A build machine's card is its processor, which the other tests
/// keep busy as well.
const PATIENCE_MS: u32 = if cfg!(test) { 60_000 } else { 5000 };

pub struct Gpu {
    // In the order they are let go of: the library is last.
    pub device: ID3D12Device,
    pub queue: ID3D12CommandQueue,
    /// Signalled by Direct3D 11 when what it had to do for a frame is done.
    pub theirs: ID3D12Fence,
    pub their_value: AtomicU64,
    ours: ID3D12Fence,
    our_value: AtomicU64,
    pub patience_ms: AtomicU32,
    pub dml: Dml,
}
// Direct3D 12's objects and DirectML's device are free-threaded.
unsafe impl Send for Gpu {}
unsafe impl Sync for Gpu {}

unsafe fn blob(b: &ID3DBlob) -> &[u8] {
    std::slice::from_raw_parts(b.GetBufferPointer().cast(), b.GetBufferSize())
}

/// What a shader is given: so many numbers at b0, then a table of `read` views from t0 on and `write` from u0 on. At s0
/// is a sampler that reads between pixels, and past the edge the edge.
pub fn root(device: &ID3D12Device, numbers: u32, read: u32, write: u32) -> Result<ID3D12RootSignature, String> {
    let range = |kind, n, first| D3D12_DESCRIPTOR_RANGE { RangeType: kind, NumDescriptors: n, BaseShaderRegister: 0, RegisterSpace: 0, OffsetInDescriptorsFromTableStart: first };
    let ranges = [range(D3D12_DESCRIPTOR_RANGE_TYPE_SRV, read, 0), range(D3D12_DESCRIPTOR_RANGE_TYPE_UAV, write, read)];
    let parameters = [
        D3D12_ROOT_PARAMETER {
            ParameterType: D3D12_ROOT_PARAMETER_TYPE_32BIT_CONSTANTS,
            ShaderVisibility: D3D12_SHADER_VISIBILITY_ALL,
            Anonymous: D3D12_ROOT_PARAMETER_0 { Constants: D3D12_ROOT_CONSTANTS { ShaderRegister: 0, RegisterSpace: 0, Num32BitValues: numbers } },
        },
        D3D12_ROOT_PARAMETER {
            ParameterType: D3D12_ROOT_PARAMETER_TYPE_DESCRIPTOR_TABLE,
            ShaderVisibility: D3D12_SHADER_VISIBILITY_ALL,
            Anonymous: D3D12_ROOT_PARAMETER_0 { DescriptorTable: D3D12_ROOT_DESCRIPTOR_TABLE { NumDescriptorRanges: 2, pDescriptorRanges: ranges.as_ptr() } },
        },
    ];
    let edge = D3D12_TEXTURE_ADDRESS_MODE_CLAMP;
    let sampler = D3D12_STATIC_SAMPLER_DESC { Filter: D3D12_FILTER_MIN_MAG_MIP_LINEAR, AddressU: edge, AddressV: edge, AddressW: edge, MaxLOD: f32::MAX, ..Default::default() };
    let d = D3D12_ROOT_SIGNATURE_DESC { NumParameters: 2, pParameters: parameters.as_ptr(), NumStaticSamplers: 1, pStaticSamplers: &sampler, ..Default::default() };
    let mut b = None;
    unsafe {
        let made = D3D12SerializeRootSignature(&d, D3D_ROOT_SIGNATURE_VERSION_1, &mut b, None);
        device.CreateRootSignature(0, blob(&got(made, b, "root signature")?)).map_err(said)
    }
}

pub fn pipeline(device: &ID3D12Device, root: &ID3D12RootSignature, source: &str, entry: PCSTR) -> Result<ID3D12PipelineState, String> {
    let (mut b, mut errors) = (None, None);
    unsafe {
        let made = D3DCompile(source.as_ptr().cast(), source.len(), None, None, None, entry, s!("cs_5_0"), D3DCOMPILE_OPTIMIZATION_LEVEL3, 0, &mut b, Some(&mut errors));
        if let (Err(_), Some(e)) = (&made, &errors) {
            return Err(String::from_utf8_lossy(blob(e)).into_owned());
        }
        let code = got(made, b, "shader")?;
        let mut d = D3D12_COMPUTE_PIPELINE_STATE_DESC {
            CS: D3D12_SHADER_BYTECODE { pShaderBytecode: code.GetBufferPointer(), BytecodeLength: code.GetBufferSize() },
            pRootSignature: ManuallyDrop::new(Some(root.clone())),
            ..Default::default()
        };
        let p = device.CreateComputePipelineState(&d);
        ManuallyDrop::drop(&mut d.pRootSignature);
        p.map_err(said)
    }
}

impl Gpu {
    pub fn new(adapter: &IDXGIAdapter, directml: Option<&Path>) -> Result<Gpu, String> {
        let device = device(adapter)?;
        // The system's own first: it is there on Windows 11, and the pack has none then.
        let dml = Dml::new(&device, None).or_else(|e| directml.filter(|p| p.is_file()).map_or(Err(e), |p| Dml::new(&device, Some(p))))?;
        unsafe {
            // A compute queue: what the player draws with goes on beside it.
            let queue = device.CreateCommandQueue(&D3D12_COMMAND_QUEUE_DESC { Type: D3D12_COMMAND_LIST_TYPE_COMPUTE, ..Default::default() }).map_err(said)?;
            Ok(Gpu {
                theirs: device.CreateFence(0, D3D12_FENCE_FLAG_SHARED).map_err(said)?,
                their_value: AtomicU64::new(0),
                ours: device.CreateFence(0, D3D12_FENCE_FLAG_NONE).map_err(said)?,
                our_value: AtomicU64::new(0),
                patience_ms: AtomicU32::new(PATIENCE_MS),
                queue,
                dml,
                device,
            })
        }
    }

    pub fn shared_fence(&self) -> Result<HANDLE, String> {
        unsafe { self.device.CreateSharedHandle(&self.theirs, None, GENERIC_ALL.0, None) }.map_err(said)
    }

    pub fn buffer(&self, bytes: u64, heap: D3D12_HEAP_TYPE) -> Result<ID3D12Resource, String> {
        let (state, flags) = match heap {
            D3D12_HEAP_TYPE_UPLOAD => (D3D12_RESOURCE_STATE_GENERIC_READ, D3D12_RESOURCE_FLAG_NONE),
            D3D12_HEAP_TYPE_READBACK => (D3D12_RESOURCE_STATE_COPY_DEST, D3D12_RESOURCE_FLAG_NONE),
            _ => (D3D12_RESOURCE_STATE_COMMON, D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS),
        };
        let d = D3D12_RESOURCE_DESC {
            Dimension: D3D12_RESOURCE_DIMENSION_BUFFER,
            Width: bytes.max(4).next_multiple_of(4),
            Height: 1,
            DepthOrArraySize: 1,
            MipLevels: 1,
            SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
            Layout: D3D12_TEXTURE_LAYOUT_ROW_MAJOR,
            Flags: flags,
            ..Default::default()
        };
        let mut r = None;
        let made = unsafe { self.device.CreateCommittedResource(&D3D12_HEAP_PROPERTIES { Type: heap, ..Default::default() }, D3D12_HEAP_FLAG_NONE, &d, state, None, &mut r) };
        got(made, r, "graphics memory")
    }

    /// A buffer the processor writes, with its address, which stays.
    pub fn upload(&self, bytes: u64) -> Result<(ID3D12Resource, *mut u8), String> {
        let b = self.buffer(bytes, D3D12_HEAP_TYPE_UPLOAD)?;
        let mut p = std::ptr::null_mut();
        unsafe { b.Map(0, None, Some(&mut p)) }.map_err(said)?;
        Ok((b, p.cast()))
    }

    pub fn heap(&self, descriptors: u32) -> Result<ID3D12DescriptorHeap, String> {
        let d = D3D12_DESCRIPTOR_HEAP_DESC {
            Type: D3D12_DESCRIPTOR_HEAP_TYPE_CBV_SRV_UAV,
            NumDescriptors: descriptors.max(1),
            Flags: D3D12_DESCRIPTOR_HEAP_FLAG_SHADER_VISIBLE,
            NodeMask: 0,
        };
        unsafe { self.device.CreateDescriptorHeap(&d) }.map_err(said)
    }

    pub fn list(&self) -> Result<List, String> {
        unsafe {
            let allocator: ID3D12CommandAllocator = self.device.CreateCommandAllocator(D3D12_COMMAND_LIST_TYPE_COMPUTE).map_err(said)?;
            let list: ID3D12GraphicsCommandList = self.device.CreateCommandList(0, D3D12_COMMAND_LIST_TYPE_COMPUTE, &allocator, None).map_err(said)?;
            list.Close().map_err(said)?;
            Ok(List { list, allocator })
        }
    }

    /// Runs the lists in their order and returns when the card is done with them. After an error it may not be: what
    /// they use is then the caller's to keep, by `Card::release`.
    pub fn run(&self, lists: &[&List]) -> Result<(), String> {
        let lists: Vec<Option<ID3D12CommandList>> = lists.iter().map(|l| l.list.cast().ok()).collect();
        unsafe { self.queue.ExecuteCommandLists(&lists) };
        self.finish()
    }

    /// Waits for everything given to the queue. An error is a card that was taken away or does not answer.
    pub fn finish(&self) -> Result<(), String> {
        let value = self.our_value.fetch_add(1, Ordering::SeqCst) + 1;
        unsafe {
            self.queue.Signal(&self.ours, value).map_err(said)?;
            if !self.reached(value)? {
                // The queue may be behind Direct3D 11, whose word is not to be given for it: it may still be
                // at the textures. The caller gives the card up, and leaves it what it has.
                return Err("the graphics card does not answer".into());
            }
            self.device.GetDeviceRemovedReason().map_err(said)
        }
    }

    unsafe fn reached(&self, value: u64) -> Result<bool, String> {
        if self.ours.GetCompletedValue() >= value {
            return Ok(true);
        }
        let event = CreateEventW(None, false, false, PCWSTR::null()).map_err(said)?;
        let asked = self.ours.SetEventOnCompletion(value, event);
        let came = asked.is_ok() && WaitForSingleObject(event, self.patience_ms.load(Ordering::Relaxed)) == WAIT_OBJECT_0;
        let _ = CloseHandle(event);
        asked.map_err(said)?;
        Ok(came)
    }

    /// Whether nothing given to the queue is still being worked on.
    pub fn idle(&self) -> bool {
        unsafe { self.ours.GetCompletedValue() >= self.our_value.load(Ordering::SeqCst) }
    }
}

pub struct List {
    pub list: ID3D12GraphicsCommandList,
    allocator: ID3D12CommandAllocator,
}

impl List {
    /// Writes the list anew; the card must be done with it.
    pub fn record(&self, f: impl FnOnce(&ID3D12GraphicsCommandList) -> Result<(), String>) -> Result<(), String> {
        unsafe {
            self.allocator.Reset().map_err(said)?;
            self.list.Reset(&self.allocator, None).map_err(said)?;
            let written = f(&self.list);
            self.list.Close().map_err(said)?;
            written
        }
    }
}

pub fn transition(l: &ID3D12GraphicsCommandList, items: &[(&ID3D12Resource, D3D12_RESOURCE_STATES, D3D12_RESOURCE_STATES)]) {
    let barriers: Vec<D3D12_RESOURCE_BARRIER> = items
        .iter()
        .map(|&(r, from, to)| D3D12_RESOURCE_BARRIER {
            Type: D3D12_RESOURCE_BARRIER_TYPE_TRANSITION,
            Flags: D3D12_RESOURCE_BARRIER_FLAG_NONE,
            Anonymous: D3D12_RESOURCE_BARRIER_0 {
                Transition: ManuallyDrop::new(D3D12_RESOURCE_TRANSITION_BARRIER {
                    // Borrowed: the barrier is gone before the resource is.
                    pResource: unsafe { std::mem::transmute_copy(r) },
                    Subresource: D3D12_RESOURCE_BARRIER_ALL_SUBRESOURCES,
                    StateBefore: from,
                    StateAfter: to,
                }),
            },
        })
        .collect();
    unsafe { l.ResourceBarrier(&barriers) }
}

/// Everything written to buffers so far is seen by what follows.
pub fn written(l: &ID3D12GraphicsCommandList) {
    let b = D3D12_RESOURCE_BARRIER {
        Type: D3D12_RESOURCE_BARRIER_TYPE_UAV,
        Flags: D3D12_RESOURCE_BARRIER_FLAG_NONE,
        Anonymous: D3D12_RESOURCE_BARRIER_0 { UAV: ManuallyDrop::new(D3D12_RESOURCE_UAV_BARRIER { pResource: ManuallyDrop::new(None) }) },
    };
    unsafe { l.ResourceBarrier(&[b]) }
}
