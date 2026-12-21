//! The system's decoder, asked for many pictures at once.
//!
//! FFmpeg's own use of VideoToolbox waits for each picture before it sends the next packet, which is right for
//! a player that keeps time and leaves most of the hardware idle on a way through a group. Here packets
//! are sent as long as fewer than the engine's limit are under way, and each picture comes back on the decoder's thread.

use std::ffi::c_void;
use std::sync::Arc;

use core_foundation::base::{CFRelease, CFRetain, TCFType};
use core_foundation::boolean::CFBoolean;
use core_foundation::data::CFData;
use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
use core_foundation::number::CFNumber;
use core_foundation::string::{CFString, CFStringRef};

use crate::reader::Codec;

type Ref = *const c_void;

#[repr(C)]
#[derive(Clone, Copy)]
struct Time {
    value: i64,
    scale: i32,
    flags: u32,
    epoch: i64,
}
const NO_TIME: Time = Time { value: 0, scale: 0, flags: 0, epoch: 0 };

#[repr(C)]
struct Timing {
    duration: Time,
    shown: Time,
    decoded: Time,
}

#[repr(C)]
struct Callback {
    call: extern "C" fn(*mut c_void, *mut c_void, i32, u32, Ref, Time, Time),
    context: *const c_void,
}

const ASYNCHRONOUS: u32 = 1;

#[link(name = "CoreMedia", kind = "framework")]
extern "C" {
    static kCMFormatDescriptionExtension_SampleDescriptionExtensionAtoms: CFStringRef;
    fn CMVideoFormatDescriptionCreate(alloc: Ref, codec: u32, w: i32, h: i32, ext: CFDictionaryRef, out: *mut Ref) -> i32;
    fn CMBlockBufferCreateWithMemoryBlock(alloc: Ref, mem: *mut c_void, len: usize, mem_alloc: Ref, source: Ref, offset: usize, size: usize, flags: u32, out: *mut Ref) -> i32;
    fn CMBlockBufferReplaceDataBytes(from: *const c_void, buffer: Ref, offset: usize, len: usize) -> i32;
    fn CMSampleBufferCreateReady(alloc: Ref, data: Ref, format: Ref, n: isize, nt: isize, t: *const Timing, ns: isize, s: *const usize, out: *mut Ref) -> i32;
}

#[link(name = "CoreVideo", kind = "framework")]
extern "C" {
    static kCVPixelBufferIOSurfacePropertiesKey: CFStringRef;
    static kCVPixelBufferMetalCompatibilityKey: CFStringRef;
    static kCVPixelBufferPixelFormatTypeKey: CFStringRef;
}

#[link(name = "VideoToolbox", kind = "framework")]
extern "C" {
    fn VTDecompressionSessionCreate(alloc: Ref, format: Ref, spec: CFDictionaryRef, attrs: CFDictionaryRef, callback: *const Callback, out: *mut Ref) -> i32;
    fn VTDecompressionSessionDecodeFrame(session: Ref, sample: Ref, flags: u32, frame: *mut c_void, info: *mut u32) -> i32;
    fn VTDecompressionSessionFinishDelayedFrames(session: Ref) -> i32;
    fn VTDecompressionSessionWaitForAsynchronousFrames(session: Ref) -> i32;
    fn VTDecompressionSessionInvalidate(session: Ref);
}

/// A decoded picture, a `CVPixelBuffer` in the decoder's own memory (an IOSurface): held, never copied.
pub struct PixelBuffer(Ref);
// SAFETY: Core Foundation objects may be retained and released on any thread, and the pixels are not written.
unsafe impl Send for PixelBuffer {}
unsafe impl Sync for PixelBuffer {}

impl PixelBuffer {
    /// The `CVPixelBufferRef`, good for as long as this is held.
    pub fn as_ptr(&self) -> *const c_void {
        self.0
    }
}

impl Clone for PixelBuffer {
    fn clone(&self) -> Self {
        // SAFETY: a live object, which this holds.
        Self(unsafe { CFRetain(self.0) })
    }
}

impl Drop for PixelBuffer {
    fn drop(&mut self) {
        // SAFETY: the reference taken in `decoded` or `clone`.
        unsafe { CFRelease(self.0) }
    }
}

/// What the pictures are given to, on the decoder's thread: the packet's time, and the picture or None where the
/// decoder made none (an error, or a picture whose reference lies before the keyframe the way began at).
pub trait Sink: Send + Sync {
    fn decoded(&self, pts: i64, picture: Option<PixelBuffer>);
}

struct Context(Arc<dyn Sink>);

