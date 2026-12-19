pub mod desktop;
pub mod mpc;
pub mod mpv;
pub mod multi;
pub mod vlc;
pub mod web;

pub use desktop::DesktopMediaAdapter;
pub use mpc::MpcPlayerAdapter;
pub use mpv::MpvPlayerAdapter;
pub use multi::MultiMediaPlayerAdapter;
pub use vlc::VlcPlayerAdapter;
pub use web::WebMediaPlayerAdapter;
