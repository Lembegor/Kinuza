//! Lets Android's own decoder (SystemPicture.kt) show a film while mpv goes on with everything else: the sound, the
//! subtitles, the tracks and the time. The router sits between the interface and mpv's socket and only looks at the
//! messages, so the interface keeps talking to mpv as always.
//!
//! mpv is held on pause while the picture is not there yet, after a seek or when it waits for data; the interface sees that
//! as seeking or waiting, not as a pause.
#![cfg_attr(not(target_os = "android"), allow(dead_code))]

use serde_json::{json, Map, Value};

/// Requests of our own; the interface counts from 1 and never gets this far.
const OWN_REQUESTS: u64 = 1 << 52;
const TIME_REQUEST: u64 = OWN_REQUESTS + 1;
const QUIET_REQUEST: u64 = OWN_REQUESTS;

/// Properties that describe the picture, which mpv does not have while the system shows it.
const PICTURE_PROPERTIES: &[&str] = &[
    "current-vo",
    "hwdec-current",
    "width",
    "height",
    "video-codec",
    "video-format",
    "estimated-vf-fps",
    "frame-drop-count",
    "decoder-frame-drop-count",
    "video-params/gamma",
    "video-params/primaries",
    "video-params/pixelformat",
    "video-params/sig-peak",
    "video-bitrate",
];

#[derive(Debug, PartialEq, Clone)]
pub struct Video {
    pub codec: String,
    pub ten_bit: bool,
    pub width: u64,
    pub height: u64,
    pub fps: f64,
    /// 0 for none.
    pub dolby_vision: u64,
    pixel_shape: f64,
}

#[derive(Debug, PartialEq)]
pub enum Act {
    Mpv(Value),
    Page(Value),
    /// Answer with [`Router::decided`].
    Decide { video: Video, hdr: bool },
    Open(String),
    Seek { at: f64, number: i64 },
    Run(bool),
    Speed(f64),
    /// `aspect` 0 is the film's own.
    Shape { zoom: f64, aspect: f64 },
    /// Subtitles that place their text by the frame get a surface of the frame's size.
    Styled(bool),
    /// Answer with [`Router::saved`].
    SaveFrame { path: String, request: Value },
    Close,
}

#[derive(Default)]
pub struct Router {
    url: String,
    video: Option<Video>,
    has_sound: bool,
    styled: bool,
    /// This film was looked at already, or the system's decoder failed on it.
    settled_on_mpv: bool,
    deciding: bool,
    active: bool,
    /// mpv has reached the place it was sent to.
    arrived: bool,
    holding: bool,
    wanted_pause: bool,
    shown_pause: Option<bool>,
    shown_seeking: bool,
    /// The interface's last seek, in case mpv refuses it.
    seek_request: Option<Value>,
    shown_waiting: bool,
    mpv_paused: bool,
    mpv_waits: bool,
    running: bool,
    number: i64,
    time: f64,
    speed: f64,
    zoom: f64,
    aspect: f64,
    stats: Map<String, Value>,
}

fn own(command: Value) -> Act {
    Act::Mpv(json!({ "command": command, "request_id": QUIET_REQUEST }))
}

fn property(name: &str, data: Value) -> Act {
    Act::Page(json!({ "event": "property-change", "name": name, "data": data }))
}

fn success(request: &Value, data: Value) -> Act {
    Act::Page(json!({ "request_id": request, "error": "success", "data": data }))
}

/// mpv takes a ratio as `16:9`, as a number, or as -1 for the film's own.
fn ratio(value: &Value) -> f64 {
    let parsed = match value {
        Value::String(text) => match text.split_once(':') {
            Some((width, height)) => width.parse::<f64>().ok().zip(height.parse::<f64>().ok()).map(|(width, height)| width / height),
            None => text.parse().ok(),
        },
        other => other.as_f64(),
    };
    parsed.filter(|ratio| ratio.is_finite() && *ratio > 0.0).unwrap_or(0.0)
}

