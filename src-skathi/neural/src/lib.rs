//! Enlarging a film with a neural network the viewer downloaded (docs/ROADMAP.md, 42).
//!
//! No inference runtime comes with the player. `onnx` reads the author's file into a short list of
//! steps; the system's backend turns the list into what the machine runs (`mlpackage` and `macos`:
//! CoreML, on the neural engine and the GPU at once); `engine` decides which network of the `pack` this
//! machine keeps up with and passes the frames through it; `filter` is the other side of libmpv's
//! `fphost`, which the frames come from. `motion` is the other thing the crate does with a film: frames between
//! its own, behind the filter `fpmotion`.

pub mod engine;
#[cfg(any(target_os = "macos", windows))]
pub mod filter;
#[cfg(target_os = "macos")]
pub mod macos;
pub mod mlpackage;
pub mod motion;
pub mod onnx;
pub mod pack;
#[cfg(windows)]
pub mod windows;