extern "C" fn decoded(context: *mut c_void, frame: *mut c_void, status: i32, _info: u32, image: Ref, _pts: Time, _duration: Time) {
    // SAFETY: the session's context, freed only after the session has given back everything it was sent.
    let context = unsafe { &*(context as *const Context) };
    let picture = (status == 0 && !image.is_null()).then(|| PixelBuffer(unsafe { CFRetain(image) }));
    // The packet's time itself travels in the frame's pointer.
    context.0.decoded(frame as i64, picture);
}

pub struct Decoder {
    session: Ref,
    format: Ref,
    context: *mut Context,
}
// SAFETY: a session may be used from any thread; ours is used from one.
unsafe impl Send for Decoder {}

impl Decoder {
    pub fn new(codec: Codec, size: (i32, i32), record: &[u8], layout: u32, sink: Arc<dyn Sink>) -> Option<Self> {
        let (kind, atom) = match codec {
            Codec::H264 => (*b"avc1", "avcC"),
            Codec::Hevc => (*b"hvc1", "hvcC"),
        };
        // SAFETY: the constants are the frameworks' own strings, and every object made is released in `drop` or here.
        unsafe {
            let key = |k: CFStringRef| CFString::wrap_under_get_rule(k);
            let atoms = CFDictionary::from_CFType_pairs(&[(CFString::new(atom), CFData::from_buffer(record))]);
            let ext = CFDictionary::from_CFType_pairs(&[(key(kCMFormatDescriptionExtension_SampleDescriptionExtensionAtoms), atoms)]);
            let mut format = std::ptr::null();
            if CMVideoFormatDescriptionCreate(std::ptr::null(), u32::from_be_bytes(kind), size.0, size.1, ext.as_concrete_TypeRef(), &raw mut format) != 0 {
                return None;
            }
            let surface: CFDictionary<CFString, CFBoolean> = CFDictionary::from_CFType_pairs(&[]);
            let attrs = CFDictionary::from_CFType_pairs(&[
                (key(kCVPixelBufferIOSurfacePropertiesKey), surface.as_CFType()),
                (key(kCVPixelBufferPixelFormatTypeKey), CFNumber::from(layout as i32).as_CFType()),
                (key(kCVPixelBufferMetalCompatibilityKey), CFBoolean::true_value().as_CFType()),
            ]);
            let context = Box::into_raw(Box::new(Context(sink)));
            let callback = Callback { call: decoded, context: context as *const c_void };
            let mut session = std::ptr::null();
            if VTDecompressionSessionCreate(std::ptr::null(), format, std::ptr::null(), attrs.as_concrete_TypeRef(), &raw const callback, &raw mut session) != 0 {
                drop(Box::from_raw(context));
                CFRelease(format);
                return None;
            }
            Some(Self { session, format, context })
        }
    }

    /// Sends one packet. True when the decoder took it: its answer then comes to the sink, whatever it is.
    pub fn send(&self, pts: i64, data: &[u8]) -> bool {
        // SAFETY: the block owns a copy of the bytes; the sample and the block are released once the session holds them.
        unsafe {
            let mut block = std::ptr::null();
            if CMBlockBufferCreateWithMemoryBlock(std::ptr::null(), std::ptr::null_mut(), data.len(), std::ptr::null(), std::ptr::null(), 0, data.len(), 1, &raw mut block) != 0 {
                return false;
            }
            let size = data.len();
            let timing = Timing { duration: NO_TIME, shown: Time { value: pts, scale: 1, flags: 1, epoch: 0 }, decoded: NO_TIME };
            let mut sample = std::ptr::null();
            let made = CMBlockBufferReplaceDataBytes(data.as_ptr().cast(), block, 0, size) == 0
                && CMSampleBufferCreateReady(std::ptr::null(), block, self.format, 1, 1, &raw const timing, 1, &raw const size, &raw mut sample) == 0;
            let sent = made && VTDecompressionSessionDecodeFrame(self.session, sample, ASYNCHRONOUS, pts as *mut c_void, std::ptr::null_mut()) == 0;
            if !sample.is_null() {
                CFRelease(sample);
            }
            CFRelease(block);
            sent
        }
    }

    /// Asks for the pictures the decoder holds back for their order.
    pub fn flush(&self) {
        // SAFETY: the live session.
        unsafe { VTDecompressionSessionFinishDelayedFrames(self.session) };
    }
}

impl Drop for Decoder {
    fn drop(&mut self) {
        // SAFETY: everything sent has come back before the context goes.
        unsafe {
            VTDecompressionSessionFinishDelayedFrames(self.session);
            VTDecompressionSessionWaitForAsynchronousFrames(self.session);
            VTDecompressionSessionInvalidate(self.session);
            CFRelease(self.session);
            CFRelease(self.format);
            drop(Box::from_raw(self.context));
        }
    }
}
