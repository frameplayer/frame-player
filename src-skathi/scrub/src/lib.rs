//! The pictures under a moving playhead (docs/ROADMAP-v2.md, V2-42).
//!
//! mpv answers a seek with the one picture asked for and shows nothing of what it decoded on the way, while any picture
//! nearer to a dragged playhead than the one on screen is worth showing. This engine reads the file by itself, hands
//! the packets to the system's decoder many at a time and gives out every such picture. mpv stays the player: the frame
//! that stays is mpv's.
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
