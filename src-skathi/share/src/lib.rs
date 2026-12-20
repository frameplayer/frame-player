//! A local file sent to the room, from player to player (`docs/ROADMAP-v2.md`, V2-37).
//!
//! The room's state goes through the relay; the film never does. Two members find a direct path
//! between their networks ([`net`]), speak QUIC over it with each other's certificate pinned, and the
//! torrent engine ([`engine`]) moves the pieces through that connection ([`bridge`]). The engine
//! listens on loopback only and knows no tracker, no DHT and no local discovery, so a share is in no
//! public swarm and the engine has no socket the outside can reach.

pub mod bridge;
pub mod engine;
pub mod keys;
pub mod metainfo;
pub mod net;
#[cfg(feature = "lab")]
pub mod room;
pub mod share;
pub mod stun;
pub mod tap;
pub mod watch;
