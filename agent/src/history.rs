//! Monotonic timestamps and numeric samples only. A missing sample splits a line.
//! Keep raw measurements in the agent and send a bounded envelope to the phone.
use std::collections::VecDeque;
const COLUMNS: u64 = 120;
const LIMIT: usize = 14_404; // 60 min at 500 ms, plus a possible gap per sample.
type Sample = (u64, Option<f64>);

#[derive(Default)]
pub struct History(VecDeque<Sample>);

impl History {
    pub fn record(&mut self, now: u64, value: Option<f64>) {
        if value.is_none() && self.0.back().is_none_or(|s| s.1.is_none()) {
            return;
        }
        self.0.push_back((now, value));
        if self.0.len() > LIMIT {
            self.0.pop_front();
        }
    }
    pub fn trim(&mut self, now: u64, window: u64) {
        while self
            .0
            .front()
            .is_some_and(|p| now.saturating_sub(p.0) > window)
        {
            self.0.pop_front();
        }
    }
    pub fn series(&mut self, now: u64, window: u64) -> Vec<(f64, Option<f64>)> {
        // A smaller temporary preview window must not truncate published history.
        let samples = self.0.make_contiguous();
        let samples = &samples[samples.partition_point(|p| now.saturating_sub(p.0) > window)..];
        let x = |t: u64| window.saturating_sub(now.saturating_sub(t));
        let point = |(t, v): Sample| ((x(t) * 100_000 / window) as f64 / 100., v);
        if samples.len() <= 2 * COLUMNS as usize {
            return samples.iter().copied().map(point).collect();
        }
        let mut result = Vec::with_capacity(2 * COLUMNS as usize + 2);
        for bucket in
            samples.chunk_by(|a, b| x(a.0) * COLUMNS / window == x(b.0) * COLUMNS / window)
        {
            // Keep the temporal order of extrema. A gap takes precedence over
            // compression so an offline interval can never become a solid line.
            if let Some(gap) = bucket.iter().find(|s| s.1.is_none()) {
                result.push(point(*gap));
                if let Some(last) = bucket.last().filter(|s| s.1.is_some()) {
                    result.push(point(*last));
                }
                continue;
            }
            let (mut lo, mut hi) = (bucket[0], bucket[0]);
            for &s in &bucket[1..] {
                if s.1 < lo.1 {
                    lo = s;
                }
                if s.1 >= hi.1 {
                    hi = s;
                }
            }
            if hi.0 < lo.0 {
                std::mem::swap(&mut lo, &mut hi);
            }
            result.push(point(lo));
            if lo.0 != hi.0 {
                result.push(point(hi));
            }
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn full_hour_preserves_peaks_and_gaps_in_bounded_wire_size() {
        let mut h = History::default();
        for i in 0..=7200 {
            h.record(
                i * 500,
                match i {
                    40 => Some(99.),
                    2200..=2240 => None,
                    _ => Some(3.),
                },
            );
        }
        let points = h.series(3600000, 3600000);
        assert!(points.len() <= 242);
        assert!(points.iter().any(|s| s.1 == Some(99.)));
        assert!(points.iter().any(|s| s.1.is_none()));
        assert!(points.windows(2).all(|s| s[0].0 <= s[1].0));
        assert_eq!(points.last().unwrap().0, 1000.);
        h.trim(3600000, 60000);
        assert_eq!(h.0.len(), 121);
        assert!(h.series(3661000, 60000).is_empty());
    }
    #[test]
    fn partial_window_is_right_aligned() {
        let mut h = History::default();
        h.record(1000, Some(0.));
        h.record(2000, None);
        h.record(2100, None);
        h.record(31000, Some(3.));
        let points = h.series(31000, 60000);
        assert_eq!(points.len(), 3);
        assert_eq!(points[0], (500., Some(0.)));
        assert_eq!(points[1].1, None);
    }
}
