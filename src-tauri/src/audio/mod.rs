#[cfg(any(feature = "stage1", test))]
use std::collections::HashSet;
use std::collections::{HashMap, VecDeque};
use std::f32::consts::PI;
use std::fs::{self, File};
use std::io::Read;
#[cfg(any(not(feature = "stage1"), test))]
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicU8, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use ringbuf::{traits::*, HeapCons, HeapProd, HeapRb};
use rustfft::{num_complex::Complex, FftPlanner};
use serde::Serialize;
use symphonia::core::audio::{SampleBuffer, SignalSpec};
use symphonia::core::codecs::{Decoder, DecoderOptions, CODEC_TYPE_NULL};
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::{FormatOptions, FormatReader, SeekMode, SeekTo};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::{MetadataOptions, MetadataRevision, StandardTagKey};
use symphonia::core::probe::Hint;
use symphonia::core::units::Time;
use tauri::ipc::Channel;
use tauri::{Builder, Runtime, State};

use crate::ipc_types::{
    AudioLyricsPayload, AudioOutputDeviceInfo, AudioOutputDevicesPayload, AudioState,
    AudioStateEvent, AudioTelemetryFrame, AudioWaveformPayload, PlaybackSlice,
};

const FFT_N: usize = 2048;
const BAND_COUNT: usize = 48;
const SCOPE_POINTS: usize = 256;
const RING_DURATION_MS: usize = 500;
const TAP_BUFFER_FRAMES: usize = 48_000;
const MAX_CB_FRAMES: usize = 8192;

const REPEAT_OFF: u8 = 0;
const REPEAT_ALL: u8 = 1;
const REPEAT_ONE: u8 = 2;

const RG_OFF: u8 = 0;
const RG_TRACK: u8 = 1;
const RG_ALBUM: u8 = 2;

const EQ_BAND_COUNT: usize = 5;
const EQ_BAND_FREQS_HZ: [f64; EQ_BAND_COUNT] = [60.0, 230.0, 910.0, 3600.0, 14000.0];

#[derive(Clone, Copy, Debug)]
enum EqBandKind {
    LowShelf,
    Peaking,
    HighShelf,
}

#[derive(Clone, Copy, Debug)]
struct BiquadStage {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
    z1_l: f64,
    z2_l: f64,
    z1_r: f64,
    z2_r: f64,
    active: bool,
}

impl Default for BiquadStage {
    fn default() -> Self {
        Self {
            b0: 1.0,
            b1: 0.0,
            b2: 0.0,
            a1: 0.0,
            a2: 0.0,
            z1_l: 0.0,
            z2_l: 0.0,
            z1_r: 0.0,
            z2_r: 0.0,
            active: false,
        }
    }
}

impl BiquadStage {
    #[inline]
    fn reset_state(&mut self) {
        self.z1_l = 0.0;
        self.z2_l = 0.0;
        self.z1_r = 0.0;
        self.z2_r = 0.0;
    }

    fn configure(&mut self, kind: EqBandKind, freq_hz: f64, sample_rate: f64, gain_db: f64) {
        let clamped_db = if gain_db.is_finite() {
            gain_db.clamp(-12.0, 12.0)
        } else {
            0.0
        };
        if clamped_db.abs() < 0.05 || sample_rate < 4000.0 {
            self.b0 = 1.0;
            self.b1 = 0.0;
            self.b2 = 0.0;
            self.a1 = 0.0;
            self.a2 = 0.0;
            self.active = false;
            return;
        }
        let nyquist_safe = (sample_rate * 0.45).max(100.0);
        let f0 = freq_hz.clamp(20.0, nyquist_safe);
        let w0 = 2.0 * std::f64::consts::PI * f0 / sample_rate;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let a = 10.0_f64.powf(clamped_db / 40.0);

        let (b0, b1, b2, a0, a1, a2) = match kind {
            EqBandKind::LowShelf => {
                let alpha = sin_w0 * std::f64::consts::FRAC_1_SQRT_2;
                let k = 2.0 * a.sqrt() * alpha;
                (
                    a * ((a + 1.0) - (a - 1.0) * cos_w0 + k),
                    2.0 * a * ((a - 1.0) - (a + 1.0) * cos_w0),
                    a * ((a + 1.0) - (a - 1.0) * cos_w0 - k),
                    (a + 1.0) + (a - 1.0) * cos_w0 + k,
                    -2.0 * ((a - 1.0) + (a + 1.0) * cos_w0),
                    (a + 1.0) + (a - 1.0) * cos_w0 - k,
                )
            }
            EqBandKind::Peaking => {
                let q = 1.0;
                let alpha = sin_w0 / (2.0 * q);
                (
                    1.0 + alpha * a,
                    -2.0 * cos_w0,
                    1.0 - alpha * a,
                    1.0 + alpha / a,
                    -2.0 * cos_w0,
                    1.0 - alpha / a,
                )
            }
            EqBandKind::HighShelf => {
                let alpha = sin_w0 * std::f64::consts::FRAC_1_SQRT_2;
                let k = 2.0 * a.sqrt() * alpha;
                (
                    a * ((a + 1.0) + (a - 1.0) * cos_w0 + k),
                    -2.0 * a * ((a - 1.0) + (a + 1.0) * cos_w0),
                    a * ((a + 1.0) + (a - 1.0) * cos_w0 - k),
                    (a + 1.0) - (a - 1.0) * cos_w0 + k,
                    2.0 * ((a - 1.0) - (a + 1.0) * cos_w0),
                    (a + 1.0) - (a - 1.0) * cos_w0 - k,
                )
            }
        };

        let inv_a0 = 1.0 / a0;
        self.b0 = b0 * inv_a0;
        self.b1 = b1 * inv_a0;
        self.b2 = b2 * inv_a0;
        self.a1 = a1 * inv_a0;
        self.a2 = a2 * inv_a0;
        self.active = true;
    }

    #[inline]
    fn process_stereo_sample(&mut self, l: f32, r: f32) -> (f32, f32) {
        if !self.active {
            return (l, r);
        }
        let xl = l as f64;
        let yl = self.b0 * xl + self.z1_l;
        let mut z1l = self.b1 * xl - self.a1 * yl + self.z2_l;
        let mut z2l = self.b2 * xl - self.a2 * yl;
        if z1l.abs() < 1e-20 {
            z1l = 0.0;
        }
        if z2l.abs() < 1e-20 {
            z2l = 0.0;
        }
        self.z1_l = z1l;
        self.z2_l = z2l;

        let xr = r as f64;
        let yr = self.b0 * xr + self.z1_r;
        let mut z1r = self.b1 * xr - self.a1 * yr + self.z2_r;
        let mut z2r = self.b2 * xr - self.a2 * yr;
        if z1r.abs() < 1e-20 {
            z1r = 0.0;
        }
        if z2r.abs() < 1e-20 {
            z2r = 0.0;
        }
        self.z1_r = z1r;
        self.z2_r = z2r;

        (yl as f32, yr as f32)
    }
}

#[derive(Default)]
struct FiveBandEq {
    stages: [BiquadStage; EQ_BAND_COUNT],
    enabled: bool,
    gen: u64,
    sample_rate: u32,
}

impl FiveBandEq {
    fn reset_state(&mut self) {
        for stage in &mut self.stages {
            stage.reset_state();
        }
    }

    fn reconfigure(&mut self, enabled: bool, gen: u64, sample_rate: u32, gains_db: [f32; EQ_BAND_COUNT]) {
        let was_enabled = self.enabled;
        self.enabled = enabled;
        self.gen = gen;
        self.sample_rate = sample_rate;
        if !enabled {
            if was_enabled {
                self.reset_state();
            }
            return;
        }
        let kinds = [
            EqBandKind::LowShelf,
            EqBandKind::Peaking,
            EqBandKind::Peaking,
            EqBandKind::Peaking,
            EqBandKind::HighShelf,
        ];
        for i in 0..EQ_BAND_COUNT {
            self.stages[i].configure(kinds[i], EQ_BAND_FREQS_HZ[i], sample_rate as f64, gains_db[i] as f64);
        }
    }

