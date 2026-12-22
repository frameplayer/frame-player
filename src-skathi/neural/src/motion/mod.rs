//! Frames between the film's own (docs/ROADMAP-v2.md, V2-35).
//!
//! A network finds the motion between two neighbours on a small copy of them, once for the pair, and a shader moves
//! the frames themselves, as large as they came, to each moment the display asks for. So it stands after whatever
//! enlarges the picture and costs the same behind any of them. `net` is the network, `plan` the arithmetic of what is
//! drawn when, `engine` the frames' way through both.

pub mod engine;
// Windows: until its `Mover` is written.
#[cfg(target_os = "macos")]
pub mod filter;
pub mod net;
pub mod plan;
