use crate::config::{defaults::AppInfo, store::default_config_dir};
use std::fs;
use std::sync::OnceLock;
use tracing_appender::non_blocking::WorkerGuard;
use tracing_subscriber::{fmt, layer::SubscriberExt, util::SubscriberInitExt, EnvFilter};

static LOG_GUARD: OnceLock<WorkerGuard> = OnceLock::new();

/// Initializes structured logging with rolling log files in `~/.anilist-vlc/logs/`.
pub fn init_logging() {
    if LOG_GUARD.get().is_some() {
        return;
    }

    let Ok(config_dir) = default_config_dir() else {
        return;
    };
    let log_dir = config_dir.join(AppInfo::LOG_DIR);
    if fs::create_dir_all(&log_dir).is_err() {
        return;
    }

    let file_appender = tracing_appender::rolling::daily(&log_dir, "combined.log");
    let (non_blocking, guard) = tracing_appender::non_blocking(file_appender);
    let _ = LOG_GUARD.set(guard);

    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));

    let file_layer = fmt::layer()
        .with_writer(non_blocking)
        .with_ansi(false)
        .with_target(false);

    if cfg!(debug_assertions) {
        let console_layer = fmt::layer().with_target(false);
        let _ = tracing_subscriber::registry()
            .with(filter)
            .with(file_layer)
            .with(console_layer)
            .try_init();
    } else {
        let _ = tracing_subscriber::registry()
            .with(filter)
            .with(file_layer)
            .try_init();
    }
}