    #[inline]
    fn process_interleaved(&mut self, stereo_scratch: &mut [f32], frames: usize) {
        if !self.enabled {
            return;
        }
        for f in 0..frames {
            let mut l = stereo_scratch[f * 2];
            let mut r = stereo_scratch[f * 2 + 1];
            for s in &mut self.stages {
                if s.active {
                    let (nl, nr) = s.process_stereo_sample(l, r);
                    l = nl;
                    r = nr;
                }
            }
            stereo_scratch[f * 2] = l;
            stereo_scratch[f * 2 + 1] = r;
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct ReplayGainTags {
    track_gain_db: Option<f32>,
    track_peak: Option<f32>,
    album_gain_db: Option<f32>,
    album_peak: Option<f32>,
}

impl ReplayGainTags {
    fn with_fallback(self, other: Self) -> Self {
        Self {
            track_gain_db: self.track_gain_db.or(other.track_gain_db),
            track_peak: self.track_peak.or(other.track_peak),
            album_gain_db: self.album_gain_db.or(other.album_gain_db),
            album_peak: self.album_peak.or(other.album_peak),
        }
    }
}

fn compute_replay_gain_linear(
    mode: u8,
    preamp_db: f32,
    prevent_clipping: bool,
    rg: &ReplayGainTags,
) -> f32 {
    if mode == RG_OFF {
        return 1.0;
    }
    let (gain, peak) = match mode {
        RG_TRACK => (
            rg.track_gain_db.or(rg.album_gain_db),
            rg.track_peak.or(rg.album_peak),
        ),
        RG_ALBUM => (
            rg.album_gain_db.or(rg.track_gain_db),
            rg.album_peak.or(rg.track_peak),
        ),
        _ => return 1.0,
    };
    let Some(db) = gain.filter(|v| v.is_finite()) else {
        return 1.0;
    };
    let total_db = (db + preamp_db).clamp(-40.0, 24.0);
    let mut lin = 10.0f32.powf(total_db / 20.0);
    if prevent_clipping {
        if let Some(p) = peak.filter(|p| p.is_finite() && *p > 0.01) {
            let ceiling = 1.0 / p;
            if lin > ceiling {
                lin = ceiling;
            }
        }
    }
    lin.clamp(0.05, 4.0)
}

#[derive(Clone, Debug, Default, PartialEq)]
struct QueueSlice {
    item_id: String,
    asset_path: String,
    start_ticks: u64,
    end_ticks: Option<u64>,
    timebase_den: u32,
    rg: ReplayGainTags,
}

impl From<&PlaybackSlice> for QueueSlice {
    fn from(s: &PlaybackSlice) -> Self {
        Self {
            item_id: s.item_id.clone(),
            asset_path: s.asset_path.clone(),
            start_ticks: s.start_ticks,
            end_ticks: s.end_ticks,
            timebase_den: s.timebase_den,
            rg: ReplayGainTags {
                track_gain_db: s.replay_gain_track_db,
                track_peak: s.replay_gain_track_peak,
                album_gain_db: s.replay_gain_album_db,
                album_peak: s.replay_gain_album_peak,
            },
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum EngineStatus {
    Idle,
    Playing,
    Paused,
    Ended,
    Error,
}

impl EngineStatus {
    fn to_wire(self) -> AudioState {
        match self {
            EngineStatus::Idle => AudioState::Idle,
            EngineStatus::Playing => AudioState::Playing,
            EngineStatus::Paused => AudioState::Paused,
            EngineStatus::Ended => AudioState::Ended,
            EngineStatus::Error => AudioState::Error,
        }
    }
}

#[derive(Clone, Debug)]
struct DecodedSpan {
    out_start_frame: u64,
    out_end_frame: u64,
    queue_epoch: u32,
    slice_index: usize,
    item_id: String,
    slice_start_pos_us: u64,
    duration_us: Option<u64>,
    rg: ReplayGainTags,
}

struct TimelineState {
    queue_epoch: u32,
    status: EngineStatus,
    current_item_id: Option<String>,
    current_index: usize,
    duration_us: Option<u64>,
    last_position_us: Option<u64>,
    last_message: Option<String>,
    spans: VecDeque<DecodedSpan>,
    total_out_frames: u64,
}

impl TimelineState {
    fn new() -> Self {
        Self {
            queue_epoch: 0,
            status: EngineStatus::Idle,
            current_item_id: None,
            current_index: 0,
            duration_us: None,
            last_position_us: Some(0),
            last_message: None,
            spans: VecDeque::new(),
            total_out_frames: 0,
        }
    }

    fn snapshot_event(&self) -> AudioStateEvent {
        AudioStateEvent {
            queue_epoch: self.queue_epoch,
            current_item_id: self.current_item_id.clone(),
            state: self.status.to_wire(),
            position_us: self.last_position_us,
            duration_us: self.duration_us,
            message: self.last_message.clone(),
        }
    }
}

struct Subscribers {
    frames: Option<Channel<AudioTelemetryFrame>>,
    states: Option<Channel<AudioStateEvent>>,
}

#[cfg(test)]
#[derive(Clone, Debug)]
struct LoggedStateEvent {
    status: EngineStatus,
}

#[cfg(test)]
fn wire_state_to_engine(state: &AudioState) -> EngineStatus {
    match state {
        AudioState::Idle => EngineStatus::Idle,
        AudioState::Playing => EngineStatus::Playing,
        AudioState::Paused => EngineStatus::Paused,
        AudioState::Ended => EngineStatus::Ended,
        AudioState::Error => EngineStatus::Error,
    }
}

struct OutputCtrlState {
    retry_req: u64,
    retry_done: u64,
    switch_req: u64,
    switch_done: u64,
}

struct AudioShared {
    playing: AtomicBool,
    muted: AtomicBool,
    volume_bits: AtomicU32,
    repeat_mode: AtomicU8,
    rg_mode: AtomicU8,
    rg_preamp_bits: AtomicU32,
    active_rg_linear_bits: AtomicU32,
    eq_enabled: AtomicBool,
    eq_gen: AtomicU64,
    eq_gains_bits: [AtomicU32; EQ_BAND_COUNT],
    output_active: AtomicBool,
    flush_req_gen: AtomicU64,
    flush_ack_gen: AtomicU64,
    dac_played_frames: AtomicU64,
    dac_tail_drain_frames: AtomicU64,
    callback_buffer_frames: AtomicU32,
    underrun_count: AtomicU64,
    decoder_eof: AtomicBool,
    oscilloscope_enabled: AtomicBool,
    ring_occupied_samples: AtomicUsize,
    ring_capacity_samples: AtomicUsize,
    device_sample_rate: AtomicU32,
    device_channels: AtomicU32,
    device_name: Mutex<String>,
    selected_device_id: Mutex<Option<String>>,
    output_error: Mutex<Option<String>>,
    output_ctrl: (Mutex<OutputCtrlState>, Condvar),
    play_notify: (Mutex<()>, Condvar),
    timeline: Mutex<TimelineState>,
    subs: Mutex<Subscribers>,
    #[cfg(test)]
    state_log: Mutex<Vec<LoggedStateEvent>>,
}

impl AudioShared {
    fn new(sample_rate: u32, cb_frames: u32) -> Self {
        Self {
            playing: AtomicBool::new(false),
            muted: AtomicBool::new(false),
            volume_bits: AtomicU32::new(1.0f32.to_bits()),
            repeat_mode: AtomicU8::new(REPEAT_OFF),
            rg_mode: AtomicU8::new(RG_OFF),
            rg_preamp_bits: AtomicU32::new(0.0f32.to_bits()),
            active_rg_linear_bits: AtomicU32::new(1.0f32.to_bits()),
            eq_enabled: AtomicBool::new(false),
            eq_gen: AtomicU64::new(1),
            eq_gains_bits: std::array::from_fn(|_| AtomicU32::new(0.0f32.to_bits())),
            output_active: AtomicBool::new(false),
            flush_req_gen: AtomicU64::new(0),
            flush_ack_gen: AtomicU64::new(0),
            dac_played_frames: AtomicU64::new(0),
            dac_tail_drain_frames: AtomicU64::new(0),
            callback_buffer_frames: AtomicU32::new(cb_frames),
            underrun_count: AtomicU64::new(0),
            decoder_eof: AtomicBool::new(false),
            oscilloscope_enabled: AtomicBool::new(false),
            ring_occupied_samples: AtomicUsize::new(0),
            ring_capacity_samples: AtomicUsize::new(48_000),
            device_sample_rate: AtomicU32::new(sample_rate),
            device_channels: AtomicU32::new(2),
            device_name: Mutex::new("Initializing output...".into()),
            selected_device_id: Mutex::new(None),
            output_error: Mutex::new(None),
            output_ctrl: (
                Mutex::new(OutputCtrlState {
                    retry_req: 0,
                    retry_done: 0,
                    switch_req: 0,
                    switch_done: 0,
                }),
                Condvar::new(),
            ),
            play_notify: (Mutex::new(()), Condvar::new()),
            timeline: Mutex::new(TimelineState::new()),
            subs: Mutex::new(Subscribers {
                frames: None,
                states: None,
            }),
            #[cfg(test)]
            state_log: Mutex::new(Vec::new()),
        }
    }

    fn wake_workers(&self) {
        let _guard = self.play_notify.0.lock();
        self.play_notify.1.notify_all();
    }

    fn sync_active_rg(&self, rg: &ReplayGainTags) {
        let mode = self.rg_mode.load(Ordering::Acquire);
        let preamp = f32::from_bits(self.rg_preamp_bits.load(Ordering::Acquire));
        let lin = compute_replay_gain_linear(mode, preamp, true, rg);
        self.active_rg_linear_bits
            .store(lin.to_bits(), Ordering::Release);
    }

    fn has_frame_subscriber(&self) -> bool {
        self.subs
            .lock()
            .map(|g| g.frames.is_some())
            .unwrap_or(false)
    }

    fn emit_state(&self, ev: AudioStateEvent) {
        #[cfg(test)]
        if let Ok(mut log) = self.state_log.lock() {
            log.push(LoggedStateEvent {
                status: wire_state_to_engine(&ev.state),
            });
        }
        let ch = self.subs.lock().ok().and_then(|g| g.states.clone());
        if let Some(ch) = ch {
            let _ = ch.send(ev);
        }
    }

    fn emit_frame(&self, frame: AudioTelemetryFrame) {
        let ch = self.subs.lock().ok().and_then(|g| g.frames.clone());
        if let Some(ch) = ch {
            let _ = ch.send(frame);
        }
    }

    fn clear_output_error(&self) {
        if let Ok(mut err) = self.output_error.lock() {
            *err = None;
        }
    }

    fn current_output_error(&self) -> Option<String> {
        self.output_error.lock().ok().and_then(|g| g.clone())
    }

    fn report_output_error(&self, msg: String) {
        self.output_active.store(false, Ordering::Release);
        self.playing.store(false, Ordering::Release);
        if let Ok(mut err) = self.output_error.lock() {
            *err = Some(msg.clone());
        }
        if let Ok(mut tl) = self.timeline.lock() {
            tl.status = EngineStatus::Error;
            tl.last_message = Some(msg);
            let ev = tl.snapshot_event();
            self.emit_state(ev);
        }
        self.wake_workers();
    }

    fn signal_stream_broken(&self, broken_flag: &AtomicBool, msg: String) {
        self.report_output_error(msg);
        let (lock, cv) = &self.output_ctrl;
        if let Ok(_guard) = lock.lock() {
            broken_flag.store(true, Ordering::Release);
            cv.notify_all();
        } else {
            broken_flag.store(true, Ordering::Release);
            cv.notify_all();
        }
    }

    fn request_output_retry_and_wait(&self, timeout: Duration) {
        let (lock, cv) = &self.output_ctrl;
        let Ok(mut st) = lock.lock() else {
            return;
        };
        st.retry_req = st.retry_req.saturating_add(1);
        let target = st.retry_req;
        cv.notify_all();
        let deadline = Instant::now() + timeout;
        while st.retry_done < target {
            let Some(rem) = deadline.checked_duration_since(Instant::now()) else {
                break;
            };
            let Ok((next, res)) = cv.wait_timeout(st, rem) else {
                break;
            };
            st = next;
            if res.timed_out() {
                break;
            }
        }
    }

    fn mark_output_attempt_done(&self, retry_target: u64, switch_target: u64) {
        let (lock, cv) = &self.output_ctrl;
        if let Ok(mut st) = lock.lock() {
            st.retry_done = st.retry_done.max(retry_target);
            st.switch_done = st.switch_done.max(switch_target);
            cv.notify_all();
        }
    }

    fn request_output_switch_and_wait(
        &self,
        device_id: Option<String>,
        timeout: Duration,
    ) -> Result<(), String> {
        let (lock, cv) = &self.output_ctrl;
        let mut st = lock.lock().map_err(|_| "output control unavailable")?;
        *self.selected_device_id.lock().map_err(|_| "output device unavailable")? = device_id;
        st.switch_req = st.switch_req.saturating_add(1);
        let target = st.switch_req;
        cv.notify_all();
        let deadline = Instant::now() + timeout;
        while st.switch_done < target {
            let Some(rem) = deadline.checked_duration_since(Instant::now()) else {
                break;
            };
            let (next, res) = cv.wait_timeout(st, rem).map_err(|_| "output control unavailable")?;
            st = next;
            if res.timed_out() {
                break;
            }
        }
        if st.switch_done < target {
            return Err("audio output change timed out".into());
        }
        drop(st);
        if let Some(err) = self.current_output_error() {
            return Err(err);
        }
        if !self.output_active.load(Ordering::Acquire) {
            return Err("audio output failed to start".into());
        }
        Ok(())
    }
}

enum DecoderCmd {
    LoadQueue {
        epoch: u32,
        items: Vec<QueueSlice>,
        start_index: usize,
        start_position_us: u64,
        autoplay: bool,
    },
    Play {
        epoch: u32,
    },
    Pause {
        epoch: u32,
    },
    Seek {
        epoch: u32,
        position_us: u64,
    },
    UpdateQueue {
        epoch: u32,
        items: Vec<QueueSlice>,
        current_index: usize,
        ack: mpsc::Sender<Result<(), String>>,
    },
    SwitchOutput {
        device_id: Option<String>,
        ack: mpsc::Sender<Result<(), String>>,
    },
}

type WaveformCacheKey = (String, u64, Option<u64>, u32, usize);

struct WaveformCache {
    order: VecDeque<WaveformCacheKey>,
    entries: HashMap<WaveformCacheKey, AudioWaveformPayload>,
}

impl WaveformCache {
    const MAX_ENTRIES: usize = 64;

    fn new() -> Self {
        Self {
            order: VecDeque::new(),
            entries: HashMap::new(),
        }
    }

    fn get(&self, key: &WaveformCacheKey) -> Option<AudioWaveformPayload> {
        self.entries.get(key).cloned()
    }

    fn insert(&mut self, key: WaveformCacheKey, value: AudioWaveformPayload) {
        if let std::collections::hash_map::Entry::Occupied(mut occ) = self.entries.entry(key.clone()) {
            occ.insert(value);
            return;
        }
        while self.order.len() >= Self::MAX_ENTRIES {
            if let Some(old_key) = self.order.pop_front() {
                self.entries.remove(&old_key);
            }
        }
        self.order.push_back(key.clone());
        self.entries.insert(key, value);
    }
}

pub struct P02AudioEngine {
    shared: Arc<AudioShared>,
    cmd_tx: mpsc::Sender<DecoderCmd>,
    epoch_counter: Arc<AtomicU32>,
    waveform_cache: Arc<Mutex<WaveformCache>>,
    #[cfg(any(feature = "stage1", test))]
    authorized_paths: Mutex<HashSet<PathBuf>>,
}

impl P02AudioEngine {
    fn start() -> Self {
        let shared = Arc::new(AudioShared::new(48_000, 512));

        let (prod, tap_cons) = spawn_audio_output(Arc::clone(&shared));
        spawn_telemetry_worker(Arc::clone(&shared), tap_cons);
        let (cmd_tx, cmd_rx) = mpsc::channel();
        spawn_decoder_worker(Arc::clone(&shared), prod, cmd_rx);

        Self {
            shared,
            cmd_tx,
            epoch_counter: Arc::new(AtomicU32::new(0)),
            waveform_cache: Arc::new(Mutex::new(WaveformCache::new())),
            #[cfg(any(feature = "stage1", test))]
            authorized_paths: Mutex::new(HashSet::new()),
        }
    }

    #[cfg(any(feature = "stage1", test))]
    pub(crate) fn authorize_audio_path(&self, raw_path: &str) {
        if is_unc_or_device_path(raw_path) {
            return;
        }
        let path = PathBuf::from(raw_path);
        if let Ok(mut guard) = self.authorized_paths.lock() {
            if guard.len() > 16_384 {
                guard.clear();
            }
            if let Ok(canon) = fs::canonicalize(&path) {
                guard.insert(canon);
            }
            guard.insert(path);
        }
    }

    #[cfg(any(feature = "stage1", test))]
    fn is_authorized_audio_path(&self, raw_path: &str) -> bool {
        if is_unc_or_device_path(raw_path) {
            return false;
        }
        let path = Path::new(raw_path);
        let Ok(guard) = self.authorized_paths.lock() else {
            return false;
        };
        if guard.contains(path) {
            return true;
        }
        fs::canonicalize(path)
            .map(|c| guard.contains(&c))
            .unwrap_or(false)
    }
}

fn is_unc_or_device_path(raw: &str) -> bool {
    let trimmed = raw.trim();
    trimmed.is_empty()
        || raw.contains('\0')
        || trimmed.starts_with("\\\\")
        || trimmed.starts_with("//")
}

fn validate_regular_local_file(raw_path: &str) -> Result<PathBuf, String> {
    if is_unc_or_device_path(raw_path) {
        return Err("rejected UNC or device path".into());
    }
    let path = PathBuf::from(raw_path);
    let meta = fs::symlink_metadata(&path).map_err(|e| format!("stat failed ({raw_path}): {e}"))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(format!("rejected non-regular file: {raw_path}"));
    }
    Ok(path)
}

// ---------------------------------------------------------------------------
// Exact Rational Timing Math (microseconds <-> sample frames <-> CUE ticks)
// ---------------------------------------------------------------------------

#[inline]
pub fn ticks_to_frames(ticks: u64, timebase_den: u32, sample_rate: u32) -> u64 {
    if timebase_den == 0 || sample_rate == 0 {
        return 0;
    }
    let val = (ticks as u128 * sample_rate as u128) / timebase_den as u128;
    u64::try_from(val).unwrap_or(u64::MAX)
}

#[inline]
pub fn frames_to_us(frames: u64, sample_rate: u32) -> u64 {
    if sample_rate == 0 {
        return 0;
    }
    let val = (frames as u128 * 1_000_000u128) / sample_rate as u128;
    u64::try_from(val).unwrap_or(u64::MAX)
}

#[inline]
pub fn us_to_frames(us: u64, sample_rate: u32) -> u64 {
    let val = (us as u128 * sample_rate as u128) / 1_000_000u128;
    u64::try_from(val).unwrap_or(u64::MAX)
}

#[inline]
fn rational_ticks_equal(t1: u64, d1: u32, t2: u64, d2: u32) -> bool {
    d1 != 0 && d2 != 0 && (t1 as u128) * (d2 as u128) == (t2 as u128) * (d1 as u128)
}

#[inline]
fn slices_are_contiguous(prev: &QueueSlice, next: &QueueSlice) -> bool {
    prev.asset_path == next.asset_path
        && prev.end_ticks.is_some_and(|end_t| {
            rational_ticks_equal(end_t, prev.timebase_den, next.start_ticks, next.timebase_den)
        })
}

#[inline]
fn slice_duration_us(
    slice: &QueueSlice,
    sample_rate: Option<u32>,
    total_frames: Option<u64>,
) -> Option<u64> {
    if let Some(end_ticks) = slice.end_ticks {
        if slice.timebase_den == 0 {
            return None;
        }
        let span = end_ticks.saturating_sub(slice.start_ticks);
        let val = (span as u128 * 1_000_000u128) / slice.timebase_den as u128;
        Some(u64::try_from(val).unwrap_or(u64::MAX))
    } else if let (Some(sr), Some(total)) = (sample_rate, total_frames) {
        let start_frame = ticks_to_frames(slice.start_ticks, slice.timebase_den, sr);
        if total >= start_frame {
            Some(frames_to_us(total - start_frame, sr))
        } else {
            Some(0)
        }
    } else {
        None
    }
}

// ---------------------------------------------------------------------------
// Real-Time Audio Output (cpal 0.15 + lock-free ringbuf 0.4.8)
// ---------------------------------------------------------------------------

fn spawn_audio_output(shared: Arc<AudioShared>) -> (HeapProd<f32>, HeapCons<f32>) {
    let (init_rate, init_ch, init_name) = probe_default_output_info();
    shared.device_sample_rate.store(init_rate, Ordering::Release);
    shared.device_channels.store(init_ch, Ordering::Release);
    if let Ok(mut dn) = shared.device_name.lock() {
        *dn = init_name;
    }

    let ring_samples = ((init_rate as usize * RING_DURATION_MS) / 1000).max(4096) * 2;
    shared
        .ring_capacity_samples
        .store(ring_samples, Ordering::Release);
    let rb = HeapRb::<f32>::new(ring_samples);
    let (prod, cons) = rb.split();

    let tap_rb = HeapRb::<f32>::new(TAP_BUFFER_FRAMES * 2);
    let (tap_prod, tap_cons) = tap_rb.split();

    let shared_out = Arc::clone(&shared);
    thread::Builder::new()
        .name("rhine-p02-cpal-output".into())
        .spawn(move || {
            run_cpal_output_owner(shared_out, cons, tap_prod);
        })
        .expect("spawn audio output thread");

    (prod, tap_cons)
}

fn probe_default_output_info() -> (u32, u32, String) {
    let host = cpal::default_host();
    if let Some(device) = host.default_output_device() {
        let name = device.name().unwrap_or_else(|_| "Default Output".into());
        if let Ok(cfg) = device.default_output_config() {
            return (cfg.sample_rate().0, cfg.channels() as u32, name);
        }
    }
    (48_000, 2, "Virtual Software Clock (No Hardware Device)".into())
}

struct OutputCallbackState {
    shared: Arc<AudioShared>,
    cons: HeapCons<f32>,
    tap_prod: HeapProd<f32>,
    channels: usize,
    last_ack: u64,
    smoothed_gain: f32,
    eq: FiveBandEq,
    stereo_scratch: Vec<f32>,
}

impl OutputCallbackState {
    fn new(
        shared: Arc<AudioShared>,
        cons: HeapCons<f32>,
        tap_prod: HeapProd<f32>,
        channels: usize,
    ) -> Self {
        Self {
            shared,
            cons,
            tap_prod,
            channels: channels.max(1),
            last_ack: 0,
            smoothed_gain: 1.0,
            eq: FiveBandEq::default(),
            stereo_scratch: vec![0.0; MAX_CB_FRAMES * 2],
        }
    }

    #[inline]
    fn sync_eq_and_process(&mut self, frames: usize, rate: u32) {
        let enabled = self.shared.eq_enabled.load(Ordering::Acquire);
        let gen = self.shared.eq_gen.load(Ordering::Acquire);
        if gen != self.eq.gen || rate != self.eq.sample_rate || enabled != self.eq.enabled {
            let mut gains = [0.0f32; EQ_BAND_COUNT];
            for i in 0..EQ_BAND_COUNT {
                gains[i] = f32::from_bits(self.shared.eq_gains_bits[i].load(Ordering::Acquire));
            }
            self.eq.reconfigure(enabled, gen, rate, gains);
        }
        self.eq.process_interleaved(&mut self.stereo_scratch, frames);
    }

    #[inline]
    fn apply_output_gain(&mut self, frames: usize) {
        let rate_u32 = self.shared.device_sample_rate.load(Ordering::Relaxed).max(8000);
        self.sync_eq_and_process(frames, rate_u32);
        let vol = f32::from_bits(self.shared.volume_bits.load(Ordering::Acquire)).clamp(0.0, 1.0);
        let muted = self.shared.muted.load(Ordering::Acquire);
        let rg = f32::from_bits(self.shared.active_rg_linear_bits.load(Ordering::Acquire))
            .clamp(0.05, 4.0);
        let target = if muted {
            0.0
        } else {
            (vol * vol * rg).clamp(0.0, 4.0)
        };
        let rate = rate_u32 as f32;
        let step = 1.0 - (-1.0 / (rate * 0.003)).exp();
        for f in 0..frames {
            if (target - self.smoothed_gain).abs() < 1e-4 {
                self.smoothed_gain = target;
            } else {
                self.smoothed_gain += (target - self.smoothed_gain) * step;
            }
            self.stereo_scratch[f * 2] *= self.smoothed_gain;
            self.stereo_scratch[f * 2 + 1] *= self.smoothed_gain;
        }
    }

    #[inline]
    fn sync_flush(&mut self) {
        let req = self.shared.flush_req_gen.load(Ordering::Acquire);
        if req != self.last_ack {
            self.cons.clear();
            self.eq.reset_state();
            self.shared.dac_played_frames.store(0, Ordering::Release);
            self.shared
                .dac_tail_drain_frames
                .store(0, Ordering::Release);
            self.shared
                .ring_occupied_samples
                .store(0, Ordering::Release);
            self.shared.flush_ack_gen.store(req, Ordering::Release);
            self.last_ack = req;
        }
    }

    /// Lock-free, zero-allocation fill of stereo output frames for one callback block chunk.
    #[inline]
    fn pull_stereo(&mut self, frames: usize) -> usize {
        self.sync_flush();

        if !self.shared.playing.load(Ordering::Acquire)
            || self.last_ack != self.shared.flush_req_gen.load(Ordering::Acquire)
        {
            return 0;
        }

        let clamped_frames = frames.min(MAX_CB_FRAMES);
        if clamped_frames == 0 {
            return 0;
        }
        let needed_samples = clamped_frames * 2;
        let popped = self
            .cons
            .pop_slice(&mut self.stereo_scratch[..needed_samples]);
        let popped_frames = popped / 2;

        for s in &mut self.stereo_scratch[popped_frames * 2..needed_samples] {
            *s = 0.0;
        }

        if popped_frames > 0 {
            self.shared
                .dac_played_frames
                .fetch_add(popped_frames as u64, Ordering::Release);
        }

        if popped_frames < clamped_frames {
            let eof = self.shared.decoder_eof.load(Ordering::Acquire);
            if eof && self.cons.is_empty() {
                // Separate trailing silence padding in the hardware output buffer from real PCM frames.
                let tail_frames = (clamped_frames - popped_frames) as u64;
                self.shared
                    .dac_tail_drain_frames
                    .fetch_add(tail_frames, Ordering::Release);
                let _ = self
                    .tap_prod
                    .push_slice(&self.stereo_scratch[..needed_samples]);
            } else {
                if !eof {
                    self.shared.underrun_count.fetch_add(1, Ordering::Relaxed);
                }
                if popped_frames > 0 {
                    let _ = self
                        .tap_prod
                        .push_slice(&self.stereo_scratch[..popped_frames * 2]);
                }
            }
        } else {
            let _ = self
                .tap_prod
                .push_slice(&self.stereo_scratch[..popped_frames * 2]);
        }

        self.shared
            .ring_occupied_samples
            .store(self.cons.occupied_len(), Ordering::Relaxed);

        clamped_frames
    }
}

fn fill_output_f32(state: &mut OutputCallbackState, data: &mut [f32]) {
    let ch = state.channels;
    let total_frames = data.len() / ch;
    state
        .shared
        .callback_buffer_frames
        .store(total_frames as u32, Ordering::Relaxed);

    if !state.shared.playing.load(Ordering::Acquire) {
        let _ = state.pull_stereo(0);
        data.fill(0.0);
        return;
    }

    let mut frame_off = 0;
    while frame_off < total_frames {
        let chunk = (total_frames - frame_off).min(MAX_CB_FRAMES);
        let ready = state.pull_stereo(chunk);
        if ready == 0 {
            data[frame_off * ch..].fill(0.0);
            break;
        }
        state.apply_output_gain(ready);
        for f in 0..chunk {
            let l = state.stereo_scratch[f * 2];
            let r = state.stereo_scratch[f * 2 + 1];
            let dst = (frame_off + f) * ch;
            if ch == 1 {
                data[dst] = 0.5 * (l + r);
            } else {
                data[dst] = l;
                data[dst + 1] = r;
                for c in 2..ch {
                    data[dst + c] = 0.0;
                }
            }
        }
        frame_off += chunk;
    }
}

fn fill_output_i16(state: &mut OutputCallbackState, data: &mut [i16]) {
    let ch = state.channels;
    let total_frames = data.len() / ch;
    state
        .shared
        .callback_buffer_frames
        .store(total_frames as u32, Ordering::Relaxed);

    if !state.shared.playing.load(Ordering::Acquire) {
        let _ = state.pull_stereo(0);
        data.fill(0);
        return;
    }

    let mut frame_off = 0;
    while frame_off < total_frames {
        let chunk = (total_frames - frame_off).min(MAX_CB_FRAMES);
        let ready = state.pull_stereo(chunk);
        if ready == 0 {
            data[frame_off * ch..].fill(0);
            break;
        }
        state.apply_output_gain(ready);
        for f in 0..chunk {
            let l = state.stereo_scratch[f * 2];
            let r = state.stereo_scratch[f * 2 + 1];
            let dst = (frame_off + f) * ch;
            if ch == 1 {
                data[dst] = f32_to_i16(0.5 * (l + r));
            } else {
                data[dst] = f32_to_i16(l);
                data[dst + 1] = f32_to_i16(r);
                for c in 2..ch {
                    data[dst + c] = 0;
                }
            }
        }
        frame_off += chunk;
    }
}

fn fill_output_u16(state: &mut OutputCallbackState, data: &mut [u16]) {
    let ch = state.channels;
    let total_frames = data.len() / ch;
    state
        .shared
        .callback_buffer_frames
        .store(total_frames as u32, Ordering::Relaxed);

    if !state.shared.playing.load(Ordering::Acquire) {
        let _ = state.pull_stereo(0);
        data.fill(32768);
        return;
    }

    let mut frame_off = 0;
    while frame_off < total_frames {
        let chunk = (total_frames - frame_off).min(MAX_CB_FRAMES);
        let ready = state.pull_stereo(chunk);
        if ready == 0 {
            data[frame_off * ch..].fill(32768);
            break;
        }
        state.apply_output_gain(ready);
        for f in 0..chunk {
            let l = state.stereo_scratch[f * 2];
            let r = state.stereo_scratch[f * 2 + 1];
            let dst = (frame_off + f) * ch;
            if ch == 1 {
                data[dst] = f32_to_u16(0.5 * (l + r));
            } else {
                data[dst] = f32_to_u16(l);
                data[dst + 1] = f32_to_u16(r);
                for c in 2..ch {
                    data[dst + c] = 32768;
                }
            }
        }
        frame_off += chunk;
    }
}

#[inline]
fn f32_to_i16(v: f32) -> i16 {
    (v.clamp(-1.0, 1.0) * 32767.0).round() as i16
}

#[inline]
fn f32_to_u16(v: f32) -> u16 {
    ((v.clamp(-1.0, 1.0) * 0.5 + 0.5) * 65535.0).round() as u16
}

/// Returns `OutputCallbackState` to its retry slot if a cpal stream fails to start or drops after error.
struct RecoverableOutputState {
    slot: Arc<Mutex<Option<OutputCallbackState>>>,
    state: Option<OutputCallbackState>,
}

impl RecoverableOutputState {
    fn new(slot: Arc<Mutex<Option<OutputCallbackState>>>, state: OutputCallbackState) -> Self {
        Self {
            slot,
            state: Some(state),
        }
    }
}

impl Drop for RecoverableOutputState {
    fn drop(&mut self) {
        if let Some(st) = self.state.take() {
            if let Ok(mut guard) = self.slot.lock() {
                *guard = Some(st);
            }
        }
    }
}

fn enumerate_output_devices() -> Vec<AudioOutputDeviceInfo> {
    let host = cpal::default_host();
    let default_name = host.default_output_device().and_then(|d| d.name().ok());
    let Ok(devices) = host.output_devices() else {
        return Vec::new();
    };
    let mut name_counts: HashMap<String, usize> = HashMap::new();
    let mut default_marked = false;
    let mut out = Vec::new();
    for dev in devices {
        let Ok(raw_name) = dev.name() else {
            continue;
        };
        let Ok(cfg) = dev.default_output_config() else {
            continue;
        };
        let count = name_counts.entry(raw_name.clone()).or_insert(0);
        *count += 1;
        let id = if *count == 1 {
            raw_name.clone()
        } else {
            format!("{raw_name} #{}", *count)
        };
        let is_default = !default_marked
            && default_name
                .as_ref()
                .is_some_and(|def| def == &raw_name);
        if is_default {
            default_marked = true;
        }
        out.push(AudioOutputDeviceInfo {
            id,
            name: raw_name,
            is_default,
            sample_rate: cfg.sample_rate().0,
            channels: cfg.channels() as u32,
        });
    }
    out
}

fn find_output_device_by_id(host: &cpal::Host, target_id: &str) -> Option<cpal::Device> {
    let devices = host.output_devices().ok()?;
    let mut name_counts: HashMap<String, usize> = HashMap::new();
    for dev in devices {
        let Ok(raw_name) = dev.name() else {
            continue;
        };
        if dev.default_output_config().is_err() {
            continue;
        }
        let count = name_counts.entry(raw_name.clone()).or_insert(0);
        *count += 1;
        let id = if *count == 1 {
            raw_name
        } else {
            format!("{raw_name} #{}", *count)
        };
        if id == target_id {
            return Some(dev);
        }
    }
    None
}

fn build_output_devices_payload(shared: &AudioShared) -> AudioOutputDevicesPayload {
    let selected_device_id = shared
        .selected_device_id
        .lock()
        .ok()
        .and_then(|g| g.clone());
    let active_device_name = shared
        .device_name
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| "Unknown".into());
    AudioOutputDevicesPayload {
        selected_device_id,
        active_device_name,
        active_sample_rate: shared.device_sample_rate.load(Ordering::Acquire),
        active_channels: shared.device_channels.load(Ordering::Acquire),
        devices: enumerate_output_devices(),
    }
}

fn wait_for_output_retry_or_switch(shared: &AudioShared, seen_req: u64, seen_switch: u64) {
    let (lock, cv) = &shared.output_ctrl;
    let Ok(mut st) = lock.lock() else {
        thread::sleep(Duration::from_millis(50));
        return;
    };
    while st.retry_req <= seen_req && st.switch_req <= seen_switch {
        let Ok(next) = cv.wait(st) else {
            return;
        };
        st = next;
    }
}

enum OutputOpenOutcome<S> {
    Started(S),
    Failed(String),
    VirtualClock(OutputCallbackState),
    #[cfg(test)]
    Stop,
}

fn run_output_owner_loop<S, F>(
    shared: Arc<AudioShared>,
    cons: HeapCons<f32>,
    tap_prod: HeapProd<f32>,
    mut open_stream: F,
) where
    F: FnMut(
        &Arc<AudioShared>,
        Arc<Mutex<Option<OutputCallbackState>>>,
        OutputCallbackState,
        Arc<AtomicBool>,
    ) -> OutputOpenOutcome<S>,
{
    let state_slot = Arc::new(Mutex::new(Some(OutputCallbackState::new(
        Arc::clone(&shared),
        cons,
        tap_prod,
        2,
    ))));

    loop {
        let (req_gen, switch_gen) = shared
            .output_ctrl
            .0
            .lock()
            .map(|st| (st.retry_req, st.switch_req))
            .unwrap_or((0, 0));

        let cb_state = match state_slot.lock().ok().and_then(|mut g| g.take()) {
            Some(mut st) => {
                st.sync_flush();
                st
            }
            None => {
                thread::sleep(Duration::from_millis(10));
                continue;
            }
        };

        let stream_broken = Arc::new(AtomicBool::new(false));
        match open_stream(
            &shared,
            Arc::clone(&state_slot),
            cb_state,
            Arc::clone(&stream_broken),
        ) {
            OutputOpenOutcome::VirtualClock(cb_state) => {
                shared.clear_output_error();
                shared.output_active.store(true, Ordering::Release);
                shared.mark_output_attempt_done(req_gen, switch_gen);
                let switched = run_virtual_clock_consumer(cb_state, &state_slot, switch_gen);
                shared.output_active.store(false, Ordering::Release);
                if !switched {
                    return;
                }
            }
            OutputOpenOutcome::Failed(err_msg) => {
                shared.report_output_error(err_msg);
                shared.mark_output_attempt_done(req_gen, switch_gen);
                wait_for_output_retry_or_switch(&shared, req_gen, switch_gen);
            }
            #[cfg(test)]
            OutputOpenOutcome::Stop => {
                return;
            }
            OutputOpenOutcome::Started(stream) => {
                shared.clear_output_error();
                shared.output_active.store(true, Ordering::Release);
                shared.mark_output_attempt_done(req_gen, switch_gen);

                let mut was_switch = false;
                {
                    let (lock, cv) = &shared.output_ctrl;
                    if let Ok(mut guard) = lock.lock() {
                        loop {
                            if stream_broken.load(Ordering::Acquire) {
                                break;
                            }
                            if guard.switch_req > switch_gen {
                                was_switch = true;
                                break;
                            }
                            let Ok(next) = cv.wait(guard) else {
                                break;
                            };
                            guard = next;
                        }
                    }
                }

                shared.output_active.store(false, Ordering::Release);
                drop(stream);
                if !was_switch {
                    // Anchor retry wait on `req_gen` captured before stream open so an early retry
                    // clicked while `drop(stream)` is tearing down still triggers an immediate rebuild.
                    wait_for_output_retry_or_switch(&shared, req_gen, switch_gen);
                }
            }
        }
    }
}

fn run_cpal_output_owner(
    shared: Arc<AudioShared>,
    cons: HeapCons<f32>,
    tap_prod: HeapProd<f32>,
) {
    run_output_owner_loop(shared, cons, tap_prod, |shared, state_slot, mut cb_state, stream_broken| {
        let host = cpal::default_host();
        let selected_id = shared
            .selected_device_id
            .lock()
            .ok()
            .and_then(|g| g.clone());

        let device = if let Some(ref target_id) = selected_id {
            match find_output_device_by_id(&host, target_id) {
                Some(dev) => dev,
                None => {
                    if let Ok(mut g) = state_slot.lock() {
                        *g = Some(cb_state);
                    }
                    return OutputOpenOutcome::Failed(format!(
                        "audio output device not found: {target_id}"
                    ));
                }
            }
        } else {
            let Some(dev) = host.default_output_device() else {
                return OutputOpenOutcome::VirtualClock(cb_state);
            };
            dev
        };

        let dev_name = device.name().unwrap_or_else(|_| "Default Output".into());
        let supported = match device.default_output_config() {
            Ok(cfg) => cfg,
            Err(err) => {
                if let Ok(mut g) = state_slot.lock() {
                    *g = Some(cb_state);
                }
                return OutputOpenOutcome::Failed(format!(
                    "audio device config failed ({dev_name}): {err}"
                ));
            }
        };

        let rate = supported.sample_rate().0;
        let channels = supported.channels() as usize;
        let sample_format = supported.sample_format();
        let config: cpal::StreamConfig = supported.into();

        shared.device_sample_rate.store(rate, Ordering::Release);
        shared
            .device_channels
            .store(channels as u32, Ordering::Release);
        if let Ok(mut dn) = shared.device_name.lock() {
            *dn = format!("{dev_name} ({rate} Hz · {channels}ch · {sample_format:?})");
        }
        cb_state.channels = channels.max(1);

        let mut recoverable = RecoverableOutputState::new(state_slot, cb_state);
        let shared_err = Arc::clone(shared);
        let err_dev = dev_name.clone();
        let err_fn = move |err| {
            eprintln!("[P02 cpal stream error] {err}");
            shared_err.signal_stream_broken(
                &stream_broken,
                format!("audio stream error ({err_dev}): {err}"),
            );
        };

        let stream_res = match sample_format {
            cpal::SampleFormat::F32 => device.build_output_stream(
                &config,
                move |data: &mut [f32], _| {
                    if let Some(st) = recoverable.state.as_mut() {
                        fill_output_f32(st, data);
                    }
                },
                err_fn,
                None,
            ),
            cpal::SampleFormat::I16 => device.build_output_stream(
                &config,
                move |data: &mut [i16], _| {
                    if let Some(st) = recoverable.state.as_mut() {
                        fill_output_i16(st, data);
                    }
                },
                err_fn,
                None,
            ),
            cpal::SampleFormat::U16 => device.build_output_stream(
                &config,
                move |data: &mut [u16], _| {
                    if let Some(st) = recoverable.state.as_mut() {
                        fill_output_u16(st, data);
                    }
                },
                err_fn,
                None,
            ),
            _ => {
                drop(recoverable);
                return OutputOpenOutcome::Failed(format!(
                    "unsupported audio output sample format ({dev_name}): {sample_format:?}"
                ));
            }
        };

        let stream = match stream_res {
            Ok(s) => s,
            Err(err) => {
                return OutputOpenOutcome::Failed(format!(
                    "failed to build audio output stream ({dev_name}): {err}"
                ));
            }
        };

        if let Err(err) = stream.play() {
            drop(stream);
            return OutputOpenOutcome::Failed(format!(
                "failed to start audio output stream ({dev_name}): {err}"
            ));
        }

        OutputOpenOutcome::Started(stream)
    });
}

/// Real-time fallback consumer when no physical audio output device is present.
/// Returns `true` if interrupted by a device switch request.
fn run_virtual_clock_consumer(
    mut cb_state: OutputCallbackState,
    state_slot: &Arc<Mutex<Option<OutputCallbackState>>>,
    switch_gen: u64,
) -> bool {
    let rate = cb_state.shared.device_sample_rate.load(Ordering::Acquire).max(8000);
    let block_frames = 480usize;
    let block_dur = Duration::from_secs_f64(block_frames as f64 / rate as f64);
    let mut next_tick = Instant::now();
    loop {
        let switch_requested = cb_state
            .shared
            .output_ctrl
            .0
            .lock()
            .map(|st| st.switch_req > switch_gen)
            .unwrap_or(false);
        if switch_requested {
            if let Ok(mut guard) = state_slot.lock() {
                *guard = Some(cb_state);
            }
            return true;
        }
        cb_state
            .shared
            .callback_buffer_frames
            .store(block_frames as u32, Ordering::Relaxed);
        let _ = cb_state.pull_stereo(block_frames);
        next_tick += block_dur;
        let now = Instant::now();
        if next_tick > now {
            thread::sleep(next_tick - now);
        } else {
            next_tick = now;
        }
    }
}

// ---------------------------------------------------------------------------
// Stateful Linear Resampler & Gapless Symphonia Slice Stream
// ---------------------------------------------------------------------------

struct LinearStereoResampler {
    src_rate: u32,
    dst_rate: u32,
    prev: [f32; 2],
    has_prev: bool,
    phase: f64,
}

impl LinearStereoResampler {
    fn new(src_rate: u32, dst_rate: u32) -> Self {
        Self {
            src_rate,
            dst_rate,
            prev: [0.0, 0.0],
            has_prev: false,
            phase: 0.0,
        }
    }

    fn process(&mut self, stereo_in: &[f32], stereo_out: &mut Vec<f32>) {
        stereo_out.clear();
        if stereo_in.len() < 2 || self.src_rate == 0 || self.dst_rate == 0 {
            return;
        }
        if self.src_rate == self.dst_rate {
            stereo_out.extend_from_slice(stereo_in);
            return;
        }
        let step = self.src_rate as f64 / self.dst_rate as f64;
        let frames_in = stereo_in.len() / 2;

        if !self.has_prev {
            self.prev = [stereo_in[0], stereo_in[1]];
            self.has_prev = true;
        }

        // Phase in [0, 1) interpolates between self.prev and stereo_in[0].
        // Phase >= 1 interpolates inside stereo_in[idx - 1 .. idx].
        while self.phase < frames_in as f64 {
            let idx = self.phase.floor() as usize;
            let frac = (self.phase - idx as f64) as f32;
            let (s0_l, s0_r, s1_l, s1_r) = if idx == 0 {
                (self.prev[0], self.prev[1], stereo_in[0], stereo_in[1])
            } else {
                let p = (idx - 1) * 2;
                let n = idx * 2;
                (stereo_in[p], stereo_in[p + 1], stereo_in[n], stereo_in[n + 1])
            };
            stereo_out.push(s0_l + (s1_l - s0_l) * frac);
            stereo_out.push(s0_r + (s1_r - s0_r) * frac);
            self.phase += step;
        }

        self.phase -= frames_in as f64;
        let last = (frames_in - 1) * 2;
        self.prev = [stereo_in[last], stereo_in[last + 1]];
    }
}

struct OpenAudioReader {
    format: Box<dyn FormatReader>,
    decoder: Box<dyn Decoder>,
    track_id: u32,
    sample_rate: u32,
    total_src_frames: Option<u64>,
    cur_src_frame: u64,
    carryover_stereo: Vec<f32>,
    carryover_pos: usize,
    sample_buf: Option<(SampleBuffer<f32>, SignalSpec)>,
    replay_gain: ReplayGainTags,
    eof: bool,
}

fn packet_buffer(
    slot: &mut Option<(SampleBuffer<f32>, SignalSpec)>,
    spec: SignalSpec,
    frames: usize,
) -> &mut SampleBuffer<f32> {
    // Symphonia allocates in frames, but reports capacity in interleaved samples.
    let channels = spec.channels.count().max(1);
    if slot.as_ref().is_none_or(|(buf, old)| *old != spec || buf.capacity() / channels < frames) {
        *slot = Some((SampleBuffer::new(frames.max(4096) as u64, spec), spec));
    }
    &mut slot.as_mut().unwrap().0
}

fn parse_rg_f32(raw: &str, max_abs: f32, positive_only: bool) -> Option<f32> {
    let trimmed = raw.trim();
    let mut end = 0usize;
    for (idx, ch) in trimmed.char_indices() {
        if ch.is_ascii_digit() || matches!(ch, '+' | '-' | '.') {
            end = idx + ch.len_utf8();
        } else {
            break;
        }
    }
    if end == 0 {
        return None;
    }
    let val: f32 = trimmed[..end].parse().ok()?;
    if !val.is_finite() {
        return None;
    }
    if positive_only {
        (val > 0.0 && val <= max_abs).then_some(val)
    } else {
        (val.abs() <= max_abs).then_some(val)
    }
}

fn collect_rg_from_rev(rev: &MetadataRevision, out: &mut ReplayGainTags) {
    for tag in rev.tags() {
        let val = tag.value.to_string();
        match tag.std_key {
            Some(StandardTagKey::ReplayGainTrackGain) if out.track_gain_db.is_none() => {
                out.track_gain_db = parse_rg_f32(&val, 40.0, false);
                continue;
            }
            Some(StandardTagKey::ReplayGainTrackPeak) if out.track_peak.is_none() => {
                out.track_peak = parse_rg_f32(&val, 8.0, true);
                continue;
            }
            Some(StandardTagKey::ReplayGainAlbumGain) if out.album_gain_db.is_none() => {
                out.album_gain_db = parse_rg_f32(&val, 40.0, false);
                continue;
            }
            Some(StandardTagKey::ReplayGainAlbumPeak) if out.album_peak.is_none() => {
                out.album_peak = parse_rg_f32(&val, 8.0, true);
                continue;
            }
            _ => {}
        }
        let key = tag
            .key
            .trim()
            .strip_prefix("TXXX:")
            .or_else(|| tag.key.trim().strip_prefix("----:com.apple.iTunes:"))
            .unwrap_or(tag.key.trim())
            .trim()
            .to_ascii_uppercase();
        match key.as_str() {
            "REPLAYGAIN_TRACK_GAIN" if out.track_gain_db.is_none() => {
                out.track_gain_db = parse_rg_f32(&val, 40.0, false);
            }
            "REPLAYGAIN_TRACK_PEAK" if out.track_peak.is_none() => {
                out.track_peak = parse_rg_f32(&val, 8.0, true);
            }
            "REPLAYGAIN_ALBUM_GAIN" if out.album_gain_db.is_none() => {
                out.album_gain_db = parse_rg_f32(&val, 40.0, false);
            }
            "REPLAYGAIN_ALBUM_PEAK" if out.album_peak.is_none() => {
                out.album_peak = parse_rg_f32(&val, 8.0, true);
            }
            _ => {}
        }
    }
}

impl OpenAudioReader {
    fn open(asset_path: &str, start_src_frame: u64) -> Result<Self, String> {
        let path = validate_regular_local_file(asset_path)?;
        let file = File::open(&path).map_err(|e| format!("failed to open {asset_path}: {e}"))?;
        let mss = MediaSourceStream::new(Box::new(file), Default::default());
        let mut hint = Hint::new();
        if let Some(ext) = path.extension().and_then(|s| s.to_str()) {
            hint.with_extension(&ext.to_ascii_lowercase());
        }

        let mut probed = symphonia::default::get_probe()
            .format(
                &hint,
                mss,
                &FormatOptions {
                    enable_gapless: true,
                    ..Default::default()
                },
                &MetadataOptions::default(),
            )
            .map_err(|e| format!("unsupported or corrupted audio container ({asset_path}): {e}"))?;

        let mut replay_gain = ReplayGainTags::default();
        if let Some(rev) = probed.metadata.get().and_then(|m| m.current().cloned()) {
            collect_rg_from_rev(&rev, &mut replay_gain);
        }
        if let Some(rev) = probed.format.metadata().current() {
            collect_rg_from_rev(rev, &mut replay_gain);
        }

        let mut format = probed.format;
        let track = format
            .default_track()
            .filter(|t| t.codec_params.codec != CODEC_TYPE_NULL)
            .or_else(|| {
                format
                    .tracks()
                    .iter()
                    .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
            })
            .ok_or_else(|| format!("no decodable audio stream in {asset_path}"))?;

        let track_id = track.id;
        let sample_rate = track
            .codec_params
            .sample_rate
            .filter(|&sr| sr > 0)
            .ok_or_else(|| format!("missing or invalid sample rate in {asset_path}"))?;
        let time_base = track.codec_params.time_base;
        let total_src_frames = track.codec_params.n_frames;
        let mut decoder = symphonia::default::get_codecs()
            .make(&track.codec_params, &DecoderOptions::default())
            .map_err(|e| format!("unsupported codec in {asset_path}: {e}"))?;

        let mut cur_src_frame = 0u64;
        if start_src_frame > 0 {
            let secs = start_src_frame / sample_rate as u64;
            let rem = start_src_frame % sample_rate as u64;
            let frac = rem as f64 / sample_rate as f64;
            match format.seek(
                SeekMode::Accurate,
                SeekTo::Time {
                    time: Time::new(secs, frac),
                    track_id: Some(track_id),
                },
            ) {
                Ok(seeked) => {
                    decoder.reset();
                    if let Some(tb) = time_base {
                        let t = tb.calc_time(seeked.actual_ts);
                        let frac_frames = (t.frac * sample_rate as f64).round().max(0.0) as u64;
                        cur_src_frame = t
                            .seconds
                            .saturating_mul(sample_rate as u64)
                            .saturating_add(frac_frames);
                    } else {
                        cur_src_frame = seeked.actual_ts;
                    }
                    // Guard against formats where seek lands slightly ahead of requested sample.
                    if cur_src_frame > start_src_frame {
                        return Self::open_sequential_fallback(asset_path, start_src_frame);
                    }
                }
                Err(_) => {
                    return Self::open_sequential_fallback(asset_path, start_src_frame);
                }
            }
        }

        let mut reader = Self {
            format,
            decoder,
            track_id,
            sample_rate,
            total_src_frames,
            cur_src_frame,
            carryover_stereo: Vec::with_capacity(4096),
            carryover_pos: 0,
            sample_buf: None,
            replay_gain,
            eof: false,
        };
        if start_src_frame > reader.cur_src_frame {
            reader.skip_until_frame(start_src_frame)?;
        }
        Ok(reader)
    }

    fn open_sequential_fallback(asset_path: &str, start_src_frame: u64) -> Result<Self, String> {
        let mut reader = Self::open(asset_path, 0)?;
        if start_src_frame > 0 {
            reader.skip_until_frame(start_src_frame)?;
        }
        Ok(reader)
    }

    fn skip_until_frame(&mut self, target_frame: u64) -> Result<(), String> {
        let mut tmp = Vec::new();
        while self.cur_src_frame < target_frame && !self.eof {
            tmp.clear();
            let got = self.read_src_stereo(Some(target_frame), &mut tmp)?;
            if got == 0 {
                break;
            }
        }
        Ok(())
    }

    /// Reads up to one packet worth of interleaved stereo frames clipped to `end_src_frame` (half-open).
    /// Unused frames from a packet that crosses `end_src_frame` stay in `carryover_stereo` for
    /// zero-gap contiguous CUE slice transitions!
    fn read_src_stereo(
        &mut self,
        end_src_frame: Option<u64>,
        out_stereo: &mut Vec<f32>,
    ) -> Result<usize, String> {
        out_stereo.clear();

        if let Some(end_f) = end_src_frame {
            if self.cur_src_frame >= end_f {
                return Ok(0);
            }
        }

        if self.carryover_pos >= self.carryover_stereo.len() && !self.eof {
            self.carryover_stereo.clear();
            self.carryover_pos = 0;
            const MAX_CONSECUTIVE_ERRORS: u32 = 64;
            let mut consecutive_errors = 0u32;
            loop {
                let packet = match self.format.next_packet() {
                    Ok(p) => p,
                    Err(SymphoniaError::IoError(err))
                        if err.kind() == std::io::ErrorKind::UnexpectedEof =>
                    {
                        self.eof = true;
                        break;
                    }
                    Err(SymphoniaError::ResetRequired) => {
                        consecutive_errors += 1;
                        if consecutive_errors >= MAX_CONSECUTIVE_ERRORS {
                            return Err("too many reset packets in stream".into());
                        }
                        self.decoder.reset();
                        continue;
                    }
                    Err(err) => return Err(format!("demux error: {err}")),
                };

                if packet.track_id() != self.track_id {
                    continue;
                }

                match self.decoder.decode(&packet) {
                    Ok(decoded) => {
                        let frames = decoded.frames();
                        if frames == 0 {
                            consecutive_errors += 1;
                            if consecutive_errors >= MAX_CONSECUTIVE_ERRORS {
                                return Err("too many empty audio packets in stream".into());
                            }
                            continue;
                        }
                        let spec = *decoded.spec();
                        let ch = spec.channels.count();
                        if ch == 0 {
                            return Err("decoded packet has no channels".into());
                        }
                        let sample_buf = packet_buffer(&mut self.sample_buf, spec, frames);
                        sample_buf.copy_interleaved_ref(decoded);
                        let raw = sample_buf.samples();
                        self.carryover_stereo.reserve(frames * 2);
                        for f in 0..frames {
                            let base = f * ch;
                            let l = raw[base];
                            let r = if ch >= 2 { raw[base + 1] } else { l };
                            self.carryover_stereo.push(l);
                            self.carryover_stereo.push(r);
                        }
                        break;
                    }
                    Err(SymphoniaError::DecodeError(_)) => {
                        consecutive_errors += 1;
                        if consecutive_errors >= MAX_CONSECUTIVE_ERRORS {
                            return Err("too many consecutive decode errors in stream".into());
                        }
                        continue;
                    }
                    Err(SymphoniaError::ResetRequired) => {
                        consecutive_errors += 1;
                        if consecutive_errors >= MAX_CONSECUTIVE_ERRORS {
                            return Err("too many decoder resets in stream".into());
                        }
                        self.decoder.reset();
                        continue;
                    }
                    Err(err) => return Err(format!("decode error: {err}")),
                }
            }
        }

        if self.carryover_pos >= self.carryover_stereo.len() {
            return Ok(0);
        }

        let avail_frames = (self.carryover_stereo.len() - self.carryover_pos) / 2;
        let take_frames = match end_src_frame {
            Some(end_f) => avail_frames.min((end_f - self.cur_src_frame) as usize),
            None => avail_frames,
        };

        if take_frames == 0 {
            return Ok(0);
        }

        let take_samples = take_frames * 2;
        out_stereo.extend_from_slice(
            &self.carryover_stereo[self.carryover_pos..self.carryover_pos + take_samples],
        );
        self.carryover_pos += take_samples;
        if self.carryover_pos >= self.carryover_stereo.len() {
            self.carryover_stereo.clear();
            self.carryover_pos = 0;
        }
        self.cur_src_frame += take_frames as u64;
        Ok(take_frames)
    }
}

// ---------------------------------------------------------------------------
// Decoder Worker Thread (Symphonia -> Linear Resampler -> RingBuffer + Spans)
// ---------------------------------------------------------------------------

struct ActiveQueue {
    epoch: u32,
    items: Vec<QueueSlice>,
    index: usize,
    offset_us_within_slice: u64,
    resampler: Option<LinearStereoResampler>,
    reader: Option<OpenAudioReader>,
    pending_pcm: Vec<f32>,
    pending_pcm_pos: usize,
    produced_out_frames: u64,
    span_out_start: u64,
    span_start_pos_us: u64,
    span_duration_us: Option<u64>,
    finished_all: bool,
}

fn trigger_audio_flush(shared: &AudioShared) {
    // The consumer owns the DAC clock and acknowledges the generation *after*
    // discarding old PCM. A delayed callback must never clear a new packet.
    shared.flush_req_gen.fetch_add(1, Ordering::AcqRel);
}

fn flush_pending(shared: &AudioShared) -> bool {
    shared.flush_ack_gen.load(Ordering::Acquire) != shared.flush_req_gen.load(Ordering::Acquire)
}

fn push_pending_pcm(prod: &mut HeapProd<f32>, q: &mut ActiveQueue, shared: &AudioShared) {
    if q.pending_pcm_pos >= q.pending_pcm.len() {
        return;
    }
    let remaining = q.pending_pcm.len() - q.pending_pcm_pos;
    let max_even = ((prod.vacant_len() / 2) * 2).min(remaining);
    if max_even == 0 {
        return;
    }
    let n = prod.push_slice(&q.pending_pcm[q.pending_pcm_pos..q.pending_pcm_pos + max_even]);
    let pushed_even = (n / 2) * 2;
    q.pending_pcm_pos += pushed_even;
    let pushed_frames = (pushed_even / 2) as u64;
    if pushed_frames > 0 {
        q.produced_out_frames += pushed_frames;
        if let Ok(mut tl) = shared.timeline.lock() {
            tl.total_out_frames = q.produced_out_frames;
            if let Some(back) = tl.spans.back_mut() {
                back.out_end_frame = q.produced_out_frames;
            }
        }
    }
    if q.pending_pcm_pos >= q.pending_pcm.len() {
        q.pending_pcm.clear();
        q.pending_pcm_pos = 0;
    }
}

fn spawn_decoder_worker(
    shared: Arc<AudioShared>,
    mut prod: HeapProd<f32>,
    cmd_rx: mpsc::Receiver<DecoderCmd>,
) {
    thread::Builder::new()
        .name("rhine-p02-decoder".into())
        .spawn(move || {
            let mut active: Option<ActiveQueue> = None;
            let mut src_stereo = Vec::with_capacity(4096);

            loop {
                // Propagate asynchronous stream errors if playback was active.
                if shared.playing.load(Ordering::Acquire) {
                    if let Some(err) = shared.current_output_error() {
                        shared.playing.store(false, Ordering::Release);
                        if let Ok(mut tl) = shared.timeline.lock() {
                            if tl.status != EngineStatus::Error {
                                tl.status = EngineStatus::Error;
                                tl.last_message = Some(err);
                                shared.emit_state(tl.snapshot_event());
                            }
                        }
                    }
                }

                // Wait responsively on cmd_rx during idle/pause/finish OR backpressure (never deadlock).
                let has_output_err = shared.current_output_error().is_some();
                let should_block = match &active {
                    None => true,
                    Some(q) => {
                        q.finished_all
                            || !shared.playing.load(Ordering::Acquire)
                            || has_output_err
                    }
                };
                let backpressure = match &active {
                    Some(_) if !should_block && flush_pending(&shared) => true,
                    Some(q) if !should_block => {
                        if q.pending_pcm_pos < q.pending_pcm.len() {
                            prod.vacant_len() < 2
                        } else {
                            prod.vacant_len() < 1024
                        }
                    }
                    _ => false,
                };

                let first_cmd = if should_block {
                    match cmd_rx.recv() {
                        Ok(c) => Some(c),
                        Err(_) => return,
                    }
                } else if backpressure {
                    match cmd_rx.recv_timeout(Duration::from_millis(4)) {
                        Ok(c) => Some(c),
                        Err(mpsc::RecvTimeoutError::Timeout) => None,
                        Err(mpsc::RecvTimeoutError::Disconnected) => return,
                    }
                } else {
                    match cmd_rx.try_recv() {
                        Ok(c) => Some(c),
                        Err(mpsc::TryRecvError::Empty) => None,
                        Err(mpsc::TryRecvError::Disconnected) => return,
                    }
                };

                let mut cmds: Vec<DecoderCmd> = Vec::new();
                if let Some(c) = first_cmd {
                    cmds.push(c);
                    while let Ok(more) = cmd_rx.try_recv() {
                        cmds.push(more);
                    }
                }

                for cmd in cmds {
                    handle_decoder_cmd(cmd, &shared, &mut active);
                }

                let Some(q) = active.as_mut() else {
                    continue;
                };
                if q.finished_all
                    || !shared.playing.load(Ordering::Acquire)
                    || flush_pending(&shared)
                    || shared.current_output_error().is_some()
                {
                    continue;
                }

                if q.pending_pcm_pos < q.pending_pcm.len() {
                    push_pending_pcm(&mut prod, q, &shared);
                    continue;
                }

                // Back-pressure wait before decoding another packet when ring buffer is nearly full.
                if prod.vacant_len() < 1024 {
                    continue;
                }

                let out_rate = shared.device_sample_rate.load(Ordering::Acquire).max(8000);
                if q.index >= q.items.len() {
                    q.finished_all = true;
                    shared.decoder_eof.store(true, Ordering::Release);
                    continue;
                }

                let slice = q.items[q.index].clone();
                if q.reader.is_none() {
                    match open_slice_reader(&slice, q.offset_us_within_slice, out_rate) {
                        Ok((reader, duration_us)) => {
                            let effective_rg = slice.rg.with_fallback(reader.replay_gain);
                            q.resampler = Some(LinearStereoResampler::new(reader.sample_rate, out_rate));
                            q.span_out_start = q.produced_out_frames;
                            q.span_start_pos_us = q.offset_us_within_slice;
                            q.span_duration_us = duration_us;
                            q.reader = Some(reader);
                            shared.decoder_eof.store(false, Ordering::Release);

                            if let Ok(mut tl) = shared.timeline.lock() {
                                // Only update headline duration & active RG when this slice is the immediate active track;
                                // pre-buffered next tracks wait until poll_timeline_and_ended transitions to them.
                                if tl.spans.is_empty() || q.produced_out_frames == 0 {
                                    tl.duration_us = duration_us;
                                    shared.sync_active_rg(&effective_rg);
                                }
                                tl.spans.push_back(DecodedSpan {
                                    out_start_frame: q.span_out_start,
                                    out_end_frame: q.span_out_start,
                                    queue_epoch: q.epoch,
                                    slice_index: q.index,
                                    item_id: slice.item_id.clone(),
                                    slice_start_pos_us: q.span_start_pos_us,
                                    duration_us,
                                    rg: effective_rg,
                                });
                            }
                        }
                        Err(err_msg) => {
                            shared.playing.store(false, Ordering::Release);
                            shared.decoder_eof.store(true, Ordering::Release);
                            q.finished_all = true;
                            if let Ok(mut tl) = shared.timeline.lock() {
                                tl.status = EngineStatus::Error;
                                tl.last_message = Some(err_msg);
                                shared.emit_state(tl.snapshot_event());
                            }
                            continue;
                        }
                    }
                }

                let reader = q.reader.as_mut().unwrap();
                let end_src_frame = slice
                    .end_ticks
                    .map(|e| ticks_to_frames(e, slice.timebase_den, reader.sample_rate));

                match reader.read_src_stereo(end_src_frame, &mut src_stereo) {
                    Ok(0) => {
                        // Current slice reached its exact end boundary (or EOF).
                        let finished_reader = q.reader.take().unwrap();
                        let repeat_mode = shared.repeat_mode.load(Ordering::Acquire);
                        if repeat_mode == REPEAT_ONE {
                            q.offset_us_within_slice = 0;
                            q.finished_all = false;
                            continue;
                        }

                        let same_asset_contiguous = q.index + 1 < q.items.len()
                            && slices_are_contiguous(&slice, &q.items[q.index + 1])
                            && !finished_reader.eof;

                        q.index += 1;
                        q.offset_us_within_slice = 0;

                        if q.index >= q.items.len() {
                            if repeat_mode == REPEAT_ALL && !q.items.is_empty() {
                                q.index = 0;
                                continue;
                            }
                            q.finished_all = true;
                            shared.decoder_eof.store(true, Ordering::Release);
                        } else if same_asset_contiguous {
                            // TRUE GAPLESS CUE TRANSITION: keep exact reader, carryover samples & resampler!
                            let next_slice = q.items[q.index].clone();
                            let effective_rg = next_slice.rg.with_fallback(finished_reader.replay_gain);
                            let dur = slice_duration_us(
                                &next_slice,
                                Some(finished_reader.sample_rate),
                                finished_reader.total_src_frames,
                            );
                            q.span_out_start = q.produced_out_frames;
                            q.span_start_pos_us = 0;
                            q.span_duration_us = dur;
                            q.reader = Some(finished_reader);

                            if let Ok(mut tl) = shared.timeline.lock() {
                                tl.spans.push_back(DecodedSpan {
                                    out_start_frame: q.span_out_start,
                                    out_end_frame: q.span_out_start,
                                    queue_epoch: q.epoch,
                                    slice_index: q.index,
                                    item_id: next_slice.item_id,
                                    slice_start_pos_us: 0,
                                    duration_us: dur,
                                    rg: effective_rg,
                                });
                            }
                        }
                    }
                    Ok(_) => {
                        q.pending_pcm.clear();
                        q.pending_pcm_pos = 0;
                        if let Some(resampler) = q.resampler.as_mut() {
                            resampler.process(&src_stereo, &mut q.pending_pcm);
                        }
                        if !q.pending_pcm.is_empty() {
                            push_pending_pcm(&mut prod, q, &shared);
                        }
                    }
                    Err(err_msg) => {
                        shared.playing.store(false, Ordering::Release);
                        shared.decoder_eof.store(true, Ordering::Release);
                        q.finished_all = true;
                        if let Ok(mut tl) = shared.timeline.lock() {
                            tl.status = EngineStatus::Error;
                            tl.last_message = Some(err_msg);
                            shared.emit_state(tl.snapshot_event());
                        }
                    }
                }
            }
        })
        .expect("spawn decoder thread");
}

fn open_slice_reader(
    slice: &QueueSlice,
    offset_us_within_slice: u64,
    _out_rate: u32,
) -> Result<(OpenAudioReader, Option<u64>), String> {
    let head = OpenAudioReader::open(&slice.asset_path, 0)?;
    let sr = head.sample_rate;
    let total_frames = head.total_src_frames;

    let dur_us = slice_duration_us(slice, Some(sr), total_frames);
    let clamped_offset_us = dur_us
        .map(|d| offset_us_within_slice.min(d))
        .unwrap_or(offset_us_within_slice);
    let base_frame = ticks_to_frames(slice.start_ticks, slice.timebase_den, sr);
    let target_frame = base_frame.saturating_add(us_to_frames(clamped_offset_us, sr));
    if target_frame == 0 {
        return Ok((head, dur_us));
    }
    drop(head);
    let reader = OpenAudioReader::open(&slice.asset_path, target_frame)?;
    Ok((reader, dur_us))
}

// Freeze the audible slice and clock together. The decoder can already be
// several short tracks ahead of the DAC, even at EOF.
fn audible_cursor(shared: &AudioShared, tl: &TimelineState, frame: u64) -> (usize, u64) {
    let rate = shared.device_sample_rate.load(Ordering::Acquire).max(8000);
    resolve_span_at_frame(&tl.spans, frame, rate)
        .map(|(span, pos)| (span.slice_index, pos))
        .unwrap_or((tl.current_index, tl.last_position_us.unwrap_or_default()))
}

fn restart_slice(
    shared: &AudioShared,
    q: &mut ActiveQueue,
    index: usize,
    position_us: u64,
    resume: bool,
) -> Result<(), String> {
    shared.playing.store(false, Ordering::Release);
    shared.decoder_eof.store(false, Ordering::Release);
    trigger_audio_flush(shared);
    let slice = &q.items[index];
    let out_rate = shared.device_sample_rate.load(Ordering::Acquire).max(8000);
    let (reader, duration) = match open_slice_reader(slice, position_us, out_rate) {
        Ok(opened) => opened,
        Err(msg) => {
            q.finished_all = true;
            if let Ok(mut tl) = shared.timeline.lock() {
                tl.status = EngineStatus::Error;
                tl.last_message = Some(msg.clone());
                shared.emit_state(tl.snapshot_event());
            }
            return Err(msg);
        }
    };
    let rg = slice.rg.with_fallback(reader.replay_gain);
    let offset = duration.map_or(position_us, |d| position_us.min(d));
    q.index = index;
    q.offset_us_within_slice = offset;
    q.resampler = Some(LinearStereoResampler::new(reader.sample_rate, out_rate));
    q.reader = Some(reader);
    q.pending_pcm.clear();
    q.pending_pcm_pos = 0;
    q.produced_out_frames = 0;
    q.span_out_start = 0;
    q.span_start_pos_us = offset;
    q.span_duration_us = duration;
    q.finished_all = false;
    shared.sync_active_rg(&rg);
    let mut tl = shared.timeline.lock().map_err(|_| "timeline unavailable")?;
    tl.current_index = index;
    tl.current_item_id = Some(slice.item_id.clone());
    tl.duration_us = duration;
    tl.last_position_us = Some(offset);
    tl.last_message = None;
    tl.spans.clear();
    tl.total_out_frames = 0;
    tl.spans.push_back(DecodedSpan {
        out_start_frame: 0,
        out_end_frame: 0,
        queue_epoch: q.epoch,
        slice_index: index,
        item_id: slice.item_id.clone(),
        slice_start_pos_us: offset,
        duration_us: duration,
        rg,
    });
    tl.status = if resume { EngineStatus::Playing } else { EngineStatus::Paused };
    shared.emit_state(tl.snapshot_event());
    drop(tl);
    if resume {
        shared.playing.store(true, Ordering::Release);
        shared.wake_workers();
    }
    Ok(())
}

fn update_queue(
    shared: &AudioShared,
    active: Option<&mut ActiveQueue>,
    epoch: u32,
    items: Vec<QueueSlice>,
    current_index: usize,
) -> Result<(), String> {
    let q = active.filter(|q| q.epoch == epoch).ok_or("playback queue changed")?;
    let mut tl = shared.timeline.lock().map_err(|_| "timeline unavailable")?;
    let frame = current_audible_dac_frame(shared);
    let (old, position) = audible_cursor(shared, &tl, frame);
    let id = &q.items.get(old).ok_or("current track unavailable")?.item_id;
    let index = if items.get(current_index).is_some_and(|s| &s.item_id == id) {
        current_index
    } else {
        // A transition may have happened while the host prepared the edit.
        items.iter().position(|s| &s.item_id == id).ok_or("current track changed")?
    };
    while tl.spans.get(1).is_some_and(|s| s.out_start_frame <= frame) {
        tl.spans.pop_front();
    }
    // Reuse PCM only when every buffered span is still contiguous in the new
    // order. Repeated/wrapped tracks and a removed successor need a reseek.
    let buffered = tl.spans.len();
    let reusable = buffered > 0 && tl.spans.iter().enumerate().all(|(i, span)| {
        q.items.get(span.slice_index).is_some_and(|old| Some(old) == items.get(index + i))
    });
    let changed = tl.current_item_id.as_ref() != Some(id);
    let resume = shared.playing.load(Ordering::Acquire);
    if !reusable {
        drop(tl);
        let previous = std::mem::replace(&mut q.items, items);
        if let Err(err) = restart_slice(shared, q, index, position, resume) {
            q.items = previous;
            return Err(err);
        }
        return Ok(());
    }
    for (i, span) in tl.spans.iter_mut().enumerate() {
        span.slice_index = index + i;
    }
    if changed {
        let span = tl.spans.front().unwrap();
        shared.sync_active_rg(&span.rg);
        tl.duration_us = span.duration_us;
        tl.current_item_id = Some(id.clone());
        tl.last_position_us = Some(position);
    }
    tl.current_index = index;
    if changed {
        shared.emit_state(tl.snapshot_event());
    }
    q.items = items;
    q.index = index + buffered - 1;
    if q.reader.is_none() {
        let repeat = shared.repeat_mode.load(Ordering::Acquire);
        if repeat != REPEAT_ONE {
            q.index += 1;
            if q.index >= q.items.len() && repeat == REPEAT_ALL {
                q.index = 0;
            }
        }
        q.finished_all = q.index >= q.items.len();
        shared.decoder_eof.store(q.finished_all, Ordering::Release);
    }
    Ok(())
}

// Process the switch on the decoder's serial command channel. A pause, seek or
// new queue during a slow driver open must not inherit the old device cursor.
fn switch_output(
    shared: &AudioShared,
    active: Option<&mut ActiveQueue>,
    device_id: Option<String>,
) -> Result<(), String> {
    let previous = shared.selected_device_id.lock().map_err(|_| "device unavailable")?.clone();
    let (resume, status, cursor) = {
        let tl = shared.timeline.lock().map_err(|_| "timeline unavailable")?;
        let resume = shared.playing.swap(false, Ordering::AcqRel);
        (resume, tl.status, audible_cursor(shared, &tl, current_audible_dac_frame(shared)))
    };
    let result = shared.request_output_switch_and_wait(device_id, Duration::from_secs(2));
    if let Err(err) = &result {
        if let Err(rollback) = shared.request_output_switch_and_wait(previous, Duration::from_secs(2)) {
            let why = format!("{err}; rollback: {rollback}");
            shared.report_output_error(why.clone());
            return Err(why);
        }
    }
    if let Some(q) = active.filter(|q| !q.items.is_empty()) {
        if status != EngineStatus::Ended {
            restart_slice(shared, q, cursor.0.min(q.items.len() - 1), cursor.1, resume)?;
        } else if let Ok(mut tl) = shared.timeline.lock() {
            tl.status = EngineStatus::Ended;
            tl.last_message = None;
            shared.emit_state(tl.snapshot_event());
        }
    }
    result
}

fn handle_decoder_cmd(
    cmd: DecoderCmd,
    shared: &Arc<AudioShared>,
    active: &mut Option<ActiveQueue>,
) {
    match cmd {
        DecoderCmd::LoadQueue {
            epoch,
            items,
            start_index,
            start_position_us,
            autoplay,
        } => {
            shared.playing.store(false, Ordering::Release);
            shared.decoder_eof.store(false, Ordering::Release);
            trigger_audio_flush(shared);

            if items.is_empty() {
                *active = None;
                if let Ok(mut tl) = shared.timeline.lock() {
                    tl.queue_epoch = epoch;
                    tl.status = EngineStatus::Idle;
                    tl.current_item_id = None;
                    tl.current_index = 0;
                    tl.duration_us = None;
                    tl.last_position_us = Some(0);
                    tl.last_message = None;
                    tl.spans.clear();
                    tl.total_out_frames = 0;
                    shared.emit_state(tl.snapshot_event());
                }
                return;
            }

            if let Some(bad) = items.iter().find(|s| {
                s.item_id.is_empty()
                    || s.asset_path.is_empty()
                    || s.timebase_den == 0
                    || s.end_ticks.is_some_and(|e| e <= s.start_ticks)
            }) {
                *active = None;
                if let Ok(mut tl) = shared.timeline.lock() {
                    tl.queue_epoch = epoch;
                    tl.status = EngineStatus::Error;
                    tl.current_item_id = Some(bad.item_id.clone());
                    tl.duration_us = None;
                    tl.last_position_us = None;
                    tl.last_message = Some(format!("invalid playback slice: {}", bad.item_id));
                    tl.spans.clear();
                    tl.total_out_frames = 0;
                    shared.emit_state(tl.snapshot_event());
                }
                return;
            }

            let idx = start_index.min(items.len() - 1);
            let item = &items[idx];
            // Probe initial slice eagerly so even paused state reports exact duration & catches open errors!
            match open_slice_reader(
                item,
                start_position_us,
                shared.device_sample_rate.load(Ordering::Acquire),
            ) {
                Ok((reader, dur_us)) => {
                    let item_id = item.item_id.clone();
                    let offset = dur_us.map_or(start_position_us, |duration| {
                        start_position_us.min(duration)
                    });
                    if autoplay && shared.current_output_error().is_some() {
                        shared.request_output_retry_and_wait(Duration::from_millis(150));
                    }
                    let output_err = if autoplay {
                        shared.current_output_error()
                    } else {
                        None
                    };
                    let status = if output_err.is_some() {
                        EngineStatus::Error
                    } else if autoplay {
                        EngineStatus::Playing
                    } else {
                        EngineStatus::Paused
                    };
                    let effective_rg = item.rg.with_fallback(reader.replay_gain);
                    let out_rate = shared.device_sample_rate.load(Ordering::Acquire).max(8000);
                    let resampler = LinearStereoResampler::new(reader.sample_rate, out_rate);

                    *active = Some(ActiveQueue {
                        epoch,
                        items,
                        index: idx,
                        offset_us_within_slice: offset,
                        resampler: Some(resampler),
                        reader: Some(reader),
                        pending_pcm: Vec::new(),
                        pending_pcm_pos: 0,
                        produced_out_frames: 0,
                        span_out_start: 0,
                        span_start_pos_us: offset,
                        span_duration_us: dur_us,
                        finished_all: false,
                    });

                    shared.sync_active_rg(&effective_rg);
                    if let Ok(mut tl) = shared.timeline.lock() {
                        tl.queue_epoch = epoch;
                        tl.status = status;
                        tl.current_item_id = Some(item_id.clone());
                        tl.current_index = idx;
                        tl.duration_us = dur_us;
                        tl.last_position_us = Some(offset);
                        tl.last_message = output_err.clone();
                        tl.spans.clear();
                        tl.total_out_frames = 0;
                        tl.spans.push_back(DecodedSpan {
                            out_start_frame: 0,
                            out_end_frame: 0,
                            queue_epoch: epoch,
                            slice_index: idx,
                            item_id,
                            slice_start_pos_us: offset,
                            duration_us: dur_us,
                            rg: effective_rg,
                        });
                        shared.emit_state(tl.snapshot_event());
                    }

                    if autoplay && output_err.is_none() {
                        shared.playing.store(true, Ordering::Release);
                        shared.wake_workers();
                    }
                }
                Err(msg) => {
                    *active = None;
                    if let Ok(mut tl) = shared.timeline.lock() {
                        tl.queue_epoch = epoch;
                        tl.status = EngineStatus::Error;
                        tl.current_item_id = Some(item.item_id.clone());
                        tl.current_index = idx;
                        tl.duration_us = None;
                        tl.last_position_us = None;
                        tl.last_message = Some(msg);
                        tl.spans.clear();
                        shared.emit_state(tl.snapshot_event());
                    }
                }
            }
        }
        DecoderCmd::Play { epoch } => {
            if let Some(q) = active.as_mut() {
                if q.epoch != epoch {
                    return;
                }
                if shared.current_output_error().is_some() {
                    shared.request_output_retry_and_wait(Duration::from_millis(150));
                    if let Some(err) = shared.current_output_error() {
                        if let Ok(mut tl) = shared.timeline.lock() {
                            tl.status = EngineStatus::Error;
                            tl.last_message = Some(err);
                            shared.emit_state(tl.snapshot_event());
                        }
                        return;
                    }
                }
                let Ok(tl) = shared.timeline.lock() else { return };
                let status = tl.status;
                let cursor = audible_cursor(shared, &tl, current_audible_dac_frame(shared));
                drop(tl);
                if status == EngineStatus::Error {
                    // A reopened device may have a different sample rate.
                    let _ = restart_slice(shared, q, cursor.0.min(q.items.len() - 1), cursor.1, true);
                    return;
                }
                if status == EngineStatus::Ended {
                    // Only replay after actual playback drain (Ended), restarting cleanly from track 0.
                    q.index = 0;
                    q.offset_us_within_slice = 0;
                    q.reader = None;
                    q.resampler = None;
                    q.pending_pcm.clear();
                    q.pending_pcm_pos = 0;
                    q.produced_out_frames = 0;
                    q.finished_all = false;
                    shared.decoder_eof.store(false, Ordering::Release);
                    trigger_audio_flush(shared);
                    if let Ok(mut tl) = shared.timeline.lock() {
                        tl.spans.clear();
                        tl.total_out_frames = 0;
                        tl.current_index = 0;
                        tl.current_item_id = Some(q.items[0].item_id.clone());
                        tl.last_position_us = Some(0);
                    }
                }
                shared.playing.store(true, Ordering::Release);
                if let Ok(mut tl) = shared.timeline.lock() {
                    tl.status = EngineStatus::Playing;
                    tl.last_message = None;
                    shared.emit_state(tl.snapshot_event());
                }
                shared.wake_workers();
            }
        }
        DecoderCmd::Pause { epoch } => {
            if active.as_ref().is_some_and(|q| q.epoch != epoch) {
                return;
            }
            shared.playing.store(false, Ordering::Release);
            let out_rate = shared.device_sample_rate.load(Ordering::Acquire).max(8000);
            let dac_frame = current_audible_dac_frame(shared);
            if let Ok(mut tl) = shared.timeline.lock() {
                if let Some((span, pos_us)) = resolve_span_at_frame(&tl.spans, dac_frame, out_rate) {
                    let next_id = span.item_id.clone();
                    let next_idx = span.slice_index;
                    let next_dur = span.duration_us;
                    tl.last_position_us = Some(pos_us);
                    tl.current_item_id = Some(next_id);
                    tl.current_index = next_idx;
                    tl.duration_us = next_dur;
                }
                if tl.status == EngineStatus::Playing {
                    tl.status = EngineStatus::Paused;
                    shared.emit_state(tl.snapshot_event());
                }
            }
            shared.wake_workers();
        }
        DecoderCmd::Seek { epoch, position_us } => {
            let Some(q) = active.as_mut().filter(|q| q.epoch == epoch) else {
                return;
            };
            let Ok(tl) = shared.timeline.lock() else { return };
            let resume = shared.playing.swap(false, Ordering::AcqRel);
            let (index, _) = audible_cursor(shared, &tl, current_audible_dac_frame(shared));
            drop(tl);
            let _ = restart_slice(shared, q, index.min(q.items.len() - 1), position_us, resume);
        }
        DecoderCmd::UpdateQueue { epoch, items, current_index, ack } => {
            let _ = ack.send(update_queue(shared, active.as_mut(), epoch, items, current_index));
        }
        DecoderCmd::SwitchOutput { device_id, ack } => {
            let _ = ack.send(switch_output(shared, active.as_mut(), device_id));
        }
    }
}

#[inline]
fn current_output_clock_frame(shared: &AudioShared) -> u64 {
    let delivered = shared.dac_played_frames.load(Ordering::Acquire);
    let tail = shared.dac_tail_drain_frames.load(Ordering::Acquire);
    let latency = shared.callback_buffer_frames.load(Ordering::Relaxed) as u64;
    delivered.saturating_add(tail).saturating_sub(latency)
}

#[inline]
fn current_audible_dac_frame(shared: &AudioShared) -> u64 {
    if flush_pending(shared) {
        return 0;
    }
    let delivered = shared.dac_played_frames.load(Ordering::Acquire);
    current_output_clock_frame(shared).min(delivered)
}

#[inline]
fn has_playback_drained(shared: &AudioShared, total_out_frames: u64) -> bool {
    if !shared.decoder_eof.load(Ordering::Acquire) {
        return false;
    }
    let delivered = shared.dac_played_frames.load(Ordering::Acquire);
    let tail = shared.dac_tail_drain_frames.load(Ordering::Acquire);
    let latency = shared.callback_buffer_frames.load(Ordering::Relaxed) as u64;
    delivered >= total_out_frames
        && delivered.saturating_add(tail) >= total_out_frames.saturating_add(latency)
}

fn poll_timeline_and_ended(shared: &AudioShared) -> Option<(u32, String, u64)> {
    let Ok(mut tl) = shared.timeline.lock() else {
        return None;
    };

    if tl.status != EngineStatus::Playing || !shared.playing.load(Ordering::Acquire) || flush_pending(shared) {
        return None;
    }
    let out_rate = shared.device_sample_rate.load(Ordering::Acquire).max(8000);
    let dac_frame = current_audible_dac_frame(shared);

    if has_playback_drained(shared, tl.total_out_frames) {
        if let Some(last) = tl.spans.back().cloned() {
            tl.current_item_id = Some(last.item_id);
            tl.current_index = last.slice_index;
            tl.duration_us = last.duration_us;
        }
        shared.playing.store(false, Ordering::Release);
        tl.status = EngineStatus::Ended;
        tl.last_position_us = tl.duration_us;
        let ended_ev = tl.snapshot_event();
        shared.emit_state(ended_ev);
        return None;
    }

    // Trim already-passed spans except active/trailing spans.
    while tl.spans.len() > 1 {
        if let Some(second) = tl.spans.get(1) {
            if second.out_start_frame <= dac_frame {
                tl.spans.pop_front();
            } else {
                break;
            }
        } else {
            break;
        }
    }

    if let Some((span, pos_us)) = resolve_span_at_frame(&tl.spans, dac_frame, out_rate) {
        let changed = tl.current_item_id.as_deref() != Some(span.item_id.as_str())
            || tl.current_index != span.slice_index;
        let next_item_id = span.item_id.clone();
        let next_idx = span.slice_index;
        let next_dur = span.duration_us;
        let span_rg = span.rg;
        let epoch = span.queue_epoch;

        tl.last_position_us = Some(pos_us);
        if changed {
            shared.sync_active_rg(&span_rg);
            tl.current_item_id = Some(next_item_id.clone());
            tl.current_index = next_idx;
            tl.duration_us = next_dur;
            let transition_ev = tl.snapshot_event();
            shared.emit_state(transition_ev);
        }
        Some((epoch, next_item_id, pos_us))
    } else {
        None
    }
}

fn resolve_span_at_frame<'a>(
    spans: &'a VecDeque<DecodedSpan>,
    frame: u64,
    out_rate: u32,
) -> Option<(&'a DecodedSpan, u64)> {
    if spans.is_empty() {
        return None;
    }
    let mut chosen = spans.front()?;
    for sp in spans {
        if sp.out_start_frame <= frame {
            chosen = sp;
        } else {
            break;
        }
    }
    let rel_frames = frame.saturating_sub(chosen.out_start_frame);
    let mut pos_us = chosen
        .slice_start_pos_us
        .saturating_add(frames_to_us(rel_frames, out_rate));
    if let Some(dur) = chosen.duration_us {
        pos_us = pos_us.min(dur);
    }
    Some((chosen, pos_us))
}

// ---------------------------------------------------------------------------
// Telemetry & 48-Band FFT Worker Thread (0 Hz when paused/idle)
// ---------------------------------------------------------------------------

struct SpectralAnalyzer {
    fft: Arc<dyn rustfft::Fft<f32>>,
    window: Vec<f32>,
    edges: [f32; BAND_COUNT + 1],
    fft_buf: Vec<Complex<f32>>,
    bands_smooth: [f32; BAND_COUNT],
}

impl SpectralAnalyzer {
    fn new() -> Self {
        let mut planner = FftPlanner::<f32>::new();
        let fft = planner.plan_fft_forward(FFT_N);
        let window: Vec<f32> = (0..FFT_N)
            .map(|i| 0.5 * (1.0 - (2.0 * PI * i as f32 / (FFT_N - 1) as f32).cos()))
            .collect();

        // Exact 48 log-spaced edges mirroring RhinE theme/js/lib/audio.js:
        // edges[b] = 2^(1 + (log2(FFT_N/2) - 1) * b / 48)
        let mut edges = [0.0f32; BAND_COUNT + 1];
        let lo = 1.0f32;
        let hi = ((FFT_N / 2) as f32).log2();
        for (b, edge) in edges.iter_mut().enumerate() {
            let exp = lo + (hi - lo) * (b as f32 / BAND_COUNT as f32);
            *edge = 2.0f32.powf(exp);
        }

        Self {
            fft,
            window,
            edges,
            fft_buf: vec![Complex { re: 0.0, im: 0.0 }; FFT_N],
            bands_smooth: [0.0; BAND_COUNT],
        }
    }

    fn analyze(
        &mut self,
        stereo_window: &[f32],
        include_scope: bool,
    ) -> (Vec<f32>, f32, f32, f32, f32, Option<Vec<f32>>) {
        let mut peak = 0.0f32;
        let mut sum_sq = 0.0f32;
        let mut sum_l2 = 0.0f32;
        let mut sum_r2 = 0.0f32;
        let mut sum_lr = 0.0f32;

        for i in 0..FFT_N {
            let l = stereo_window[i * 2];
            let r = stereo_window[i * 2 + 1];
            let mono = 0.5 * (l + r);
            peak = peak.max(l.abs()).max(r.abs());
            sum_sq += mono * mono;
            sum_l2 += l * l;
            sum_r2 += r * r;
            sum_lr += l * r;
            self.fft_buf[i] = Complex {
                re: mono * self.window[i],
                im: 0.0,
            };
        }

        let rms_lin = (sum_sq / FFT_N as f32).sqrt().clamp(0.0, 1.0);
        let peak_clamped = peak.clamp(0.0, 1.0);
        let denom = (sum_l2 * sum_r2).sqrt();
        let correlation = if denom > 1e-12 {
            (sum_lr / denom).clamp(-1.0, 1.0)
        } else {
            0.0
        };

        self.fft.process(&mut self.fft_buf);

        let inv_n = 1.0 / (FFT_N as f32 * 0.5);
        let mut raw_bands = Vec::with_capacity(BAND_COUNT);
        for b in 0..BAND_COUNT {
            let k0 = (self.edges[b].floor() as usize).clamp(1, FFT_N / 2 - 1);
            let k1 = (self.edges[b + 1].ceil() as usize).clamp(k0 + 1, FFT_N / 2);
            let mut max_mag = 0.0f32;
            for k in k0..k1 {
                let c = self.fft_buf[k];
                let mag = (c.re * c.re + c.im * c.im).sqrt() * inv_n;
                if mag > max_mag {
                    max_mag = mag;
                }
            }
            let db = 20.0 * (max_mag + 1e-6).log10();
            let norm = ((db + 66.0) / 60.0).clamp(0.0, 1.0);
            let prev = self.bands_smooth[b];
            let sm = if norm > prev {
                prev + (norm - prev) * 0.65
            } else {
                prev * 0.78 + norm * 0.22
            };
            self.bands_smooth[b] = sm;
            raw_bands.push(sm);
        }

        let bass = (raw_bands[..8].iter().sum::<f32>() / 8.0).clamp(0.0, 1.0);

        let scope = if include_scope {
            let mut out = Vec::with_capacity(SCOPE_POINTS * 2);
            let step = FFT_N / SCOPE_POINTS;
            for i in 0..SCOPE_POINTS {
                let idx = (i * step) * 2;
                out.push(stereo_window[idx]);
                out.push(stereo_window[idx + 1]);
            }
            Some(out)
        } else {
            None
        };

        // RMS normalized in [0,1] matching 48dB perceptual floor if audible, 0 on silence.
        let rms = if rms_lin > 1e-6 {
            let rms_db = 20.0 * rms_lin.log10();
            ((rms_db + 48.0) / 48.0).clamp(0.0, 1.0)
        } else {
            0.0
        };

        (raw_bands, peak_clamped, rms, correlation, bass, scope)
    }
}

fn spawn_telemetry_worker(shared: Arc<AudioShared>, mut tap_cons: HeapCons<f32>) {
    thread::Builder::new()
        .name("rhine-p02-telemetry".into())
        .spawn(move || {
            let mut analyzer = SpectralAnalyzer::new();
            let mut rolling = vec![0.0f32; FFT_N * 2];
            let mut tap_scratch = vec![0.0f32; 4096];
            let mut last_flush_seen = shared.flush_req_gen.load(Ordering::Acquire);

            loop {
                let cur_flush = shared.flush_req_gen.load(Ordering::Acquire);
                if cur_flush != last_flush_seen {
                    tap_cons.clear();
                    rolling.fill(0.0);
                    last_flush_seen = cur_flush;
                }

                if !shared.playing.load(Ordering::Acquire) {
                    let Ok(guard) = shared.play_notify.0.lock() else {
                        thread::sleep(Duration::from_millis(16));
                        continue;
                    };
                    if !shared.playing.load(Ordering::Acquire) {
                        drop(shared.play_notify.1.wait(guard));
                    }
                    continue;
                }

                let frame_info = poll_timeline_and_ended(&shared);
                let has_sub = shared.has_frame_subscriber();

                // Drain DAC tap samples into fixed rolling window only when emitting frames (or flush stale tail).
                if has_sub {
                    let rlen = rolling.len();
                    loop {
                        let n = tap_cons.pop_slice(&mut tap_scratch);
                        if n == 0 {
                            break;
                        }
                        let usable = (n / 2) * 2;
                        if usable >= rlen {
                            rolling.copy_from_slice(&tap_scratch[usable - rlen..usable]);
                        } else if usable > 0 {
                            rolling.copy_within(usable.., 0);
                            let tail = rlen - usable;
                            rolling[tail..].copy_from_slice(&tap_scratch[..usable]);
                        }
                    }

                    if let Some((queue_epoch, current_item_id, presentation_time_us)) = frame_info {
                        let include_scope = shared.oscilloscope_enabled.load(Ordering::Acquire);
                        let (bands, peak, rms, correlation, bass, scope) =
                            analyzer.analyze(&rolling, include_scope);
                        shared.emit_frame(AudioTelemetryFrame {
                            queue_epoch,
                            current_item_id,
                            presentation_time_us,
                            bands,
                            peak,
                            rms,
                            correlation,
                            bass,
                            scope,
                        });
                    }
                } else {
                    tap_cons.clear();
                }

                thread::sleep(Duration::from_millis(16));
            }
        })
        .expect("spawn telemetry thread");
}

// ---------------------------------------------------------------------------
// P02 Deterministic Lossless WAV/CUE Test Fixture Generator
// ---------------------------------------------------------------------------

#[cfg(not(feature = "stage1"))]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DemoTrackEntry {
    pub slice: PlaybackSlice,
    pub archive_no: String,
    pub track_no: u32,
    pub title: String,
    pub subtitle: String,
    pub note: String,
}

#[cfg(not(feature = "stage1"))]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DemoSuitePayload {
    pub wav_path: String,
    pub cue_text: String,
    pub tracks: Vec<DemoTrackEntry>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct P02Diagnostics {
    pub backend: String,
    pub device_name: String,
    pub sample_rate: u32,
    pub channels: u32,
    pub callback_buffer_frames: u32,
    pub estimated_latency_us: u64,
    pub underrun_count: u64,
    pub ring_fill_ratio: f32,
    pub queue_epoch: u32,
}

#[cfg(not(feature = "stage1"))]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbedAudioFile {
    pub path: String,
    pub sample_rate: u32,
    pub total_frames: Option<u64>,
    pub duration_us: Option<u64>,
}

#[cfg(any(test, not(feature = "stage1")))]
fn generate_cue_master_wav(dest: &Path) -> Result<(), String> {
    const SR: u32 = 44_100;
    const TOTAL_FRAMES: usize = SR as usize * 12; // 12 seconds -> ticks 0..301, 301..602, 602..900
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("mkdir failed: {e}"))?;
    }

    let expected_size = 44 + (TOTAL_FRAMES as u64) * 4;
    if let Ok(meta) = fs::metadata(dest) {
        if meta.len() == expected_size {
            return Ok(());
        }
    }

    let tmp_path = dest.with_extension("wav.tmp");
    let file = File::create(&tmp_path).map_err(|e| format!("create wav failed: {e}"))?;
    let mut w = BufWriter::new(file);

    let data_bytes: u32 = (TOTAL_FRAMES * 4) as u32;
    let riff_size: u32 = 36 + data_bytes;

    w.write_all(b"RIFF").map_err(|e| e.to_string())?;
    w.write_all(&riff_size.to_le_bytes()).map_err(|e| e.to_string())?;
    w.write_all(b"WAVE").map_err(|e| e.to_string())?;
    w.write_all(b"fmt ").map_err(|e| e.to_string())?;
    w.write_all(&16u32.to_le_bytes()).map_err(|e| e.to_string())?;
    w.write_all(&1u16.to_le_bytes()).map_err(|e| e.to_string())?; // PCM
    w.write_all(&2u16.to_le_bytes()).map_err(|e| e.to_string())?; // Stereo
    w.write_all(&SR.to_le_bytes()).map_err(|e| e.to_string())?;
    w.write_all(&(SR * 4).to_le_bytes()).map_err(|e| e.to_string())?;
    w.write_all(&4u16.to_le_bytes()).map_err(|e| e.to_string())?;
    w.write_all(&16u16.to_le_bytes()).map_err(|e| e.to_string())?;
    w.write_all(b"data").map_err(|e| e.to_string())?;
    w.write_all(&data_bytes.to_le_bytes()).map_err(|e| e.to_string())?;

    // Track 1 (0..4.0133s): phase-continuous 110Hz/220Hz drone + 55Hz kick surges
    // Track 2 (4.0133..8.0267s): continuous phase bridge across tick 301 + rotating stereo goniometer sweep
    // Track 3 (8.0267..12.0s): continuous bridge across tick 602 + crisp upper-band chimes
    for n in 0..TOTAL_FRAMES {
        let t = n as f32 / SR as f32;
        let master_env = (t / 0.04).min(1.0) * (((12.0 - t) / 0.06).clamp(0.0, 1.0));

        // Continuous global carrier guarantees ZERO click across CUE boundary!
        let bass_drone = 0.28 * (2.0 * PI * 110.0 * t).sin() + 0.14 * (2.0 * PI * 220.0 * t).sin();

        // Rhythmic sub-bass kick bursts every 0.5s (peaks bass FFT bands & ring pulses)
        let beat_phase = (t * 2.0) % 1.0;
        let kick_env = (-beat_phase * 11.0).exp();
        let kick_freq = 52.0 + 48.0 * (-beat_phase * 18.0).exp();
        let kick = 0.36 * kick_env * (2.0 * PI * kick_freq * t).sin();

        // Stereo harmonic field that rotates phase in Movement II (between t=4.0133 and t=8.0267)
        let pan_env = if (4.0..=8.1).contains(&t) {
            ((t - 4.0) * 1.6).sin()
        } else {
            0.0
        };
        let chord_l = 0.16 * (2.0 * PI * (330.0 + 18.0 * pan_env) * t).sin()
            + 0.10 * (2.0 * PI * 495.0 * t).sin();
        let chord_r = 0.16 * (2.0 * PI * (330.0 - 18.0 * pan_env) * t).sin()
            + 0.10 * (2.0 * PI * 660.0 * t).sin();

        // High-frequency shimmer envelope in Movement III (t > 8.0s)
        let shimmer_mix = ((t - 7.8) / 0.4).clamp(0.0, 1.0);
        let shimmer_pulse = (-((t * 4.0) % 1.0) * 9.0).exp();
        let chime_l = shimmer_mix * shimmer_pulse * 0.22 * (2.0 * PI * 2640.0 * t).sin();
        let chime_r = shimmer_mix * shimmer_pulse * 0.22 * (2.0 * PI * 3520.0 * t).sin();

        let l = (bass_drone + kick + chord_l + chime_l) * master_env;
        let r = (bass_drone + kick + chord_r + chime_r) * master_env;

        let l_i16 = f32_to_i16(l);
        let r_i16 = f32_to_i16(r);
        w.write_all(&l_i16.to_le_bytes()).map_err(|e| e.to_string())?;
        w.write_all(&r_i16.to_le_bytes()).map_err(|e| e.to_string())?;
    }

    w.flush().map_err(|e| e.to_string())?;
    drop(w);
    fs::rename(&tmp_path, dest).map_err(|e| format!("rename wav failed: {e}"))?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Tauri Command Handlers