fn video_of(tracks: &Value) -> Option<Video> {
    let track = tracks.as_array()?.iter().find(|track| {
        track.get("type").and_then(Value::as_str) == Some("video") && track.get("image").and_then(Value::as_bool) != Some(true)
    })?;
    let word = |name: &str| track.get(name).and_then(Value::as_str).unwrap_or_default();
    let number = |name: &str| track.get(name).and_then(Value::as_u64).unwrap_or_default();
    let (codec, profile) = (word("codec"), word("codec-profile"));
    let (width, height) = (number("demux-w"), number("demux-h"));
    if width == 0 || height == 0 {
        return None;
    }
    Some(Video {
        codec: codec.to_owned(),
        // mpv does not tell the depth of AV1 before decoding, and its hardware decoders know both.
        ten_bit: codec == "av1" || profile.contains("10") || profile.contains("Profile 2"),
        width,
        height,
        fps: track.get("demux-fps").and_then(Value::as_f64).unwrap_or_default(),
        dolby_vision: number("dolby-vision-profile"),
        pixel_shape: track.get("demux-par").and_then(Value::as_f64).unwrap_or(1.0),
    })
}

impl Router {
    pub fn new() -> Self {
        Self { speed: 1.0, zoom: 1.0, ..Self::default() }
    }

    /// `allowed` is the setting; `big` tells whether mpv leaves video of this size to the hardware.
    pub fn from_mpv(&mut self, message: Value, allowed: bool, hdr_screen: bool, big: fn(u64, u64) -> bool) -> Vec<Act> {
        if let Some(request) = message.get("request_id").and_then(Value::as_u64).filter(|id| *id >= OWN_REQUESTS) {
            if message.get("event").is_none() {
                if request != TIME_REQUEST || !self.active {
                    return Vec::new();
                }
                self.number += 1;
                let at = message.get("data").and_then(Value::as_f64).unwrap_or(self.time).max(0.0);
                return vec![Act::Seek { at, number: self.number }];
            }
        }
        let event = message.get("event").and_then(Value::as_str).unwrap_or_default();
        if event.is_empty() {
            let refused = message.get("error").and_then(Value::as_str) != Some("success");
            let mut acts = Vec::new();
            if self.active && refused && self.seek_request.is_some() && self.seek_request.as_ref() == message.get("request_id") {
                self.arrived = true;
                acts.push(self.ask_time());
            }
            acts.push(Act::Page(message));
            return acts;
        }
        if event != "property-change" {
            return match event {
                "start-file" => {
                    self.video = None;
                    self.settled_on_mpv = false;
                    self.deciding = false;
                    self.arrived = false;
                    vec![Act::Page(message)]
                }
                "end-file" => {
                    let mut acts = self.leave();
                    acts.push(Act::Page(message));
                    acts
                }
                "seek" => {
                    let mut acts = self.go();
                    acts.push(Act::Page(message));
                    acts
                }
                "playback-restart" => {
                    self.arrived = true;
                    if self.active { vec![self.ask_time()] } else { vec![Act::Page(message)] }
                }
                _ => vec![Act::Page(message)],
            };
        }

        let data = message.get("data").cloned().unwrap_or(Value::Null);
        let on = data.as_bool().unwrap_or(false);
        let mut acts = Vec::new();
        match message.get("name").and_then(Value::as_str).unwrap_or_default() {
            "pause" => {
                self.mpv_paused = on;
                if !self.holding {
                    self.wanted_pause = on;
                    if !self.active || self.shown_pause != Some(on) {
                        acts.push(Act::Page(message));
                    }
                    self.shown_pause = Some(on);
                }
                self.step(&mut acts);
            }
            // The end of a seek is when the picture is there, and `ready` tells the interface of it.
            "seeking" if self.active => {}
            "paused-for-cache" => {
                self.mpv_waits = on;
                self.shown_waiting = on;
                acts.push(Act::Page(message));
                self.step(&mut acts);
            }
            "time-pos" => {
                self.time = data.as_f64().unwrap_or(self.time);
                acts.push(Act::Page(message));
            }
            "speed" => {
                self.speed = data.as_f64().unwrap_or(1.0);
                if self.active {
                    acts.push(Act::Speed(self.speed));
                }
                acts.push(Act::Page(message));
            }
            "track-list" => {
                self.note_tracks(&data, &mut acts);
                acts.push(Act::Page(message));
                if self.video.as_ref().is_some_and(|video| big(video.width, video.height)) {
                    self.consider(allowed, false, &mut acts);
                }
            }
            // While the system shows the picture these tell of mpv's empty window.
            "video-params" | "vo-configured" if self.active => {}
            "video-params" => {
                let gamma = data.get("gamma").and_then(Value::as_str).unwrap_or_default();
                acts.push(Act::Page(message));
                if hdr_screen && matches!(gamma, "pq" | "hlg") {
                    self.consider(allowed, true, &mut acts);
                }
            }
            _ => acts.push(Act::Page(message)),
        }
        acts
    }

