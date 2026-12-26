//! Finds how a subtitle made for another copy of a film has to move to fit this one: listens to a few short pieces of the
//! film, marks where somebody speaks and looks for the shift and the speed at which the lines fall on the speech.
//! The numbers were chosen on a real two-hour film with its original sound, a dub and a voice-over: see the vault,
//! "Core - Player and mpv".

use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};

use crate::{
    fingerprint::{decode_audio, decoder, Cut, PrintTarget, FOLDER_NAME, SAMPLE_RATE},
    AppState,
};

/// Loudness is measured in these pieces of a second, and the lines are matched in steps five times longer.
const HOP_SECONDS: f64 = 0.02;
const HOPS_PER_STEP: usize = 5;
const STEP: f64 = HOP_SECONDS * HOPS_PER_STEP as f64;
const FURTHEST_SHIFT: f64 = 90.0;
const WIDE_PIECE: f64 = 120.0;
const WIDE_PIECES: usize = 4;
const WIDE_LEAST_PIECES: usize = 3;
/// Pieces this far apart, as a share of the film, tell 23.976 from 24 frames a second.
const WIDE_SPREAD: f64 = 0.35;
const NEAR_PIECE: f64 = 300.0;
const NEAR_LEAST: f64 = 90.0;
/// How much better than any other place the best one has to be. Subtitles of another film stay below both.
const WIDE_LEAD: f32 = 0.08;
const NEAR_LEAD: f32 = 0.10;
const LEAD_APART_STEPS: usize = 15;
const LEAST_CUES: usize = 8;
const DECODE_TIMEOUT: Duration = Duration::from_secs(60);
const RATES: [f64; 3] = [24.0 / 1.001, 24.0, 25.0];
/// Among speeds that fit alike the expected one wins.
const EXPECTED_BONUS: f32 = 0.01;

/// A line stays on the screen longer than it takes to say, so its length is guessed from the text.
const SPOKEN_LEAD: f64 = 0.3;
const SPOKEN_PER_LETTER: f64 = 0.045;

const ERROR_TOO_LITTLE: &str = "sync_too_little";
const ERROR_UNSURE: &str = "sync_unsure";
const ERROR_FAILED: &str = "sync_failed";

#[derive(Deserialize, Clone, Copy, Debug)]
pub struct SyncCue {
    start: f64,
    end: f64,
    letters: usize,
}

#[derive(Deserialize, Clone, Copy, Debug, PartialEq)]
pub struct Range {
    start: f64,
    end: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncRequest {
    target: PrintTarget,
    /// The sound track by its place among the file's own ones.
    track: usize,
    film_seconds: f64,
    cues: Vec<SyncCue>,
    /// Parts of the film that are here already: nothing is downloaded to listen to it.
    available: Vec<Range>,
    /// The speed the frame rates speak for, 1 when they say nothing.
    expected: f64,
}

/// `film time = subtitle time * scale + shift`
#[derive(Serialize, Debug, Clone, Copy, PartialEq)]
pub struct Fit {
    pub scale: f64,
    pub shift: f64,
    pub lead: f32,
    /// Heard far enough apart to trust the speed too; otherwise it is worth another try later in the film.
    pub wide: bool,
}

struct Piece {
    from: f64,
    voice: Vec<f32>,
}

/// One second-order filter, transposed direct form II.
struct Filter {
    b: [f64; 3],
    a: [f64; 2],
    z: [f64; 2],
}

impl Filter {
    fn new(high_pass: bool, hertz: f64) -> Self {
        let turn = 2.0 * std::f64::consts::PI * hertz / SAMPLE_RATE as f64;
        let alpha = turn.sin() / std::f64::consts::SQRT_2;
        let cos = turn.cos();
        let edge = if high_pass { (1.0 + cos) / 2.0 } else { (1.0 - cos) / 2.0 };
        let middle = if high_pass { -(1.0 + cos) } else { 1.0 - cos };
        let scale = 1.0 + alpha;
        Self { b: [edge / scale, middle / scale, edge / scale], a: [-2.0 * cos / scale, (1.0 - alpha) / scale], z: [0.0; 2] }
    }

