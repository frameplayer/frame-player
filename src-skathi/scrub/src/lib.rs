//! The pictures under a moving playhead (docs/ROADMAP-v2.md, V2-42).
//!
//! mpv answers a seek with one picture, the one asked for, and shows nothing of what it decoded on the way
//! there. While a playhead is dragged that is the wrong bargain: any picture nearer to the pointer than the one
//! on screen is worth showing, and there are many of them between a keyframe and the place asked for. This
//! engine reads the file by itself, hands the packets straight to the system's decoder, many at a time, and
//! gives out every picture that brings the screen closer to the playhead. mpv stays the player: the engine
//! works while a seek gesture runs, and the frame that stays is mpv's.
//!
//! - `reader.rs`: the file, as a window of packets in decode order (FFmpeg's demuxers, no decoder of theirs).
//! - `window.rs`: which packets a place in the film needs. Pure.
//! - `decoder.rs`: VideoToolbox, asynchronous.
//! - `engine.rs`: the thread that follows the playhead.

mod window;

#[cfg(target_os = "macos")]
mod decoder;
#[cfg(target_os = "macos")]
mod engine;
#[cfg(target_os = "macos")]
mod reader;

#[cfg(target_os = "macos")]
pub use decoder::PixelBuffer;
#[cfg(target_os = "macos")]
pub use engine::{Engine, News, Picture};