// ---------------------------------------------------------------------------

#[tauri::command]
fn audio_load_queue(
    engine: State<'_, P02AudioEngine>,
    items: Vec<PlaybackSlice>,
    start_index: usize,
    start_position_us: Option<u64>,
    autoplay: bool,
) -> Result<u32, String> {
    for slice in &items {
        if !slice.is_valid() {
            return Err(format!("invalid playback slice: {}", slice.item_id));
        }
        validate_regular_local_file(&slice.asset_path)?;
        #[cfg(feature = "stage1")]
        if !engine.is_authorized_audio_path(&slice.asset_path) {
            return Err(format!("unauthorized audio path: {}", slice.asset_path));
        }
    }
    let epoch = engine.epoch_counter.fetch_add(1, Ordering::AcqRel) + 1;
    let internal: Vec<QueueSlice> = items.iter().map(QueueSlice::from).collect();
    engine
        .cmd_tx
        .send(DecoderCmd::LoadQueue {
            epoch,
            items: internal,
            start_index,
            start_position_us: start_position_us.unwrap_or_default(),
            autoplay,
        })
        .map_err(|_| "audio worker channel disconnected".to_string())?;
    Ok(epoch)
}

#[tauri::command]
fn audio_play(engine: State<'_, P02AudioEngine>) -> Result<(), String> {
    let epoch = engine.epoch_counter.load(Ordering::Acquire);
    engine
        .cmd_tx
        .send(DecoderCmd::Play { epoch })
        .map_err(|_| "audio worker channel disconnected".to_string())
}