    fn pass(&mut self, value: f64) -> f64 {
        let out = self.b[0] * value + self.z[0];
        self.z[0] = self.b[1] * value - self.a[0] * out + self.z[1];
        self.z[1] = self.b[2] * value - self.a[1] * out;
        out
    }
}

/// Loudness of the band voices live in.
fn loudness(samples: &[i16]) -> Vec<f32> {
    let hop = (HOP_SECONDS * SAMPLE_RATE as f64).round() as usize;
    let (mut high, mut low) = (Filter::new(true, 250.0), Filter::new(false, 3400.0));
    samples
        .chunks_exact(hop)
        .map(|chunk| {
            let energy: f64 = chunk.iter().map(|&sample| low.pass(high.pass(f64::from(sample))).powi(2)).sum();
            (energy / hop as f64 + 30.0).log10() as f32
        })
        .collect()
}

fn smoothed(values: &[f32], reach: usize) -> Vec<f32> {
    let mut sums = vec![0f64; values.len() + 1];
    for (index, &value) in values.iter().enumerate() {
        sums[index + 1] = sums[index] + f64::from(value);
    }
    (0..values.len())
        .map(|index| {
            let (low, high) = (index.saturating_sub(reach), (index + reach + 1).min(values.len()));
            ((sums[high] - sums[low]) / (high - low) as f64) as f32
        })
        .collect()
}

/// What stands out from its surroundings, in units of its own spread.
fn standing_out(values: &[f32], reach: usize) -> Vec<f32> {
    let (near, around) = (smoothed(values, reach), smoothed(values, 100));
    let differences: Vec<f32> = near.iter().zip(&around).map(|(near, around)| near - around).collect();
    let spread = (differences.iter().map(|value| value * value).sum::<f32>() / differences.len().max(1) as f32).sqrt();
    let spread = if spread > 0.0 { spread } else { 1.0 };
    differences.iter().map(|value| (value / spread).clamp(-2.0, 2.0)).collect()
}

/// How much each step sounds like speech: louder than what is around it, and fluttering the way syllables do.
fn voice(samples: &[i16]) -> Vec<f32> {
    let hops = loudness(samples);
    let steps = hops.len() / HOPS_PER_STEP;
    let level: Vec<f32> = (0..steps).map(|step| hops[step * HOPS_PER_STEP..][..HOPS_PER_STEP].iter().sum::<f32>() / HOPS_PER_STEP as f32).collect();
    let flutter: Vec<f32> = (0..steps)
        .map(|step| {
            let first = step * HOPS_PER_STEP;
            (first.max(1)..first + HOPS_PER_STEP).map(|hop| (hops[hop] - hops[hop - 1]).abs()).sum::<f32>() / HOPS_PER_STEP as f32
        })
        .collect();
    standing_out(&level, 2).iter().zip(standing_out(&flutter, 4)).map(|(level, flutter)| level + flutter).collect()
}

fn spoken_end(cue: &SyncCue) -> f64 {
    cue.end.min(cue.start + SPOKEN_LEAD + cue.letters as f64 * SPOKEN_PER_LETTER)
}

/// Steps with a line on them, from `from` on, when the subtitle runs at `scale`.
fn lines(cues: &[SyncCue], scale: f64, from: f64, steps: usize) -> Vec<bool> {
    let mut marked = vec![false; steps];
    let step_of = |time: f64| (((time * scale - from) / STEP).round().max(0.0) as usize).min(steps);
    for cue in cues {
        let (first, last) = (step_of(cue.start), step_of(spoken_end(cue)));
        if first < last {
            marked[first..last].fill(true);
        }
    }
    marked
}

/// Correlation of the piece's speech with the lines for every shift from `-FURTHEST_SHIFT` to `FURTHEST_SHIFT`.
fn correlations(piece: &Piece, cues: &[SyncCue], scale: f64) -> Vec<f32> {
    let reach = (FURTHEST_SHIFT / STEP).round() as usize;
    let length = piece.voice.len();
    let marked = lines(cues, scale, piece.from - FURTHEST_SHIFT, length + 2 * reach);
    let mean = piece.voice.iter().sum::<f32>() / length as f32;
    let centred: Vec<f32> = piece.voice.iter().map(|value| value - mean).collect();
    let power: f32 = centred.iter().map(|value| value * value).sum();
    let mut out = vec![0f32; 2 * reach + 1];
    let mut count = marked[..length].iter().filter(|&&on| on).count();
    for start in 0..=2 * reach {
        let share = count as f32 / length as f32;
        let spread = length as f32 * share * (1.0 - share);
        if spread > length as f32 * 0.03 && power > 0.0 {
            let sum: f32 = centred.iter().zip(&marked[start..]).filter(|(_, &on)| on).map(|(value, _)| value).sum();
            out[2 * reach - start] = sum / (power * spread).sqrt();
        }
        if start < 2 * reach {
            count += usize::from(marked[start + length]);
            count -= usize::from(marked[start]);
        }
    }
    out
}

struct Best {
    scale: f64,
    shift: f64,
    peak: f32,
    lead: f32,
}

fn best_at(pieces: &[Piece], cues: &[SyncCue], scale: f64) -> Best {
    let mut sum = vec![0f32; 2 * (FURTHEST_SHIFT / STEP).round() as usize + 1];
    for piece in pieces {
        for (slot, value) in sum.iter_mut().zip(correlations(piece, cues, scale)) {
            *slot += value / pieces.len() as f32;
        }
    }
    let sum = smoothed_three(&sum);
    let top = (0..sum.len()).max_by(|&a, &b| sum[a].total_cmp(&sum[b])).unwrap_or(0);
    let second = (0..sum.len()).filter(|&index| index.abs_diff(top) > LEAD_APART_STEPS).map(|index| sum[index]).fold(-1.0, f32::max);
    // The true top lies between steps: a parabola through three of them finds it.
    let between = if top > 0 && top + 1 < sum.len() {
        let (left, middle, right) = (sum[top - 1], sum[top], sum[top + 1]);
        let bend = left - 2.0 * middle + right;
        if bend < 0.0 { f64::from(0.5 * (left - right) / bend).clamp(-0.5, 0.5) } else { 0.0 }
    } else {
        0.0
    };
    Best { scale, shift: (top as f64 + between) * STEP - FURTHEST_SHIFT, peak: sum[top], lead: sum[top] - second }
}

fn smoothed_three(values: &[f32]) -> Vec<f32> {
    let at = |index: Option<usize>| index.and_then(|index| values.get(index)).copied().unwrap_or(0.0);
    (0..values.len()).map(|index| (at(index.checked_sub(1)) + 2.0 * values[index] + at(index.checked_add(1))) / 4.0).collect()
}

/// Speeds one rate can be mistaken for another at.
fn scales(expected: f64, wide: bool) -> Vec<f64> {
    let mut found = vec![expected];
    for made in RATES {
        for played in RATES {
            let scale = made / played;
            // Near speeds need far-off pieces to tell them apart; without those the expected one stands for them all.
            let apart = if wide { 0.0003 } else { 0.005 };
            if found.iter().all(|known: &f64| (known - scale).abs() > apart) {
                found.push(scale);
            }
        }
    }
    found
}

fn fit(pieces: &[Piece], cues: &[SyncCue], expected: f64, wide: bool) -> Option<Fit> {
    let score = |best: &Best| best.peak + if (best.scale - expected).abs() < 1e-6 { EXPECTED_BONUS } else { 0.0 };
    let best = scales(expected, wide).into_iter().map(|scale| best_at(pieces, cues, scale)).max_by(|a, b| score(a).total_cmp(&score(b)))?;
    tracing::info!(
        "subtitles: {} pieces, best speed {:.5} shift {:+.2}s, correlation {:.3}, lead {:.3}, wide={wide}",
        pieces.len(),
        best.scale,
        best.shift,
        best.peak,
        best.lead
    );
    (best.lead >= if wide { WIDE_LEAD } else { NEAR_LEAD }).then_some(Fit { scale: best.scale, shift: best.shift, lead: best.lead, wide })
}

/// Where to listen: spread over what is here of the film, or the one place there is. The second answer is whether the places
/// lie far enough apart to trust the speed.
fn places(available: &[Range], cues: &[SyncCue], scale: f64, film_seconds: f64) -> (Vec<Range>, bool) {
    let talk = |from: f64, length: f64| -> f64 {
        cues.iter().map(|cue| ((spoken_end(cue) * scale).min(from + length) - (cue.start * scale).max(from)).max(0.0)).sum()
    };
    let starts = |length: f64| -> Vec<f64> {
        let mut found = Vec::new();
        for range in available {
            let mut from = range.start.max(0.0);
            while from + length <= range.end.min(film_seconds) {
                found.push(from);
                from += 20.0;
            }
        }
        found
    };
    let busiest = |starts: &[f64], length: f64| starts.iter().copied().max_by(|&a, &b| talk(a, length).total_cmp(&talk(b, length)));

    let all = starts(WIDE_PIECE);
    let (first, last) = (all.iter().copied().fold(f64::MAX, f64::min), all.iter().copied().fold(0.0, f64::max));
    let mut picked: Vec<Range> = Vec::new();
    if last > first {
        let part = (last - first) / WIDE_PIECES as f64;
        for index in 0..WIDE_PIECES {
            let (low, high) = (first + part * index as f64, first + part * (index + 1) as f64);
            let free: Vec<f64> = all.iter().copied().filter(|&from| from >= low && from <= high && picked.iter().all(|taken| from >= taken.end)).collect();
            if let Some(from) = busiest(&free, WIDE_PIECE).filter(|&from| talk(from, WIDE_PIECE) > WIDE_PIECE * 0.1) {
                picked.push(Range { start: from, end: from + WIDE_PIECE });
            }
        }
    }
    let spread = picked.last().map_or(0.0, |last| last.start - picked[0].start);
    if picked.len() >= WIDE_LEAST_PIECES && spread >= film_seconds * WIDE_SPREAD {
        return (picked, true);
    }
    // Not far enough apart to tell near speeds, but more speech than one place has: some scenes are all noise and music.
    if picked.len() >= 2 {
        return (picked, false);
    }
    let longest = available.iter().map(|range| range.end.min(film_seconds) - range.start.max(0.0)).fold(0.0, f64::max);
    let length = longest.min(NEAR_PIECE);
    if length < NEAR_LEAST {
        return (Vec::new(), false);
    }
    let found = busiest(&starts(length), length).filter(|&from| talk(from, length) > length * 0.1);
    (found.map(|from| Range { start: from, end: from + length }).into_iter().collect(), false)
}

#[tauri::command]
pub async fn subtitle_sync(app: AppHandle, state: State<'_, AppState>, request: SyncRequest) -> Result<Fit, String> {
    let key = request.target.key().ok_or_else(|| ERROR_FAILED.to_owned())?;
    let sound = |cue: &SyncCue| cue.start.is_finite() && cue.end.is_finite() && cue.end > cue.start && cue.letters > 0;
    let cues: Vec<SyncCue> = request.cues.iter().copied().filter(sound).collect();
    let expected = if (0.9..=1.1).contains(&request.expected) { request.expected } else { 1.0 };
    if cues.len() < LEAST_CUES || !request.film_seconds.is_finite() {
        return Err(ERROR_TOO_LITTLE.to_owned());
    }
    let (places, wide) = places(&request.available, &cues, expected, request.film_seconds);
    if places.is_empty() {
        return Err(ERROR_TOO_LITTLE.to_owned());
    }
    let data_dir = state.data_dir.clone();
    let decoder = decoder(&app, &data_dir).ok_or_else(|| ERROR_FAILED.to_owned())?;
    let url = format!("{}/stream/{}", state.stream_base_url, request.target.path());
    let _ = std::fs::create_dir_all(data_dir.join(FOLDER_NAME));
    let began = std::time::Instant::now();
    let mut heard = Vec::new();
    // One after another: a tablet is showing the film meanwhile.
    for place in &places {
        let scratch = data_dir.join(FOLDER_NAME).join(format!("{key}-sync-{}.pcm.part", place.start as u64));
        let decoding = decode_audio(&decoder, &url, Cut::At(place.start), request.track, place.end - place.start, &scratch);
        match tokio::time::timeout(DECODE_TIMEOUT, decoding).await {
            Ok(Ok(samples)) if samples.len() as f64 >= NEAR_LEAST * SAMPLE_RATE as f64 => heard.push((place.start, samples)),
            Ok(Ok(samples)) => tracing::warn!("subtitles: only {}s of sound at {:.0}s", samples.len() / SAMPLE_RATE, place.start),
            Ok(Err(error)) => tracing::warn!("subtitles: no sound at {:.0}s: {error:#}", place.start),
            Err(_) => tracing::warn!("subtitles: the sound at {:.0}s took too long", place.start),
        }
    }
    let wide = wide && heard.len() >= WIDE_LEAST_PIECES;
    if heard.is_empty() {
        return Err(ERROR_FAILED.to_owned());
    }
    let listened = began.elapsed().as_secs_f64();
    let found = tokio::task::spawn_blocking(move || {
        let pieces: Vec<Piece> = heard.into_iter().map(|(from, samples)| Piece { from, voice: voice(&samples) }).collect();
        fit(&pieces, &cues, expected, wide)
    })
    .await
    .map_err(|_| ERROR_FAILED.to_owned())?;
    tracing::info!("subtitles: listened for {listened:.1}s, matched in {:.1}s", began.elapsed().as_secs_f64() - listened);
    found.ok_or_else(|| ERROR_UNSURE.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A steady generator, so that a failing test fails every time.
    struct Dice(u64);

    impl Dice {
        fn roll(&mut self) -> f64 {
            self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (self.0 >> 33) as f64 / (1u64 << 31) as f64
        }
    }

    const FILM: f64 = 3600.0;

    fn talk(seed: u64) -> Vec<SyncCue> {
        let mut dice = Dice(seed);
        let mut cues = Vec::new();
        let mut time = 20.0;
        while time < FILM - 60.0 {
            let letters = 10 + (dice.roll() * 50.0) as usize;
            cues.push(SyncCue { start: time, end: time + 1.0 + letters as f64 * 0.06, letters });
            time += 1.5 + letters as f64 * 0.06 + dice.roll().powi(3) * 20.0;
        }
        cues
    }

    /// Bursts of noise with syllables where lines are spoken, over a hum.
    fn sound(cues: &[SyncCue], from: f64, seconds: f64) -> Vec<i16> {
        let mut dice = Dice(99);
        (0..(seconds * SAMPLE_RATE as f64) as usize)
            .map(|index| {
                let time = from + index as f64 / SAMPLE_RATE as f64;
                let speaks = cues.iter().any(|cue| time >= cue.start && time < spoken_end(cue));
                let syllable = (time * 4.0 * std::f64::consts::TAU).sin().max(0.0);
                let noise = dice.roll() * 2.0 - 1.0;
                (noise * if speaks { 300.0 + 6000.0 * syllable } else { 500.0 }) as i16
            })
            .collect()
    }

    fn moved(cues: &[SyncCue], scale: f64, shift: f64) -> Vec<SyncCue> {
        cues.iter().map(|cue| SyncCue { start: (cue.start - shift) / scale, end: (cue.end - shift) / scale, ..*cue }).collect()
    }

    fn heard(cues: &[SyncCue], places: &[Range]) -> Vec<Piece> {
        places.iter().map(|place| Piece { from: place.start, voice: voice(&sound(cues, place.start, place.end - place.start)) }).collect()
    }

    #[test]
    fn finds_the_shift_and_the_speed() {
        let cues = talk(1);
        let (spots, wide) = places(&[Range { start: 0.0, end: FILM }], &cues, 1.0, FILM);
        assert!(wide && spots.len() == WIDE_PIECES);
        let pieces = heard(&cues, &spots);
        for (scale, shift) in [(1.0, 0.0), (1.0, -7.4), (25.0 * 1.001 / 24.0, 3.2), (24.0 / 25.0, 12.0), (1.001, 1.5)] {
            let found = fit(&pieces, &moved(&cues, scale, shift), 1.0, true).expect("a confident answer");
            for time in [60.0, FILM / 2.0, FILM - 60.0] {
                let shown = (time - shift) / scale * found.scale + found.shift;
                assert!((shown - time).abs() < 0.2, "{scale} {shift}: {time} is shown at {shown}");
            }
        }
    }

    #[test]
    fn refuses_the_subtitles_of_another_film() {
        let cues = talk(1);
        let (spots, wide) = places(&[Range { start: 0.0, end: FILM }], &cues, 1.0, FILM);
        assert_eq!(fit(&heard(&cues, &spots), &talk(2), 1.0, wide), None);
    }

    #[test]
    fn one_place_gives_the_shift_at_the_expected_speed() {
        let cues = talk(3);
        let (spots, wide) = places(&[Range { start: 0.0, end: 400.0 }], &cues, 1.0, FILM);
        assert!(!wide && !spots.is_empty());
        let found = fit(&heard(&cues, &spots), &moved(&cues, 1.0, 4.0), 1.0, false).expect("a confident answer");
        assert_eq!(found.scale, 1.0);
        // Bursts of noise begin less sharply than words: on real speech the error is smaller.
        assert!((found.shift - 4.0).abs() < 0.3, "{found:?}");
    }

    #[test]
    fn waits_while_too_little_of_the_film_is_here() {
        assert!(places(&[Range { start: 0.0, end: 40.0 }], &talk(1), 1.0, FILM).0.is_empty());
        assert!(places(&[], &talk(1), 1.0, FILM).0.is_empty());
    }

    #[test]
    fn near_speeds_are_tried_only_when_heard_far_apart() {
        assert_eq!(scales(1.0, false).len(), 3);
        assert_eq!(scales(1.0, true).len(), 7);
    }
}
