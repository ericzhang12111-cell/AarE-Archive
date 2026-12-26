use serde::{Deserialize, Serialize};

#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackSlice {
    pub item_id: String,
    pub asset_path: String,
    pub start_ticks: u64,
    pub end_ticks: Option<u64>,
    pub timebase_den: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artist: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub album: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub track_no: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub year: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_us: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sample_rate: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bit_depth: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replay_gain_track_db: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replay_gain_track_peak: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replay_gain_album_db: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replay_gain_album_peak: Option<f32>,
}

impl PlaybackSlice {
    pub fn is_valid(&self) -> bool {
        const JS_MAX: u64 = (1 << 53) - 1;
        !self.item_id.is_empty()
            && !self.asset_path.is_empty()
            && self.timebase_den > 0
            && self.start_ticks <= JS_MAX
            && self
                .end_ticks
                .is_none_or(|end| end > self.start_ticks && end <= JS_MAX)
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioTelemetryFrame {
    pub queue_epoch: u32,
    pub current_item_id: String,
    pub presentation_time_us: u64,
    pub bands: Vec<f32>,
    pub peak: f32,
    pub rms: f32,
    pub correlation: f32,
    pub bass: f32,
    pub scope: Option<Vec<f32>>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum AudioState {
    Idle,
    Playing,
    Paused,
    Ended,
    Error,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioStateEvent {
    pub queue_epoch: u32,
    pub current_item_id: Option<String>,
    pub state: AudioState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub position_us: Option<u64>,
    pub duration_us: Option<u64>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioOutputDeviceInfo {
    pub id: String,
    pub name: String,
    pub is_default: bool,
    pub sample_rate: u32,
    pub channels: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioOutputDevicesPayload {
    pub selected_device_id: Option<String>,
    pub active_device_name: String,
    pub active_sample_rate: u32,
    pub active_channels: u32,
    pub devices: Vec<AudioOutputDeviceInfo>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioWaveformPayload {
    pub item_id: String,
    pub bins: usize,
    pub peaks: Vec<f32>,
    pub rms: Vec<f32>,
    pub duration_us: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioLyricsPayload {
    pub item_id: String,
    pub source: String,
    pub raw_text: Option<String>,
    pub file_name: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn state_reports_slice_time_and_allows_unknown_duration() {
        let event = AudioStateEvent {
            queue_epoch: 2,
            current_item_id: Some("disc1-02".into()),
            state: AudioState::Paused,
            position_us: Some(123_456),
            duration_us: None,
            message: None,
        };
        assert_eq!(
            serde_json::to_value(event).unwrap(),
            serde_json::json!({
                "queueEpoch": 2, "currentItemId": "disc1-02", "state": "paused",
                "positionUs": 123456, "durationUs": null, "message": null
            })
        );
    }

    #[test]
    fn shared_cue_fixture_has_contiguous_ranges() {
        let slices: Vec<PlaybackSlice> =
            serde_json::from_str(include_str!("../../tests/slices.json")).unwrap();
        assert!(slices.iter().all(PlaybackSlice::is_valid));
        assert_eq!(slices[0].end_ticks, Some(slices[1].start_ticks));
        assert_eq!(slices[1].end_ticks, None);
    }
}