#[tauri::command]
fn audio_pause(engine: State<'_, P02AudioEngine>) -> Result<(), String> {
    let epoch = engine.epoch_counter.load(Ordering::Acquire);
    engine
        .cmd_tx
        .send(DecoderCmd::Pause { epoch })
        .map_err(|_| "audio worker channel disconnected".to_string())
}

#[tauri::command]
fn audio_seek(engine: State<'_, P02AudioEngine>, position_us: u64) -> Result<(), String> {
    let epoch = engine.epoch_counter.load(Ordering::Acquire);
    engine
        .cmd_tx
        .send(DecoderCmd::Seek { epoch, position_us })
        .map_err(|_| "audio worker channel disconnected".to_string())
}

#[tauri::command]
fn audio_set_oscilloscope(engine: State<'_, P02AudioEngine>, enabled: bool) {
    engine
        .shared
        .oscilloscope_enabled
        .store(enabled, Ordering::Release);
}

#[tauri::command]
fn audio_set_volume(engine: State<'_, P02AudioEngine>, volume: f32) {
    let clamped = if volume.is_finite() {
        volume.clamp(0.0, 1.0)
    } else {
        1.0
    };
    engine
        .shared
        .volume_bits
        .store(clamped.to_bits(), Ordering::Release);
}

#[tauri::command]
fn audio_set_muted(engine: State<'_, P02AudioEngine>, muted: bool) {
    engine.shared.muted.store(muted, Ordering::Release);
}

