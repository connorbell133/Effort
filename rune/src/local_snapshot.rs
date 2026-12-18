//! Best-effort local preferences. Only the latest complete snapshot matters.

use std::path::PathBuf;
use std::sync::{
    Arc, Mutex,
    mpsc::{SyncSender, sync_channel},
};
use std::thread::{self, JoinHandle};

use crate::engine::recovery::write_atomic;

/// Keep at most one pending replacement while the previous save is on disk.
pub struct SnapshotWriter {
    latest: Arc<Mutex<Option<String>>>,
    worker: Option<(SyncSender<()>, JoinHandle<()>)>,
}

impl SnapshotWriter {
    pub fn new(path: PathBuf, label: &'static str) -> Self {
        let latest = Arc::new(Mutex::new(None::<String>));
        let pending = Arc::clone(&latest);
        let (signal, ready) = sync_channel(1);
        let worker = thread::spawn(move || {
            while ready.recv().is_ok() {
                let next = pending.lock().unwrap().take();
                let Some(data) = next else { continue };
                let result = path
                    .parent()
                    .map_or(Ok(()), std::fs::create_dir_all)
                    .and_then(|_| write_atomic(&path, data.as_bytes()));
                if let Err(e) = result {
                    eprintln!("could not save {label}: {e}");
                }
            }
        });
        Self {
            latest,
            worker: Some((signal, worker)),
        }
    }

    pub fn save(&self, data: String) {
        *self.latest.lock().unwrap() = Some(data);
        // A full channel already has a wakeup for the newest snapshot.
        if let Some((signal, _)) = &self.worker {
            let _ = signal.try_send(());
        }
    }
}

impl Drop for SnapshotWriter {
    fn drop(&mut self) {
        if let Some((signal, worker)) = self.worker.take() {
            drop(signal);
            let _ = worker.join();
        }
    }
}
