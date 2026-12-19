use anilist_vlc_core::application::formatters::{
    format_clock, format_source_label, truncate_chars,
};
use anilist_vlc_core::application::{
    AnimeTitleParser, BuildPresenceInput, BuildPresenceUseCase, MediaResolverService,
    SyncProgressInput, SyncProgressUseCase,
};
use anilist_vlc_core::config::defaults::AniListEndpoints;
use anilist_vlc_core::config::{
    AniListSettingsPatch, AppSettingsPatch, ConfigStore, HistoryStore, SyncPreferencesPatch,
    TitleMappingStore, VlcSettings,
};
use anilist_vlc_core::domain::models::{
    AniListHealth, AnimeReleaseStatus, AuthProfile, ConnectionStatus, DiscordHealth,
    ExternalPlayersHealth, FuzzyDate, MediaFormat, MediaInfo, MediaListStatus, ParsedTitle,
    PlaybackState, PlaybackStatus, RateLimitInfo, SaveProgressDates, SavedProgress, ServiceHealth,
    SyncStatus, UserIdentifier, UserMediaListEntry, VlcHealth, WebHealth,
};
use anilist_vlc_core::domain::ports::{
    AnimeClient, AuthCallbackHandler, AuthService, MediaPlayerAdapter, PresenceService,
    TitleTranslator,
};
use anilist_vlc_core::domain::presence::DiscordActivity;
use anilist_vlc_core::error::{AppError, AppResult};
use anilist_vlc_core::infrastructure::anilist::auth::extract_access_token;
use anilist_vlc_core::infrastructure::anilist::{AniListAuthService, AniListClient};
use anilist_vlc_core::infrastructure::cache::{DiskCacheStore, SingleFlight, TtlCache};
use anilist_vlc_core::infrastructure::discord::adapter::has_activity_changed;
use anilist_vlc_core::infrastructure::discord::ipc::activity_to_json;
use anilist_vlc_core::infrastructure::http::build_http_client;
use anilist_vlc_core::infrastructure::players::{VlcPlayerAdapter, WebMediaPlayerAdapter};
use anilist_vlc_core::infrastructure::rate_limit::RateLimitManager;
use anilist_vlc_core::orchestrator::controller::apply_episode_offset;
use anilist_vlc_core::orchestrator::{OrchestratorDeps, ServiceManager, SyncOrchestrator};
use async_trait::async_trait;
use axum::routing::post;
use axum::{Json, Router};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tempfile::TempDir;
use tokio::net::TcpListener;
use tokio::sync::{watch, Notify};

type SavedCall = (i64, u32, Option<MediaListStatus>, Option<SaveProgressDates>);

#[derive(Default)]
struct FakeCalls {
    list: AtomicUsize,
    search: AtomicUsize,
    by_id: AtomicUsize,
    batch_search: AtomicUsize,
    translate: AtomicUsize,
    saved: Mutex<Vec<SavedCall>>,
}

type SearchFn = Box<dyn Fn(&str) -> Vec<MediaInfo> + Send + Sync>;
type ListFn = Box<dyn Fn() -> Vec<UserMediaListEntry> + Send + Sync>;

struct FakeAniListClient {
    calls: Arc<FakeCalls>,
    list_fn: ListFn,
    search_fn: SearchFn,
}

impl FakeAniListClient {
    fn new(
        list_fn: impl Fn() -> Vec<UserMediaListEntry> + Send + Sync + 'static,
        search_fn: impl Fn(&str) -> Vec<MediaInfo> + Send + Sync + 'static,
    ) -> Self {
        Self {
            calls: Arc::new(FakeCalls::default()),
            list_fn: Box::new(list_fn),
            search_fn: Box::new(search_fn),
        }
    }
}

#[async_trait]
impl AnimeClient for FakeAniListClient {
    fn set_access_token(&self, _token: String) {}

    async fn get_viewer(&self, _token_override: Option<&str>) -> AppResult<AuthProfile> {
        Ok(AuthProfile {
            user_id: 1,
            username: "tester".to_string(),
            avatar_url: None,
        })
    }

    async fn get_user_anime_list(
        &self,
        _user: &UserIdentifier,
    ) -> AppResult<Vec<UserMediaListEntry>> {
        self.calls.list.fetch_add(1, Ordering::SeqCst);
        Ok((self.list_fn)())
    }

    async fn search_anime(&self, query: &str) -> AppResult<Vec<MediaInfo>> {
        self.calls.search.fetch_add(1, Ordering::SeqCst);
        Ok((self.search_fn)(query))
    }

    async fn get_media_by_id(&self, media_id: i64) -> AppResult<Option<MediaInfo>> {
        self.calls.by_id.fetch_add(1, Ordering::SeqCst);
        if let Some(entry) = (self.list_fn)().into_iter().find(|e| e.media_id == media_id) {
            return Ok(Some(entry.media));
        }
        Ok((self.search_fn)(&format!("id:{media_id}"))
            .into_iter()
            .find(|m| m.id == media_id))
    }

    async fn search_anime_batch(&self, queries: &[String]) -> AppResult<Vec<MediaInfo>> {
        self.calls.batch_search.fetch_add(1, Ordering::SeqCst);
        let mut seen = std::collections::HashSet::new();
        let mut out = Vec::new();
        for q in queries {
            for item in (self.search_fn)(q) {
                if seen.insert(item.id) {
                    out.push(item);
                }
            }
        }
        Ok(out)
    }

    async fn save_progress(
        &self,
        media_id: i64,
        progress: u32,
        status: Option<MediaListStatus>,
        dates: Option<SaveProgressDates>,
    ) -> AppResult<SavedProgress> {
        self.calls
            .saved
            .lock()
            .unwrap()
            .push((media_id, progress, status, dates.clone()));
        Ok(SavedProgress {
            media_id,
            progress,
            status: status.unwrap_or(MediaListStatus::Current),
            score_raw: None,
            started_at: dates.as_ref().and_then(|d| d.started_at.clone()),
            completed_at: dates.and_then(|d| d.completed_at),
        })
    }
}

struct FakeTranslator {
    calls: Arc<FakeCalls>,
    map_fn: Box<dyn Fn(&str) -> String + Send + Sync>,
}

impl FakeTranslator {
    fn new(calls: Arc<FakeCalls>, map_fn: impl Fn(&str) -> String + Send + Sync + 'static) -> Self {
        Self {
            calls,
            map_fn: Box::new(map_fn),
        }
    }

    fn identity() -> Arc<Self> {
        Arc::new(Self::new(Arc::new(FakeCalls::default()), |s| s.to_string()))
    }
}

#[async_trait]
impl TitleTranslator for FakeTranslator {
    async fn to_english(&self, title: &str) -> String {
        self.calls.translate.fetch_add(1, Ordering::SeqCst);
        (self.map_fn)(title)
    }
}

fn make_media(id: i64, title: &str) -> MediaInfo {
    MediaInfo {
        id,
        title: title.to_string(),
        english_title: None,
        native_title: None,
        synonyms: None,
        cover_image: None,
        episodes: None,
        duration: None,
        format: None,
        genres: None,
        average_score: None,
        season: None,
        year: None,
        status: None,
        next_airing_episode: None,
        site_url: format!("https://anilist.co/anime/{id}"),
    }
}

#[test]
fn title_parser_handles_standard_numeric_season_movie_year_and_hints() {
    let parser = AnimeTitleParser::new();

    assert_eq!(
        parser.parse_title(
            "[SubsPlease] Sousou no Frieren - 12 (1080p) [1234ABCD].mkv",
            None
        ),
        ParsedTitle {
            title: "Sousou no Frieren".to_string(),
            episode: Some(12),
            season: None,
            year: None,
        }
    );

    assert_eq!(
        parser.parse_title("86 - Eighty Six - 01.mkv", None),
        ParsedTitle {
            title: "86 - Eighty Six".to_string(),
            episode: Some(1),
            season: None,
            year: None,
        }
    );

    assert_eq!(
        parser.parse_title("Mob Psycho 100 - 05 (1080p).mkv", None),
        ParsedTitle {
            title: "Mob Psycho 100".to_string(),
            episode: Some(5),
            season: None,
            year: None,
        }
    );

    assert_eq!(
        parser.parse_title("Steins;Gate 0 - 03.mkv", None),
        ParsedTitle {
            title: "Steins;Gate 0".to_string(),
            episode: Some(3),
            season: None,
            year: None,
        }
    );

    assert_eq!(
        parser.parse_title("Jujutsu Kaisen Season 2 - Episode 04.mkv", None),
        ParsedTitle {
            title: "Jujutsu Kaisen Season 2".to_string(),
            episode: Some(4),
            season: Some(2),
            year: None,
        }
    );

    assert_eq!(
        parser.parse_title("Attack on Titan 2x05.mkv", None),
        ParsedTitle {
            title: "Attack on Titan".to_string(),
            episode: Some(5),
            season: Some(2),
            year: None,
        }
    );

    assert_eq!(
        parser.parse_title("Kimi no Na wa Episode Movie.mp4", None),
        ParsedTitle {
            title: "Kimi no Na wa".to_string(),
            episode: Some(1),
            season: None,
            year: None,
        }
    );

    assert_eq!(
        parser.parse_title("[Muse] Solo Leveling", Some("7")),
        ParsedTitle {
            title: "Solo Leveling".to_string(),
            episode: Some(7),
            season: None,
            year: None,
        }
    );

    assert_eq!(
        parser.parse_title("Magic Knight Rayearth (2026) - 10 (1080p).mkv", None),
        ParsedTitle {
            title: "Magic Knight Rayearth".to_string(),
            episode: Some(10),
            season: None,
            year: Some(2026),
        }
    );

    assert_eq!(
        parser.parse_title("Hunter x Hunter (2011) - 01.mkv", None),
        ParsedTitle {
            title: "Hunter x Hunter".to_string(),
            episode: Some(1),
            season: None,
            year: Some(2011),
        }
    );

    assert_eq!(
        parser.parse_title("Bleach: Thousand-Year Blood War S1:E5", None),
        ParsedTitle {
            title: "Bleach: Thousand-Year Blood War".to_string(),
            episode: Some(5),
            season: Some(1),
            year: None,
        }
    );

    assert_eq!(
        parser.parse_title("Bleach S02E04.mkv", None),
        ParsedTitle {
            title: "Bleach".to_string(),
            episode: Some(4),
            season: Some(2),
            year: None,
        }
    );

    assert_eq!(
        parser.parse_title("Medalist M1 E12", None),
        ParsedTitle {
            title: "Medalist".to_string(),
            episode: Some(12),
            season: Some(1),
            year: None,
        }
    );
}

#[tokio::test]
async fn ttl_cache_handles_hits_expiration_eviction_delete_and_clear() {
    let cache = TtlCache::new(40, 2);
    cache.set("a", 1);
    cache.set("b", 2);
    assert_eq!(cache.get(&"a"), Some(1));

    // Adding a 3rd entry evicts oldest ('a')
    cache.set("c", 3);
    assert_eq!(cache.get(&"a"), None);
    assert_eq!(cache.get(&"b"), Some(2));
    assert_eq!(cache.get(&"c"), Some(3));

    assert!(cache.delete(&"b"));
    assert!(!cache.contains(&"b"));

    tokio::time::sleep(Duration::from_millis(60)).await;
    assert_eq!(cache.get(&"c"), None);

    cache.set_with_ttl("x", 99, 5000);
    cache.clear();
    assert_eq!(cache.get(&"x"), None);
}

