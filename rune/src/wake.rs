//! The wakes the window's polls ask for again each time they run. An unkeyed wake adds to those
//! already waiting, so a poll that repeats one doubles its own polls each time anything else
//! wakes the window. A keyed wake replaces the last one of its kind.

use rune::WakeKey;

/// One variant per wait: two waits that shared a key would cancel each other.
#[derive(Clone, Copy)]
pub enum Wake {
    Composer,
    Inspector,
    Owner,
    Settling,
    Reads,
    Screen,
    Approvals,
    Notes,
    Assign,
    MicMeter,
    MicModel,
    MicSettings,
    SetupGithubStale,
    SetupLoad,
    SetupToolsStale,
    SetupHarnessStale,
    SetupLinearStale,
    SetupRefresh,
}

impl From<Wake> for WakeKey {
    fn from(wake: Wake) -> Self {
        Self::new(wake as u64)
    }
}
