use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Phases of the emotion-regulation evaluation loop: a scale answered before
/// a regulation activity (`baseline`) and again afterwards (`post`).
pub const PHASE_BASELINE: &str = "baseline";
pub const PHASE_POST: &str = "post";

pub const CONDITION_NATURAL_RECOVERY: &str = "natural_recovery";
pub const CONDITION_REGULATION: &str = "regulation";

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveScaleRecordInput {
    pub user_id: String,
    pub subject_id: Option<String>,
    pub scale_id: String,
    pub phase: String,
    pub dimension_scores: BTreeMap<String, f64>,
    pub raw_answers: serde_json::Value,
    /// Target emotion configured by the evaluation wizard.
    pub emotion: Option<String>,
    /// Wizard condition of this run: `natural_recovery` or `regulation`.
    #[serde(default)]
    pub condition: Option<String>,
    /// Planned window in minutes, including 0.5 for single-track music.
    pub duration_minutes: Option<f64>,
    /// True when the operator skipped part of the regulation window after an
    /// explicit confirmation (strong-duration-constraint escape hatch).
    #[serde(default)]
    pub regulation_skipped: bool,
    /// Dimension keys actually measured by this submission; `None` on legacy
    /// payloads that predate measured-dimension marking.
    #[serde(default)]
    pub measured_dimensions: Option<Vec<String>>,
    /// Experiment run associated with this measurement.
    #[serde(default)]
    pub experiment_run_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScaleRecord {
    pub experiment_run_id: Option<String>,
    pub id: String,
    pub user_id: String,
    pub subject_id: Option<String>,
    pub scale_id: String,
    pub phase: String,
    pub dimension_scores: serde_json::Value,
    /// Stored answers JSON, parsed on demand via [`RawAnswers::value`] (the
    /// history/export scans never read it, so it is not paid per row).
    pub raw_answers: RawAnswers,
    pub created_at: String,
    pub emotion: Option<String>,
    pub condition: Option<String>,
    pub duration_minutes: Option<f64>,
    pub regulation_skipped: bool,
    pub measured_dimensions: Option<Vec<String>>,
}

/// The method and test flag belong to the linked run, not to a rating supplied
/// by the client. Old natural-recovery runs could carry a stale music method.
pub struct LinkedMeasurement {
    pub record: ScaleRecord,
    pub run_id: String,
    pub session: Option<u16>,
    pub method: Option<String>,
    pub hardware_test: bool,
}

impl LinkedMeasurement {
    pub fn new(
        record: ScaleRecord,
        run_id: String,
        session: Option<u16>,
        method: Option<String>,
        hardware_test: bool,
    ) -> Self {
        let method = method.filter(|value| {
            record.condition.as_deref() == Some(CONDITION_REGULATION)
                && matches!(value.as_str(), "music" | "video")
        });
        Self {
            record,
            run_id,
            session,
            method,
            hardware_test,
        }
    }
}

/// Lazily parsed `raw_answers` payload of a scale record.
///
/// Row loading keeps the stored JSON text verbatim so the history and export
/// scans never
/// pay the per-row `serde_json` parse — nothing in them reads the answers.
/// The structured value is built on demand where it is actually consumed:
/// the single-pair export report and the serialized IPC payloads.
#[derive(Debug, Clone)]
pub struct RawAnswers(pub(crate) String);

impl RawAnswers {
    /// Parses the stored JSON strictly on demand: like `dimension_scores`, a
    /// corrupt payload must surface instead of silently degrading to `{}`.
    pub fn value(&self) -> Result<serde_json::Value, String> {
        serde_json::from_str(&self.0).map_err(|_| "Failed to parse stored raw answers.".to_string())
    }
}

// Compares the parsed payloads so records whose stored text differs only in
// whitespace or key order still compare equal, like the old eager field.
impl PartialEq for RawAnswers {
    fn eq(&self, other: &Self) -> bool {
        self.value() == other.value()
    }
}

// Serializes exactly like the old eager `serde_json::Value` field: parse,
// then let the value serialize, keeping every IPC payload identical.
impl Serialize for RawAnswers {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        match self.value() {
            Ok(value) => value.serialize(serializer),
            Err(message) => Err(serde::ser::Error::custom(message)),
        }
    }
}
