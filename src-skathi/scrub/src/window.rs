//! A stretch of the file's packets in decode order, and what it says about a place in the film.
//!
//! Containers keep packets in decode order, and a packet's own time may be ahead of its neighbours': a picture
//! is stored after the later one it is predicted from. A stream says how far this goes (`reorder`: how many
//! pictures may be stored before one that is shown earlier), and that is what makes the window's answers
//! certain without an index of the whole file: once `reorder + 1` packets later than a place have been read,
//! every packet at or before that place has been read too.

/// Bytes a window may hold before what is behind the playhead goes.
const KEEP_BYTES: usize = 48 << 20;

pub struct Packet {
    /// When the picture is shown, in the stream's units.
    pub pts: i64,
    pub key: bool,
    /// No other picture is predicted from this one.
    pub spare: bool,
    pub data: Vec<u8>,
}

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Find {
    /// The picture on screen at the place, and the keyframe its decoding starts from.
    At { key: usize, picture: usize },
    /// More has to be read to say.
    ReadOn,
    /// The window does not reach back to it.
    Before,
}

#[derive(Default)]
pub struct Window {
    pub packets: Vec<Packet>,
    /// The file ends with the last packet here.
    pub ended: bool,
    pub reorder: usize,
}

impl Window {
    pub fn clear(&mut self) {
        self.packets.clear();
        self.ended = false;
    }

    pub fn last_key(&self) -> Option<i64> {
        self.packets.iter().rev().find(|p| p.key).map(|p| p.pts)
    }

    pub fn find(&self, at: i64) -> Find {
        let later = self.packets.iter().rev().filter(|p| p.pts > at).take(self.reorder + 1).count();
        // The picture on screen is the last to begin at or before the place.
        let picture = self.packets.iter().enumerate().filter(|(_, p)| p.pts <= at).max_by_key(|(_, p)| p.pts).map(|(i, _)| i);
        let Some(picture) = picture else {
            return if self.packets.is_empty() && !self.ended { Find::ReadOn } else { Find::Before };
        };
        if later <= self.reorder && !self.ended {
            return Find::ReadOn;
        }
        // A picture stored after a keyframe and shown before it leans on the group before that keyframe.
        let pts = self.packets[picture].pts;
        match self.packets[..=picture].iter().rposition(|p| p.key && p.pts <= pts) {
            Some(key) => Find::At { key, picture },
            None => Find::Before,
        }
    }

    /// Lets go of what lies before packet `from` when the window has grown too large. Answers how many packets
    /// went, for indices held elsewhere.
    pub fn trim(&mut self, from: usize) -> usize {
        let held: usize = self.packets.iter().map(|p| p.data.len()).sum();
        if held <= KEEP_BYTES || from == 0 {
            return 0;
        }
        self.packets.drain(..from);
        from
    }
}

/// Whether nothing is predicted from the picture, by the header of its first slice (H.264 7.4.1: `nal_ref_idc` is
/// 0; H.265 table 7-1: the sub-layer non-reference types, which are nobody's reference only in a stream
/// of one temporal layer, `single_layer`). `length` is the size of the unit lengths in front of each unit.
pub fn is_spare(data: &[u8], hevc: bool, length: usize, single_layer: bool) -> bool {
    let mut at = 0;
    while let Some(size) = data.get(at..at + length) {
        let size = size.iter().fold(0usize, |n, b| n << 8 | usize::from(*b));
        at += length;
        let Some(head) = data.get(at) else { return false };
        if hevc {
            let kind = head >> 1 & 0x3f;
            if kind < 32 {
                return single_layer && kind < 16 && kind % 2 == 0;
            }
        } else if matches!(head & 0x1f, 1..=5) {
            return head & 0x60 == 0;
        }
        at = at.saturating_add(size);
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Packets by their times, a keyframe marked by a negative time in place of its own (0 is `-1000`).
    fn window(times: &[i64], reorder: usize) -> Window {
        let packets = times
            .iter()
            .map(|t| Packet { pts: if *t == -1000 { 0 } else { t.abs() }, key: *t < 0, spare: false, data: vec![0; 10] })
            .collect();
        Window { packets, ended: false, reorder }
    }

    #[test]
    fn a_place_between_two_pictures_is_the_earlier_one() {
        let w = window(&[-1000, 4, 2, 1, 3, 8, 6, 5, 7], 2);
        assert_eq!(w.find(3), Find::At { key: 0, picture: 4 });
        let w = window(&[-1000, 40, 20, 80, 60], 1);
        assert_eq!(w.find(39), Find::At { key: 0, picture: 2 });
    }

    #[test]
    fn nothing_is_said_before_the_reorder_is_read_past() {
        // 1 may still come: only two later pictures have been read.
        let w = window(&[-1000, 4, 2], 2);
        assert_eq!(w.find(1), Find::ReadOn);
        let mut w = window(&[-1000, 4, 2, 1], 2);
        assert_eq!(w.find(4), Find::ReadOn);
        w.ended = true;
        assert_eq!(w.find(400), Find::At { key: 0, picture: 1 });
    }

    #[test]
    fn a_picture_shown_before_its_keyframe_starts_a_group_earlier() {
        // Keyframe 8, then 6 and 7 stored after it.
        let w = window(&[-1000, 4, 2, -8, 6, 7, 12, 10], 1);
        assert_eq!(w.find(6), Find::At { key: 0, picture: 4 });
        assert_eq!(w.find(8), Find::At { key: 3, picture: 3 });
        let w = window(&[-8, 6, 7, 12, 10, 11], 1);
        assert_eq!(w.find(7), Find::Before);
    }

    #[test]
    fn a_place_behind_the_window_is_said_so() {
        assert_eq!(window(&[-8, 12, 10, 14], 1).find(3), Find::Before);
        assert_eq!(Window::default().find(3), Find::ReadOn);
    }

    #[test]
    fn a_window_is_trimmed_only_when_large() {
        let mut w = window(&[-1000, 1, -2, 3], 0);
        assert_eq!(w.trim(2), 0);
        w.packets[0].data = vec![0; KEEP_BYTES + 1];
        assert_eq!(w.trim(2), 2);
        assert_eq!(w.packets[0].pts, 2);
    }

    #[test]
    fn spare_pictures_by_their_headers() {
        // A supplemental unit first, then the slice.
        let unit = |body: &[u8]| [&(body.len() as u32).to_be_bytes()[..], body].concat();
        let avc = |head: u8| [unit(&[0x06, 1, 2]), unit(&[head, 9])].concat();
        assert!(is_spare(&avc(0x01), false, 4, true));
        assert!(!is_spare(&avc(0x41), false, 4, true));
        assert!(!is_spare(&avc(0x65), false, 4, true));
        let hevc = |kind: u8| unit(&[kind << 1, 1, 9]);
        assert!(is_spare(&hevc(0), true, 4, true));
        assert!(!is_spare(&hevc(1), true, 4, true));
        assert!(!is_spare(&hevc(0), true, 4, false));
        assert!(!is_spare(&hevc(19), true, 4, true));
        assert!(!is_spare(&[0, 0], false, 4, true));
        assert!(!is_spare(&[0xff, 0xff, 0xff, 0xff, 0x06], false, 4, true));
    }
}