#[tauri::command]
fn audio_set_eq(engine: State<'_, P02AudioEngine>, enabled: bool, bands_db: Vec<f32>) {
    for (i, slot) in engine.shared.eq_gains_bits.iter().enumerate() {
        let g = bands_db
            .get(i)
            .copied()
            .filter(|v| v.is_finite())
            .unwrap_or(0.0)
            .clamp(-12.0, 12.0);
        slot.store(g.to_bits(), Ordering::Release);
    }
    engine.shared.eq_enabled.store(enabled, Ordering::Release);
    engine.shared.eq_gen.fetch_add(1, Ordering::AcqRel);
}

#[tauri::command]
fn audio_subscribe(
    engine: State<'_, P02AudioEngine>,
    frames: Channel<AudioTelemetryFrame>,
    states: Channel<AudioStateEvent>,
) {
    if let Ok(mut guard) = engine.shared.subs.lock() {
        guard.frames = Some(frames);
        guard.states = Some(states);
    }

    let snapshot = if let Ok(tl) = engine.shared.timeline.lock() {
        Some(tl.snapshot_event())
    } else {
        None
    };

    if let Some(ev) = snapshot {
        engine.shared.emit_state(ev);
    }
}

#[cfg(not(feature = "stage1"))]
#[tauri::command]
fn p02_prepare_demo_suite() -> Result<DemoSuitePayload, String> {
    let dir = std::env::temp_dir().join("rhine-p02");
    let wav_path = dir.join("rhine_p02_cue_master.wav");
    generate_cue_master_wav(&wav_path)?;

    let wav_str = wav_path.to_string_lossy().to_string();
    let cue_text = format!(
        "REM GENRE Electronic / Calibration\n\
         REM DATE 2026\n\
         PERFORMER \"RHINE LABORATORY · ACOUSTIC BENCH\"\n\
         TITLE \"SPECIMEN CUE-04 // MOBIUS SIGNAL MASTER\"\n\
         FILE \"{}\" WAVE\n\
           TRACK 01 AUDIO\n\
             TITLE \"I. SUB-CARRIER PULSE (PHASE LOCK)\"\n\
             INDEX 01 00:00:00\n\
           TRACK 02 AUDIO\n\
             TITLE \"II. AZIMUTH ROTATION (MID/SIDE SWEEP)\"\n\
             INDEX 01 00:04:01\n\
           TRACK 03 AUDIO\n\
             TITLE \"III. HARMONIC APERTURE (UPPER BANDS)\"\n\
             INDEX 01 00:08:02\n",
        wav_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("rhine_p02_cue_master.wav")
    );
    let cue_path = dir.join("rhine_p02_cue_master.cue");
    let _ = fs::write(&cue_path, &cue_text);

    Ok(DemoSuitePayload {
        wav_path: wav_str.clone(),
        cue_text,
        tracks: vec![
            DemoTrackEntry {
                slice: PlaybackSlice {
                    item_id: "cue-01".into(),
                    asset_path: wav_str.clone(),
                    start_ticks: 0,
                    end_ticks: Some(301),
                    timebase_den: 75,
                    ..Default::default()
                },
                archive_no: "SIG-01".into(),
                track_no: 1,
                title: "I. SUB-CARRIER PULSE".into(),
                subtitle: "PHASE-LOCKED BASS TRANSIENTS".into(),
                note: "CD FRAME [0..301) · ENDS AT 4013.333ms".into(),
            },
            DemoTrackEntry {
                slice: PlaybackSlice {
                    item_id: "cue-02".into(),
                    asset_path: wav_str.clone(),
                    start_ticks: 301,
                    end_ticks: Some(602),
                    timebase_den: 75,
                    ..Default::default()
                },
                archive_no: "SIG-02".into(),
                track_no: 2,
                title: "II. AZIMUTH ROTATION".into(),
                subtitle: "GAPLESS MID/SIDE PHASE FIELD".into(),
                note: "CD FRAME [301..602) · NON-INTEGER MS BOUNDARY".into(),
            },
            DemoTrackEntry {
                slice: PlaybackSlice {
                    item_id: "cue-03".into(),
                    asset_path: wav_str,
                    start_ticks: 602,
                    end_ticks: None,
                    timebase_den: 75,
                    ..Default::default()
                },
                archive_no: "SIG-03".into(),
                track_no: 3,
                title: "III. HARMONIC APERTURE".into(),
                subtitle: "UPPER SPECTRAL SHIMMER".into(),
                note: "CD FRAME [602..END) · SAME FORMAT READER".into(),
            },
        ],
    })
}

#[tauri::command]
fn p02_diagnostics(engine: State<'_, P02AudioEngine>) -> P02Diagnostics {
    let s = &engine.shared;
    let rate = s.device_sample_rate.load(Ordering::Acquire).max(1);
    let cb = s.callback_buffer_frames.load(Ordering::Acquire);
    let cap = s.ring_capacity_samples.load(Ordering::Acquire).max(1);
    let occ = s.ring_occupied_samples.load(Ordering::Acquire);
    let epoch = s
        .timeline
        .lock()
        .map(|t| t.queue_epoch)
        .unwrap_or_default();
    let device_name = s
        .device_name
        .lock()
        .map(|d| d.clone())
        .unwrap_or_else(|_| "Unknown".into());

    P02Diagnostics {
        backend: "RUST · CPAL + SYMPHONIA + RINGBUF".into(),
        device_name,
        sample_rate: rate,
        channels: s.device_channels.load(Ordering::Acquire),
        callback_buffer_frames: cb,
        estimated_latency_us: frames_to_us(cb as u64, rate),
        underrun_count: s.underrun_count.load(Ordering::Acquire),
        ring_fill_ratio: (occ as f32 / cap as f32).clamp(0.0, 1.0),
        queue_epoch: epoch,
    }
}

#[cfg(not(feature = "stage1"))]
#[tauri::command]
fn p02_read_text_file(path: String) -> Result<String, String> {
    let p = validate_regular_local_file(&path)?;
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    if ext != "cue" && ext != "txt" {
        return Err("only .cue or .txt sidecars can be read as text".into());
    }
    const MAX_BYTES: u64 = 512 * 1024;
    let file = File::open(&p).map_err(|e| format!("open failed: {e}"))?;
    let mut buf = Vec::new();
    file.take(MAX_BYTES + 1)
        .read_to_end(&mut buf)
        .map_err(|e| format!("read failed: {e}"))?;
    if buf.len() as u64 > MAX_BYTES {
        return Err("text file exceeds 512 KB limit".into());
    }
    String::from_utf8(buf).map_err(|e| format!("utf8 decode failed: {e}"))
}