    pub fn from_page(&mut self, message: Value) -> Vec<Act> {
        let request = message.get("request_id").cloned().unwrap_or(Value::Null);
        let command = message.get("command").and_then(Value::as_array).cloned().unwrap_or_default();
        let word = |index: usize| command.get(index).and_then(Value::as_str).unwrap_or_default();
        let value = command.get(2).cloned().unwrap_or(Value::Null);
        match (word(0), word(1)) {
            ("loadfile" | "stop", _) => {
                let mut acts = Vec::new();
                if self.active {
                    // Stopped first, or mpv would decode the old film again when it gets its video back.
                    acts.push(own(json!(["stop"])));
                    acts.extend(self.leave());
                }
                if word(0) == "loadfile" {
                    self.url = word(1).to_owned();
                }
                acts.push(Act::Mpv(message));
                acts
            }
            ("set_property", "pause") => {
                self.wanted_pause = value.as_bool().unwrap_or(false);
                if !(self.active && self.holding) {
                    return vec![Act::Mpv(message)];
                }
                self.shown_pause = Some(self.wanted_pause);
                vec![success(&request, Value::Null), property("pause", json!(self.wanted_pause))]
            }
            ("seek", _) => {
                // Paused before it leaves, or the sound would start at the new place ahead of the picture.
                let mut acts = self.go();
                self.seek_request = Some(request);
                acts.push(Act::Mpv(message));
                acts
            }
            ("set_property", name @ ("video-zoom" | "video-aspect-override")) => {
                if name == "video-zoom" {
                    self.zoom = value.as_f64().unwrap_or(0.0).exp2();
                } else {
                    self.aspect = ratio(&value);
                }
                let mut acts = vec![Act::Mpv(message)];
                if self.active {
                    acts.push(self.shape());
                }
                acts
            }
            ("get_property", name) if self.active && PICTURE_PROPERTIES.contains(&name) => match self.stats.get(name) {
                Some(data) => vec![success(&request, data.clone())],
                None => vec![Act::Page(json!({ "request_id": request, "error": "property unavailable" }))],
            },
            ("screenshot-to-file", path) if self.active => vec![Act::SaveFrame { path: path.to_owned(), request }],
            _ => vec![Act::Mpv(message)],
        }
    }

    /// The answer to [`Act::Decide`]: whether the system can show this film.
    pub fn decided(&mut self, yes: bool) -> Vec<Act> {
        if !std::mem::take(&mut self.deciding) || self.active {
            return Vec::new();
        }
        self.settled_on_mpv = !yes;
        if !yes || self.url.is_empty() {
            return Vec::new();
        }
        self.active = true;
        self.running = false;
        self.stats.clear();
        let mut acts = Vec::new();
        self.hold(&mut acts);
        acts.extend([
            own(json!(["set_property", "vid", "no"])),
            own(json!(["set_property", "background-color", "#00000000"])),
            own(json!(["set_property", "force-window", "yes"])),
            Act::Open(self.url.clone()),
            Act::Speed(self.speed),
            self.shape(),
            Act::Styled(self.styled),
        ]);
        if self.arrived {
            acts.push(self.ask_time());
        }
        acts
    }