#[tokio::test]
async fn resolver_uses_cache_watching_list_search_priority_and_translation_fallback() {
    let mut m1 = make_media(101, "Sousou no Frieren");
    m1.english_title = Some("Frieren: Beyond Journey's End".to_string());
    m1.synonyms = Some(vec!["Frieren".to_string()]);
    m1.episodes = Some(28);

    let mut m2 = make_media(202, "Jujutsu Kaisen");
    m2.episodes = Some(24);

    let mut m2_s2 = make_media(203, "Jujutsu Kaisen 2nd Season");
    m2_s2.english_title = Some("Jujutsu Kaisen Season 2".to_string());
    m2_s2.episodes = Some(23);

    let mut m3 = make_media(303, "Attack on Titan");
    m3.english_title = Some("Attack on Titan".to_string());
    m3.synonyms = Some(vec!["Shingeki no Kyojin".to_string()]);
    m3.episodes = Some(25);

    let m1_c = m1.clone();
    let m2_c = m2.clone();
    let m2_s2_c = m2_s2.clone();
    let m3_c = m3.clone();

    let client = Arc::new(FakeAniListClient::new(
        move || {
            vec![
                UserMediaListEntry {
                    media_id: 101,
                    progress: 5,
                    status: MediaListStatus::Current,
                    score_raw: None,
                    updated_at: None,
                    started_at: None,
                    completed_at: None,
                    media: m1_c.clone(),
                },
                UserMediaListEntry {
                    media_id: 203,
                    progress: 2,
                    status: MediaListStatus::Current,
                    score_raw: None,
                    updated_at: None,
                    started_at: None,
                    completed_at: None,
                    media: m2_s2_c.clone(),
                },
                UserMediaListEntry {
                    media_id: 303,
                    progress: 1,
                    status: MediaListStatus::Planning,
                    score_raw: None,
                    updated_at: None,
                    started_at: None,
                    completed_at: None,
                    media: m3_c.clone(),
                },
            ]
        },
        move |q| {
            if q.to_lowercase().contains("jujutsu") {
                vec![m2_c.clone(), m2_s2.clone()]
            } else {
                vec![]
            }
        },
    ));

    let calls = Arc::clone(&client.calls);
    let translator = Arc::new(FakeTranslator::new(Arc::clone(&calls), |text| {
        if text == "Serangan Titan" {
            "Attack on Titan".to_string()
        } else {
            text.to_string()
        }
    }));

    let resolver = MediaResolverService::new(client, translator);
    let user = UserIdentifier::Username("tester".to_string());

    // 1. Exact match in user list -> 0 search calls
    let exact = resolver
        .resolve(
            "Frieren: Beyond Journey's End",
            Some(&user),
            None,
            None,
            None,
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(exact.media.id, 101);
    assert_eq!(calls.list.load(Ordering::SeqCst), 1);
    assert_eq!(calls.search.load(Ordering::SeqCst), 0);

    // 2. Repeat same query -> cache hit (0 list calls, 0 search calls)
    let cached = resolver
        .resolve(
            "Frieren: Beyond Journey's End",
            Some(&user),
            None,
            None,
            None,
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(cached.media.id, 101);
    assert_eq!(calls.list.load(Ordering::SeqCst), 1);
    assert_eq!(calls.search.load(Ordering::SeqCst), 0);

    // 3. Search prioritizes user list season (203 over 202)
    let prioritized = resolver
        .resolve("Jujutsu Kaisen", Some(&user), None, None, None)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(prioritized.media.id, 203);
    assert_eq!(calls.search.load(Ordering::SeqCst), 1);

    // 4. Empty search falls back to translator + fuzzy user list match
    let translated = resolver
        .resolve("Serangan Titan", Some(&user), None, None, None)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(translated.media.id, 303);
    assert_eq!(calls.translate.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn resolver_picks_food_wars_tv_over_ova_and_expands_s2_part2() {
    let mut food_wars_tv = make_media(20923, "Shokugeki no Souma");
    food_wars_tv.english_title = Some("Food Wars!".to_string());
    food_wars_tv.format = Some(MediaFormat::Tv);
    food_wars_tv.episodes = Some(24);

    let mut food_wars_ova = make_media(21691, "Shokugeki no Souma OVA");
    food_wars_ova.english_title = Some("Food Wars! Shokugeki no Soma OVA".to_string());
    food_wars_ova.format = Some(MediaFormat::Ova);
    food_wars_ova.episodes = Some(2);

    let mut yozakura_s2 = make_media(182578, "Yozakura-san Chi no Daisakusen 2nd Season");
    yozakura_s2.english_title = Some("Mission: Yozakura Family Season 2".to_string());
    yozakura_s2.format = Some(MediaFormat::Tv);
    yozakura_s2.episodes = Some(12);

    let mut yozakura_s2_p2 = make_media(213657, "Yozakura-san Chi no Daisakusen 2nd Season Part 2");
    yozakura_s2_p2.english_title = Some("Mission: Yozakura Family Season 2 Part 2".to_string());
    yozakura_s2_p2.format = Some(MediaFormat::Tv);

    let fw_tv = food_wars_tv.clone();
    let fw_ova = food_wars_ova.clone();
    let list_client = Arc::new(FakeAniListClient::new(
        move || {
            vec![
                UserMediaListEntry {
                    media_id: 20923,
                    progress: 24,
                    status: MediaListStatus::Completed,
                    score_raw: None,
                    updated_at: None,
                    started_at: None,
                    completed_at: None,
                    media: fw_tv.clone(),
                },
                UserMediaListEntry {
                    media_id: 21691,
                    progress: 2,
                    status: MediaListStatus::Completed,
                    score_raw: None,
                    updated_at: None,
                    started_at: None,
                    completed_at: None,
                    media: fw_ova.clone(),
                },
            ]
        },
        |_| vec![],
    ));
    let list_calls = Arc::clone(&list_client.calls);
    let list_resolver = MediaResolverService::new(list_client, FakeTranslator::identity());
    let user = UserIdentifier::Username("tester".to_string());

    let from_list = list_resolver
        .resolve(
            "Food Wars! Shokugeki no Soma",
            Some(&user),
            Some(22),
            None,
            None,
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(from_list.media.id, 20923);
    assert_eq!(
        from_list.list_entry.unwrap().status,
        MediaListStatus::Completed
    );
    assert_eq!(list_calls.search.load(Ordering::SeqCst), 0);

    let search_client = Arc::new(FakeAniListClient::new(Vec::new, move |query| match query {
        "Food Wars! Shokugeki no Soma" => vec![food_wars_ova.clone()],
        "Food Wars" => vec![food_wars_tv.clone(), food_wars_ova.clone()],
        q if q.contains("S2") => vec![],
        "Yozakura-san Chi no Daisakusen Season 2" => {
            vec![yozakura_s2.clone(), yozakura_s2_p2.clone()]
        }
        _ => vec![],
    }));
    let search_resolver = MediaResolverService::new(search_client, FakeTranslator::identity());

    let resolved_fw = search_resolver
        .resolve("Food Wars! Shokugeki no Soma", None, Some(22), None, None)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(resolved_fw.media.id, 20923);

    let resolved_yozakura = search_resolver
        .resolve(
            "Yozakura-san Chi no Daisakusen S2 Part 2",
            None,
            Some(2),
            None,
            None,
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(resolved_yozakura.media.id, 213657);
}

#[tokio::test]
async fn resolver_distinguishes_movie_vs_tv_duration_without_breaking_1h_premieres() {
    let mut bunny_tv = make_media(
        101291,
        "Seishun Buta Yarou wa Bunny Girl Senpai no Yume wo Minai",
    );
    bunny_tv.english_title = Some("Rascal Does Not Dream of Bunny Girl Senpai".to_string());
    bunny_tv.format = Some(MediaFormat::Tv);
    bunny_tv.episodes = Some(13);
    bunny_tv.duration = Some(25);

    let mut dreaming_movie = make_media(
        104157,
        "Seishun Buta Yarou wa Yumemiru Shoujo no Yume wo Minai",
    );
    dreaming_movie.english_title = Some("Rascal Does Not Dream of a Dreaming Girl".to_string());
    dreaming_movie.format = Some(MediaFormat::Movie);
    dreaming_movie.episodes = Some(1);
    dreaming_movie.duration = Some(90);

    let mut dear_movie = make_media(199340, "Seishun Buta Yarou wa Dear Friend no Yume wo Minai");
    dear_movie.english_title = Some("Rascal Does Not Dream of a Dear Friend".to_string());
    dear_movie.format = Some(MediaFormat::Movie);
    dear_movie.episodes = Some(1);
    dear_movie.duration = Some(118);

    let mut oshi_tv = make_media(150672, "【Oshi no Ko】");
    oshi_tv.english_title = Some("Oshi no Ko".to_string());
    oshi_tv.format = Some(MediaFormat::Tv);
    oshi_tv.episodes = Some(11);
    oshi_tv.duration = Some(30);

    let mut rezero_tv = make_media(21355, "Re:Zero kara Hajimeru Isekai Seikatsu");
    rezero_tv.english_title = Some("Re:ZERO -Starting Life in Another World-".to_string());
    rezero_tv.format = Some(MediaFormat::Tv);
    rezero_tv.episodes = Some(25);
    rezero_tv.duration = Some(25);

    let mut rezero_movie = make_media(
        100049,
        "Re:Zero kara Hajimeru Isekai Seikatsu - Memory Snow",
    );
    rezero_movie.english_title =
        Some("Re:ZERO -Starting Life in Another World- Memory Snow".to_string());
    rezero_movie.format = Some(MediaFormat::Movie);
    rezero_movie.episodes = Some(1);
    rezero_movie.duration = Some(60);

    let list_items = vec![
        UserMediaListEntry {
            media_id: 101291,
            progress: 13,
            status: MediaListStatus::Completed,
            score_raw: None,
            updated_at: None,
            started_at: None,
            completed_at: None,
            media: bunny_tv.clone(),
        },
        UserMediaListEntry {
            media_id: 104157,
            progress: 0,
            status: MediaListStatus::Repeating,
            score_raw: None,
            updated_at: None,
            started_at: None,
            completed_at: None,
            media: dreaming_movie.clone(),
        },
        UserMediaListEntry {
            media_id: 199340,
            progress: 0,
            status: MediaListStatus::Planning,
            score_raw: None,
            updated_at: None,
            started_at: None,
            completed_at: None,
            media: dear_movie.clone(),
        },
        UserMediaListEntry {
            media_id: 150672,
            progress: 0,
            status: MediaListStatus::Current,
            score_raw: None,
            updated_at: None,
            started_at: None,
            completed_at: None,
            media: oshi_tv,
        },
        UserMediaListEntry {
            media_id: 21355,
            progress: 0,
            status: MediaListStatus::Current,
            score_raw: None,
            updated_at: None,
            started_at: None,
            completed_at: None,
            media: rezero_tv,
        },
        UserMediaListEntry {
            media_id: 100049,
            progress: 1,
            status: MediaListStatus::Completed,
            score_raw: None,
            updated_at: None,
            started_at: None,
            completed_at: None,
            media: rezero_movie,
        },
    ];

    let client = Arc::new(FakeAniListClient::new(
        move || list_items.clone(),
        move |query| {
            if query.to_lowercase().contains("rascal") {
                vec![bunny_tv.clone(), dreaming_movie.clone(), dear_movie.clone()]
            } else {
                vec![]
            }
        },
    ));
    let calls = Arc::clone(&client.calls);
    let translator = Arc::new(FakeTranslator::new(calls, |text| {
        if text.contains("Anak Berandalan") {
            "Rascal Does Not Dream of Bunny Girl Senpai".to_string()
        } else {
            text.to_string()
        }
    }));

    let resolver = MediaResolverService::new(client, translator);
    let user = UserIdentifier::Username("tester".to_string());

    let id_movie = resolver
        .resolve(
            "Anak Berandalan Tidak Memimpikan Senior Dengan Kostum Kelinci",
            Some(&user),
            Some(1),
            Some(5400.0),
            None,
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(id_movie.media.id, 104157);

    let cr_90m = resolver
        .resolve(
            "Rascal Does Not Dream Series",
            Some(&user),
            Some(1),
            Some(5400.0),
            None,
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(cr_90m.media.id, 104157);

    let cr_118m = resolver
        .resolve(
            "Rascal Does Not Dream Series",
            Some(&user),
            Some(1),
            Some(7080.0),
            None,
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(cr_118m.media.id, 199340);

    let cr_25m = resolver
        .resolve(
            "Rascal Does Not Dream Series",
            Some(&user),
            Some(1),
            Some(1500.0),
            None,
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(cr_25m.media.id, 101291);

    let oshi_ep1 = resolver
        .resolve("Oshi no Ko", Some(&user), Some(1), Some(4920.0), None)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(oshi_ep1.media.id, 150672);

    let rezero_ep1 = resolver
        .resolve(
            "Re:Zero kara Hajimeru Isekai Seikatsu",
            Some(&user),
            Some(1),
            Some(3000.0),
            None,
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(rezero_ep1.media.id, 21355);
}

#[tokio::test]
async fn resolver_3tier_priority_and_releasing_boost_for_remakes() {
    let mut rayearth_1994 = make_media(435, "Magic Knight Rayearth");
    rayearth_1994.english_title = Some("Magic Knight Rayearth".to_string());
    rayearth_1994.format = Some(MediaFormat::Tv);
    rayearth_1994.episodes = Some(20);
    rayearth_1994.year = Some(1994);
    rayearth_1994.status = Some(AnimeReleaseStatus::Finished);

    let mut rayearth_2026 = make_media(178868, "Magic Knight Rayearth (2026)");
    rayearth_2026.english_title = Some("Magic Knight Rayearth (2026)".to_string());
    rayearth_2026.format = Some(MediaFormat::Tv);
    rayearth_2026.year = Some(2026);
    rayearth_2026.status = Some(AnimeReleaseStatus::Releasing);

    let r94 = rayearth_1994.clone();
    let r26 = rayearth_2026.clone();
    let tier1_client = Arc::new(FakeAniListClient::new(
        move || {
            vec![UserMediaListEntry {
                media_id: 178868,
                progress: 10,
                status: MediaListStatus::Current,
                score_raw: None,
                updated_at: None,
                started_at: None,
                completed_at: None,
                media: r26.clone(),
            }]
        },
        move |_| vec![r94.clone(), rayearth_2026.clone()],
    ));
    let tier1_calls = Arc::clone(&tier1_client.calls);
    let tier1_resolver = MediaResolverService::new(tier1_client, FakeTranslator::identity());
    let user = UserIdentifier::Username("tester".to_string());

    let from_tier1 = tier1_resolver
        .resolve(
            "Magic Knight Rayearth",
            Some(&user),
            Some(10),
            Some(1440.0),
            None,
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(from_tier1.media.id, 178868);
    assert_eq!(tier1_calls.search.load(Ordering::SeqCst), 0);

    let mut r94_b = make_media(435, "Magic Knight Rayearth");
    r94_b.year = Some(1994);
    r94_b.episodes = Some(20);
    r94_b.status = Some(AnimeReleaseStatus::Finished);

    let mut r26_b = make_media(178868, "Magic Knight Rayearth (2026)");
    r26_b.year = Some(2026);
    r26_b.status = Some(AnimeReleaseStatus::Releasing);

    let search_client = Arc::new(FakeAniListClient::new(Vec::new, move |query| {
        if query.contains("2026") {
            vec![r26_b.clone()]
        } else {
            vec![r94_b.clone(), r26_b.clone()]
        }
    }));
    let global_resolver = MediaResolverService::new(search_client, FakeTranslator::identity());

    let explicit_2026 = global_resolver
        .resolve(
            "Magic Knight Rayearth",
            None,
            Some(10),
            Some(1440.0),
            Some(2026),
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(explicit_2026.media.id, 178868);

    let explicit_1994 = global_resolver
        .resolve(
            "Magic Knight Rayearth",
            None,
            Some(10),
            Some(1440.0),
            Some(1994),
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(explicit_1994.media.id, 435);
}

#[tokio::test]
async fn sync_progress_handles_thresholds_guards_transitions_and_watch_dates() {
    assert!(!SyncProgressUseCase::should_auto_sync(20.0, 30.0, 80));
    assert!(!SyncProgressUseCase::should_auto_sync(900.0, 1440.0, 80));
    assert!(SyncProgressUseCase::should_auto_sync(1200.0, 1440.0, 80));

    let client = Arc::new(FakeAniListClient::new(Vec::new, |_| vec![]));
    let calls = Arc::clone(&client.calls);
    let resolver = Arc::new(MediaResolverService::new(
        client.clone(),
        FakeTranslator::identity(),
    ));
    let use_case = SyncProgressUseCase::new(client, resolver);
    let user = UserIdentifier::Id(1);

    let mut media = make_media(500, "Sample Anime");
    media.episodes = Some(12);
    media.format = Some(MediaFormat::Tv);

    let today = FuzzyDate {
        year: Some(2026),
        month: Some(12),
        day: Some(17),
    };

    // 1. Downgrade guard when CURRENT at ep 5
    let skipped = use_case
        .execute_with_date(
            SyncProgressInput {
                media: &media,
                episode: 3,
                user: &user,
                list_entry: Some(UserMediaListEntry {
                    media_id: 500,
                    progress: 5,
                    status: MediaListStatus::Current,
                    score_raw: None,
                    updated_at: None,
                    started_at: None,
                    completed_at: None,
                    media: media.clone(),
                }),
                force: false,
            },
            today.clone(),
        )
        .await
        .unwrap();
    assert!(skipped.skipped && !skipped.synced);

    // 2. COMPLETED protection & out-of-bounds guard
    let completed_guard = use_case
        .execute_with_date(
            SyncProgressInput {
                media: &media,
                episode: 10,
                user: &user,
                list_entry: Some(UserMediaListEntry {
                    media_id: 500,
                    progress: 12,
                    status: MediaListStatus::Completed,
                    score_raw: None,
                    updated_at: None,
                    started_at: None,
                    completed_at: None,
                    media: media.clone(),
                }),
                force: false,
            },
            today.clone(),
        )
        .await
        .unwrap();
    assert!(completed_guard.skipped);
    assert_eq!(completed_guard.status, MediaListStatus::Completed);

    let oob = use_case
        .execute_with_date(
            SyncProgressInput {
                media: &media,
                episode: 99,
                user: &user,
                list_entry: None,
                force: false,
            },
            today.clone(),
        )
        .await
        .unwrap();
    assert!(oob.skipped);

    // 3. PLANNING -> CURRENT sets startedAt = today
    let from_planning = use_case
        .execute_with_date(
            SyncProgressInput {
                media: &media,
                episode: 1,
                user: &user,
                list_entry: Some(UserMediaListEntry {
                    media_id: 500,
                    progress: 0,
                    status: MediaListStatus::Planning,
                    score_raw: None,
                    updated_at: None,
                    started_at: None,
                    completed_at: None,
                    media: media.clone(),
                }),
                force: false,
            },
            today.clone(),
        )
        .await
        .unwrap();
    assert!(from_planning.synced);
    assert_eq!(from_planning.status, MediaListStatus::Current);
    assert_eq!(
        calls.saved.lock().unwrap()[0].3,
        Some(SaveProgressDates {
            started_at: Some(today.clone()),
            completed_at: None,
        })
    );

    // 4. REPEATING overwrites startedAt at Ep 1 and completedAt at Ep 12
    let old_start = FuzzyDate {
        year: Some(2025),
        month: Some(1),
        day: Some(10),
    };
    let old_complete = FuzzyDate {
        year: Some(2025),
        month: Some(2),
        day: Some(1),
    };

    use_case
        .execute_with_date(
            SyncProgressInput {
                media: &media,
                episode: 1,
                user: &user,
                list_entry: Some(UserMediaListEntry {
                    media_id: 500,
                    progress: 12,
                    status: MediaListStatus::Repeating,
                    score_raw: None,
                    updated_at: None,
                    started_at: Some(old_start.clone()),
                    completed_at: Some(old_complete.clone()),
                    media: media.clone(),
                }),
                force: false,
            },
            today.clone(),
        )
        .await
        .unwrap();
    assert_eq!(
        calls.saved.lock().unwrap()[1].3,
        Some(SaveProgressDates {
            started_at: Some(today.clone()),
            completed_at: None,
        })
    );

    use_case
        .execute_with_date(
            SyncProgressInput {
                media: &media,
                episode: 12,
                user: &user,
                list_entry: Some(UserMediaListEntry {
                    media_id: 500,
                    progress: 11,
                    status: MediaListStatus::Repeating,
                    score_raw: None,
                    updated_at: None,
                    started_at: Some(today.clone()),
                    completed_at: Some(old_complete),
                    media: media.clone(),
                }),
                force: false,
            },
            today.clone(),
        )
        .await
        .unwrap();
    assert_eq!(
        calls.saved.lock().unwrap()[2].3,
        Some(SaveProgressDates {
            started_at: None,
            completed_at: Some(today),
        })
    );
}

#[test]
fn build_presence_and_formatters_work_with_unicode_safely() {
    let builder = BuildPresenceUseCase::new();
    let long_title = "あ".repeat(160);
    let mut media = make_media(99, &long_title);
    media.episodes = Some(12);
    media.average_score = Some(88);
    media.genres = Some(vec!["Action".to_string(), "Drama".to_string()]);
    media.season = Some("SPRING".to_string());
    media.year = Some(2025);
    media.cover_image = Some("https://example.com/cover.jpg".to_string());

    let profile = AuthProfile {
        user_id: 7,
        username: "tester".to_string(),
        avatar_url: Some("https://example.com/avatar.jpg".to_string()),
    };

    let playing = builder.build_with_now(
        BuildPresenceInput {
            playback: &PlaybackStatus {
                source: "vlc".to_string(),
                raw_title: long_title.clone(),
                episode_hint: None,
                alt_titles: Vec::new(),
                length: 1440.0,
                time: 120.0,
                state: PlaybackState::Playing,
            },
            parsed: &ParsedTitle {
                title: long_title,
                episode: Some(4),
                season: None,
                year: None,
            },
            media: Some(&media),
            profile: Some(&profile),
        },
        1_700_000_000,
    );

    assert!(playing.details.chars().count() <= 128);
    assert_eq!(playing.state, "Ep 4 of 12 · ★ 8.8");
    assert_eq!(
        playing.small_image_text,
        "Watching on VLC · AniList: tester"
    );
    assert_eq!(playing.activity_type, 3);
    assert_eq!(playing.status_display_type, 2);
    assert_eq!(playing.buttons.len(), 2);

    let json_payload = activity_to_json(&playing);
    assert_eq!(json_payload["type"], 3);
    assert_eq!(json_payload["status_display_type"], 2);
    assert_eq!(
        json_payload["assets"]["large_url"],
        "https://anilist.co/anime/99"
    );

    // Drift guard check (threshold tightened to 3s)
    let mut slight_drift = playing.clone();
    slight_drift.start_timestamp = Some(playing.start_timestamp.unwrap() + 2);
    assert!(!has_activity_changed(Some(&playing), &slight_drift));

    let mut small_skip = playing.clone();
    small_skip.start_timestamp = Some(playing.start_timestamp.unwrap() + 5);
    assert!(has_activity_changed(Some(&playing), &small_skip));

    let mut big_seek = playing.clone();
    big_seek.start_timestamp = Some(playing.start_timestamp.unwrap() + 20);
    assert!(has_activity_changed(Some(&playing), &big_seek));

    let paused = builder.build_with_now(
        BuildPresenceInput {
            playback: &PlaybackStatus {
                source: "crunchyroll".to_string(),
                raw_title: "Frieren".to_string(),
                episode_hint: None,
                alt_titles: Vec::new(),
                length: 1440.0,
                time: 300.0,
                state: PlaybackState::Paused,
            },
            parsed: &ParsedTitle {
                title: "Frieren".to_string(),
                episode: Some(1),
                season: None,
                year: None,
            },
            media: None,
            profile: None,
        },
        1_700_000_000,
    );
    assert_eq!(paused.state, "⏸ Ep 1 · Paused (05:00 / 24:00)");
    assert_eq!(paused.small_image_text, "Watching on Crunchyroll");
    assert!(paused.start_timestamp.is_none());

    assert_eq!(format_clock(0.0), "00:00");
    assert_eq!(format_clock(785.0), "13:05");
    assert_eq!(format_clock(5400.0), "1:30:00");
    assert_eq!(format_source_label("disneyplus"), "Disney+");
    assert_eq!(format_source_label("vlc"), "VLC");
    assert_eq!(format_source_label("custom_site"), "Custom Site");
    assert_eq!(truncate_chars("あいうえおか", 5), "あい...");
}

#[tokio::test]
async fn web_media_player_adapter_accepts_custom_sources_and_shuts_down_cleanly() {
    let adapter = WebMediaPlayerAdapter::new(0, None);
    let port = adapter.start().await.expect("bind ephemeral port");

    let client = build_http_client().unwrap();
    let sync_res = client
        .post(format!("http://127.0.0.1:{port}/api/sync"))
        .json(&json!({
            "source": "AnimePahe",
            "title": "Solo Leveling",
            "episode": "12",
            "length": 1440,
            "time": 600,
            "state": "playing"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(sync_res.status().as_u16(), 200);

    let status = adapter.get_playback_status().await.unwrap().unwrap();
    assert_eq!(status.source, "animepahe");
    assert_eq!(status.raw_title, "Solo Leveling");
    assert_eq!(status.episode_hint.as_deref(), Some("12"));
    assert!(status.alt_titles.is_empty());

    let health: Value = client
        .get(format!("http://127.0.0.1:{port}/api/health"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(health["ok"], true);
    assert_eq!(health["activeSource"], "animepahe");

    let bili_res = client
        .post(format!("http://127.0.0.1:{port}/api/sync"))
        .json(&json!({
            "source": "bilibili",
            "title": "Aku Memulai Hidup Sebagai Penyihir Terkuat di Dunia",
            "episode": "1",
            "altTitles": [
                "  ",
                "Aku Memulai Hidup Sebagai Penyihir Terkuat di Dunia",
                "The World's Strongest Witch",
                "the world's strongest witch",
                "世界最強の魔女、始めました。",
                "Alias 3",
                "Alias 4",
                "Alias 5",
                "Alias 6 (dropped)"
            ],
            "length": 1420,
            "time": 120,
            "state": "playing"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(bili_res.status().as_u16(), 200);

    let bili_status = adapter.get_playback_status().await.unwrap().unwrap();
    assert_eq!(bili_status.source, "bilibili");
    assert_eq!(
        bili_status.alt_titles,
        vec![
            "The World's Strongest Witch".to_string(),
            "世界最強の魔女、始めました。".to_string(),
            "Alias 3".to_string(),
            "Alias 4".to_string(),
            "Alias 5".to_string(),
        ]
    );

    adapter.stop().await;
}

#[tokio::test]
async fn disk_cache_negative_cache_and_singleflight_reduce_api_calls() {
    let tmp = TempDir::new().unwrap();
    let cache_path = tmp.path().join("cache.json");
    let disk = Arc::new(DiskCacheStore::new(cache_path));

    let media = make_media(101, "Sousou no Frieren");
    let media_c = media.clone();
    let client = Arc::new(FakeAniListClient::new(
        move || {
            vec![UserMediaListEntry {
                media_id: 101,
                progress: 1,
                status: MediaListStatus::Current,
                score_raw: None,
                updated_at: None,
                started_at: None,
                completed_at: None,
                media: media_c.clone(),
            }]
        },
        |_| vec![],
    ));
    let calls = Arc::clone(&client.calls);
    let translator = Arc::new(FakeTranslator::new(Arc::clone(&calls), |s| s.to_string()));

    let resolver1 = MediaResolverService::with_options(
        client.clone(),
        translator.clone(),
        Default::default(),
        Some(Arc::clone(&disk)),
    );
    let user = UserIdentifier::Username("tester".to_string());

    // First lookup loads list once and caches found media to disk
    let res1 = resolver1
        .resolve("Sousou no Frieren", Some(&user), Some(1), None, None)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(res1.media.id, 101);
    assert_eq!(calls.list.load(Ordering::SeqCst), 1);

    // Negative lookup: unknown title hits search + translate once, then cached as NotFound
    let miss1 = resolver1
        .resolve(
            "Completely Nonexistent Random Video File",
            Some(&user),
            None,
            None,
            None,
        )
        .await
        .unwrap();
    assert!(miss1.is_none());
    let search_after_miss1 = calls.search.load(Ordering::SeqCst);
    let translate_after_miss1 = calls.translate.load(Ordering::SeqCst);

    let miss2 = resolver1
        .resolve(
            "Completely Nonexistent Random Video File",
            Some(&user),
            None,
            None,
            None,
        )
        .await
        .unwrap();
    assert!(miss2.is_none());
    assert_eq!(calls.search.load(Ordering::SeqCst), search_after_miss1);
    assert_eq!(
        calls.translate.load(Ordering::SeqCst),
        translate_after_miss1
    );

    // New resolver instance loading from same DiskCacheStore makes 0 list & 0 search calls
    let resolver2 =
        MediaResolverService::with_options(client, translator, Default::default(), Some(disk));
    let res2 = resolver2
        .resolve("Sousou no Frieren", Some(&user), Some(1), None, None)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(res2.media.id, 101);
    assert_eq!(calls.list.load(Ordering::SeqCst), 1);
    assert_eq!(calls.search.load(Ordering::SeqCst), search_after_miss1);

    // SingleFlight deduplicates 5 concurrent executions into 1
    let sf = Arc::new(SingleFlight::<u32>::new());
    let sf_calls = Arc::new(AtomicUsize::new(0));
    let mut handles = Vec::new();
    for _ in 0..5 {
        let sf_c = Arc::clone(&sf);
        let cnt = Arc::clone(&sf_calls);
        handles.push(tokio::spawn(async move {
            sf_c.run("same-key".to_string(), || async move {
                cnt.fetch_add(1, Ordering::SeqCst);
                tokio::time::sleep(Duration::from_millis(30)).await;
                Ok(42)
            })
            .await
            .unwrap()
        }));
    }
    for h in handles {
        assert_eq!(h.await.unwrap(), 42);
    }
    assert_eq!(sf_calls.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn anilist_client_batches_multiple_queries_into_single_http_post() {
    let post_count = Arc::new(AtomicUsize::new(0));
    let last_query = Arc::new(Mutex::new(String::new()));
    let post_count_c = Arc::clone(&post_count);
    let last_query_c = Arc::clone(&last_query);

    let app = Router::new().route(
        "/graphql",
        post(move |Json(body): Json<Value>| {
            let post_count_c = Arc::clone(&post_count_c);
            let last_query_c = Arc::clone(&last_query_c);
            async move {
                post_count_c.fetch_add(1, Ordering::SeqCst);
                *last_query_c.lock().unwrap() = body["query"].as_str().unwrap_or("").to_string();
                Json(json!({
                    "data": {
                        "q0": {
                            "media": [{
                                "id": 101,
                                "title": { "romaji": "Food Wars!", "english": "Food Wars!", "native": "食戟のソーマ" },
                                "format": "TV"
                            }]
                        },
                        "q1": {
                            "media": [{
                                "id": 101,
                                "title": { "romaji": "Food Wars!", "english": "Food Wars!", "native": "食戟のソーマ" },
                                "format": "TV"
                            }, {
                                "id": 202,
                                "title": { "romaji": "Frieren", "english": "Frieren" },
                                "format": "TV"
                            }]
                        }
                    }
                }))
            }
        }),
    );

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let server_handle = tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });

    let client = AniListClient::with_endpoint(
        build_http_client().unwrap(),
        format!("http://127.0.0.1:{port}/graphql"),
        String::new(),
        Arc::new(RateLimitManager::new()),
    );

    let results = client
        .search_anime_batch(&["Food Wars".to_string(), "Frieren".to_string()])
        .await
        .unwrap();

    assert_eq!(post_count.load(Ordering::SeqCst), 1);
    let q = last_query.lock().unwrap().clone();
    assert!(q.contains("q0: Page") && q.contains("q1: Page"));
    assert!(q.contains("native"));
    assert_eq!(results.len(), 2);
    assert_eq!(results[0].id, 101);
    assert_eq!(results[0].native_title.as_deref(), Some("食戟のソーマ"));
    assert_eq!(results[1].id, 202);
    assert_eq!(results[1].native_title, None);

    server_handle.abort();
}

#[tokio::test]
async fn vlc_adapter_applies_adaptive_offline_backoff() {
    // Bind and immediately drop a TCP port so nothing is listening on it.
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let unused_port = listener.local_addr().unwrap().port();
    drop(listener);

    let adapter = VlcPlayerAdapter::new(
        build_http_client().unwrap(),
        VlcSettings {
            host: "127.0.0.1".to_string(),
            port: unused_port,
            password: String::new(),
        },
        5_000,
    );

    assert!(!adapter.is_in_backoff());
    let first = adapter.get_playback_status().await.unwrap();
    assert!(first.is_none());
    assert!(adapter.is_in_backoff());

    adapter.reset_backoff();
    assert!(!adapter.is_in_backoff());
}

#[tokio::test]
async fn config_store_preserves_legacy_json_compatibility_and_atomic_updates() {
    let tmp = TempDir::new().unwrap();
    let cfg_path = tmp.path().join("config.json");
    std::fs::write(
        &cfg_path,
        r#"{
            "vlc": { "host": "127.0.0.1", "port": 8081, "password": " pw " },
            "anilist": { "clientId": "cid", "username": "alice", "userId": 42, "avatarUrl": null },
            "discord": { "enabled": false },
            "sync": { "thresholdPercent": 999, "pollIntervalMs": 100 }
        }"#,
    )
    .unwrap();

    let store = ConfigStore::new_at(cfg_path).unwrap();
    let settings = store.get_settings();
    assert_eq!(settings.vlc.port, 8081);
    assert_eq!(settings.vlc.password, " pw ");
    assert_eq!(settings.anilist.user_id, Some(42));
    assert!(!settings.discord.enabled);
    assert_eq!(settings.sync.threshold_percent, 100);
    assert_eq!(settings.sync.poll_interval_ms, 2000);

    let updated = store
        .update_settings(AppSettingsPatch {
            sync: Some(SyncPreferencesPatch {
                threshold_percent: Some(75),
                ..Default::default()
            }),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(updated.sync.threshold_percent, 75);

    // ConfigStore::new_at must stay isolated from .env / ambient environment variables
    let fresh_path = tmp.path().join("fresh.json");
    let fresh = ConfigStore::new_at(fresh_path.clone()).unwrap();
    let fresh_settings = fresh.get_settings();
    assert_eq!(
        fresh_settings.anilist.client_id,
        AniListEndpoints::DEFAULT_CLIENT_ID
    );
    assert!(fresh_settings.anilist.access_token.is_empty());
    assert!(fresh_settings.anilist.username.is_empty());
    assert!(fresh_settings.vlc.password.is_empty());
    assert!(fresh_settings.discord.client_id.is_empty());

    // Clearing access_token / username persists empty strings even when reloaded with use_env = true
    fresh
        .update_settings(AppSettingsPatch {
            anilist: Some(AniListSettingsPatch {
                access_token: Some("temp_token".to_string()),
                username: Some("temp_user".to_string()),
                ..Default::default()
            }),
            ..Default::default()
        })
        .unwrap();
    let cleared = fresh
        .update_settings(AppSettingsPatch {
            anilist: Some(AniListSettingsPatch {
                access_token: Some(String::new()),
                username: Some(String::new()),
                ..Default::default()
            }),
            ..Default::default()
        })
        .unwrap();
    assert!(cleared.anilist.access_token.is_empty());
    assert!(cleared.anilist.username.is_empty());

    let reloaded_with_env = ConfigStore::new_at_with_env(fresh_path, true).unwrap();
    assert!(reloaded_with_env.get_settings().anilist.access_token.is_empty());
    assert!(reloaded_with_env.get_settings().anilist.username.is_empty());
}

#[tokio::test]
async fn orchestrator_movie_auto_and_manual_sync_plus_granular_hot_reload() {
    let mut movie = make_media(
        104157,
        "Seishun Buta Yarou wa Yumemiru Shoujo no Yume wo Minai",
    );
    movie.format = Some(MediaFormat::Movie);
    movie.episodes = Some(1);
    movie.duration = Some(90);

    let movie_c = movie.clone();
    let client = Arc::new(FakeAniListClient::new(
        move || {
            vec![UserMediaListEntry {
                media_id: 104157,
                progress: 0,
                status: MediaListStatus::Planning,
                score_raw: None,
                updated_at: None,
                started_at: None,
                completed_at: None,
                media: movie_c.clone(),
            }]
        },
        move |_| vec![movie.clone()],
    ));
    let calls = Arc::clone(&client.calls);
    let resolver = Arc::new(MediaResolverService::new(
        client.clone(),
        FakeTranslator::identity(),
    ));
    let sync_progress = Arc::new(SyncProgressUseCase::new(client, Arc::clone(&resolver)));

    struct MockPlayer {
        time_sec: Arc<Mutex<f64>>,
    }
    #[async_trait]
    impl MediaPlayerAdapter for MockPlayer {
        async fn get_playback_status(&self) -> AppResult<Option<PlaybackStatus>> {
            Ok(Some(PlaybackStatus {
                source: "vlc".to_string(),
                raw_title: "Seishun Buta Yarou wa Yumemiru Shoujo no Yume o Minai.mkv".to_string(),
                episode_hint: None,
                alt_titles: Vec::new(),
                length: 5400.0,
                time: *self.time_sec.lock().unwrap(),
                state: PlaybackState::Playing,
            }))
        }
        fn get_health_status(&self) -> anilist_vlc_core::domain::models::HealthSnapshot {
            anilist_vlc_core::domain::models::HealthSnapshot {
                status: ConnectionStatus::Online,
                message: "Connected".to_string(),
            }
        }
    }

    struct NoopPresence;
    #[async_trait]
    impl PresenceService for NoopPresence {
        async fn connect(&self) -> AppResult<()> {
            Ok(())
        }
        async fn disconnect(&self) -> AppResult<()> {
            Ok(())
        }
        async fn set_activity(&self, _activity: DiscordActivity) -> AppResult<()> {
            Ok(())
        }
        async fn clear_activity(&self) -> AppResult<()> {
            Ok(())
        }
        fn get_health_status(&self) -> DiscordHealth {
            DiscordHealth {
                status: ConnectionStatus::Online,
                message: "OK".to_string(),
                username: None,
                enabled: true,
            }
        }
    }

    let tmp = TempDir::new().unwrap();
    let store = ConfigStore::new_at(tmp.path().join("config.json")).unwrap();
    let settings = store
        .update_settings(AppSettingsPatch {
            anilist: Some(anilist_vlc_core::config::AniListSettingsPatch {
                access_token: Some("token".to_string()),
                user_id: Some(Some(1)),
                username: Some("tester".to_string()),
                ..Default::default()
            }),
            sync: Some(SyncPreferencesPatch {
                poll_interval_ms: Some(60_000),
                ..Default::default()
            }),
            ..Default::default()
        })
        .unwrap();

    let (settings_tx, settings_rx) = watch::channel(settings);
    let playback_time = Arc::new(Mutex::new(1200.0));
    let orchestrator = SyncOrchestrator::new(OrchestratorDeps {
        media_player: Arc::new(MockPlayer {
            time_sec: Arc::clone(&playback_time),
        }),
        presence_service: Arc::new(NoopPresence),
        title_parser: Arc::new(AnimeTitleParser::new()),
        media_resolver: Arc::clone(&resolver),
        sync_progress: Arc::clone(&sync_progress),
        build_presence: Arc::new(BuildPresenceUseCase::new()),
        settings_rx,
        get_health: Arc::new(|| ServiceHealth {
            players: ExternalPlayersHealth::default(),
            vlc: VlcHealth {
                status: ConnectionStatus::Online,
                message: "OK".to_string(),
                host: "127.0.0.1".to_string(),
                port: 8080,
            },
            web: WebHealth {
                status: ConnectionStatus::Online,
                message: "OK".to_string(),
                port: 47392,
                active_source: None,
            },
            discord: DiscordHealth {
                status: ConnectionStatus::Online,
                message: "OK".to_string(),
                username: None,
                enabled: true,
            },
            anilist: AniListHealth {
                status: ConnectionStatus::Online,
                authenticated: true,
                profile: Some(AuthProfile {
                    user_id: 1,
                    username: "tester".to_string(),
                    avatar_url: None,
                }),
            },
        }),
        get_rate_limit: Arc::new(|| RateLimitInfo {
            remaining: 90,
            limit: 90,
            reset_at: 0,
            is_warning: false,
            is_critical: false,
        }),
        wake_notify: Arc::new(Notify::new()),
        on_snapshot_change: None,
        max_sync_history: 20,
        mapping_store: None,
        history_store: None,
    });

    orchestrator.start(60_000).await;
    let snap = orchestrator.get_snapshot();
    assert_eq!(snap.now_playing.as_ref().unwrap().episode, Some(1));
    assert_eq!(
        snap.now_playing.as_ref().unwrap().sync_status,
        SyncStatus::Pending
    );
    assert_eq!(calls.saved.lock().unwrap().len(), 0);

    let manual = orchestrator.manual_sync().await.unwrap().unwrap();
    assert!(manual.synced);
    assert_eq!(manual.episode, 1);
    assert_eq!(manual.status, MediaListStatus::Completed);
    assert_eq!(orchestrator.get_snapshot().sync_history.len(), 1);

    // Updating settings via watch channel preserves sync history
    let mut updated = settings_tx.borrow().clone();
    updated.sync.threshold_percent = 70;
    settings_tx.send(updated).unwrap();
    assert_eq!(orchestrator.get_snapshot().sync_history.len(), 1);

    orchestrator.stop().await;

    // Also verify ServiceManager granular update keeps app running cleanly with ephemeral web port
    let mgr_store = Arc::new(ConfigStore::new_at(tmp.path().join("mgr_config.json")).unwrap());
    mgr_store
        .update_settings(AppSettingsPatch {
            discord: Some(anilist_vlc_core::config::DiscordSettingsPatch {
                enabled: Some(false),
                ..Default::default()
            }),
            sync: Some(SyncPreferencesPatch {
                web_port: Some(47_599),
                ..Default::default()
            }),
            ..Default::default()
        })
        .unwrap();

    let mgr = ServiceManager::new(mgr_store, None, Arc::new(|_| Ok(())), None).unwrap();
    mgr.start().await.unwrap();
    let updated_mgr = mgr
        .update_settings(AppSettingsPatch {
            sync: Some(SyncPreferencesPatch {
                threshold_percent: Some(85),
                ..Default::default()
            }),
            ..Default::default()
        })
        .await
        .unwrap();
    assert_eq!(updated_mgr.sync.threshold_percent, 85);
    mgr.stop().await;
}

#[tokio::test]
async fn implicit_grant_auth_extracts_tokens_defaults_client_id_and_handles_localhost_callback() {
    assert_eq!(
        extract_access_token("eyJabc.def.ghi").as_deref(),
        Some("eyJabc.def.ghi")
    );
    assert_eq!(
        extract_access_token(
            "http://127.0.0.1:47392/auth/callback#access_token=my_tok_123&token_type=Bearer&expires_in=31536000"
        )
        .as_deref(),
        Some("my_tok_123")
    );
    assert_eq!(
        extract_access_token("#access_token=hash_tok_456&expires_in=3600").as_deref(),
        Some("hash_tok_456")
    );
    assert_eq!(extract_access_token(""), None);
    assert_eq!(extract_access_token("   "), None);
    assert_eq!(
        extract_access_token("http://127.0.0.1:47392/auth/callback#error=access_denied"),
        None
    );

    let default_url = AniListAuthService::build_authorize_url(AniListEndpoints::DEFAULT_CLIENT_ID);
    assert_eq!(AniListEndpoints::DEFAULT_CLIENT_ID, "60403");
    assert!(default_url.contains(&format!(
        "client_id={}",
        AniListEndpoints::DEFAULT_CLIENT_ID
    )));
    assert!(default_url.contains("response_type=token"));
    assert!(!default_url.contains("redirect_uri="));

    let tmp = TempDir::new().unwrap();
    let store = Arc::new(ConfigStore::new_at(tmp.path().join("auth_config.json")).unwrap());
    assert_eq!(
        store.get_settings().anilist.client_id,
        AniListEndpoints::DEFAULT_CLIENT_ID
    );

    let overridden = store
        .update_settings(AppSettingsPatch {
            anilist: Some(AniListSettingsPatch {
                client_id: Some("99999".to_string()),
                ..Default::default()
            }),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(overridden.anilist.client_id, "99999");

    // Reset back to default public client ID for the callback flow check.
    store
        .update_settings(AppSettingsPatch {
            anilist: Some(AniListSettingsPatch {
                client_id: Some(AniListEndpoints::DEFAULT_CLIENT_ID.to_string()),
                ..Default::default()
            }),
            ..Default::default()
        })
        .unwrap();

    let opened_url: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    let opened_url_c = Arc::clone(&opened_url);
    let client: Arc<dyn AnimeClient> = Arc::new(FakeAniListClient::new(Vec::new, |_| vec![]));
    let auth_service = Arc::new(AniListAuthService::new(
        Arc::clone(&store),
        client,
        Arc::new(move |url| {
            *opened_url_c.lock().unwrap() = Some(url.to_string());
            Ok(())
        }),
        None,
    ));

    struct TestAuthBridge(Arc<AniListAuthService>);

    #[async_trait]
    impl AuthCallbackHandler for TestAuthBridge {
        fn current_nonce(&self) -> Option<String> {
            self.0.current_nonce()
        }

        async fn complete_callback(&self, nonce: &str, raw_token: &str) -> AppResult<AuthProfile> {
            if !self.0.consume_nonce(nonce) {
                return Err(AppError::Auth(
                    "Invalid or expired login session nonce.".to_string(),
                ));
            }
            self.0.complete_token_login(raw_token).await
        }
    }

    let adapter = WebMediaPlayerAdapter::new_with_auth(
        0,
        None,
        Some(Arc::new(TestAuthBridge(Arc::clone(&auth_service)))),
    );
    let port = adapter.start().await.expect("bind ephemeral web auth port");
    let http = build_http_client().unwrap();
    let callback_url = format!(
        "http://127.0.0.1:{port}{}",
        AniListEndpoints::AUTH_CALLBACK_PATH
    );
    let token_post_url = format!(
        "http://127.0.0.1:{port}{}",
        AniListEndpoints::AUTH_TOKEN_PATH
    );

    // Without an active login session, callback page rejects and has no wildcard CORS header.
    let idle_res = http.get(&callback_url).send().await.unwrap();
    assert_eq!(idle_res.status().as_u16(), 200);
    assert!(idle_res
        .headers()
        .get("cache-control")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.contains("no-store")));
    assert!(idle_res
        .headers()
        .get("access-control-allow-origin")
        .is_none());
    let idle_html = idle_res.text().await.unwrap();
    assert!(idle_html.contains("Session Expired"));

    let login_url = auth_service.start_login().await.unwrap();
    assert_eq!(login_url, default_url);
    assert_eq!(
        opened_url.lock().unwrap().as_deref(),
        Some(default_url.as_str())
    );
    let nonce = auth_service
        .current_nonce()
        .expect("active nonce after start_login");

    let active_res = http.get(&callback_url).send().await.unwrap();
    assert_eq!(active_res.status().as_u16(), 200);
    assert!(active_res
        .headers()
        .get("access-control-allow-origin")
        .is_none());
    let active_html = active_res.text().await.unwrap();
    assert!(active_html.contains(&nonce));
    assert!(!active_html.contains("Session Expired"));

    let bad_nonce_res = http
        .post(&token_post_url)
        .json(&json!({ "accessToken": "implicit_tok_789", "nonce": "wrong-nonce" }))
        .send()
        .await
        .unwrap();
    assert_eq!(bad_nonce_res.status().as_u16(), 401);

    let ok_res = http
        .post(&token_post_url)
        .json(&json!({
            "accessToken": "http://127.0.0.1:47392/auth/callback#access_token=implicit_tok_789&token_type=Bearer",
            "nonce": nonce
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(ok_res.status().as_u16(), 200);
    let ok_json: Value = ok_res.json().await.unwrap();
    assert_eq!(ok_json["success"], true);
    assert_eq!(ok_json["username"], "tester");

    assert!(auth_service.current_nonce().is_none());
    let saved = store.get_settings();
    assert_eq!(saved.anilist.access_token, "implicit_tok_789");
    assert_eq!(saved.anilist.username, "tester");

    // Nonce is one-time only and cannot be replayed.
    let replay_res = http
        .post(&token_post_url)
        .json(&json!({ "accessToken": "implicit_tok_789", "nonce": nonce }))
        .send()
        .await
        .unwrap();
    assert_eq!(replay_res.status().as_u16(), 401);

    // Manual token / URL fallback works directly through AuthService.
    let manual_profile = auth_service
        .complete_token_login("#access_token=manual_tok_321&expires_in=3600")
        .await
        .unwrap();
    assert_eq!(manual_profile.username, "tester");
    assert_eq!(store.get_settings().anilist.access_token, "manual_tok_321");

    adapter.stop().await;
}

#[tokio::test]
async fn resolver_resolves_localized_bilibili_title_and_rejects_false_fuzzy_matches() {
    let mut strongest_witch = make_media(211778, "Sekai Saikyou no Majo, Hajimemashita");
    strongest_witch.english_title = Some("The World's Strongest Witch".to_string());
    strongest_witch.native_title = Some("世界最強の魔女、始めました".to_string());
    strongest_witch.format = Some(MediaFormat::Tv);
    strongest_witch.status = Some(AnimeReleaseStatus::Releasing);
    strongest_witch.episodes = Some(11);
    strongest_witch.year = Some(2026);

    let mut rezero = make_media(21355, "Re:Zero kara Hajimeru Isekai Seikatsu");
    rezero.english_title = Some("Re:ZERO -Starting Life in Another World-".to_string());
    rezero.format = Some(MediaFormat::Tv);
    rezero.episodes = Some(25);

    let mut apothecary = make_media(161645, "Kusuriya no Hitorigoto");
    apothecary.english_title = Some("The Apothecary Diaries".to_string());
    apothecary.format = Some(MediaFormat::Tv);
    apothecary.episodes = Some(24);

    let mut world_trigger = make_media(20729, "World Trigger");
    world_trigger.english_title = Some("World Trigger".to_string());
    world_trigger.format = Some(MediaFormat::Tv);
    world_trigger.episodes = Some(73);

    let mut mu_shen_ji = make_media(185721, "Mu Shen Ji");
    mu_shen_ji.native_title = Some("牧神记".to_string());
    mu_shen_ji.format = Some(MediaFormat::Ona);

    let mut mu_shen_ji_5 = make_media(220171, "Mu Shen Ji 5");
    mu_shen_ji_5.native_title = Some("牧神记5".to_string());
    mu_shen_ji_5.format = Some(MediaFormat::Ona);
    mu_shen_ji_5.status = Some(AnimeReleaseStatus::Releasing);

    let mut magic_repo = make_media(202250, "Kashita Maryoku wa [Revo Barai] de Kyousei Choushuu");
    magic_repo.english_title = Some("Magic Repo Man".to_string());
    magic_repo.native_title = Some("貸した魔力は【リボ払い】で強制徴収".to_string());
    magic_repo.format = Some(MediaFormat::Tv);
    magic_repo.episodes = Some(12);

    let mut sasaki_s1 = make_media(152682, "Sasaki to Pii-chan");
    sasaki_s1.english_title = Some("Sasaki and Peeps".to_string());
    sasaki_s1.native_title = Some("佐々木とピーちゃん".to_string());
    sasaki_s1.format = Some(MediaFormat::Tv);
    sasaki_s1.episodes = Some(12);

    let mut sasaki_s2 = make_media(176314, "Sasaki to Pii-chan Season 2");
    sasaki_s2.english_title = Some("Sasaki and Peeps Season 2".to_string());
    sasaki_s2.native_title = Some("佐々木とピーちゃん シーズン２".to_string());
    sasaki_s2.format = Some(MediaFormat::Tv);
    sasaki_s2.episodes = Some(12);

    let mut tensura_s1 = make_media(101280, "Tensei Shitara Slime Datta Ken");
    tensura_s1.english_title = Some("That Time I Got Reincarnated as a Slime".to_string());
    tensura_s1.native_title = Some("転生したらスライムだった件".to_string());
    tensura_s1.format = Some(MediaFormat::Tv);
    tensura_s1.episodes = Some(24);

    let mut tensura_s4 = make_media(200004, "Tensei Shitara Slime Datta Ken 4th Season");
    tensura_s4.english_title =
        Some("That Time I Got Reincarnated as a Slime Season 4".to_string());
    tensura_s4.native_title = Some("転生したらスライムだった件 第4期".to_string());
    tensura_s4.format = Some(MediaFormat::Tv);
    tensura_s4.episodes = Some(12);

    let sw_c = strongest_witch.clone();
    let ms1_c = mu_shen_ji.clone();
    let ms5_c = mu_shen_ji_5.clone();
    let mr_c = magic_repo.clone();
    let ss1_c = sasaki_s1.clone();
    let ss2_c = sasaki_s2.clone();
    let ts1_c = tensura_s1.clone();
    let ts4_c = tensura_s4.clone();

    let list_rezero = rezero.clone();
    let list_apothecary = apothecary.clone();
    let list_wt = world_trigger.clone();

    let client = Arc::new(FakeAniListClient::new(
        move || {
            vec![
                UserMediaListEntry {
                    media_id: 21355,
                    progress: 5,
                    status: MediaListStatus::Current,
                    score_raw: None,
                    updated_at: None,
                    started_at: None,
                    completed_at: None,
                    media: list_rezero.clone(),
                },
                UserMediaListEntry {
                    media_id: 161645,
                    progress: 12,
                    status: MediaListStatus::Current,
                    score_raw: None,
                    updated_at: None,
                    started_at: None,
                    completed_at: None,
                    media: list_apothecary.clone(),
                },
                UserMediaListEntry {
                    media_id: 20729,
                    progress: 10,
                    status: MediaListStatus::Current,
                    score_raw: None,
                    updated_at: None,
                    started_at: None,
                    completed_at: None,
                    media: list_wt.clone(),
                },
            ]
        },
        move |query| match query {
            "世界最強の魔女、始めました。" | "The World's Strongest Witch" => {
                vec![sw_c.clone()]
            }
            "牧神记" => vec![ms5_c.clone(), ms1_c.clone()],
            "貸した魔力は【リボ払い】で強制徴収" => vec![mr_c.clone()],
            "佐々木とピーちゃん" => vec![ss1_c.clone(), ss2_c.clone()],
            "Sasaki and Peeps Season 2" => vec![ss2_c.clone()],
            "Bereinkarnasi Malah Menjadi Slime" => vec![ts1_c.clone()],
            "That Time I Got Reincarnated as a Slime Season 4" => vec![ts4_c.clone()],
            _ => vec![],
        },
    ));
    let calls = Arc::clone(&client.calls);
    let translator = Arc::new(FakeTranslator::new(Arc::clone(&calls), |text| {
        if text == "Aku Memulai Hidup Sebagai Penyihir Terkuat di Dunia" {
            "I Started Life As The Most Powerful Wizard in the World".to_string()
        } else {
            text.to_string()
        }
    }));

    let resolver = MediaResolverService::new(client, translator);
    let user = UserIdentifier::Username("tester".to_string());

    // 1. Without alt_titles: Indonesian title + Google Translate must NOT false-match Re:ZERO / World Trigger
    let no_alt = resolver
        .resolve_with_alternatives(
            "Aku Memulai Hidup Sebagai Penyihir Terkuat di Dunia",
            &[],
            Some(&user),
            Some(1),
            Some(1420.0),
            None,
        )
        .await
        .unwrap();
    assert!(no_alt.is_none());

    // 2. With native alt_title from Bilibili DOM: resolves to 211778
    let with_native = resolver
        .resolve_with_alternatives(
            "Aku Memulai Hidup Sebagai Penyihir Terkuat di Dunia",
            &["世界最強の魔女、始めました。".to_string()],
            Some(&user),
            Some(1),
            Some(1420.0),
            None,
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(with_native.media.id, 211778);

    // 3. With English + native alt_titles: resolves in 1 batch search call
    let batch_before = calls.batch_search.load(Ordering::SeqCst);
    let with_en_and_native = resolver
        .resolve_with_alternatives(
            "Aku Memulai Hidup Sebagai Penyihir Terkuat di Dunia",
            &[
                "The World's Strongest Witch".to_string(),
                "世界最強の魔女、始めました。".to_string(),
            ],
            Some(&user),
            Some(1),
            Some(1420.0),
            None,
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(with_en_and_native.media.id, 211778);
    assert_eq!(calls.batch_search.load(Ordering::SeqCst), batch_before + 1);

    // 4. Native exact match disambiguates "牧神记" over releasing "牧神记5"
    let donghua = resolver
        .resolve_with_alternatives(
            "Kisah Penggembala Dewa",
            &[
                "Tales of Herding Gods".to_string(),
                "牧神记".to_string(),
            ],
            None,
            Some(1),
            Some(1200.0),
            None,
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(donghua.media.id, 185721);

    // 5. CJK brackets in alt_titles are preserved for native matching
    let cjk_brackets = resolver
        .resolve_with_alternatives(
            "Daya Sihir yang Dipinjam Akan Ditagih Paksa dengan Sistem Cicilan",
            &["貸した魔力は【リボ払い】で強制徴収".to_string()],
            None,
            Some(1),
            Some(1420.0),
            None,
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(cjk_brackets.media.id, 202250);

    // 6. Mixed Japanese/English season fallback ("佐々木とピーちゃん Season 2" -> "佐々木とピーちゃん")
    let sasaki_jp = resolver
        .resolve_with_alternatives(
            "Sasaki dan Pipi Season 2",
            &["佐々木とピーちゃん Season 2".to_string()],
            None,
            Some(1),
            Some(1420.0),
            None,
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(sasaki_jp.media.id, 176314);

    // 7. Glued "Season2" normalization
    let sasaki_glued = resolver
        .resolve_with_alternatives("Sasaki and Peeps Season2", &[], None, Some(1), None, None)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(sasaki_glued.media.id, 176314);

    // 8. Hidden-season localized title inherits Season 4 consensus from alt_titles
    let tensura = resolver
        .resolve_with_alternatives(
            "Bereinkarnasi Malah Menjadi Slime",
            &[
                "That Time I Got Reincarnated as a Slime Season 4".to_string(),
                "転生したらスライムだった件 第四期".to_string(),
            ],
            None,
            Some(1),
            Some(1420.0),
            None,
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(tensura.media.id, 200004);

    // 9. When 211778 is in Tier 1 user list, 0 search calls are made
    let sw_tier1 = strongest_witch.clone();
    let tier1_client = Arc::new(FakeAniListClient::new(
        move || {
            vec![UserMediaListEntry {
                media_id: 211778,
                progress: 0,
                status: MediaListStatus::Current,
                score_raw: None,
                updated_at: None,
                started_at: None,
                completed_at: None,
                media: sw_tier1.clone(),
            }]
        },
        |_| vec![],
    ));
    let tier1_calls = Arc::clone(&tier1_client.calls);
    let tier1_resolver = MediaResolverService::new(tier1_client, FakeTranslator::identity());
    let from_tier1 = tier1_resolver
        .resolve_with_alternatives(
            "Aku Memulai Hidup Sebagai Penyihir Terkuat di Dunia",
            &[
                "The World's Strongest Witch".to_string(),
                "世界最強の魔女、始めました。".to_string(),
            ],
            Some(&user),
            Some(1),
            Some(1420.0),
            None,
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(from_tier1.media.id, 211778);
    assert_eq!(tier1_calls.search.load(Ordering::SeqCst), 0);
    assert_eq!(tier1_calls.batch_search.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn orchestrator_reresolves_when_alt_titles_arrive_on_same_episode() {
    let mut witch = make_media(211778, "Sekai Saikyou no Majo, Hajimemashita");
    witch.english_title = Some("The World's Strongest Witch".to_string());
    witch.native_title = Some("世界最強の魔女、始めました".to_string());
    witch.format = Some(MediaFormat::Tv);
    witch.episodes = Some(11);

    let witch_c = witch.clone();
    let client = Arc::new(FakeAniListClient::new(Vec::new, move |query| {
        if query == "The World's Strongest Witch" || query == "世界最強の魔女、始めました。" {
            vec![witch_c.clone()]
        } else {
            vec![]
        }
    }));
    let resolver = Arc::new(MediaResolverService::new(
        client.clone(),
        FakeTranslator::identity(),
    ));
    let sync_progress = Arc::new(SyncProgressUseCase::new(client, Arc::clone(&resolver)));

    struct DynamicPlayer {
        alt_titles: Arc<Mutex<Vec<String>>>,
    }
    #[async_trait]
    impl MediaPlayerAdapter for DynamicPlayer {
        async fn get_playback_status(&self) -> AppResult<Option<PlaybackStatus>> {
            Ok(Some(PlaybackStatus {
                source: "bilibili".to_string(),
                raw_title: "Aku Memulai Hidup Sebagai Penyihir Terkuat di Dunia".to_string(),
                episode_hint: Some("1".to_string()),
                alt_titles: self.alt_titles.lock().unwrap().clone(),
                length: 1420.0,
                time: 300.0,
                state: PlaybackState::Playing,
            }))
        }
        fn get_health_status(&self) -> anilist_vlc_core::domain::models::HealthSnapshot {
            anilist_vlc_core::domain::models::HealthSnapshot {
                status: ConnectionStatus::Online,
                message: "OK".to_string(),
            }
        }
    }

    struct NoopPresence;
    #[async_trait]
    impl PresenceService for NoopPresence {
        async fn connect(&self) -> AppResult<()> {
            Ok(())
        }
        async fn disconnect(&self) -> AppResult<()> {
            Ok(())
        }
        async fn set_activity(&self, _activity: DiscordActivity) -> AppResult<()> {
            Ok(())
        }
        async fn clear_activity(&self) -> AppResult<()> {
            Ok(())
        }
        fn get_health_status(&self) -> DiscordHealth {
            DiscordHealth {
                status: ConnectionStatus::Online,
                message: "OK".to_string(),
                username: None,
                enabled: true,
            }
        }
    }

    let tmp = TempDir::new().unwrap();
    let store = ConfigStore::new_at(tmp.path().join("orch_alt.json")).unwrap();
    let settings = store
        .update_settings(AppSettingsPatch {
            sync: Some(SyncPreferencesPatch {
                poll_interval_ms: Some(60_000),
                ..Default::default()
            }),
            ..Default::default()
        })
        .unwrap();
    let (_tx, settings_rx) = watch::channel(settings);
    let alt_titles = Arc::new(Mutex::new(Vec::new()));

    let orchestrator = SyncOrchestrator::new(OrchestratorDeps {
        media_player: Arc::new(DynamicPlayer {
            alt_titles: Arc::clone(&alt_titles),
        }),
        presence_service: Arc::new(NoopPresence),
        title_parser: Arc::new(AnimeTitleParser::new()),
        media_resolver: resolver,
        sync_progress,
        build_presence: Arc::new(BuildPresenceUseCase::new()),
        settings_rx,
        get_health: Arc::new(|| ServiceHealth {
            players: ExternalPlayersHealth::default(),
            vlc: VlcHealth {
                status: ConnectionStatus::Offline,
                message: "Off".to_string(),
                host: "127.0.0.1".to_string(),
                port: 8080,
            },
            web: WebHealth {
                status: ConnectionStatus::Online,
                message: "OK".to_string(),
                port: 47392,
                active_source: Some("bilibili".to_string()),
            },
            discord: DiscordHealth {
                status: ConnectionStatus::Offline,
                message: "Off".to_string(),
                username: None,
                enabled: false,
            },
            anilist: AniListHealth {
                status: ConnectionStatus::Unconfigured,
                authenticated: false,
                profile: None,
            },
        }),
        get_rate_limit: Arc::new(|| RateLimitInfo {
            remaining: 90,
            limit: 90,
            reset_at: 0,
            is_warning: false,
            is_critical: false,
        }),
        wake_notify: Arc::new(Notify::new()),
        on_snapshot_change: None,
        max_sync_history: 20,
        mapping_store: None,
        history_store: None,
    });

    orchestrator.tick().await;
    let snap1 = orchestrator.get_snapshot();
    assert!(snap1.now_playing.as_ref().unwrap().media.is_none());

    *alt_titles.lock().unwrap() = vec![
        "The World's Strongest Witch".to_string(),
        "世界最強の魔女、始めました。".to_string(),
    ];
    orchestrator.tick().await;
    let snap2 = orchestrator.get_snapshot();
    assert_eq!(
        snap2.now_playing.as_ref().unwrap().media.as_ref().unwrap().id,
        211778
    );
}

#[test]
fn title_mapping_and_history_stores_persist_and_clamp_offsets() {
    let tmp = TempDir::new().unwrap();
    let map_path = tmp.path().join("mappings.json");
    let store = TitleMappingStore::new_at(map_path.clone());
    let saved = store
        .upsert(
            "My Anime Cour 2",
            999,
            "My Anime Part 2",
            Some("https://example.com/c.jpg".to_string()),
            -9999,
        )
        .unwrap();
    assert_eq!(saved.episode_offset, -2000);
    assert_eq!(
        TitleMappingStore::new_at(map_path)
            .find_for_title("my anime cour 2")
            .unwrap()
            .media_id,
        999
    );

    let remaining = store.delete(&saved.key).unwrap();
    assert!(remaining.is_empty());

    assert_eq!(apply_episode_offset(Some(13), -12), Some(1));
    assert_eq!(apply_episode_offset(Some(5), -10), None);
    assert_eq!(apply_episode_offset(None, 3), None);

    let hist_path = tmp.path().join("history.json");
    let hist = HistoryStore::new_at(hist_path.clone(), 2);
    hist.save(&[
        anilist_vlc_core::domain::models::SyncHistoryItem {
            id: "1".to_string(),
            media_id: 10,
            title: "First".to_string(),
            episode: 1,
            status: MediaListStatus::Current,
            source: "vlc".to_string(),
            synced_at: 100,
            cover_image: None,
            previous_progress: Some(0),
            previous_status: Some(MediaListStatus::Planning),
            undone: false,
        },
        anilist_vlc_core::domain::models::SyncHistoryItem {
            id: "2".to_string(),
            media_id: 11,
            title: "Second".to_string(),
            episode: 2,
            status: MediaListStatus::Current,
            source: "vlc".to_string(),
            synced_at: 200,
            cover_image: None,
            previous_progress: None,
            previous_status: None,
            undone: true,
        },
        anilist_vlc_core::domain::models::SyncHistoryItem {
            id: "3".to_string(),
            media_id: 12,
            title: "Third".to_string(),
            episode: 3,
            status: MediaListStatus::Current,
            source: "vlc".to_string(),
            synced_at: 300,
            cover_image: None,
            previous_progress: None,
            previous_status: None,
            undone: false,
        },
    ])
    .unwrap();
    let loaded = HistoryStore::new_at(hist_path, 5).load();
    assert_eq!(loaded.len(), 2);
    assert_eq!(loaded[0].id, "1");
    assert_eq!(loaded[1].previous_progress, None);
    assert!(loaded[1].undone);
}

#[tokio::test]
async fn orchestrator_applies_custom_mapping_episode_offset_override_undo_and_pause() {
    let mut cour2 = make_media(555, "Example Show Part 2");
    cour2.format = Some(MediaFormat::Tv);
    cour2.episodes = Some(12);

    let cour2_c = cour2.clone();
    let client = Arc::new(FakeAniListClient::new(
        move || {
            vec![UserMediaListEntry {
                media_id: 555,
                progress: 0,
                status: MediaListStatus::Planning,
                score_raw: None,
                updated_at: None,
                started_at: None,
                completed_at: None,
                media: cour2_c.clone(),
            }]
        },
        |_| vec![],
    ));
    let calls = Arc::clone(&client.calls);
    let resolver = Arc::new(MediaResolverService::new(
        client.clone(),
        FakeTranslator::identity(),
    ));
    let sync_progress = Arc::new(SyncProgressUseCase::new(client, Arc::clone(&resolver)));

    struct StaticEpisodePlayer;
    #[async_trait]
    impl MediaPlayerAdapter for StaticEpisodePlayer {
        async fn get_playback_status(&self) -> AppResult<Option<PlaybackStatus>> {
            Ok(Some(PlaybackStatus {
                source: "vlc".to_string(),
                raw_title: "Example Show - 13.mkv".to_string(),
                episode_hint: None,
                alt_titles: vec![],
                length: 1400.0,
                time: 1250.0,
                state: PlaybackState::Playing,
            }))
        }
        fn get_health_status(&self) -> anilist_vlc_core::domain::models::HealthSnapshot {
            anilist_vlc_core::domain::models::HealthSnapshot {
                status: ConnectionStatus::Online,
                message: "OK".to_string(),
            }
        }
    }

    struct NoopPresence;
    #[async_trait]
    impl PresenceService for NoopPresence {
        async fn connect(&self) -> AppResult<()> {
            Ok(())
        }
        async fn disconnect(&self) -> AppResult<()> {
            Ok(())
        }
        async fn set_activity(&self, _activity: DiscordActivity) -> AppResult<()> {
            Ok(())
        }
        async fn clear_activity(&self) -> AppResult<()> {
            Ok(())
        }
        fn get_health_status(&self) -> DiscordHealth {
            DiscordHealth {
                status: ConnectionStatus::Online,
                message: "OK".to_string(),
                username: None,
                enabled: false,
            }
        }
    }

    let tmp = TempDir::new().unwrap();
    let cfg_store = ConfigStore::new_at(tmp.path().join("cfg.json")).unwrap();
    let settings = cfg_store
        .update_settings(AppSettingsPatch {
            anilist: Some(AniListSettingsPatch {
                access_token: Some("tok".to_string()),
                user_id: Some(Some(1)),
                username: Some("tester".to_string()),
                ..Default::default()
            }),
            sync: Some(SyncPreferencesPatch {
                poll_interval_ms: Some(60_000),
                auto_sync_paused: Some(true),
                ..Default::default()
            }),
            ..Default::default()
        })
        .unwrap();
    let (settings_tx, settings_rx) = watch::channel(settings.clone());
    let mapping_store = Arc::new(TitleMappingStore::new_at(tmp.path().join("mappings.json")));
    let history_store = Arc::new(HistoryStore::new_at(tmp.path().join("history.json"), 20));

    let orchestrator = SyncOrchestrator::new(OrchestratorDeps {
        media_player: Arc::new(StaticEpisodePlayer),
        presence_service: Arc::new(NoopPresence),
        title_parser: Arc::new(AnimeTitleParser::new()),
        media_resolver: resolver,
        sync_progress,
        build_presence: Arc::new(BuildPresenceUseCase::new()),
        settings_rx,
        get_health: Arc::new(|| ServiceHealth {
            players: ExternalPlayersHealth::default(),
            vlc: VlcHealth {
                status: ConnectionStatus::Online,
                message: "OK".to_string(),
                host: "127.0.0.1".to_string(),
                port: 8080,
            },
            web: WebHealth {
                status: ConnectionStatus::Online,
                message: "OK".to_string(),
                port: 47392,
                active_source: None,
            },
            discord: DiscordHealth {
                status: ConnectionStatus::Offline,
                message: "Off".to_string(),
                username: None,
                enabled: false,
            },
            anilist: AniListHealth {
                status: ConnectionStatus::Online,
                authenticated: true,
                profile: Some(AuthProfile {
                    user_id: 1,
                    username: "tester".to_string(),
                    avatar_url: None,
                }),
            },
        }),
        get_rate_limit: Arc::new(|| RateLimitInfo {
            remaining: 90,
            limit: 90,
            reset_at: 0,
            is_warning: false,
            is_critical: false,
        }),
        wake_notify: Arc::new(Notify::new()),
        on_snapshot_change: None,
        max_sync_history: 20,
        mapping_store: Some(Arc::clone(&mapping_store)),
        history_store: Some(Arc::clone(&history_store)),
    });

    // While paused, auto-sync must NOT fire even past threshold
    orchestrator.tick().await;
    assert_eq!(calls.saved.lock().unwrap().len(), 0);
    assert!(orchestrator.get_snapshot().auto_sync_paused);

    // Override with Episode Offset -12 and remember mapping
    let overridden = orchestrator
        .override_current_media(555, -12, true)
        .await
        .unwrap();
    let np = overridden.now_playing.unwrap();
    assert_eq!(np.media.unwrap().id, 555);
    assert_eq!(np.episode, Some(1));
    assert_eq!(np.episode_offset, -12);
    assert!(np.is_custom_mapped);
    assert_eq!(mapping_store.list().len(), 1);

    // Resume auto-sync -> auto-syncs adjusted Ep 1 and persists history
    let mut resumed = settings;
    resumed.sync.auto_sync_paused = false;
    settings_tx.send(resumed).unwrap();
    orchestrator.tick().await;
    let snap = orchestrator.get_snapshot();
    assert_eq!(calls.saved.lock().unwrap().len(), 1);
    assert_eq!(calls.saved.lock().unwrap()[0].1, 1);
    assert_eq!(snap.sync_history.len(), 1);
    assert_eq!(snap.sync_history[0].previous_progress, Some(0));
    assert_eq!(
        snap.sync_history[0].previous_status,
        Some(MediaListStatus::Planning)
    );
    assert_eq!(history_store.load().len(), 1);

    // Undo restores progress=0, status=PLANNING, marks undone, and does NOT re-sync next tick
    let hist_id = snap.sync_history[0].id.clone();
    let undone_res = orchestrator.undo_sync(&hist_id).await.unwrap();
    assert_eq!(undone_res.episode, 0);
    assert_eq!(undone_res.status, MediaListStatus::Planning);
    assert!(orchestrator.get_snapshot().sync_history[0].undone);
    assert!(history_store.load()[0].undone);

    let saves_after_undo = calls.saved.lock().unwrap().len();
    orchestrator.tick().await;
    assert_eq!(calls.saved.lock().unwrap().len(), saves_after_undo);
}

#[tokio::test]
async fn library_query_parses_next_airing_score_format_and_updates_entry() {
    use anilist_vlc_core::domain::models::ScoreFormat;

    // Legacy config without notifyOnSync/startMinimized uses defaults (true, false)
    let tmp = TempDir::new().unwrap();
    let cfg_path = tmp.path().join("legacy_sync.json");
    std::fs::write(&cfg_path, r#"{ "sync": { "thresholdPercent": 75 } }"#).unwrap();
    let cfg = ConfigStore::new_at(cfg_path).unwrap().get_settings();
    assert_eq!(cfg.sync.threshold_percent, 75);
    assert!(cfg.sync.notify_on_sync);
    assert!(!cfg.sync.start_minimized);

    let captured_vars = Arc::new(Mutex::new(Vec::<Value>::new()));
    let vars_clone = Arc::clone(&captured_vars);

    let app = Router::new().route(
        "/graphql",
        post(move |Json(body): Json<Value>| {
            let vars_clone = Arc::clone(&vars_clone);
            async move {
                let query = body["query"].as_str().unwrap_or("");
                vars_clone.lock().unwrap().push(body["variables"].clone());
                if query.contains("MediaListCollection") {
                    Json(json!({
                        "data": {
                            "MediaListCollection": {
                                "user": {
                                    "mediaListOptions": { "scoreFormat": "POINT_10_DECIMAL" }
                                },
                                "lists": [{
                                    "entries": [{
                                        "mediaId": 98765,
                                        "progress": 4,
                                        "status": "CURRENT",
                                        "scoreRaw": 85.0,
                                        "updatedAt": 1700000100,
                                        "startedAt": { "year": 2026, "month": 1, "day": 1 },
                                        "completedAt": null,
                                        "media": {
                                            "id": 98765,
                                            "title": { "romaji": "Test Library Show", "english": null, "native": null },
                                            "synonyms": [],
                                            "coverImage": { "large": "https://example.com/cover.jpg" },
                                            "episodes": 12,
                                            "duration": 24,
                                            "format": "TV",
                                            "genres": ["Drama"],
                                            "averageScore": 84,
                                            "status": "RELEASING",
                                            "season": "FALL",
                                            "startDate": { "year": 2026 },
                                            "nextAiringEpisode": {
                                                "airingAt": 1800000000,
                                                "episode": 5,
                                                "timeUntilAiring": 86400
                                            }
                                        }
                                    }]
                                }]
                            }
                        }
                    }))
                } else {
                    Json(json!({
                        "data": {
                            "SaveMediaListEntry": {
                                "mediaId": 98765,
                                "progress": 5,
                                "status": "CURRENT",
                                "scoreRaw": 90.0,
                                "startedAt": { "year": 2026, "month": 1, "day": 1 },
                                "completedAt": null
                            }
                        }
                    }))
                }
            }
        }),
    );

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let client = AniListClient::with_endpoint(
        build_http_client().unwrap(),
        format!("http://{addr}/graphql"),
        "tok".to_string(),
        Arc::new(RateLimitManager::new()),
    );
    let entries = client
        .get_user_anime_list(&UserIdentifier::Id(1))
        .await
        .unwrap();
    assert_eq!(client.score_format(), ScoreFormat::Point10Decimal);
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].score_raw, Some(85));
    assert_eq!(entries[0].updated_at, Some(1700000100));
    assert_eq!(
        entries[0].media.next_airing_episode.as_ref().unwrap().episode,
        5
    );

    let updated = client
        .update_list_entry(98765, Some(5), None, Some(90), None)
        .await
        .unwrap();
    assert_eq!(updated.progress, 5);
    assert_eq!(updated.score_raw, Some(90));
    assert_eq!(captured_vars.lock().unwrap()[1]["scoreRaw"], json!(90));

    server.abort();
}

#[tokio::test]
async fn juubei_chan_override_syncs_episode_key_caches_search_and_handles_null_romaji() {
    // 1. Parser handles hyphenated title with colon and dash episode separator
    let parser = AnimeTitleParser::new();
    let parsed = parser.parse_title("Juubei-chan: Lovely Gantai no Himitsu - 01.mkv", None);
    assert_eq!(parsed.title, "Juubei-chan: Lovely Gantai no Himitsu");
    assert_eq!(parsed.episode, Some(1));

    // 2. Search cache deduplicates repeated identical queries (case-insensitive)
    let mut juubei = make_media(635, "Juubei-chan: Lovely Gantai no Himitsu");
    juubei.english_title = Some("Jubei-chan: The Ninja Girl".to_string());
    juubei.format = Some(MediaFormat::Tv);
    juubei.episodes = Some(13);
    let juubei_for_search = juubei.clone();
    let client = Arc::new(FakeAniListClient::new(Vec::new, move |query| {
        if query.contains("Juubei") || query == "id:635" {
            vec![juubei_for_search.clone()]
        } else {
            vec![]
        }
    }));
    let calls = Arc::clone(&client.calls);
    let resolver = Arc::new(MediaResolverService::new(
        client.clone(),
        FakeTranslator::identity(),
    ));

    let first_search = resolver
        .search_media("Juubei-chan: Lovely Gantai no Himitsu")
        .await
        .unwrap();
    let second_search = resolver
        .search_media("  juubei-chan: lovely gantai no himitsu  ")
        .await
        .unwrap();
    assert_eq!(first_search.len(), 1);
    assert_eq!(second_search, first_search);
    assert_eq!(calls.search.load(Ordering::SeqCst), 1);

    // 3. override_current_media syncs current_episode_key so next tick does not re-resolve or flicker status
    struct JuubeiPlayer;
    #[async_trait]
    impl MediaPlayerAdapter for JuubeiPlayer {
        async fn get_playback_status(&self) -> AppResult<Option<PlaybackStatus>> {
            Ok(Some(PlaybackStatus {
                source: "vlc".to_string(),
                raw_title: "Juubei-chan: Lovely Gantai no Himitsu - 01.mkv".to_string(),
                episode_hint: None,
                alt_titles: vec![],
                length: 1440.0,
                time: 120.0,
                state: PlaybackState::Playing,
            }))
        }
        fn get_health_status(&self) -> anilist_vlc_core::domain::models::HealthSnapshot {
            anilist_vlc_core::domain::models::HealthSnapshot {
                status: ConnectionStatus::Online,
                message: "OK".to_string(),
            }
        }
    }

    struct NoopPresence;
    #[async_trait]
    impl PresenceService for NoopPresence {
        async fn connect(&self) -> AppResult<()> {
            Ok(())
        }
        async fn disconnect(&self) -> AppResult<()> {
            Ok(())
        }
        async fn set_activity(&self, _activity: DiscordActivity) -> AppResult<()> {
            Ok(())
        }
        async fn clear_activity(&self) -> AppResult<()> {
            Ok(())
        }
        fn get_health_status(&self) -> DiscordHealth {
            DiscordHealth {
                status: ConnectionStatus::Online,
                message: "OK".to_string(),
                username: None,
                enabled: false,
            }
        }
    }

    let tmp = TempDir::new().unwrap();
    let cfg_store = ConfigStore::new_at(tmp.path().join("cfg.json")).unwrap();
    let settings = cfg_store
        .update_settings(AppSettingsPatch {
            anilist: Some(AniListSettingsPatch {
                access_token: Some("tok".to_string()),
                user_id: Some(Some(1)),
                username: Some("tester".to_string()),
                ..Default::default()
            }),
            sync: Some(SyncPreferencesPatch {
                poll_interval_ms: Some(60_000),
                ..Default::default()
            }),
            ..Default::default()
        })
        .unwrap();
    let (_settings_tx, settings_rx) = watch::channel(settings);
    let mapping_store = Arc::new(TitleMappingStore::new_at(tmp.path().join("mappings.json")));
    let sync_progress = Arc::new(SyncProgressUseCase::new(client, Arc::clone(&resolver)));

    let orchestrator = SyncOrchestrator::new(OrchestratorDeps {
        media_player: Arc::new(JuubeiPlayer),
        presence_service: Arc::new(NoopPresence),
        title_parser: Arc::new(AnimeTitleParser::new()),
        media_resolver: Arc::clone(&resolver),
        sync_progress,
        build_presence: Arc::new(BuildPresenceUseCase::new()),
        settings_rx,
        get_health: Arc::new(|| ServiceHealth {
            players: ExternalPlayersHealth::default(),
            vlc: VlcHealth {
                status: ConnectionStatus::Online,
                message: "OK".to_string(),
                host: "127.0.0.1".to_string(),
                port: 8080,
            },
            web: WebHealth {
                status: ConnectionStatus::Online,
                message: "OK".to_string(),
                port: 47392,
                active_source: None,
            },
            discord: DiscordHealth {
                status: ConnectionStatus::Offline,
                message: "Off".to_string(),
                username: None,
                enabled: false,
            },
            anilist: AniListHealth {
                status: ConnectionStatus::Online,
                authenticated: true,
                profile: Some(AuthProfile {
                    user_id: 1,
                    username: "tester".to_string(),
                    avatar_url: None,
                }),
            },
        }),
        get_rate_limit: Arc::new(|| RateLimitInfo {
            remaining: 90,
            limit: 90,
            reset_at: 0,
            is_warning: false,
            is_critical: false,
        }),
        wake_notify: Arc::new(Notify::new()),
        on_snapshot_change: None,
        max_sync_history: 20,
        mapping_store: Some(Arc::clone(&mapping_store)),
        history_store: None,
    });

    orchestrator.tick().await;
    let overridden = orchestrator
        .override_current_media(635, 0, true)
        .await
        .unwrap();
    let overridden_np = overridden.now_playing.unwrap();
    assert_eq!(overridden_np.media.as_ref().map(|m| m.id), Some(635));
    assert_eq!(
        overridden_np.sync_message.as_deref(),
        Some("Match updated — ready to sync")
    );
    assert!(overridden_np.is_custom_mapped);

    // Clear caches so any redundant re-resolution on next tick would hit FakeAniListClient
    resolver.clear_caches();
    let list_before = calls.list.load(Ordering::SeqCst);
    let by_id_before = calls.by_id.load(Ordering::SeqCst);
    let search_before = calls.search.load(Ordering::SeqCst);

    orchestrator.tick().await;
    let after_tick_np = orchestrator.get_snapshot().now_playing.unwrap();
    assert_eq!(calls.list.load(Ordering::SeqCst), list_before);
    assert_eq!(calls.by_id.load(Ordering::SeqCst), by_id_before);
    assert_eq!(calls.search.load(Ordering::SeqCst), search_before);
    assert_eq!(after_tick_np.sync_status, SyncStatus::Pending);
    assert_eq!(
        after_tick_np.sync_message.as_deref(),
        Some("Match updated — ready to sync")
    );

    // 4. AniListClient handles null title.romaji gracefully by falling back to title.english
    let app = Router::new().route(
        "/graphql",
        post(|| async {
            Json(json!({
                "data": {
                    "Page": {
                        "media": [{
                            "id": 635,
                            "title": {
                                "romaji": null,
                                "english": "Jubei-chan: The Ninja Girl",
                                "native": "十兵衛ちゃん"
                            },
                            "synonyms": [],
                            "coverImage": { "large": null },
                            "episodes": 13,
                            "duration": 24,
                            "format": "TV",
                            "genres": ["Action"],
                            "averageScore": 72,
                            "status": "FINISHED",
                            "season": "SPRING",
                            "startDate": { "year": 1999 },
                            "nextAiringEpisode": null
                        }]
                    }
                }
            }))
        }),
    );

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let http_client = AniListClient::with_endpoint(
        build_http_client().unwrap(),
        format!("http://{addr}/graphql"),
        String::new(),
        Arc::new(RateLimitManager::new()),
    );
    let results = http_client
        .search_anime("Juubei-chan: Lovely Gantai no Himitsu")
        .await
        .unwrap();
    assert_eq!(results.len(), 1);
    assert_eq!(results[0].title, "Jubei-chan: The Ninja Girl");

    server.abort();
}

#[tokio::test]
async fn external_players_mpc_mpv_desktop_and_priority_work() {
    use anilist_vlc_core::config::defaults::Defaults;
    use anilist_vlc_core::infrastructure::players::desktop::{
        classify_smtc_source, extract_title_from_window,
    };
    use anilist_vlc_core::infrastructure::players::mpc::{
        parse_mpc_variables_html, MpcConfig, MpcPlayerAdapter,
    };
    use anilist_vlc_core::infrastructure::players::mpv::query_mpv_stream;
    use anilist_vlc_core::infrastructure::players::MultiMediaPlayerAdapter;
    use axum::routing::get;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    // 1. parse_mpc_variables_html handles MPC-HC playing, MPC-BE paused, and HTML entities
    let hc_html = r#"
      <html><head><title>MPC-HC WebServer</title></head><body>
        <p id="file">Frieren - 01 &amp; 02 [1080p].mkv</p>
        <p id="filepath">D:\Anime\Frieren - 01 &amp; 02 [1080p].mkv</p>
        <p id="state">2</p>
        <p id="position">125500</p>
        <p id="duration">1440000</p>
      </body></html>
    "#;
    let hc_vars = parse_mpc_variables_html(hc_html).unwrap();
    assert_eq!(hc_vars.file, "Frieren - 01 & 02 [1080p].mkv");
    assert_eq!(hc_vars.state, PlaybackState::Playing);
    assert!((hc_vars.position_secs - 125.5).abs() < 0.01);
    assert!((hc_vars.duration_secs - 1440.0).abs() < 0.01);
    assert!(!hc_vars.is_mpc_be);

    let be_html = r#"
      <html><head><title>MPC-BE WebServer</title></head><body>
        <p id="file"></p>
        <p id="filepath">C:\Videos\Dungeon Meshi - 05 &#39;Special&#39;.mkv</p>
        <p id="state">1</p>
        <p id="position">60000</p>
        <p id="duration">1420000</p>
      </body></html>
    "#;
    let be_vars = parse_mpc_variables_html(be_html).unwrap();
    assert_eq!(be_vars.file, "Dungeon Meshi - 05 'Special'.mkv");
    assert_eq!(be_vars.state, PlaybackState::Paused);
    assert!(be_vars.is_mpc_be);

    // MpcPlayerAdapter polls mock /variables.html endpoint
    let app = Router::new().route(
        "/variables.html",
        get(move || async move { hc_html.to_string() }),
    );
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let mpc = MpcPlayerAdapter::new(
        build_http_client().unwrap(),
        MpcConfig {
            enabled: true,
            host: "127.0.0.1".to_string(),
            port: addr.port(),
        },
        5_000,
    );
    let mpc_status = mpc.get_playback_status().await.unwrap().unwrap();
    assert_eq!(mpc_status.source, "mpchc");
    assert_eq!(mpc_status.raw_title, "Frieren - 01 & 02 [1080p].mkv");
    assert_eq!(mpc_status.state, PlaybackState::Playing);
    assert!((mpc_status.length - 1440.0).abs() < 0.01);
    assert!(mpc.is_connected());
    server.abort();

    // 2. query_mpv_stream skips async property-change events and handles filename vs media-title
    let (mut client_stream, server_stream) = tokio::io::duplex(4096);
    let mpv_task = tokio::spawn(async move {
        let mut reader = BufReader::new(server_stream);
        let mut line = String::new();
        for _ in 0..6 {
            line.clear();
            let _ = reader.read_line(&mut line).await.unwrap();
        }
        let writer = reader.get_mut();
        writer
            .write_all(
                concat!(
                    r#"{"event":"property-change","name":"time-pos","data":410.0}"#,
                    "\n",
                    r#"{"data":false,"request_id":1,"error":"success"}"#,
                    "\n",
                    r#"{"data":"[Sub] Apothecary Diaries - 08.mkv","request_id":2,"error":"success"}"#,
                    "\n",
                    r#"{"data":"Ignored Title","request_id":3,"error":"success"}"#,
                    "\n",
                    r#"{"data":410.5,"request_id":4,"error":"success"}"#,
                    "\n",
                    r#"{"data":1440.0,"request_id":5,"error":"success"}"#,
                    "\n",
                    r#"{"data":false,"request_id":6,"error":"success"}"#,
                    "\n",
                )
                .as_bytes(),
            )
            .await
            .unwrap();
        writer.flush().await.unwrap();
    });
    let mpv_snap = query_mpv_stream(&mut client_stream).await.unwrap();
    mpv_task.await.unwrap();
    assert_eq!(mpv_snap.title, "[Sub] Apothecary Diaries - 08.mkv");
    assert_eq!(mpv_snap.state, PlaybackState::Playing);
    assert!((mpv_snap.position_secs - 410.5).abs() < 0.01);
    assert!((mpv_snap.duration_secs - 1440.0).abs() < 0.01);

    // HTTP stream filename falls back to media-title; idle-active reports Stopped
    let (mut client_http, server_http) = tokio::io::duplex(4096);
    tokio::spawn(async move {
        let mut reader = BufReader::new(server_http);
        let mut line = String::new();
        for _ in 0..6 {
            line.clear();
            let _ = reader.read_line(&mut line).await.unwrap();
        }
        let writer = reader.get_mut();
        writer
            .write_all(
                concat!(
                    r#"{"data":false,"request_id":1,"error":"success"}"#,
                    "\n",
                    r#"{"data":"https://cdn.example.com/ep03.m3u8","request_id":2,"error":"success"}"#,
                    "\n",
                    r#"{"data":"Bocchi the Rock! - 03","request_id":3,"error":"success"}"#,
                    "\n",
                    r#"{"data":100.0,"request_id":4,"error":"success"}"#,
                    "\n",
                    r#"{"data":1400.0,"request_id":5,"error":"success"}"#,
                    "\n",
                    r#"{"data":true,"request_id":6,"error":"success"}"#,
                    "\n",
                )
                .as_bytes(),
            )
            .await
            .unwrap();
        writer.flush().await.unwrap();
    });
    let mpv_http = query_mpv_stream(&mut client_http).await.unwrap();
    assert_eq!(mpv_http.title, "Bocchi the Rock! - 03");
    assert_eq!(mpv_http.state, PlaybackState::Paused);

    let (mut client_idle, server_idle) = tokio::io::duplex(4096);
    tokio::spawn(async move {
        let mut reader = BufReader::new(server_idle);
        let mut line = String::new();
        for _ in 0..6 {
            line.clear();
            let _ = reader.read_line(&mut line).await.unwrap();
        }
        let writer = reader.get_mut();
        writer
            .write_all(
                concat!(
                    r#"{"data":true,"request_id":1,"error":"success"}"#,
                    "\n",
                    r#"{"data":"","request_id":2,"error":"success"}"#,
                    "\n",
                    r#"{"data":"","request_id":3,"error":"success"}"#,
                    "\n",
                    r#"{"data":0,"request_id":4,"error":"success"}"#,
                    "\n",
                    r#"{"data":0,"request_id":5,"error":"success"}"#,
                    "\n",
                    r#"{"data":false,"request_id":6,"error":"success"}"#,
                    "\n",
                )
                .as_bytes(),
            )
            .await
            .unwrap();
        writer.flush().await.unwrap();
    });
    let mpv_idle = query_mpv_stream(&mut client_idle).await.unwrap();
    assert_eq!(mpv_idle.state, PlaybackState::Stopped);

    // 3. SMTC classification & window title extraction
    assert_eq!(classify_smtc_source("chrome.exe", true), None);
    assert_eq!(classify_smtc_source("MSEdge", true), None);
    assert_eq!(classify_smtc_source("firefox.exe", true), None);
    assert_eq!(classify_smtc_source("Spotify.exe", false), None);
    assert_eq!(classify_smtc_source("vlc.exe", true), None);
    assert_eq!(
        classify_smtc_source("Microsoft.ZuneVideo_8wekyb3d8bbwe!Microsoft.ZuneVideo", true),
        Some("movies_tv")
    );
    assert_eq!(
        classify_smtc_source("Microsoft.WindowsMediaPlayer", true),
        Some("wmp")
    );
    assert_eq!(classify_smtc_source("PotPlayerMini64.exe", true), Some("potplayer"));
    assert_eq!(classify_smtc_source("XBMCFoundation.Kodi", true), Some("kodi"));
    assert_eq!(classify_smtc_source("com.example.videoplayer", true), Some("desktop"));
    assert_eq!(classify_smtc_source("com.example.audioplayer", false), None);

    assert_eq!(
        extract_title_from_window("PotPlayerMini64.exe", "PotPlayer64", "Frieren - 01.mkv - PotPlayer"),
        Some(("potplayer", "Frieren - 01.mkv".to_string()))
    );
    assert_eq!(
        extract_title_from_window("mpc-hc64.exe", "MediaPlayerClassicW", "Kaguya - 02.mkv - MPC-HC"),
        Some(("mpchc", "Kaguya - 02.mkv".to_string()))
    );
    assert_eq!(
        extract_title_from_window("mpc-be64.exe", "MediaPlayerClassicW", "Oshi no Ko - 03.mkv - MPC-BE"),
        Some(("mpcbe", "Oshi no Ko - 03.mkv".to_string()))
    );
    assert_eq!(
        extract_title_from_window("mpv.exe", "mpv", "Odd Taxi - 04.mkv - mpv"),
        Some(("mpv", "Odd Taxi - 04.mkv".to_string()))
    );
    assert_eq!(
        extract_title_from_window("KMPlayer64.exe", "KMPlayer", "Vinland Saga - 05.mkv - KMPlayer 64X"),
        Some(("kmplayer", "Vinland Saga - 05.mkv".to_string()))
    );
    assert_eq!(
        extract_title_from_window("GOM.exe", "GomPlayer1.x", "Mob Psycho 100 - 06.mkv - GOM Player"),
        Some(("gom", "Mob Psycho 100 - 06.mkv".to_string()))
    );
    assert_eq!(
        extract_title_from_window("smplayer.exe", "Qt", "Steins;Gate - 07.mkv - SMPlayer"),
        Some(("smplayer", "Steins;Gate - 07.mkv".to_string()))
    );
    assert_eq!(extract_title_from_window("vlc.exe", "Qt", "Anime - 01.mkv - VLC"), None);
    assert_eq!(extract_title_from_window("PotPlayerMini64.exe", "PotPlayer64", "PotPlayer"), None);
    assert_eq!(extract_title_from_window("mpc-hc64.exe", "MediaPlayerClassicW", "Options"), None);

    // 4. MultiMediaPlayerAdapter prioritizes Playing(length>0) > Playing(length==0) > Paused
    struct StubPlayer(Option<PlaybackStatus>);
    #[async_trait]
    impl MediaPlayerAdapter for StubPlayer {
        async fn get_playback_status(&self) -> AppResult<Option<PlaybackStatus>> {
            Ok(self.0.clone())
        }
        fn get_health_status(&self) -> anilist_vlc_core::domain::models::HealthSnapshot {
            anilist_vlc_core::domain::models::HealthSnapshot {
                status: ConnectionStatus::Online,
                message: "OK".to_string(),
            }
        }
    }

    let make_pb = |src: &str, state: PlaybackState, length: f64| PlaybackStatus {
        source: src.to_string(),
        raw_title: "Show - 01".to_string(),
        episode_hint: None,
        alt_titles: vec![],
        length,
        time: 10.0,
        state,
    };

    let multi_exact = MultiMediaPlayerAdapter::new(vec![
        Arc::new(StubPlayer(Some(make_pb("paused", PlaybackState::Paused, 1400.0)))),
        Arc::new(StubPlayer(Some(make_pb("window", PlaybackState::Playing, 0.0)))),
        Arc::new(StubPlayer(Some(make_pb("ipc", PlaybackState::Playing, 1400.0)))),
    ]);
    assert_eq!(multi_exact.get_playback_status().await.unwrap().unwrap().source, "ipc");

    let multi_fallback = MultiMediaPlayerAdapter::new(vec![
        Arc::new(StubPlayer(Some(make_pb("paused", PlaybackState::Paused, 1400.0)))),
        Arc::new(StubPlayer(Some(make_pb("window", PlaybackState::Playing, 0.0)))),
    ]);
    assert_eq!(multi_fallback.get_playback_status().await.unwrap().unwrap().source, "window");

    // 5. Legacy config.json without "players" enables all integrations with defaults
    let tmp = TempDir::new().unwrap();
    let cfg_path = tmp.path().join("legacy_players.json");
    std::fs::write(&cfg_path, r#"{ "vlc": { "port": 8080 } }"#).unwrap();
    let cfg = ConfigStore::new_at(cfg_path).unwrap().get_settings();
    assert!(cfg.players.mpc_enabled);
    assert_eq!(cfg.players.mpc_host, "127.0.0.1");
    assert_eq!(cfg.players.mpc_port, 13_579);
    assert!(cfg.players.mpv_enabled);
    assert_eq!(cfg.players.mpv_ipc_path, Defaults::MPV_IPC_PATH);
    assert!(cfg.players.desktop_players_enabled);
}

#[tokio::test]
async fn smtc_timeline_extrapolation_and_web_interpolation_seek_wakeup_work() {
    use anilist_vlc_core::infrastructure::players::desktop::compute_smtc_timeline;

    // 1. SMTC timeline projects live playback elapsed time at 1.0x and 1.5x, freezes when paused, clamps to length
    let unix_epoch_winrt: i64 = 116_444_736_000_000_000;
    let base_unix_ms: u64 = 1_700_000_000_000;
    let last_updated = unix_epoch_winrt + (base_unix_ms as i64) * 10_000;
    let end_ticks = 1440_i64 * 10_000_000;
    let pos_ticks = 120_i64 * 10_000_000;

    let (len1, live1) = compute_smtc_timeline(
        0,
        end_ticks,
        pos_ticks,
        last_updated,
        base_unix_ms + 10_000,
        true,
        1.0,
    );
    assert!((len1 - 1440.0).abs() < 0.01);
    assert!((live1 - 130.0).abs() < 0.01);

    let (_, live_fast) = compute_smtc_timeline(
        0,
        end_ticks,
        pos_ticks,
        last_updated,
        base_unix_ms + 10_000,
        true,
        1.5,
    );
    assert!((live_fast - 135.0).abs() < 0.01);

    let (_, paused_pos) = compute_smtc_timeline(
        0,
        end_ticks,
        pos_ticks,
        last_updated,
        base_unix_ms + 30_000,
        false,
        1.0,
    );
    assert!((paused_pos - 120.0).abs() < 0.01);

    let (_, clamped) = compute_smtc_timeline(
        0,
        end_ticks,
        1435_i64 * 10_000_000,
        last_updated,
        base_unix_ms + 60_000,
        true,
        1.0,
    );
    assert!((clamped - 1440.0).abs() < 0.01);

    let (_, missing_ts) =
        compute_smtc_timeline(0, end_ticks, pos_ticks, 0, base_unix_ms + 60_000, true, 1.0);
    assert!((missing_ts - 120.0).abs() < 0.01);

    // 2. WebMediaPlayerAdapter interpolates time while playing (respecting playbackRate) and wakes on seek / episode change
    let wake = Arc::new(Notify::new());
    let adapter = WebMediaPlayerAdapter::new(0, Some(Arc::clone(&wake)));
    let port = adapter.start().await.unwrap();
    let http = build_http_client().unwrap();
    let sync_url = format!("http://127.0.0.1:{port}/api/sync");

    http.post(&sync_url)
        .json(&json!({
            "source": "animepahe",
            "title": "Nia Liston: The Merciless Maiden",
            "episode": "11",
            "length": 1440,
            "time": 100,
            "playbackRate": 2.0,
            "state": "playing"
        }))
        .send()
        .await
        .unwrap();
    assert!(
        tokio::time::timeout(Duration::from_millis(250), wake.notified())
            .await
            .is_ok()
    );

    tokio::time::sleep(Duration::from_millis(450)).await;
    let interpolated = adapter.get_playback_status().await.unwrap().unwrap();
    assert!(
        interpolated.time >= 100.6 && interpolated.time <= 103.5,
        "expected ~100.9s interpolated time at 2x speed, got {}",
        interpolated.time
    );

    // Seek forward >= 2.5s wakes orchestrator immediately
    http.post(&sync_url)
        .json(&json!({
            "source": "animepahe",
            "title": "Nia Liston: The Merciless Maiden",
            "episode": "11",
            "length": 1440,
            "time": 300,
            "playbackRate": 2.0,
            "state": "playing"
        }))
        .send()
        .await
        .unwrap();
    assert!(
        tokio::time::timeout(Duration::from_millis(250), wake.notified())
            .await
            .is_ok()
    );

    // Episode change wakes orchestrator immediately
    http.post(&sync_url)
        .json(&json!({
            "source": "animepahe",
            "title": "Nia Liston: The Merciless Maiden",
            "episode": "12",
            "length": 1440,
            "time": 300,
            "playbackRate": 1.0,
            "state": "playing"
        }))
        .send()
        .await
        .unwrap();
    assert!(
        tokio::time::timeout(Duration::from_millis(250), wake.notified())
            .await
            .is_ok()
    );

    adapter.stop().await;
}