#[cfg(not(feature = "stage1"))]
#[tauri::command]
fn p02_probe_audio_files(paths: Vec<String>) -> Result<Vec<ProbedAudioFile>, String> {
    let mut out = Vec::with_capacity(paths.len());
    for path in paths {
        let reader = OpenAudioReader::open(&path, 0)?;
        let duration_us = reader
            .total_src_frames
            .map(|f| frames_to_us(f, reader.sample_rate));
        out.push(ProbedAudioFile {
            path,
            sample_rate: reader.sample_rate,
            total_frames: reader.total_src_frames,
            duration_us,
        });
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// Route 3: Whole-Track Waveform Extraction & Track Lyrics Loader
// ---------------------------------------------------------------------------

fn waveform_cache_key(slice: &QueueSlice, bins: usize) -> WaveformCacheKey {
    (
        slice.asset_path.clone(),
        slice.start_ticks,
        slice.end_ticks,
        slice.timebase_den,
        bins,
    )
}

fn finalize_waveform_bins(
    item_id: String,
    peaks: Vec<f32>,
    sum_sq: Vec<f64>,
    counts: Vec<u64>,
    max_peak: f32,
    duration_us: Option<u64>,
) -> AudioWaveformPayload {
    let bins = peaks.len();
    let norm = if max_peak > 1e-4 { 1.0 / max_peak } else { 1.0 };
    let mut norm_peaks = Vec::with_capacity(bins);
    let mut norm_rms = Vec::with_capacity(bins);
    for i in 0..bins {
        let p = (peaks[i] * norm).clamp(0.0, 1.0);
        let raw_rms = if counts[i] > 0 {
            ((sum_sq[i] / counts[i] as f64).sqrt()) as f32
        } else {
            0.0
        };
        let r = (raw_rms * norm).clamp(0.0, p);
        norm_peaks.push(p);
        norm_rms.push(r);
    }
    AudioWaveformPayload {
        item_id,
        bins,
        peaks: norm_peaks,
        rms: norm_rms,
        duration_us,
    }
}

fn extract_waveform_peaks(slice: &QueueSlice, bins: usize) -> Result<AudioWaveformPayload, String> {
    let bins = bins.clamp(32, 512);
    let mut reader = OpenAudioReader::open(&slice.asset_path, 0)?;
    let sr = reader.sample_rate;
    let total_src_frames = reader.total_src_frames;
    let duration_us = slice_duration_us(slice, Some(sr), total_src_frames);

    let start_frame = ticks_to_frames(slice.start_ticks, slice.timebase_den, sr);
    let end_frame = slice
        .end_ticks
        .map(|e| ticks_to_frames(e, slice.timebase_den, sr));
    let known_end = end_frame.or(total_src_frames);
    let known_span_frames = known_end.map(|e| e.saturating_sub(start_frame)).unwrap_or(0);

    if start_frame > 0 {
        drop(reader);
        reader = OpenAudioReader::open(&slice.asset_path, start_frame)?;
    }

    if known_span_frames > 0 {
        let mut peaks = vec![0.0f32; bins];
        let mut sum_sq = vec![0.0f64; bins];
        let mut counts = vec![0u64; bins];
        let mut max_peak = 0.0f32;

        let frames_per_bin = (known_span_frames as f64 / bins as f64).max(1.0);
        let stride = ((frames_per_bin / 64.0) as usize).clamp(1, 32);
        let mut buf = Vec::with_capacity(8192);

        loop {
            let pos_before = reader.cur_src_frame.saturating_sub(start_frame);
            let n_frames = reader.read_src_stereo(end_frame, &mut buf)?;
            if n_frames == 0 {
                break;
            }
            let mut f = 0usize;
            while f < n_frames {
                let rel_frame = pos_before + f as u64;
                if rel_frame >= known_span_frames {
                    break;
                }
                let bin = (((rel_frame as u128 * bins as u128) / known_span_frames as u128) as usize)
                    .min(bins - 1);
                let l = buf[f * 2];
                let r = buf[f * 2 + 1];
                let amp = l.abs().max(r.abs());
                let mono = 0.5 * (l + r);
                if amp > peaks[bin] {
                    peaks[bin] = amp;
                }
                if amp > max_peak {
                    max_peak = amp;
                }
                sum_sq[bin] += (mono as f64) * (mono as f64);
                counts[bin] += 1;
                f += stride;
            }
        }

        return Ok(finalize_waveform_bins(
            slice.item_id.clone(),
            peaks,
            sum_sq,
            counts,
            max_peak,
            duration_us,
        ));
    }

    // Unknown-length fallback (e.g. headerless VBR stream with end_ticks = None).
    const CHUNK_FRAMES: usize = 2048;
    const MAX_UNKNOWN_CHUNKS: usize = 32_768;
    let mut chunk_peaks: Vec<f32> = Vec::new();
    let mut chunk_rms: Vec<f32> = Vec::new();
    let mut cur_peak = 0.0f32;
    let mut cur_sq = 0.0f64;
    let mut cur_n = 0usize;
    let mut max_peak = 0.0f32;
    let mut total_decoded_frames = 0u64;
    let mut buf = Vec::with_capacity(8192);

    'unknown_loop: loop {
        let n_frames = reader.read_src_stereo(end_frame, &mut buf)?;
        if n_frames == 0 {
            break;
        }
        total_decoded_frames += n_frames as u64;
        for f in 0..n_frames {
            let l = buf[f * 2];
            let r = buf[f * 2 + 1];
            let amp = l.abs().max(r.abs());
            let mono = 0.5 * (l + r);
            if amp > cur_peak {
                cur_peak = amp;
            }
            if amp > max_peak {
                max_peak = amp;
            }
            cur_sq += (mono as f64) * (mono as f64);
            cur_n += 1;
            if cur_n >= CHUNK_FRAMES {
                chunk_peaks.push(cur_peak);
                chunk_rms.push(((cur_sq / cur_n as f64).sqrt()) as f32);
                cur_peak = 0.0;
                cur_sq = 0.0;
                cur_n = 0;
                if chunk_peaks.len() >= MAX_UNKNOWN_CHUNKS {
                    break 'unknown_loop;
                }
            }
        }
    }
    if cur_n > 0 {
        chunk_peaks.push(cur_peak);
        chunk_rms.push(((cur_sq / cur_n as f64).sqrt()) as f32);
    }

    let mut peaks = vec![0.0f32; bins];
    let mut sum_sq = vec![0.0f64; bins];
    let mut counts = vec![0u64; bins];
    if !chunk_peaks.is_empty() {
        for (c_idx, &cp) in chunk_peaks.iter().enumerate() {
            let bin = (c_idx * bins / chunk_peaks.len()).min(bins - 1);
            if cp > peaks[bin] {
                peaks[bin] = cp;
            }
            let r = chunk_rms[c_idx] as f64;
            sum_sq[bin] += r * r;
            counts[bin] += 1;
        }
    }

    let resolved_dur = duration_us.or_else(|| Some(frames_to_us(total_decoded_frames, sr)));
    Ok(finalize_waveform_bins(
        slice.item_id.clone(),
        peaks,
        sum_sq,
        counts,
        max_peak,
        resolved_dur,
    ))
}

fn decode_lyrics_bytes(bytes: &[u8]) -> String {
    crate::text_decode::decode_text_bytes(bytes)
}

fn is_lyrics_tag_key(key: &str) -> bool {
    matches!(
        key.trim().to_ascii_uppercase().as_str(),
        "LYRICS"
            | "SYNCEDLYRICS"
            | "UNSYNCEDLYRICS"
            | "USLT"
            | "SYLT"
            | "©LYR"
            | "LYRIC"
            | "UNSYNCED LYRICS"
    )
}

fn find_lyrics_in_revision(rev: &MetadataRevision) -> Option<String> {
    for tag in rev.tags() {
        let is_lyrics_tag =
            tag.std_key == Some(StandardTagKey::Lyrics) || is_lyrics_tag_key(&tag.key);
        if is_lyrics_tag {
            let val = tag.value.to_string();
            if !val.trim().is_empty() {
                return Some(val);
            }
        }
    }
    None
}

fn parse_vorbis_comment_lyrics(block: &[u8]) -> Option<String> {
    if block.len() < 8 {
        return None;
    }
    let vendor_len = u32::from_le_bytes(block.get(0..4)?.try_into().ok()?) as usize;
    let list_off = 4usize.checked_add(vendor_len)?;
    let count = u32::from_le_bytes(block.get(list_off..list_off.checked_add(4)?)?.try_into().ok()?)
        as usize;
    let mut off = list_off + 4;
    let mut unsynced_fallback: Option<String> = None;
    for _ in 0..count.min(4096) {
        let len = u32::from_le_bytes(block.get(off..off.checked_add(4)?)?.try_into().ok()?) as usize;
        off += 4;
        let end = off.checked_add(len)?;
        let raw = block.get(off..end)?;
        off = end;
        let Ok(entry) = std::str::from_utf8(raw) else {
            continue;
        };
        if let Some((k, v)) = entry.split_once('=') {
            if is_lyrics_tag_key(k) && !v.trim().is_empty() {
                let key_u = k.trim().to_ascii_uppercase();
                if key_u == "SYNCEDLYRICS" || key_u == "LYRICS" {
                    return Some(v.to_string());
                }
                if unsynced_fallback.is_none() {
                    unsynced_fallback = Some(v.to_string());
                }
            }
        }
    }
    unsynced_fallback
}

fn extract_flac_vorbis_lyrics(audio_path: &Path) -> (bool, Option<String>) {
    use std::io::Seek;
    use std::io::SeekFrom;
    let Ok(mut file) = File::open(audio_path) else {
        return (false, None);
    };
    let mut magic = [0u8; 4];
    if file.read_exact(&mut magic).is_err() || &magic != b"fLaC" {
        return (false, None);
    }
    loop {
        let mut hdr = [0u8; 4];
        if file.read_exact(&mut hdr).is_err() {
            break;
        }
        let is_last = (hdr[0] & 0x80) != 0;
        let block_type = hdr[0] & 0x7F;
        let block_len = ((hdr[1] as usize) << 16) | ((hdr[2] as usize) << 8) | (hdr[3] as usize);
        if block_type == 4 && block_len <= 2 * 1024 * 1024 {
            let mut buf = vec![0u8; block_len];
            if file.read_exact(&mut buf).is_err() {
                break;
            }
            if let Some(text) = parse_vorbis_comment_lyrics(&buf) {
                return (true, Some(text));
            }
        } else if file.seek(SeekFrom::Current(block_len as i64)).is_err() {
            break;
        }
        if is_last {
            break;
        }
    }
    (true, None)
}

fn extract_track_lyrics(slice: &QueueSlice) -> AudioLyricsPayload {
    let audio_path = Path::new(&slice.asset_path);

    // 1. Check sidecar .lrc only for whole-file tracks (avoid applying a whole-disc LRC to a CUE slice).
    if slice.start_ticks == 0 && slice.end_ticks.is_none() {
        const MAX_LRC_BYTES: u64 = 1024 * 1024;
        for ext in ["lrc", "LRC"] {
            let lrc_path = audio_path.with_extension(ext);
            if let Some(lrc_str) = lrc_path.to_str() {
                if validate_regular_local_file(lrc_str).is_err() {
                    continue;
                }
            }
            if let Ok(file) = File::open(&lrc_path) {
                let mut bytes = Vec::new();
                if file
                    .take(MAX_LRC_BYTES + 1)
                    .read_to_end(&mut bytes)
                    .is_ok()
                    && (bytes.len() as u64) <= MAX_LRC_BYTES
                {
                    let text = decode_lyrics_bytes(&bytes);
                    if !text.trim().is_empty() {
                        return AudioLyricsPayload {
                            item_id: slice.item_id.clone(),
                            source: "sidecar".into(),
                            raw_text: Some(text),
                            file_name: lrc_path
                                .file_name()
                                .and_then(|s| s.to_str())
                                .map(|s| s.to_string()),
                        };
                    }
                }
            }
        }
    }

    // 2. Fast-path FLAC VORBIS_COMMENT block (avoids frame probing when scanning FLAC tags).
    let is_flac = audio_path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("flac"));
    let mut parsed_valid_flac = false;
    if is_flac {
        let (valid_flac, found) = extract_flac_vorbis_lyrics(audio_path);
        parsed_valid_flac = valid_flac;
        if let Some(text) = found {
            return AudioLyricsPayload {
                item_id: slice.item_id.clone(),
                source: "embedded".into(),
                raw_text: Some(text),
                file_name: None,
            };
        }
    }

    if parsed_valid_flac {
        return AudioLyricsPayload {
            item_id: slice.item_id.clone(),
            source: "none".into(),
            raw_text: None,
            file_name: None,
        };
    }

    // 3. Check embedded tags via Symphonia (OGG, MP3 USLT/SYLT, M4A ©lyr, FLAC fallback).
    if let Ok(file) = File::open(audio_path) {
        let mss = MediaSourceStream::new(Box::new(file), Default::default());
        let mut hint = Hint::new();
        if let Some(ext) = audio_path.extension().and_then(|s| s.to_str()) {
            hint.with_extension(&ext.to_ascii_lowercase());
        }
        if let Ok(mut probed) = symphonia::default::get_probe().format(
            &hint,
            mss,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        ) {
            if let Some(rev) = probed.metadata.get().and_then(|m| m.current().cloned()) {
                if let Some(text) = find_lyrics_in_revision(&rev) {
                    return AudioLyricsPayload {
                        item_id: slice.item_id.clone(),
                        source: "embedded".into(),
                        raw_text: Some(text),
                        file_name: None,
                    };
                }
            }
            let _ = probed.format.metadata().skip_to_latest();
            if let Some(rev) = probed.format.metadata().current() {
                if let Some(text) = find_lyrics_in_revision(rev) {
                    return AudioLyricsPayload {
                        item_id: slice.item_id.clone(),
                        source: "embedded".into(),
                        raw_text: Some(text),
                        file_name: None,
                    };
                }
            }
        }
    }

    AudioLyricsPayload {
        item_id: slice.item_id.clone(),
        source: "none".into(),
        raw_text: None,
        file_name: None,
    }
}

#[tauri::command]
async fn audio_list_output_devices(
    engine: State<'_, P02AudioEngine>,
) -> Result<AudioOutputDevicesPayload, String> {
    let shared = Arc::clone(&engine.shared);
    tauri::async_runtime::spawn_blocking(move || build_output_devices_payload(&shared))
        .await
        .map_err(|e| format!("output device query panicked: {e}"))
}

#[tauri::command]
async fn audio_set_output_device(
    engine: State<'_, P02AudioEngine>,
    device_id: Option<String>,
) -> Result<AudioOutputDevicesPayload, String> {
    let shared = Arc::clone(&engine.shared);
    let cmd_tx = engine.cmd_tx.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let normalized = device_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        if let Some(ref target_id) = normalized {
            let host = cpal::default_host();
            let dev = find_output_device_by_id(&host, target_id)
                .ok_or_else(|| format!("audio output device is no longer available: {target_id}"))?;
            dev.default_output_config()
                .map_err(|e| format!("audio output device config unavailable ({target_id}): {e}"))?;
        }

        let (ack_tx, ack_rx) = mpsc::channel();
        cmd_tx.send(DecoderCmd::SwitchOutput { device_id: normalized, ack: ack_tx })
            .map_err(|_| "audio worker channel disconnected".to_string())?;
        ack_rx.recv_timeout(Duration::from_secs(8))
            .map_err(|e| format!("audio output change not confirmed: {e}"))??;
        Ok(build_output_devices_payload(&shared))
    })
    .await
    .map_err(|e| format!("output device switch panicked: {e}"))?
}

#[tauri::command]
async fn audio_get_waveform(
    engine: State<'_, P02AudioEngine>,
    slice: PlaybackSlice,
    bins: Option<usize>,
) -> Result<AudioWaveformPayload, String> {
    if !slice.is_valid() {
        return Err(format!("invalid playback slice: {}", slice.item_id));
    }
    validate_regular_local_file(&slice.asset_path)?;
    #[cfg(feature = "stage1")]
    if !engine.is_authorized_audio_path(&slice.asset_path) {
        return Err(format!("unauthorized audio path: {}", slice.asset_path));
    }
    let bins = bins.unwrap_or(200).clamp(32, 512);
    let internal = QueueSlice::from(&slice);
    let key = waveform_cache_key(&internal, bins);

    if let Ok(cache) = engine.waveform_cache.lock() {
        if let Some(hit) = cache.get(&key) {
            return Ok(hit);
        }
    }

    let payload = tauri::async_runtime::spawn_blocking(move || extract_waveform_peaks(&internal, bins))
        .await
        .map_err(|e| format!("waveform task panicked: {e}"))??;

    if let Ok(mut cache) = engine.waveform_cache.lock() {
        cache.insert(key, payload.clone());
    }
    Ok(payload)
}

#[tauri::command]
async fn audio_get_lyrics(
    #[cfg_attr(not(feature = "stage1"), allow(unused_variables))]
    engine: State<'_, P02AudioEngine>,
    slice: PlaybackSlice,
) -> Result<AudioLyricsPayload, String> {
    if !slice.is_valid() {
        return Err(format!("invalid playback slice: {}", slice.item_id));
    }
    validate_regular_local_file(&slice.asset_path)?;
    #[cfg(feature = "stage1")]
    if !engine.is_authorized_audio_path(&slice.asset_path) {
        return Err(format!("unauthorized audio path: {}", slice.asset_path));
    }
    let internal = QueueSlice::from(&slice);
    tauri::async_runtime::spawn_blocking(move || extract_track_lyrics(&internal))
        .await
        .map_err(|e| format!("lyrics task panicked: {e}"))
}

#[tauri::command]
fn audio_set_repeat_mode(engine: State<'_, P02AudioEngine>, mode: String) -> Result<(), String> {
    let parsed = match mode.trim().to_ascii_lowercase().as_str() {
        "off" => REPEAT_OFF,
        "all" => REPEAT_ALL,
        "one" => REPEAT_ONE,
        other => return Err(format!("invalid repeat mode: {other}")),
    };
    engine.shared.repeat_mode.store(parsed, Ordering::Release);
    Ok(())
}

#[tauri::command]
fn audio_set_replay_gain(
    engine: State<'_, P02AudioEngine>,
    mode: String,
    preamp_db: Option<f32>,
) -> Result<(), String> {
    let parsed = match mode.trim().to_ascii_lowercase().as_str() {
        "off" => RG_OFF,
        "track" => RG_TRACK,
        "album" => RG_ALBUM,
        other => return Err(format!("invalid replaygain mode: {other}")),
    };
    let preamp = preamp_db
        .filter(|v| v.is_finite())
        .map(|v| v.clamp(-15.0, 15.0))
        .unwrap_or(0.0);
    engine.shared.rg_mode.store(parsed, Ordering::Release);
    engine
        .shared
        .rg_preamp_bits
        .store(preamp.to_bits(), Ordering::Release);

    let dac_frame = current_audible_dac_frame(&engine.shared);
    let out_rate = engine
        .shared
        .device_sample_rate
        .load(Ordering::Acquire)
        .max(8000);
    let rg = engine
        .shared
        .timeline
        .lock()
        .ok()
        .and_then(|tl| {
            resolve_span_at_frame(&tl.spans, dac_frame, out_rate)
                .map(|(sp, _)| sp.rg)
                .or_else(|| tl.spans.front().map(|sp| sp.rg))
        })
        .unwrap_or_default();
    engine.shared.sync_active_rg(&rg);
    Ok(())
}

#[tauri::command]
async fn audio_update_queue(
    engine: State<'_, P02AudioEngine>,
    items: Vec<PlaybackSlice>,
    current_index: usize,
) -> Result<(), String> {
    if current_index >= items.len() {
        return Err("current_index out of bounds".into());
    }
    for slice in &items {
        if !slice.is_valid() {
            return Err(format!("invalid playback slice: {}", slice.item_id));
        }
        validate_regular_local_file(&slice.asset_path)?;
        #[cfg(feature = "stage1")]
        if !engine.is_authorized_audio_path(&slice.asset_path) {
            return Err(format!("unauthorized audio path: {}", slice.asset_path));
        }
    }
    let epoch = engine.epoch_counter.load(Ordering::Acquire);
    let internal: Vec<QueueSlice> = items.iter().map(QueueSlice::from).collect();
    let (ack, response) = mpsc::channel();
    engine
        .cmd_tx
        .send(DecoderCmd::UpdateQueue {
            epoch,
            items: internal,
            current_index,
            ack,
        })
        .map_err(|_| "audio worker channel disconnected".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        response.recv_timeout(Duration::from_secs(8))
            .map_err(|e| format!("audio queue change not confirmed: {e}"))?
    })
    .await
    .map_err(|e| format!("audio queue worker failed: {e}"))?
}

pub fn handler() -> impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool {
    #[cfg(feature = "stage1")]
    {
        tauri::generate_handler![
            audio_load_queue,
            audio_update_queue,
            audio_play,
            audio_pause,
            audio_seek,
            audio_set_oscilloscope,
            audio_set_volume,
            audio_set_muted,
            audio_set_repeat_mode,
            audio_set_replay_gain,
            audio_set_eq,
            audio_subscribe,
            audio_list_output_devices,
            audio_set_output_device,
            audio_get_waveform,
            audio_get_lyrics,
            p02_diagnostics,
        ]
    }
    #[cfg(not(feature = "stage1"))]
    {
        tauri::generate_handler![
            audio_load_queue,
            audio_update_queue,
            audio_play,
            audio_pause,
            audio_seek,
            audio_set_oscilloscope,
            audio_set_volume,
            audio_set_muted,
            audio_set_repeat_mode,
            audio_set_replay_gain,
            audio_set_eq,
            audio_subscribe,
            audio_list_output_devices,
            audio_set_output_device,
            audio_get_waveform,
            audio_get_lyrics,
            p02_prepare_demo_suite,
            p02_diagnostics,
            p02_read_text_file,
            p02_probe_audio_files,
        ]
    }
}

pub fn install<R: Runtime>(builder: Builder<R>) -> Builder<R> {
    builder.manage(P02AudioEngine::start())
}