    /// The frame of seek `number` is on the screen.
    pub fn ready(&mut self, number: i64) -> Vec<Act> {
        if !self.active || !self.holding || number != self.number || !self.arrived {
            return Vec::new();
        }
        self.holding = false;
        let mut acts = Vec::new();
        if let Some(video) = &self.video {
            let shown_width = (video.width as f64 * video.pixel_shape).round();
            acts.push(property("video-params", json!({ "w": video.width, "h": video.height, "dw": shown_width, "dh": video.height })));
        }
        acts.push(property("vo-configured", json!(true)));
        acts.push(Act::Page(json!({ "event": "playback-restart" })));
        if std::mem::take(&mut self.shown_seeking) {
            acts.push(property("seeking", json!(false)));
        }
        if self.shown_waiting && !self.mpv_waits {
            self.shown_waiting = false;
            acts.push(property("paused-for-cache", json!(false)));
        }
        if self.wanted_pause {
            if self.shown_pause != Some(true) {
                self.shown_pause = Some(true);
                acts.push(property("pause", json!(true)));
            }
        } else {
            acts.push(own(json!(["set_property", "pause", false])));
        }
        acts
    }

    /// The system's decoder ran out of data while the film played.
    pub fn waiting(&mut self) -> Vec<Act> {
        let mut acts = Vec::new();
        if self.active && !self.holding && self.running {
            self.hold(&mut acts);
            self.shown_waiting = true;
            acts.push(property("paused-for-cache", json!(true)));
        }
        acts
    }

    /// The system gave up on this film: mpv shows it from here on.
    pub fn failed(&mut self) -> Vec<Act> {
        if !self.active {
            return Vec::new();
        }
        let mut acts = self.leave();
        self.settled_on_mpv = true;
        acts
    }

    /// The viewer allows the system fewer films than before: this one goes back unless it is one of those. It may come here
    /// again, as an HDR film does once mpv has said what its colours are.
    pub fn recalled(&mut self, allowed: bool, big: impl Fn(u64, u64) -> bool) -> Vec<Act> {
        let stays = allowed && self.video.as_ref().is_some_and(|video| big(video.width, video.height));
        if !self.active || stays {
            return Vec::new();
        }
        self.leave()
    }

    pub fn stats(&mut self, stats: Map<String, Value>) {
        self.stats = stats;
    }

    pub fn saved(request: &Value, outcome: Result<(), String>) -> Act {
        match outcome {
            Ok(()) => success(request, Value::Null),
            Err(error) => Act::Page(json!({ "request_id": request, "error": error })),
        }
    }

    fn note_tracks(&mut self, tracks: &Value, acts: &mut Vec<Act>) {
        self.video = video_of(tracks);
        let list = tracks.as_array().map(Vec::as_slice).unwrap_or_default();
        let kind = |track: &Value, name: &str| track.get("type").and_then(Value::as_str) == Some(name);
        self.has_sound = list.iter().any(|track| kind(track, "audio"));
        let styled = list.iter().any(|track| {
            kind(track, "sub")
                && track.get("selected").and_then(Value::as_bool) == Some(true)
                && track.get("codec").and_then(Value::as_str) == Some("ass")
        });
        if styled != self.styled {
            self.styled = styled;
            if self.active {
                acts.push(Act::Styled(styled));
            }
        }
    }

    /// Without sound mpv has no time to lead the picture by, and would close the film with its video off.
    fn consider(&mut self, allowed: bool, hdr: bool, acts: &mut Vec<Act>) {
        if !allowed || self.active || self.deciding || self.settled_on_mpv || !self.has_sound {
            return;
        }
        if let Some(video) = self.video.clone() {
            self.deciding = true;
            acts.push(Act::Decide { video, hdr });
        }
    }