// ---------------------------------------------------------------------------
// Rust Unit Tests: Timing, Symphonia Gapless CUE Slices, Seek & FFT
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packet_buffer_grows_for_variable_multichannel_frames() {
        use symphonia::core::audio::{AudioBuffer, Channels, Signal};
        let mut slot = None;
        let stereo = Channels::FRONT_LEFT | Channels::FRONT_RIGHT;
        for channels in [stereo, stereo | Channels::FRONT_CENTRE, Channels::FRONT_LEFT] {
            let spec = SignalSpec::new(48_000, channels);
            for frames in [1024usize, 5000, 128] {
                let mut packet = AudioBuffer::<f32>::new(frames as u64, spec);
                packet.render_silence(None);
                let buf = packet_buffer(&mut slot, spec, frames);
                buf.copy_interleaved_typed(&packet);
                assert_eq!(buf.samples().len(), frames * channels.count());
            }
        }
    }

    fn decode_slice_sequence_to_src_pcm(slices: &[QueueSlice]) -> Vec<f32> {
        let mut all = Vec::new();
        let mut reader: Option<OpenAudioReader> = None;
        let mut buf = Vec::new();

        for (i, slice) in slices.iter().enumerate() {
            if let Some(existing) = reader.as_ref() {
                let contiguous =
                    i > 0 && slices_are_contiguous(&slices[i - 1], slice) && !existing.eof;
                if !contiguous {
                    reader = None;
                }
            }

            if reader.is_none() {
                let head = OpenAudioReader::open(&slice.asset_path, 0).unwrap();
                let start_f = ticks_to_frames(slice.start_ticks, slice.timebase_den, head.sample_rate);
                drop(head);
                reader = Some(OpenAudioReader::open(&slice.asset_path, start_f).unwrap());
            }

            let r = reader.as_mut().unwrap();
            let end_f = slice
                .end_ticks
                .map(|e| ticks_to_frames(e, slice.timebase_den, r.sample_rate));

            loop {
                let n = r.read_src_stereo(end_f, &mut buf).unwrap();
                if n == 0 {
                    break;
                }
                all.extend_from_slice(&buf);
            }
        }
        all
    }

    #[test]
    fn ticks_and_microseconds_math_handles_cd_frames() {
        // Shared fixture tests/slices.json: tick 376 @ 1/75s = 5.013333...s (non-integer ms!)
        assert_eq!(ticks_to_frames(376, 75, 44_100), 376 * 588);
        assert_eq!(ticks_to_frames(301, 75, 44_100), 301 * 588);
        assert_eq!(frames_to_us(44_100, 44_100), 1_000_000);
        assert_eq!(us_to_frames(2_500_000, 48_000), 120_000);
    }

    #[test]
    fn gapless_cue_slices_decode_exact_contiguous_samples() {
        let dir = std::env::temp_dir().join("rhine-p02-unit-test");
        let wav = dir.join("cue_continuity.wav");
        generate_cue_master_wav(&wav).unwrap();
        let wav_str = wav.to_string_lossy().to_string();

        let whole = decode_slice_sequence_to_src_pcm(&[QueueSlice {
            item_id: "whole".into(),
            asset_path: wav_str.clone(),
            start_ticks: 0,
            end_ticks: None,
            timebase_den: 75,
            ..Default::default()
        }]);

        let slices = [
            QueueSlice {
                item_id: "s1".into(),
                asset_path: wav_str.clone(),
                start_ticks: 0,
                end_ticks: Some(301),
                timebase_den: 75,
                ..Default::default()
            },
            QueueSlice {
                item_id: "s2".into(),
                asset_path: wav_str.clone(),
                start_ticks: 301,
                end_ticks: Some(602),
                timebase_den: 75,
                ..Default::default()
            },
            QueueSlice {
                item_id: "s3".into(),
                asset_path: wav_str,
                start_ticks: 602,
                end_ticks: None,
                timebase_den: 75,
                ..Default::default()
            },
        ];

        let split_gapless = decode_slice_sequence_to_src_pcm(&slices);
        assert_eq!(whole.len(), 44_100 * 12 * 2);
        assert_eq!(split_gapless.len(), whole.len());
        assert_eq!(split_gapless, whole);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn slice_seek_lands_on_exact_sample_offset() {
        let dir = std::env::temp_dir().join("rhine-p02-seek-test");
        let wav = dir.join("cue_seek.wav");
        generate_cue_master_wav(&wav).unwrap();
        let wav_str = wav.to_string_lossy().to_string();

        let slice2 = QueueSlice {
            item_id: "s2".into(),
            asset_path: wav_str.clone(),
            start_ticks: 301,
            end_ticks: Some(602),
            timebase_den: 75,
            ..Default::default()
        };
        let (mut seek_reader, dur_us) = open_slice_reader(&slice2, 1_000_000, 44_100).unwrap();
        assert!(dur_us.is_some());
        assert_eq!(seek_reader.cur_src_frame, 301 * 588 + 44_100);

        let mut chunk = Vec::new();
        let frames = seek_reader.read_src_stereo(None, &mut chunk).unwrap();
        assert!(frames > 0);

        // Compare directly against whole-file decode at sample offset 301 * 588 + 44_100.
        let mut full = OpenAudioReader::open(&wav_str, 0).unwrap();
        let expected_idx = (301 * 588 + 44_100) * 2;
        let mut whole = Vec::new();
        let mut tmp = Vec::new();
        while full.read_src_stereo(None, &mut tmp).unwrap() > 0 {
            whole.extend_from_slice(&tmp);
        }
        assert_eq!(chunk[0], whole[expected_idx]);
        assert_eq!(chunk[1], whole[expected_idx + 1]);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn fft_and_stereo_analyzer_invariants() {
        let mut analyzer = SpectralAnalyzer::new();
        // Pure 60 Hz in-phase stereo sine @ 44100 Hz.
        let mut in_phase = vec![0.0f32; FFT_N * 2];
        for i in 0..FFT_N {
            let s = 0.8 * (2.0 * PI * 60.0 * (i as f32 / 44_100.0)).sin();
            in_phase[i * 2] = s;
            in_phase[i * 2 + 1] = s;
        }
        let (bands, peak, rms, corr, bass, scope_none) = analyzer.analyze(&in_phase, false);
        assert_eq!(bands.len(), BAND_COUNT);
        assert!(bands.iter().all(|v| (0.0..=1.0).contains(v)));
        assert!(peak > 0.78 && peak <= 0.81);
        assert!(rms > 0.5 && rms <= 1.0);
        assert!(corr > 0.99);
        assert!(bass > 0.25);
        assert!(bands[40] < 0.05);
        assert!(scope_none.is_none());

        // Inverted stereo (L = -R) -> correlation < -0.99, scope populated cleanly.
        let mut inverted = vec![0.0f32; FFT_N * 2];
        for i in 0..FFT_N {
            let s = 0.6 * (2.0 * PI * 440.0 * (i as f32 / 44_100.0)).sin();
            inverted[i * 2] = s;
            inverted[i * 2 + 1] = -s;
        }
        let (_, _, _, neg_corr, _, scope_some) = analyzer.analyze(&inverted, true);
        assert!(neg_corr < -0.99);
        assert_eq!(scope_some.unwrap().len(), SCOPE_POINTS * 2);
    }

    #[test]
    fn invalid_slice_fails_validation() {
        let bad = PlaybackSlice {
            item_id: "bad-01".into(),
            asset_path: "nonexistent.wav".into(),
            start_ticks: 500,
            end_ticks: Some(200),
            timebase_den: 75,
            ..Default::default()
        };
        assert!(!bad.is_valid());
    }

    fn write_test_stereo_wav(dest: &Path, sample_rate: u32, total_frames: usize) {
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        let file = File::create(dest).unwrap();
        let mut w = BufWriter::new(file);
        let data_bytes = (total_frames * 4) as u32;
        let riff_size = 36 + data_bytes;
        w.write_all(b"RIFF").unwrap();
        w.write_all(&riff_size.to_le_bytes()).unwrap();
        w.write_all(b"WAVEfmt ").unwrap();
        w.write_all(&16u32.to_le_bytes()).unwrap();
        w.write_all(&1u16.to_le_bytes()).unwrap();
        w.write_all(&2u16.to_le_bytes()).unwrap();
        w.write_all(&sample_rate.to_le_bytes()).unwrap();
        w.write_all(&(sample_rate * 4).to_le_bytes()).unwrap();
        w.write_all(&4u16.to_le_bytes()).unwrap();
        w.write_all(&16u16.to_le_bytes()).unwrap();
        w.write_all(b"data").unwrap();
        w.write_all(&data_bytes.to_le_bytes()).unwrap();
        for n in 0..total_frames {
            let phase = 2.0 * PI * 220.0 * (n as f32 / sample_rate as f32);
            let s = f32_to_i16(0.4 * phase.sin());
            w.write_all(&s.to_le_bytes()).unwrap();
            w.write_all(&s.to_le_bytes()).unwrap();
        }
        w.flush().unwrap();
    }

    fn wait_until(timeout: Duration, desc: &str, mut pred: impl FnMut() -> bool) {
        let deadline = Instant::now() + timeout;
        while !pred() {
            assert!(Instant::now() < deadline, "timed out waiting for: {desc}");
            thread::sleep(Duration::from_millis(2));
        }
    }

    fn ended_count(shared: &AudioShared) -> usize {
        shared
            .state_log
            .lock()
            .unwrap()
            .iter()
            .filter(|ev| ev.status == EngineStatus::Ended)
            .count()
    }

    fn simulate_buffered_drain(total_frames: usize, block_frames: usize) {
        let shared = Arc::new(AudioShared::new(48_000, block_frames as u32));
        shared.output_active.store(true, Ordering::Release);
        let rb = HeapRb::<f32>::new((total_frames * 2).max(256));
        let (mut prod, cons) = rb.split();
        let tap_rb = HeapRb::<f32>::new(4096);
        let (tap_prod, _tap_cons) = tap_rb.split();

        let pcm = vec![0.1f32; total_frames * 2];
        assert_eq!(prod.push_slice(&pcm), pcm.len());
        shared.decoder_eof.store(true, Ordering::Release);
        shared.playing.store(true, Ordering::Release);
        let dur_us = Some(frames_to_us(total_frames as u64, 48_000));
        {
            let mut tl = shared.timeline.lock().unwrap();
            tl.queue_epoch = 1;
            tl.status = EngineStatus::Playing;
            tl.current_item_id = Some("drain-item".into());
            tl.duration_us = dur_us;
            tl.total_out_frames = total_frames as u64;
            tl.spans.push_back(DecodedSpan {
                out_start_frame: 0,
                out_end_frame: total_frames as u64,
                queue_epoch: 1,
                slice_index: 0,
                item_id: "drain-item".into(),
                slice_start_pos_us: 0,
                duration_us: dur_us,
                rg: ReplayGainTags::default(),
            });
        }

        let mut cb = OutputCallbackState::new(Arc::clone(&shared), cons, tap_prod, 2);
        let min_blocks_before_ended = (total_frames + block_frames).div_ceil(block_frames);

        for block_idx in 1..min_blocks_before_ended {
            assert_eq!(cb.pull_stereo(block_frames), block_frames);
            let _ = poll_timeline_and_ended(&shared);
            let tl = shared.timeline.lock().unwrap();
            assert_eq!(
                tl.status,
                EngineStatus::Playing,
                "ended prematurely at block {block_idx} for total_frames={total_frames}"
            );
        }

        // The next block finishes draining the output latency window and triggers Ended once.
        assert_eq!(cb.pull_stereo(block_frames), block_frames);
        assert!(poll_timeline_and_ended(&shared).is_none());
        assert_eq!(shared.timeline.lock().unwrap().status, EngineStatus::Ended);
        assert!(!shared.playing.load(Ordering::Acquire));
        assert_eq!(ended_count(&shared), 1);

        // Additional callbacks/polls after Ended must not emit a duplicate Ended event.
        assert_eq!(cb.pull_stereo(block_frames), 0);
        assert!(poll_timeline_and_ended(&shared).is_none());
        assert_eq!(ended_count(&shared), 1);
    }

    #[test]
    fn playback_drains_tail_and_emits_ended_once_for_short_partial_and_full_queues() {
        // 1) Shorter than one callback block (120 < 480)
        simulate_buffered_drain(120, 480);
        // 2) Non-whole block ending (1000 = 480 + 480 + 40)
        simulate_buffered_drain(1000, 480);
        // 3) Exact whole multiple (48000 = 100 * 480, would previously stall at 47520)
        simulate_buffered_drain(48_000, 480);

        // 4) Full real-decoder multi-slice CUE queue running to completion
        let dir = std::env::temp_dir().join("rhine-p02-full-queue-drain-test");
        let wav = dir.join("short_cue.wav");
        // 1.2 seconds @ 44100 Hz = 90 ticks @ 75 Hz
        write_test_stereo_wav(&wav, 44_100, 44_100 * 6 / 5);
        let wav_str = wav.to_string_lossy().to_string();

        let shared = Arc::new(AudioShared::new(44_100, 480));
        shared.output_active.store(true, Ordering::Release);
        let rb = HeapRb::<f32>::new(44_100 * 2);
        let (prod, cons) = rb.split();
        let tap_rb = HeapRb::<f32>::new(8192);
        let (tap_prod, _tap_cons) = tap_rb.split();
        let (cmd_tx, cmd_rx) = mpsc::channel();
        spawn_decoder_worker(Arc::clone(&shared), prod, cmd_rx);

        cmd_tx
            .send(DecoderCmd::LoadQueue {
                epoch: 1,
                items: vec![
                    QueueSlice {
                        item_id: "t1".into(),
                        asset_path: wav_str.clone(),
                        start_ticks: 0,
                        end_ticks: Some(30),
                        timebase_den: 75,
                        ..Default::default()
                    },
                    QueueSlice {
                        item_id: "t2".into(),
                        asset_path: wav_str.clone(),
                        start_ticks: 30,
                        end_ticks: Some(60),
                        timebase_den: 75,
                        ..Default::default()
                    },
                    QueueSlice {
                        item_id: "t3".into(),
                        asset_path: wav_str,
                        start_ticks: 60,
                        end_ticks: None,
                        timebase_den: 75,
                        ..Default::default()
                    },
                ],
                start_index: 0,
                start_position_us: 0,
                autoplay: true,
            })
            .unwrap();

        let mut cb = OutputCallbackState::new(Arc::clone(&shared), cons, tap_prod, 2);
        wait_until(Duration::from_secs(2), "full queue EOF", || {
            let _ = cb.pull_stereo(480);
            let _ = poll_timeline_and_ended(&shared);
            shared.timeline.lock().unwrap().status == EngineStatus::Ended
        });

        // Verify extra polls after Ended produce no duplicate Ended.
        let _ = cb.pull_stereo(480);
        let _ = poll_timeline_and_ended(&shared);
        assert_eq!(ended_count(&shared), 1);
        assert!(!shared.playing.load(Ordering::Acquire));

        drop(cmd_tx);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn queue_resume_is_relative_to_the_starting_slice() {
        let dir = std::env::temp_dir().join(format!("rhine-stage1-resume-{}", std::process::id()));
        let wav = dir.join("resume.wav");
        write_test_stereo_wav(&wav, 48_000, 48_000);
        let shared = Arc::new(AudioShared::new(48_000, 480));
        let mut active = None;
        handle_decoder_cmd(
            DecoderCmd::LoadQueue {
                epoch: 1,
                start_index: 0,
                start_position_us: 125_000,
                autoplay: false,
                items: vec![QueueSlice {
                    item_id: "resume".into(),
                    asset_path: wav.to_string_lossy().into_owned(),
                    start_ticks: 25,
                    end_ticks: Some(75),
                    timebase_den: 100,
                    ..Default::default()
                }],
            },
            &shared,
            &mut active,
        );
        assert_eq!(
            shared.timeline.lock().unwrap().last_position_us,
            Some(125_000)
        );
        assert_eq!(active.as_ref().unwrap().span_start_pos_us, 125_000);
        drop(active);
        let _ = fs::remove_file(wav);
        let _ = fs::remove_dir(dir);
    }

    #[test]
    fn pause_and_resume_near_end_after_decoder_eof_does_not_replay() {
        let dir = std::env::temp_dir().join("rhine-p02-pause-near-end-test");
        let wav = dir.join("half_sec.wav");
        // 0.5 seconds @ 48 kHz = 24,000 stereo frames
        write_test_stereo_wav(&wav, 48_000, 24_000);
        let wav_str = wav.to_string_lossy().to_string();

        let shared = Arc::new(AudioShared::new(48_000, 480));
        shared.output_active.store(true, Ordering::Release);
        // Large enough to hold the full 0.5s stream + backpressure margin so decoder hits EOF eagerly.
        let rb = HeapRb::<f32>::new(64_000);
        let (prod, cons) = rb.split();
        let tap_rb = HeapRb::<f32>::new(8192);
        let (tap_prod, _tap_cons) = tap_rb.split();
        let (cmd_tx, cmd_rx) = mpsc::channel();
        spawn_decoder_worker(Arc::clone(&shared), prod, cmd_rx);

        let mut cb = OutputCallbackState::new(Arc::clone(&shared), cons, tap_prod, 2);

        cmd_tx
            .send(DecoderCmd::LoadQueue {
                epoch: 1,
                items: vec![QueueSlice {
                    item_id: "track-half-sec".into(),
                    asset_path: wav_str,
                    start_ticks: 0,
                    end_ticks: None,
                    timebase_den: 75,
                    ..Default::default()
                }],
                start_index: 0,
                start_position_us: 0,
                autoplay: false,
            })
            .unwrap();

        wait_until(Duration::from_secs(2), "Paused queue with flush acked", || {
            cb.sync_flush();
            shared.timeline.lock().unwrap().status == EngineStatus::Paused
                && shared.flush_ack_gen.load(Ordering::Acquire)
                    >= shared.flush_req_gen.load(Ordering::Acquire)
        });

        cmd_tx.send(DecoderCmd::Play { epoch: 1 }).unwrap();
        wait_until(Duration::from_secs(2), "decoder EOF before playback finishes", || {
            shared.decoder_eof.load(Ordering::Acquire)
        });

        // Play ~0.3s (30 * 480 = 14,400 frames), leaving ~0.2s (9,600 frames) buffered.
        for _ in 0..30 {
            assert_eq!(cb.pull_stereo(480), 480);
            let _ = poll_timeline_and_ended(&shared);
        }
        assert_eq!(shared.timeline.lock().unwrap().status, EngineStatus::Playing);

        // Pause with 0.2s remaining in the ring buffer after decoder EOF.
        cmd_tx.send(DecoderCmd::Pause { epoch: 1 }).unwrap();
        wait_until(Duration::from_secs(1), "Paused state", || {
            shared.timeline.lock().unwrap().status == EngineStatus::Paused
        });
        let played_before_pause = shared.dac_played_frames.load(Ordering::Acquire);
        assert_eq!(played_before_pause, 14_400);

        // Resume: must NOT reset or replay; ring buffer and dac_played_frames must stay intact!
        cmd_tx.send(DecoderCmd::Play { epoch: 1 }).unwrap();
        wait_until(Duration::from_secs(1), "Playing state on resume", || {
            shared.timeline.lock().unwrap().status == EngineStatus::Playing
        });
        assert_eq!(
            shared.dac_played_frames.load(Ordering::Acquire),
            played_before_pause
        );

        // Drain the remaining ~0.2s and confirm exact total frame count & single Ended.
        wait_until(Duration::from_secs(2), "Ended after resuming tail", || {
            let _ = cb.pull_stereo(480);
            let _ = poll_timeline_and_ended(&shared);
            shared.timeline.lock().unwrap().status == EngineStatus::Ended
        });
        assert_eq!(shared.dac_played_frames.load(Ordering::Acquire), 24_000);
        assert_eq!(ended_count(&shared), 1);

        // Now that playback HAS truly Ended, Play MUST replay from the beginning!
        cmd_tx.send(DecoderCmd::Play { epoch: 1 }).unwrap();
        wait_until(Duration::from_secs(2), "Replay after Ended", || {
            let _ = cb.pull_stereo(480);
            shared.timeline.lock().unwrap().status == EngineStatus::Playing
                && shared.dac_played_frames.load(Ordering::Acquire) < 24_000
        });

        drop(cmd_tx);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn contiguous_slice_check_uses_rational_timebase_cross_multiplication() {
        assert!(rational_ticks_equal(300, 75, 4000, 1000));
        assert!(!rational_ticks_equal(300, 75, 300, 1000));
        assert!(!rational_ticks_equal(0, 0, 0, 75));

        let dir = std::env::temp_dir().join("rhine-p02-mixed-timebase-test");
        let wav = dir.join("mixed_tb.wav");
        // 12 seconds @ 44100 Hz
        generate_cue_master_wav(&wav).unwrap();
        let wav_str = wav.to_string_lossy().to_string();

        let equiv_slices = [
            QueueSlice {
                item_id: "m1".into(),
                asset_path: wav_str.clone(),
                start_ticks: 0,
                end_ticks: Some(300), // 4.0s @ 75 Hz
                timebase_den: 75,
                ..Default::default()
            },
            QueueSlice {
                item_id: "m2".into(),
                asset_path: wav_str.clone(),
                start_ticks: 4000, // 4.0s @ 1000 Hz
                end_ticks: Some(8000), // 8.0s @ 1000 Hz
                timebase_den: 1000,
                ..Default::default()
            },
            QueueSlice {
                item_id: "m3".into(),
                asset_path: wav_str.clone(),
                start_ticks: 352_800, // 8.0s @ 44100 Hz
                end_ticks: None,
                timebase_den: 44_100,
                ..Default::default()
            },
        ];
        assert!(slices_are_contiguous(&equiv_slices[0], &equiv_slices[1]));
        assert!(slices_are_contiguous(&equiv_slices[1], &equiv_slices[2]));

        let whole = decode_slice_sequence_to_src_pcm(&[QueueSlice {
            item_id: "whole".into(),
            asset_path: wav_str.clone(),
            start_ticks: 0,
            end_ticks: None,
            timebase_den: 75,
            ..Default::default()
        }]);
        let mixed = decode_slice_sequence_to_src_pcm(&equiv_slices);
        assert_eq!(mixed, whole);

        // Same numeric tick (300) under different timebases (300/75 = 4.0s vs 300/1000 = 0.3s) is NOT contiguous!
        let non_contiguous = [
            QueueSlice {
                item_id: "n1".into(),
                asset_path: wav_str.clone(),
                start_ticks: 0,
                end_ticks: Some(300), // 4.0s
                timebase_den: 75,
                ..Default::default()
            },
            QueueSlice {
                item_id: "n2".into(),
                asset_path: wav_str,
                start_ticks: 300, // 0.3s -> frame 13230 @ 44100 Hz
                end_ticks: Some(1300),
                timebase_den: 1000,
                ..Default::default()
            },
        ];
        assert!(!slices_are_contiguous(&non_contiguous[0], &non_contiguous[1]));
        let n1_frames = ticks_to_frames(300, 75, 44_100) as usize;
        let n2_start_frame = ticks_to_frames(300, 1000, 44_100) as usize;
        let non_contig_pcm = decode_slice_sequence_to_src_pcm(&non_contiguous);
        // The first sample decoded for n2 must match frame 13230 of the master file, not frame 176400!
        assert_eq!(non_contig_pcm[n1_frames * 2], whole[n2_start_frame * 2]);
        assert_eq!(
            non_contig_pcm[n1_frames * 2 + 1],
            whole[n2_start_frame * 2 + 1]
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn output_device_error_reports_explicitly_without_deadlocking_decoder_and_allows_retry() {
        let dir = std::env::temp_dir().join("rhine-p02-output-error-test");
        let wav = dir.join("err_recovery.wav");
        write_test_stereo_wav(&wav, 48_000, 12_000); // 0.25s
        let wav_str = wav.to_string_lossy().to_string();

        let shared = Arc::new(AudioShared::new(48_000, 480));
        shared.output_active.store(true, Ordering::Release);
        // Tiny ring buffer so decoder quickly fills it when consumer stops.
        let rb = HeapRb::<f32>::new(2048);
        let (prod, cons) = rb.split();
        let tap_rb = HeapRb::<f32>::new(4096);
        let (tap_prod, _tap_cons) = tap_rb.split();

        // Verify RecoverableOutputState returns OutputCallbackState cleanly on drop.
        let cb = OutputCallbackState::new(Arc::clone(&shared), cons, tap_prod, 2);
        let slot = Arc::new(Mutex::new(None));
        {
            let _rec = RecoverableOutputState::new(Arc::clone(&slot), cb);
        }
        let mut cb = slot
            .lock()
            .unwrap()
            .take()
            .expect("RecoverableOutputState must return OutputCallbackState on drop");

        let (cmd_tx, cmd_rx) = mpsc::channel();
        spawn_decoder_worker(Arc::clone(&shared), prod, cmd_rx);

        // Start playback without draining `cb` so decoder hits full-ring backpressure.
        cmd_tx
            .send(DecoderCmd::LoadQueue {
                epoch: 1,
                items: vec![QueueSlice {
                    item_id: "q1".into(),
                    asset_path: wav_str.clone(),
                    start_ticks: 0,
                    end_ticks: None,
                    timebase_den: 75,
                    ..Default::default()
                }],
                start_index: 0,
                start_position_us: 0,
                autoplay: true,
            })
            .unwrap();

        wait_until(Duration::from_secs(2), "decoder waits for generation ack", || {
            shared.playing.load(Ordering::Acquire) && flush_pending(&shared)
        });
        thread::sleep(Duration::from_millis(85));
        assert_eq!(shared.timeline.lock().unwrap().total_out_frames, 0);
        cb.sync_flush();
        wait_until(Duration::from_secs(2), "decoder fills tiny ring buffer", || {
            shared.timeline.lock().unwrap().total_out_frames >= 512
        });

        // Simulate stream build/play failure on output thread.
        shared.report_output_error("simulated build_output_stream failure".into());
        assert_eq!(shared.timeline.lock().unwrap().status, EngineStatus::Error);
        assert!(shared
            .timeline
            .lock()
            .unwrap()
            .last_message
            .as_deref()
            .unwrap_or("")
            .contains("simulated build_output_stream failure"));
        assert!(shared
            .state_log
            .lock()
            .unwrap()
            .iter()
            .any(|ev| ev.status == EngineStatus::Error));

        // Decoder must stay responsive (not deadlocked on ring buffer) and allow swapping queues!
        cmd_tx
            .send(DecoderCmd::LoadQueue {
                epoch: 2,
                items: vec![QueueSlice {
                    item_id: "q2".into(),
                    asset_path: wav_str,
                    start_ticks: 0,
                    end_ticks: None,
                    timebase_den: 75,
                    ..Default::default()
                }],
                start_index: 0,
                start_position_us: 0,
                autoplay: true,
            })
            .unwrap();

        wait_until(
            Duration::from_secs(1),
            "LoadQueue epoch 2 processed promptly while output errored",
            || shared.timeline.lock().unwrap().queue_epoch == 2,
        );
        assert_eq!(shared.timeline.lock().unwrap().status, EngineStatus::Error);

        // Simulate output device recovering and user retrying Play on epoch 2.
        shared.clear_output_error();
        shared.output_active.store(true, Ordering::Release);
        cmd_tx.send(DecoderCmd::Play { epoch: 2 }).unwrap();

        wait_until(Duration::from_secs(2), "Recovered playback reaches Ended", || {
            let _ = cb.pull_stereo(480);
            let _ = poll_timeline_and_ended(&shared);
            shared.timeline.lock().unwrap().status == EngineStatus::Ended
        });
        assert_eq!(
            shared.timeline.lock().unwrap().current_item_id.as_deref(),
            Some("q2")
        );

        drop(cmd_tx);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn async_stream_error_retry_before_old_stream_drop_recovers_on_single_play() {
        struct MockStream {
            _recoverable: RecoverableOutputState,
            drop_entered_tx: Option<mpsc::Sender<()>>,
            drop_release_rx: Option<mpsc::Receiver<()>>,
        }

        impl Drop for MockStream {
            fn drop(&mut self) {
                if let Some(tx) = self.drop_entered_tx.take() {
                    let _ = tx.send(());
                }
                if let Some(rx) = self.drop_release_rx.take() {
                    let _ = rx.recv();
                }
            }
        }

        let shared = Arc::new(AudioShared::new(48_000, 480));
        let rb = HeapRb::<f32>::new(4096);
        let (_prod, cons) = rb.split();
        let tap_rb = HeapRb::<f32>::new(4096);
        let (tap_prod, _tap_cons) = tap_rb.split();

        let (drop_entered_tx, drop_entered_rx) = mpsc::channel();
        let (drop_release_tx, drop_release_rx) = mpsc::channel();
        let mut drop_entered_tx = Some(drop_entered_tx);
        let mut drop_release_rx = Some(drop_release_rx);

        let (broken1_tx, broken1_rx) = mpsc::channel();
        let (broken2_tx, broken2_rx) = mpsc::channel();
        let open_count = Arc::new(AtomicUsize::new(0));
        let open_count_worker = Arc::clone(&open_count);
        let shared_worker = Arc::clone(&shared);

        let owner_handle = thread::spawn(move || {
            run_output_owner_loop(shared_worker, cons, tap_prod, |_shared, slot, cb, broken_flag| {
                let n = open_count_worker.fetch_add(1, Ordering::AcqRel) + 1;
                let rec = RecoverableOutputState::new(slot, cb);
                match n {
                    1 => {
                        broken1_tx.send(broken_flag).unwrap();
                        OutputOpenOutcome::Started(MockStream {
                            _recoverable: rec,
                            drop_entered_tx: drop_entered_tx.take(),
                            drop_release_rx: drop_release_rx.take(),
                        })
                    }
                    2 => {
                        broken2_tx.send(broken_flag).unwrap();
                        OutputOpenOutcome::Started(MockStream {
                            _recoverable: rec,
                            drop_entered_tx: None,
                            drop_release_rx: None,
                        })
                    }
                    _ => OutputOpenOutcome::Stop,
                }
            });
        });

        let broken_flag_1 = broken1_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        wait_until(Duration::from_secs(2), "initial mock stream becomes active", || {
            shared.output_active.load(Ordering::Acquire) && open_count.load(Ordering::Acquire) == 1
        });

        // 1) Fire async stream error, pausing teardown inside `drop(MockStream)` before `state_slot` returns.
        shared.signal_stream_broken(&broken_flag_1, "simulated async stream disconnect".into());
        drop_entered_rx
            .recv_timeout(Duration::from_secs(2))
            .expect("owner thread entered drop(stream)");
        assert!(shared.current_output_error().is_some());

        // 2) User clicks Play ONCE while the old stream is still tearing down.
        let shared_play = Arc::clone(&shared);
        let play_handle = thread::spawn(move || {
            shared_play.request_output_retry_and_wait(Duration::from_secs(2));
        });
        wait_until(Duration::from_secs(2), "single Play increments retry_req", || {
            shared.output_ctrl.0.lock().unwrap().retry_req == 1
        });

        // 3) Finish tearing down the old stream; owner must rebuild immediately on that single click!
        drop_release_tx.send(()).unwrap();
        play_handle.join().unwrap();
        let broken_flag_2 = broken2_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        wait_until(Duration::from_secs(2), "second stream active after single Play", || {
            shared.output_active.load(Ordering::Acquire) && open_count.load(Ordering::Acquire) == 2
        });
        assert!(shared.current_output_error().is_none());
        assert_eq!(shared.output_ctrl.0.lock().unwrap().retry_req, 1);

        // Clean teardown of owner loop via Stop sentinel.
        shared.signal_stream_broken(&broken_flag_2, "teardown".into());
        shared.request_output_retry_and_wait(Duration::from_secs(2));
        owner_handle.join().unwrap();
    }

    #[test]
    fn output_gain_scales_audio_and_mute_while_keeping_tap_prefader() {
        let shared = Arc::new(AudioShared::new(48_000, 1024));
        shared.playing.store(true, Ordering::Release);
        shared.volume_bits.store(0.5f32.to_bits(), Ordering::Release);
        let rb = HeapRb::<f32>::new(4096);
        let (mut prod, cons) = rb.split();
        let tap_rb = HeapRb::<f32>::new(4096);
        let (tap_prod, mut tap_cons) = tap_rb.split();

        let pcm = vec![0.8f32; 2048 * 2];
        assert_eq!(prod.push_slice(&pcm), pcm.len());
        let mut cb = OutputCallbackState::new(Arc::clone(&shared), cons, tap_prod, 2);

        // Two 1024-frame blocks (>10 time constants at 3ms/48kHz) settle smoothly to 0.5^2 * 0.8 = 0.20
        let mut out_a = vec![0.0f32; 1024 * 2];
        fill_output_f32(&mut cb, &mut out_a);
        fill_output_f32(&mut cb, &mut out_a);
        assert!((out_a[1023 * 2] - 0.20).abs() < 0.01);

        shared.muted.store(true, Ordering::Release);
        let mut out_b = vec![0.0f32; 1024 * 2];
        fill_output_f32(&mut cb, &mut out_b);
        fill_output_f32(&mut cb, &mut out_b);
        assert!(out_b[1023 * 2].abs() < 0.01);

        // Pre-fader telemetry tap still receives full unattenuated 0.8 signal
        let mut tap = vec![0.0f32; 1024 * 2];
        let popped = tap_cons.pop_slice(&mut tap);
        assert_eq!(popped, tap.len());
        assert!((tap[0] - 0.8).abs() < 1e-5);
    }

    #[test]
    fn output_device_switch_wakes_owner_loop_and_resyncs_decoder_sample_rate() {
        struct MockSwitchStream {
            _recoverable: RecoverableOutputState,
        }

        let shared = Arc::new(AudioShared::new(48_000, 480));
        let rb = HeapRb::<f32>::new(4096);
        let (_prod, cons) = rb.split();
        let tap_rb = HeapRb::<f32>::new(4096);
        let (tap_prod, _tap_cons) = tap_rb.split();

        let (broken2_tx, broken2_rx) = mpsc::channel();
        let open_count = Arc::new(AtomicUsize::new(0));
        let open_count_worker = Arc::clone(&open_count);
        let shared_worker = Arc::clone(&shared);

        let owner_handle = thread::spawn(move || {
            run_output_owner_loop(shared_worker, cons, tap_prod, |shared, slot, cb, broken_flag| {
                let n = open_count_worker.fetch_add(1, Ordering::AcqRel) + 1;
                let rec = RecoverableOutputState::new(slot, cb);
                let sel = shared.selected_device_id.lock().unwrap().clone();
                match n {
                    1 => {
                        assert!(sel.is_none());
                        shared.device_sample_rate.store(48_000, Ordering::Release);
                        OutputOpenOutcome::Started(MockSwitchStream { _recoverable: rec })
                    }
                    2 => {
                        assert_eq!(sel.as_deref(), Some("usb-dac-44k"));
                        shared.device_sample_rate.store(44_100, Ordering::Release);
                        broken2_tx.send(broken_flag).unwrap();
                        OutputOpenOutcome::Started(MockSwitchStream { _recoverable: rec })
                    }
                    _ => OutputOpenOutcome::Stop,
                }
            });
        });

        wait_until(Duration::from_secs(2), "stream 1 started at 48k", || {
            shared.output_active.load(Ordering::Acquire) && open_count.load(Ordering::Acquire) == 1
        });

        let dir = std::env::temp_dir().join("rhine-p02-device-switch-test");
        let wav = dir.join("switch_resync.wav");
        write_test_stereo_wav(&wav, 48_000, 48_000);
        let mut active = None;
        handle_decoder_cmd(
            DecoderCmd::LoadQueue {
                epoch: 7,
                start_index: 0,
                start_position_us: 200_000,
                autoplay: true,
                items: vec![QueueSlice {
                    item_id: "sw-track".into(),
                    asset_path: wav.to_string_lossy().into_owned(),
                    start_ticks: 0,
                    end_ticks: None,
                    timebase_den: 75,
                    ..Default::default()
                }],
            },
            &shared,
            &mut active,
        );
        let (ack_tx, ack_rx) = mpsc::channel();
        handle_decoder_cmd(
            DecoderCmd::SwitchOutput { device_id: Some("usb-dac-44k".into()), ack: ack_tx },
            &shared,
            &mut active,
        );
        ack_rx.recv_timeout(Duration::from_secs(1)).unwrap().unwrap();
        let broken_flag_2 = broken2_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        let q = active.as_ref().unwrap();
        assert_eq!(q.resampler.as_ref().unwrap().dst_rate, 44_100);
        assert_eq!(q.offset_us_within_slice, 200_000);
        assert!(shared.playing.load(Ordering::Acquire));

        drop(active);
        let _ = fs::remove_dir_all(&dir);

        shared.signal_stream_broken(&broken_flag_2, "teardown".into());
        shared.request_output_retry_and_wait(Duration::from_secs(2));
        owner_handle.join().unwrap();
    }

    #[test]
    fn waveform_extraction_computes_normalized_peaks_for_whole_file_and_cue_slice() {
        let dir = std::env::temp_dir().join("rhine-p02-waveform-test");
        let wav = dir.join("dynamics.wav");
        fs::create_dir_all(&dir).unwrap();
        let sr = 44_100u32;
        let total_frames = sr as usize * 2; // 2.0s: first half quiet (0.2), second half loud (0.8)
        let data_bytes = (total_frames * 4) as u32;
        let mut w = BufWriter::new(File::create(&wav).unwrap());
        w.write_all(b"RIFF").unwrap();
        w.write_all(&(36 + data_bytes).to_le_bytes()).unwrap();
        w.write_all(b"WAVEfmt ").unwrap();
        w.write_all(&16u32.to_le_bytes()).unwrap();
        w.write_all(&1u16.to_le_bytes()).unwrap();
        w.write_all(&2u16.to_le_bytes()).unwrap();
        w.write_all(&sr.to_le_bytes()).unwrap();
        w.write_all(&(sr * 4).to_le_bytes()).unwrap();
        w.write_all(&4u16.to_le_bytes()).unwrap();
        w.write_all(&16u16.to_le_bytes()).unwrap();
        w.write_all(b"data").unwrap();
        w.write_all(&data_bytes.to_le_bytes()).unwrap();
        for n in 0..total_frames {
            let amp = if n < total_frames / 2 { 0.2 } else { 0.8 };
            let v = f32_to_i16(amp * (2.0 * PI * 440.0 * (n as f32 / sr as f32)).sin());
            w.write_all(&v.to_le_bytes()).unwrap();
            w.write_all(&v.to_le_bytes()).unwrap();
        }
        w.flush().unwrap();
        drop(w);

        let wav_str = wav.to_string_lossy().into_owned();
        let whole = extract_waveform_peaks(
            &QueueSlice {
                item_id: "wf-whole".into(),
                asset_path: wav_str.clone(),
                start_ticks: 0,
                end_ticks: None,
                timebase_den: 75,
                ..Default::default()
            },
            64,
        )
        .unwrap();
        assert_eq!(whole.bins, 64);
        assert_eq!(whole.peaks.len(), 64);
        assert_eq!(whole.rms.len(), 64);
        assert!(whole.peaks.iter().zip(whole.rms.iter()).all(|(p, r)| *r <= *p + 1e-6));
        assert!(whole.peaks[8] < 0.35 && whole.peaks[50] > 0.9);

        // Second-half CUE slice (1.0s..2.0s @ 75 Hz = 75..150) normalizes loudly across all bins.
        let half = extract_waveform_peaks(
            &QueueSlice {
                item_id: "wf-half".into(),
                asset_path: wav_str,
                start_ticks: 75,
                end_ticks: Some(150),
                timebase_den: 75,
                ..Default::default()
            },
            48,
        )
        .unwrap();
        assert_eq!(half.bins, 48);
        assert!(half.peaks.iter().all(|p| *p > 0.85));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn lyrics_loader_reads_utf8_and_utf16_sidecar_lrc_and_falls_back_to_none() {
        let dir = std::env::temp_dir().join("rhine-p02-lyrics-sidecar-test");
        fs::create_dir_all(&dir).unwrap();
        let audio_utf8 = dir.join("track_utf8.wav");
        write_test_stereo_wav(&audio_utf8, 44_100, 4_410);
        let lrc_utf8 = dir.join("track_utf8.lrc");
        let mut utf8_bytes = vec![0xEF, 0xBB, 0xBF];
        utf8_bytes.extend_from_slice("[00:01.00]星落莱茵".as_bytes());
        fs::write(&lrc_utf8, utf8_bytes).unwrap();

        let whole_res = extract_track_lyrics(&QueueSlice {
            item_id: "l-utf8".into(),
            asset_path: audio_utf8.to_string_lossy().into_owned(),
            start_ticks: 0,
            end_ticks: None,
            timebase_den: 75,
            ..Default::default()
        });
        assert_eq!(whole_res.source, "sidecar");
        assert_eq!(whole_res.file_name.as_deref(), Some("track_utf8.lrc"));
        assert!(whole_res.raw_text.as_deref().unwrap().contains("星落莱茵"));

        // CUE slice must NOT load whole-disc sidecar .lrc
        let cue_res = extract_track_lyrics(&QueueSlice {
            item_id: "l-cue".into(),
            asset_path: audio_utf8.to_string_lossy().into_owned(),
            start_ticks: 75,
            end_ticks: Some(150),
            timebase_den: 75,
            ..Default::default()
        });
        assert_eq!(cue_res.source, "none");

        // UTF-16LE BOM sidecar
        let audio_u16 = dir.join("track_u16.wav");
        write_test_stereo_wav(&audio_u16, 44_100, 4_410);
        let lrc_u16 = dir.join("track_u16.lrc");
        let mut u16_bytes = vec![0xFF, 0xFE];
        for code in "[00:02.50]UTF16 OK".encode_utf16() {
            u16_bytes.extend_from_slice(&code.to_le_bytes());
        }
        fs::write(&lrc_u16, u16_bytes).unwrap();
        let u16_res = extract_track_lyrics(&QueueSlice {
            item_id: "l-u16".into(),
            asset_path: audio_u16.to_string_lossy().into_owned(),
            start_ticks: 0,
            end_ticks: None,
            timebase_den: 75,
            ..Default::default()
        });
        assert_eq!(u16_res.source, "sidecar");
        assert!(u16_res.raw_text.as_deref().unwrap().contains("UTF16 OK"));

        // Missing sidecar -> none
        let audio_none = dir.join("track_none.wav");
        write_test_stereo_wav(&audio_none, 44_100, 4_410);
        let none_res = extract_track_lyrics(&QueueSlice {
            item_id: "l-none".into(),
            asset_path: audio_none.to_string_lossy().into_owned(),
            start_ticks: 0,
            end_ticks: None,
            timebase_den: 75,
            ..Default::default()
        });
        assert_eq!(none_res.source, "none");
        assert!(none_res.raw_text.is_none());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn lyrics_loader_extracts_embedded_flac_vorbis_lyrics_tag() {
        let dir = std::env::temp_dir().join("rhine-p02-lyrics-flac-test");
        fs::create_dir_all(&dir).unwrap();
        let flac_path = dir.join("embedded_lyrics.flac");

        let mut flac = Vec::new();
        flac.extend_from_slice(b"fLaC");
        // STREAMINFO block (type 0, non-last, length 34)
        flac.push(0x00);
        flac.extend_from_slice(&34u32.to_be_bytes()[1..]);
        let mut si = [0u8; 34];
        si[0..2].copy_from_slice(&4096u16.to_be_bytes());
        si[2..4].copy_from_slice(&4096u16.to_be_bytes());
        // 44100 Hz (20 bits) | 1 (3 bits, stereo) | 15 (5 bits, 16 bps) | total_samples=0 (36 bits)
        let packed: u64 = (44_100u64 << 44) | (1u64 << 41) | (15u64 << 36);
        si[10..18].copy_from_slice(&packed.to_be_bytes());
        flac.extend_from_slice(&si);

        // VORBIS_COMMENT block (type 4, last block = 0x84)
        let vendor = b"AarE";
        let comment = b"LYRICS=[00:01.00]Hello AarE";
        let mut vc = Vec::new();
        vc.extend_from_slice(&(vendor.len() as u32).to_le_bytes());
        vc.extend_from_slice(vendor);
        vc.extend_from_slice(&1u32.to_le_bytes());
        vc.extend_from_slice(&(comment.len() as u32).to_le_bytes());
        vc.extend_from_slice(comment);

        flac.push(0x84);
        flac.extend_from_slice(&(vc.len() as u32).to_be_bytes()[1..]);
        flac.extend_from_slice(&vc);

        fs::write(&flac_path, &flac).unwrap();

        let res = extract_track_lyrics(&QueueSlice {
            item_id: "flac-lyr".into(),
            asset_path: flac_path.to_string_lossy().into_owned(),
            start_ticks: 0,
            end_ticks: None,
            timebase_den: 75,
            ..Default::default()
        });
        assert_eq!(res.source, "embedded");
        assert_eq!(res.raw_text.as_deref(), Some("[00:01.00]Hello AarE"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn path_validation_blocks_unc_nul_and_tracks_authorized_files() {
        assert!(is_unc_or_device_path(r"\\fileserver\share\track.flac"));
        assert!(is_unc_or_device_path("//fileserver/share/track.flac"));
        assert!(is_unc_or_device_path(r"\\.\PhysicalDrive0"));
        assert!(is_unc_or_device_path("track.flac\0.txt"));
        assert!(!is_unc_or_device_path(r"D:\Music\track.flac"));

        let dir = std::env::temp_dir().join("rhine-p02-auth-path-test");
        fs::create_dir_all(&dir).unwrap();
        assert!(validate_regular_local_file(&dir.to_string_lossy()).is_err());

        let wav = dir.join("ok.wav");
        write_test_stereo_wav(&wav, 44_100, 128);
        let wav_str = wav.to_string_lossy().into_owned();
        assert!(validate_regular_local_file(&wav_str).is_ok());

        let eng = P02AudioEngine::start();
        assert!(!eng.is_authorized_audio_path(&wav_str));
        eng.authorize_audio_path(&wav_str);
        assert!(eng.is_authorized_audio_path(&wav_str));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn vorbis_comment_skips_invalid_utf8_and_timing_math_saturates() {
        let mut vc = Vec::new();
        let vendor = b"AarE";
        vc.extend_from_slice(&(vendor.len() as u32).to_le_bytes());
        vc.extend_from_slice(vendor);
        vc.extend_from_slice(&2u32.to_le_bytes());
        let bad = b"TITLE=\xff\xfe\xfd";
        let good = b"LYRICS=[00:03.00]After Bad UTF8";
        vc.extend_from_slice(&(bad.len() as u32).to_le_bytes());
        vc.extend_from_slice(bad);
        vc.extend_from_slice(&(good.len() as u32).to_le_bytes());
        vc.extend_from_slice(good);

        assert_eq!(
            parse_vorbis_comment_lyrics(&vc).as_deref(),
            Some("[00:03.00]After Bad UTF8")
        );

        assert_eq!(ticks_to_frames(u64::MAX, 1, 96_000), u64::MAX);
        assert_eq!(frames_to_us(u64::MAX, 48_000), u64::MAX);
        assert_eq!(us_to_frames(u64::MAX, 2_000_000), u64::MAX);
    }

    #[test]
    fn replay_gain_math_clamps_peaks_and_prefers_mode_tags() {
        let rg = ReplayGainTags {
            track_gain_db: Some(-6.0),
            track_peak: Some(0.95),
            album_gain_db: Some(3.0),
            album_peak: Some(0.8),
        };
        assert!((compute_replay_gain_linear(RG_OFF, 0.0, true, &rg) - 1.0).abs() < 1e-6);
        // -6 dB -> ~0.501187
        let trk = compute_replay_gain_linear(RG_TRACK, 0.0, true, &rg);
        assert!((trk - 0.501187).abs() < 1e-3);
        // +3 dB with peak 0.8 would be 1.4125 > 1/0.8 (1.25), so anti-clipping clamps to 1.25!
        let alb = compute_replay_gain_linear(RG_ALBUM, 0.0, true, &rg);
        assert!((alb - 1.25).abs() < 1e-4);
    }

    #[test]
    fn repeat_one_and_update_queue_continue_seamlessly() {
        let dir = std::env::temp_dir().join("rhine-p02-repeat-update-test");
        let wav_a = dir.join("a.wav");
        let wav_b = dir.join("b.wav");
        write_test_stereo_wav(&wav_a, 48_000, 9_600); // 0.2s
        write_test_stereo_wav(&wav_b, 48_000, 9_600); // 0.2s

        let shared = Arc::new(AudioShared::new(48_000, 480));
        shared.output_active.store(true, Ordering::Release);
        shared.repeat_mode.store(REPEAT_ONE, Ordering::Release);

        let rb = HeapRb::<f32>::new(64_000);
        let (prod, cons) = rb.split();
        let tap_rb = HeapRb::<f32>::new(8192);
        let (tap_prod, _tap_cons) = tap_rb.split();
        let (cmd_tx, cmd_rx) = mpsc::channel();
        spawn_decoder_worker(Arc::clone(&shared), prod, cmd_rx);

        let mut cb = OutputCallbackState::new(Arc::clone(&shared), cons, tap_prod, 2);
        let slice_a = QueueSlice {
            item_id: "track-a".into(),
            asset_path: wav_a.to_string_lossy().into_owned(),
            start_ticks: 0,
            end_ticks: None,
            timebase_den: 75,
            ..Default::default()
        };
        let slice_b = QueueSlice {
            item_id: "track-b".into(),
            asset_path: wav_b.to_string_lossy().into_owned(),
            start_ticks: 0,
            end_ticks: None,
            timebase_den: 75,
            ..Default::default()
        };

        cmd_tx
            .send(DecoderCmd::LoadQueue {
                epoch: 1,
                items: vec![slice_a.clone()],
                start_index: 0,
                start_position_us: 0,
                autoplay: true,
            })
            .unwrap();

        // With REPEAT_ONE, decoder loops well past 1x track length (> 9,600 frames) without Ended!
        wait_until(Duration::from_secs(2), "repeat one decodes multiple loops", || {
            let _ = cb.pull_stereo(480);
            let _ = poll_timeline_and_ended(&shared);
            shared.timeline.lock().unwrap().total_out_frames >= 16_000
        });
        assert_eq!(shared.timeline.lock().unwrap().status, EngineStatus::Playing);

        // Switch to REPEAT_OFF and dynamically append track-b via UpdateQueue without reloading!
        shared.repeat_mode.store(REPEAT_OFF, Ordering::Release);
        let (ack, response) = mpsc::channel();
        cmd_tx
            .send(DecoderCmd::UpdateQueue {
                epoch: 1,
                items: vec![slice_a, slice_b],
                current_index: 0,
                ack,
            })
            .unwrap();
        response.recv_timeout(Duration::from_secs(2)).unwrap().unwrap();

        wait_until(Duration::from_secs(2), "transitions to track-b and reaches Ended", || {
            let _ = cb.pull_stereo(480);
            let _ = poll_timeline_and_ended(&shared);
            shared.timeline.lock().unwrap().status == EngineStatus::Ended
        });
        assert_eq!(
            shared.timeline.lock().unwrap().current_item_id.as_deref(),
            Some("track-b")
        );

        drop(cmd_tx);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn buffered_queue_remaps_all_spans_and_rejects_stale_successors() {
        let dir = std::env::temp_dir().join(format!("rhine-span-test-{}", std::process::id()));
        let wav = dir.join("three.wav");
        write_test_stereo_wav(&wav, 48_000, 14_400);
        let shared = Arc::new(AudioShared::new(48_000, 480));
        let (prod, cons) = HeapRb::<f32>::new(64_000).split();
        let (tap, _tap_cons) = HeapRb::<f32>::new(2048).split();
        let mut cb = OutputCallbackState::new(Arc::clone(&shared), cons, tap, 2);
        let (tx, rx) = mpsc::channel();
        spawn_decoder_worker(Arc::clone(&shared), prod, rx);
        let tracks: Vec<_> = (0..3).map(|i| QueueSlice {
            item_id: format!("track-{i}"),
            asset_path: wav.to_string_lossy().into_owned(),
            start_ticks: i,
            end_ticks: Some(i + 1),
            timebase_den: 10,
            ..Default::default()
        }).collect();
        tx.send(DecoderCmd::LoadQueue {
            epoch: 3, items: tracks.clone(), start_index: 0,
            start_position_us: 0, autoplay: true,
        }).unwrap();
        wait_until(Duration::from_secs(2), "buffer all CUE slices", || {
            cb.sync_flush();
            shared.decoder_eof.load(Ordering::Acquire)
        });
        let edit = |items: Vec<QueueSlice>, current_index: usize| {
            let (ack, response) = mpsc::channel();
            tx.send(DecoderCmd::UpdateQueue { epoch: 3, items, current_index, ack }).unwrap();
            response.recv_timeout(Duration::from_secs(1)).unwrap().unwrap();
        };
        cb.pull_stereo(2400);
        let mut inserted = tracks.clone();
        inserted.insert(0, QueueSlice { item_id: "intro".into(), ..tracks[0].clone() });
        edit(inserted, 1);
        assert!(!flush_pending(&shared));
        assert_eq!(shared.timeline.lock().unwrap().spans.iter()
            .map(|s| s.slice_index).collect::<Vec<_>>(), vec![1, 2, 3]);
        // Even at decoder EOF, removing the upcoming song must evict its audio.
        edit(vec![tracks[0].clone(), tracks[2].clone()], 0);
        assert!(flush_pending(&shared));
        assert_eq!(shared.timeline.lock().unwrap().last_position_us, Some(40_000));
        wait_until(Duration::from_secs(2), "refill without track 1", || {
            cb.sync_flush();
            shared.decoder_eof.load(Ordering::Acquire)
        });
        let tl = shared.timeline.lock().unwrap();
        assert_eq!(tl.spans.iter().map(|s| s.item_id.as_str()).collect::<Vec<_>>(),
            vec!["track-0", "track-2"]);
        assert_eq!(tl.total_out_frames, 7680);
        drop(tl);
        drop(tx);
        fs::remove_file(wav).unwrap();
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn failed_switch_restarts_previous_device_and_keeps_playback_position() {
        let dir = std::env::temp_dir().join(format!("rhine-switch-rollback-{}", std::process::id()));
        let wav = dir.join("out.wav");
        write_test_stereo_wav(&wav, 48_000, 48_000);
        let shared = Arc::new(AudioShared::new(48_000, 480));
        let mut active = None;
        handle_decoder_cmd(DecoderCmd::LoadQueue {
            epoch: 3, start_index: 0, start_position_us: 120_000, autoplay: true,
            items: vec![QueueSlice {
                item_id: "playing".into(), asset_path: wav.to_string_lossy().into_owned(),
                timebase_den: 75, ..Default::default()
            }],
        }, &shared, &mut active);
        let worker = Arc::clone(&shared);
        let simulated_owner = thread::spawn(move || {
            for request in [1, 2] {
                wait_until(Duration::from_secs(2), "switch request", || {
                    worker.output_ctrl.0.lock().unwrap().switch_req == request
                });
                if request == 1 {
                    worker.report_output_error("device removed".into());
                } else {
                    worker.clear_output_error();
                    worker.output_active.store(true, Ordering::Release);
                }
                worker.mark_output_attempt_done(0, request);
            }
        });
        let err = switch_output(&shared, active.as_mut(), Some("unplugged".into())).unwrap_err();
        simulated_owner.join().unwrap();
        assert_eq!(err, "device removed");
        assert_eq!(*shared.selected_device_id.lock().unwrap(), None);
        assert!(shared.playing.load(Ordering::Acquire));
        assert_eq!(shared.timeline.lock().unwrap().last_position_us, Some(120_000));
        assert_eq!(shared.timeline.lock().unwrap().status, EngineStatus::Playing);
        drop(active);
        fs::remove_file(wav).unwrap();
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn five_band_eq_bypasses_flat_and_shapes_low_shelf_accurately() {
        let sr = 48_000u32;
        let frames = 4096usize;
        let gen_sine = |freq: f32| -> Vec<f32> {
            let mut buf = vec![0.0f32; frames * 2];
            for f in 0..frames {
                let v = (2.0 * PI * freq * f as f32 / sr as f32).sin() * 0.25;
                buf[f * 2] = v;
                buf[f * 2 + 1] = v;
            }
            buf
        };
        let rms_tail = |buf: &[f32]| -> f32 {
            let start = (frames / 2) * 2;
            let mut sum = 0.0f64;
            let mut cnt = 0usize;
            for i in (start..buf.len()).step_by(2) {
                sum += (buf[i] as f64) * (buf[i] as f64);
                cnt += 1;
            }
            (sum / cnt.max(1) as f64).sqrt() as f32
        };

        let mut eq = FiveBandEq::default();
        let src = gen_sine(25.0);
        let base_rms = rms_tail(&src);

        let mut flat_buf = src.clone();
        eq.reconfigure(true, 1, sr, [0.0; EQ_BAND_COUNT]);
        eq.process_interleaved(&mut flat_buf, frames);
        assert!((rms_tail(&flat_buf) - base_rms).abs() < 1e-5);

        let mut boost_buf = src.clone();
        eq.reset_state();
        eq.reconfigure(true, 2, sr, [6.0, 0.0, 0.0, 0.0, 0.0]);
        eq.process_interleaved(&mut boost_buf, frames);
        let boost_ratio = rms_tail(&boost_buf) / base_rms;
        assert!(boost_ratio > 1.8 && boost_ratio < 2.08, "unexpected +6dB ratio: {boost_ratio}");

        let mut cut_buf = src;
        eq.reset_state();
        eq.reconfigure(true, 3, sr, [-6.0, 0.0, 0.0, 0.0, 0.0]);
        eq.process_interleaved(&mut cut_buf, frames);
        let cut_ratio = rms_tail(&cut_buf) / base_rms;
        assert!(cut_ratio > 0.48 && cut_ratio < 0.56, "unexpected -6dB ratio: {cut_ratio}");
    }
}