    /// mpv leaves for another place in the film. Its events tell of it sooner than the `seeking` property does.
    fn go(&mut self) -> Vec<Act> {
        let mut acts = Vec::new();
        self.arrived = false;
        if self.active {
            self.hold(&mut acts);
            if !std::mem::replace(&mut self.shown_seeking, true) {
                acts.push(property("seeking", json!(true)));
            }
        }
        acts
    }

    fn hold(&mut self, acts: &mut Vec<Act>) {
        if self.holding {
            return;
        }
        self.holding = true;
        acts.push(own(json!(["set_property", "pause", true])));
        self.step(acts);
    }

    /// The picture moves only while mpv does.
    fn step(&mut self, acts: &mut Vec<Act>) {
        let run = self.active && !self.holding && !self.mpv_paused && !self.mpv_waits;
        if run != self.running {
            self.running = run;
            acts.push(Act::Run(run));
        }
    }

    fn ask_time(&self) -> Act {
        Act::Mpv(json!({ "command": ["get_property", "time-pos"], "request_id": TIME_REQUEST }))
    }

    fn shape(&self) -> Act {
        Act::Shape { zoom: self.zoom, aspect: self.aspect }
    }

    fn leave(&mut self) -> Vec<Act> {
        if !self.active {
            return Vec::new();
        }
        self.active = false;
        self.running = false;
        let mut acts = vec![
            Act::Close,
            own(json!(["set_property", "background-color", "#FF000000"])),
            own(json!(["set_property", "force-window", "no"])),
            own(json!(["set_property", "vid", "auto"])),
        ];
        if std::mem::take(&mut self.holding) {
            acts.push(own(json!(["set_property", "pause", self.wanted_pause])));
        }
        if std::mem::take(&mut self.shown_seeking) {
            acts.push(property("seeking", json!(false)));
        }
        if self.shown_waiting && !self.mpv_waits {
            self.shown_waiting = false;
            acts.push(property("paused-for-cache", json!(false)));
        }
        acts
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn big(width: u64, height: u64) -> bool {
        width * height > 1920 * 1200
    }

    fn event(name: &str, data: Value) -> Value {
        json!({ "event": "property-change", "name": name, "data": data })
    }

    fn tracks(width: u64) -> Value {
        json!([
            { "type": "video", "codec": "hevc", "codec-profile": "Main 10", "demux-w": width, "demux-h": width * 9 / 16, "demux-fps": 23.976 },
            { "type": "audio", "codec": "ac3" },
        ])
    }

    fn told(router: &mut Router, message: Value) -> Vec<Act> {
        router.from_mpv(message, true, true, big)
    }

    fn commands(acts: &[Act]) -> Vec<Value> {
        acts.iter().filter_map(|act| if let Act::Mpv(message) = act { Some(message["command"].clone()) } else { None }).collect()
    }

    /// A 4K film that plays through the system.
    fn playing() -> Router {
        let mut router = Router::new();
        router.from_page(json!({ "command": ["set_property", "pause", false], "request_id": 1 }));
        router.from_page(json!({ "command": ["loadfile", "http://127.0.0.1/film", "replace"], "request_id": 2 }));
        told(&mut router, json!({ "event": "start-file" }));
        told(&mut router, event("pause", json!(false)));
        told(&mut router, event("track-list", tracks(3840)));
        router.decided(true);
        told(&mut router, event("pause", json!(true)));
        told(&mut router, json!({ "event": "playback-restart" }));
        assert_eq!(told(&mut router, json!({ "request_id": TIME_REQUEST, "error": "success", "data": 12.5 })), [Act::Seek { at: 12.5, number: 1 }]);
        router.ready(1);
        assert_eq!(told(&mut router, event("pause", json!(false))), [Act::Run(true)]);
        router
    }

    #[test]
    fn small_films_stay_with_mpv() {
        let mut router = Router::new();
        let acts = told(&mut router, event("track-list", tracks(1920)));
        assert_eq!(acts, [Act::Page(event("track-list", tracks(1920)))]);
    }

    #[test]
    fn big_films_are_offered_to_the_system_once() {
        let mut router = Router::new();
        router.from_page(json!({ "command": ["loadfile", "http://127.0.0.1/film", "replace"], "request_id": 2 }));
        assert!(matches!(told(&mut router, event("track-list", tracks(3840))).last(), Some(Act::Decide { hdr: false, .. })));
        assert!(router.decided(false).is_empty());
        assert_eq!(told(&mut router, event("track-list", tracks(3840))).len(), 1);
    }

    #[test]
    fn hdr_goes_to_the_system_only_on_an_hdr_screen() {
        let params = event("video-params", json!({ "gamma": "pq" }));
        let mut router = Router::new();
        told(&mut router, event("track-list", tracks(1920)));
        assert_eq!(router.from_mpv(params.clone(), true, false, big).len(), 1);
        assert!(matches!(router.from_mpv(params, true, true, big).last(), Some(Act::Decide { hdr: true, .. })));
    }

    #[test]
    fn silent_films_stay_with_mpv() {
        let mut router = Router::new();
        let mut silent = tracks(3840);
        silent.as_array_mut().unwrap().pop();
        assert_eq!(told(&mut router, event("track-list", silent)).len(), 1);
    }

    #[test]
    fn mpv_waits_for_the_first_frame() {
        let mut router = Router::new();
        router.from_page(json!({ "command": ["loadfile", "http://127.0.0.1/film", "replace"], "request_id": 2 }));
        told(&mut router, event("track-list", tracks(3840)));
        let acts = router.decided(true);
        assert_eq!(commands(&acts)[..2], [json!(["set_property", "pause", true]), json!(["set_property", "vid", "no"])]);
        assert!(acts.contains(&Act::Open("http://127.0.0.1/film".to_owned())));
        // Our own pause is not one for the interface.
        assert!(told(&mut router, event("pause", json!(true))).is_empty());
        assert_eq!(commands(&told(&mut router, json!({ "event": "playback-restart" }))), [json!(["get_property", "time-pos"])]);
        told(&mut router, json!({ "request_id": TIME_REQUEST, "error": "success", "data": 0.0 }));
        let acts = router.ready(1);
        assert_eq!(commands(&acts), [json!(["set_property", "pause", false])]);
        assert!(acts.contains(&Act::Page(json!({ "event": "playback-restart" }))));
    }

    #[test]
    fn a_seek_ends_when_the_picture_is_there() {
        let mut router = playing();
        let acts = router.from_page(json!({ "command": ["seek", 60, "absolute"], "request_id": 8 }));
        assert_eq!(commands(&acts), [json!(["set_property", "pause", true]), json!(["seek", 60, "absolute"])]);
        assert!(acts.contains(&Act::Run(false)));
        assert!(acts.contains(&property("seeking", json!(true))));
        assert!(told(&mut router, event("pause", json!(true))).is_empty());
        told(&mut router, json!({ "event": "seek" }));
        told(&mut router, json!({ "event": "playback-restart" }));
        // The property comes after the events and changes nothing.
        assert!(told(&mut router, event("seeking", json!(true))).is_empty());
        assert!(told(&mut router, event("seeking", json!(false))).is_empty());
        told(&mut router, json!({ "request_id": TIME_REQUEST, "error": "success", "data": 60.0 }));
        // The frame of the place it left does not count.
        assert!(router.ready(1).is_empty());
        let acts = router.ready(2);
        assert!(acts.contains(&property("seeking", json!(false))));
        assert_eq!(commands(&acts), [json!(["set_property", "pause", false])]);
    }

    #[test]
    fn a_refused_seek_does_not_hold_the_film() {
        let mut router = playing();
        router.from_page(json!({ "command": ["seek", 60, "absolute"], "request_id": 8 }));
        let acts = told(&mut router, json!({ "request_id": 8, "error": "error running command" }));
        assert_eq!(commands(&acts), [json!(["get_property", "time-pos"])]);
        told(&mut router, json!({ "request_id": TIME_REQUEST, "error": "success", "data": 13.0 }));
        assert_eq!(commands(&router.ready(2)), [json!(["set_property", "pause", false])]);
    }

    #[test]
    fn a_pause_during_a_seek_is_kept() {
        let mut router = playing();
        told(&mut router, json!({ "event": "seek" }));
        let acts = router.from_page(json!({ "command": ["set_property", "pause", true], "request_id": 9 }));
        assert!(commands(&acts).is_empty());
        assert!(acts.contains(&property("pause", json!(true))));
        told(&mut router, json!({ "event": "playback-restart" }));
        told(&mut router, json!({ "request_id": TIME_REQUEST, "error": "success", "data": 60.0 }));
        assert!(commands(&router.ready(2)).is_empty());
    }

    #[test]
    fn a_lack_of_data_stops_the_sound_too() {
        let mut router = playing();
        let acts = router.waiting();
        assert_eq!(commands(&acts), [json!(["set_property", "pause", true])]);
        assert!(acts.contains(&property("paused-for-cache", json!(true))));
        assert!(router.ready(1).contains(&property("paused-for-cache", json!(false))));
    }

    #[test]
    fn a_failure_gives_the_film_back_to_mpv() {
        let mut router = playing();
        let acts = router.failed();
        assert_eq!(acts[0], Act::Close);
        assert!(commands(&acts).contains(&json!(["set_property", "vid", "auto"])));
        assert_eq!(told(&mut router, event("track-list", tracks(3840))).len(), 1);
    }

    #[test]
    fn a_recalled_film_goes_back_unless_it_is_large() {
        let mut router = playing();
        assert!(router.recalled(true, big).is_empty());
        let acts = router.recalled(false, big);
        assert_eq!(acts[0], Act::Close);
        assert!(commands(&acts).contains(&json!(["set_property", "vid", "auto"])));
        assert!(router.recalled(false, big).is_empty());
    }

    #[test]
    fn the_next_film_starts_with_mpv() {
        let mut router = playing();
        let acts = router.from_page(json!({ "command": ["loadfile", "http://127.0.0.1/next", "replace"], "request_id": 5 }));
        let sent = commands(&acts);
        assert_eq!(sent.first(), Some(&json!(["stop"])));
        assert_eq!(sent.last(), Some(&json!(["loadfile", "http://127.0.0.1/next", "replace"])));
        assert!(sent.contains(&json!(["set_property", "vid", "auto"])));
    }

    #[test]
    fn a_film_opened_during_a_seek_is_not_left_paused() {
        let mut router = playing();
        told(&mut router, json!({ "event": "seek" }));
        let acts = router.from_page(json!({ "command": ["loadfile", "http://127.0.0.1/next", "replace"], "request_id": 5 }));
        assert!(commands(&acts).contains(&json!(["set_property", "pause", false])));
    }

    #[test]
    fn statistics_come_from_the_picture() {
        let mut router = playing();
        router.stats(json!({ "current-vo": "media3" }).as_object().unwrap().clone());
        let acts = router.from_page(json!({ "command": ["get_property", "current-vo"], "request_id": 7 }));
        assert_eq!(acts, [Act::Page(json!({ "request_id": 7, "error": "success", "data": "media3" }))]);
    }

    #[test]
    fn ratios_are_read_like_mpv_reads_them() {
        assert_eq!(ratio(&json!("16:9")), 16.0 / 9.0);
        assert_eq!(ratio(&json!("2.35:1")), 2.35);
        assert_eq!(ratio(&json!(-1)), 0.0);
        assert_eq!(ratio(&json!("-1")), 0.0);
    }
}
