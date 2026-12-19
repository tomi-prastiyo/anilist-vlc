use crate::application::title_patterns::{
    duration_bucket, expand_season_shorthand, extract_season_part, extract_significant_words,
    extract_sub_titles, is_long_single_video, normalize_title, part_strip_re, strip_season_suffix,
    strip_year_suffix, wants_movie_re, wants_music_re, wants_ova_re, wants_special_re,
    whitespace_re, SeasonPart,
};
use regex::Regex;
use std::sync::OnceLock;
use crate::config::defaults::{CacheTtl, Defaults, ScoringConfig};
use crate::domain::models::{
    AnimeReleaseStatus, FuzzyDate, MediaFormat, MediaInfo, MediaListStatus, UserIdentifier,
    UserMediaListEntry,
};
use crate::domain::ports::{AnimeClient, TitleTranslator};
use crate::error::{AppError, AppResult};
use crate::infrastructure::cache::{
    default_resolved_cache, default_user_list_cache, DiskCacheStore, PersistentCacheSnapshot,
    SingleFlight, TtlCache,
};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedMediaResult {
    pub media: MediaInfo,
    pub list_entry: Option<UserMediaListEntry>,
}

#[derive(Debug, Clone)]
enum ResolvedCacheEntry {
    Found(Box<MediaInfo>),
    NotFound,
}

#[derive(Debug, Clone)]
struct NormalizedMediaView {
    media: MediaInfo,
    candidate_norms: Vec<String>,
    stripped_norms: Vec<String>,
    word_sets: Vec<HashSet<String>>,
    season_part: SeasonPart,
}

impl NormalizedMediaView {
    fn new(media: MediaInfo) -> Self {
        let mut raw_titles = Vec::new();
        if !media.title.is_empty() {
            raw_titles.push(media.title.as_str());
        }
        if let Some(ref eng) = media.english_title {
            if !eng.is_empty() {
                raw_titles.push(eng.as_str());
            }
        }
        if let Some(ref native) = media.native_title {
            if !native.is_empty() {
                raw_titles.push(native.as_str());
            }
        }
        if let Some(ref syns) = media.synonyms {
            for s in syns {
                if !s.is_empty() {
                    raw_titles.push(s.as_str());
                }
            }
        }

        let mut candidate_norms = Vec::with_capacity(raw_titles.len());
        let mut stripped_norms = Vec::with_capacity(raw_titles.len());
        let mut word_sets = Vec::with_capacity(raw_titles.len());

        for title in &raw_titles {
            let norm = normalize_title(title);
            stripped_norms.push(normalize_title(&strip_year_suffix(title)));
            let words: HashSet<String> = extract_significant_words(&norm).into_iter().collect();
            candidate_norms.push(norm);
            word_sets.push(words);
        }

        let season_part = extract_season_part(&format!(
            "{} {} {}",
            media.title,
            media.english_title.as_deref().unwrap_or(""),
            media.native_title.as_deref().unwrap_or("")
        ));

        Self {
            media,
            candidate_norms,
            stripped_norms,
            word_sets,
            season_part,
        }
    }
}

#[derive(Debug, Clone)]
struct IndexedUserEntry {
    entry: UserMediaListEntry,
    view: NormalizedMediaView,
}

impl IndexedUserEntry {
    fn new(entry: UserMediaListEntry) -> Self {
        let view = NormalizedMediaView::new(entry.media.clone());
        Self { entry, view }
    }
}

/// Unified, cache-backed service for resolving anime titles to AniList media metadata
/// using 3-tier priority (Active List -> Completed/Paused List -> Global Search),
/// persistent disk cache, negative lookup caching, singleflight deduplication,
/// aliased batch fallback queries, and duration-aware candidate scoring.
pub struct MediaResolverService {
    ani_list_client: Arc<dyn AnimeClient>,
    translator: Arc<dyn TitleTranslator>,
    scoring: ScoringConfig,
    resolved_cache: TtlCache<String, ResolvedCacheEntry>,
    user_list_cache: TtlCache<String, Arc<Vec<IndexedUserEntry>>>,
    search_cache: TtlCache<String, Vec<MediaInfo>>,
    list_singleflight: SingleFlight<Arc<Vec<IndexedUserEntry>>>,
    resolve_singleflight: SingleFlight<Option<MediaInfo>>,
    search_singleflight: SingleFlight<Vec<MediaInfo>>,
    disk_cache: Option<Arc<DiskCacheStore>>,
}

impl MediaResolverService {
    pub fn new(
        ani_list_client: Arc<dyn AnimeClient>,
        translator: Arc<dyn TitleTranslator>,
    ) -> Self {
        Self::with_options(ani_list_client, translator, ScoringConfig::default(), None)
    }

    pub fn with_options(
        ani_list_client: Arc<dyn AnimeClient>,
        translator: Arc<dyn TitleTranslator>,
        scoring: ScoringConfig,
        disk_cache: Option<Arc<DiskCacheStore>>,
    ) -> Self {
        let resolved_cache = default_resolved_cache();
        let user_list_cache = default_user_list_cache();

        if let Some(ref store) = disk_cache {
            let persisted = store.load();
            let list_entries = persisted
                .user_lists
                .into_iter()
                .map(|(k, entry)| {
                    let indexed = Arc::new(
                        entry
                            .value
                            .into_iter()
                            .map(IndexedUserEntry::new)
                            .collect::<Vec<_>>(),
                    );
                    (
                        k,
                        crate::infrastructure::cache::CacheEntry {
                            value: indexed,
                            expires_at_ms: entry.expires_at_ms,
                        },
                    )
                })
                .collect();
            user_list_cache.import_valid(list_entries);

            let media_entries = persisted
                .resolved_media
                .into_iter()
                .map(|(k, entry)| {
                    (
                        k,
                        crate::infrastructure::cache::CacheEntry {
                            value: ResolvedCacheEntry::Found(Box::new(entry.value)),
                            expires_at_ms: entry.expires_at_ms,
                        },
                    )
                })
                .collect();
            resolved_cache.import_valid(media_entries);
        }

        Self {
            ani_list_client,
            translator,
            scoring,
            resolved_cache,
            user_list_cache,
            search_cache: TtlCache::new(60_000, 64),
            list_singleflight: SingleFlight::new(),
            resolve_singleflight: SingleFlight::new(),
            search_singleflight: SingleFlight::new(),
            disk_cache,
        }
    }

    pub async fn get_user_list(
        &self,
        user: Option<&UserIdentifier>,
        force_refresh: bool,
    ) -> AppResult<Vec<UserMediaListEntry>> {
        let entries = self.get_indexed_user_list(user, force_refresh).await?;
        Ok(entries.iter().map(|e| e.entry.clone()).collect())
    }

    async fn get_indexed_user_list(
        &self,
        user: Option<&UserIdentifier>,
        force_refresh: bool,
    ) -> AppResult<Arc<Vec<IndexedUserEntry>>> {
        let Some(user) = user else {
            return Ok(Arc::new(Vec::new()));
        };

        let cache_key = user.cache_key();
        if !force_refresh {
            if let Some(cached) = self.user_list_cache.get(&cache_key) {
                return Ok(cached);
            }
        }

        let client = Arc::clone(&self.ani_list_client);
        let user_owned = user.clone();
        let res = self
            .list_singleflight
            .run(
                format!("list::{cache_key}::{force_refresh}"),
                || async move {
                    client
                        .get_user_anime_list(&user_owned)
                        .await
                        .map(|items| {
                            Arc::new(items.into_iter().map(IndexedUserEntry::new).collect())
                        })
                        .map_err(|e| e.to_string())
                },
            )
            .await
            .map_err(AppError::AniList)?;

        self.user_list_cache.set(cache_key, Arc::clone(&res));
        self.persist_disk_cache();
        Ok(res)
    }

    pub fn update_cached_progress(
        &self,
        user: Option<&UserIdentifier>,
        media: &MediaInfo,
        progress: u32,
        status: MediaListStatus,
        started_at: Option<FuzzyDate>,
        completed_at: Option<FuzzyDate>,
    ) {
        self.update_cached_entry_full(
            user,
            media,
            progress,
            status,
            None,
            false,
            started_at,
            completed_at,
        );
    }

    #[allow(clippy::too_many_arguments)]
    pub fn update_cached_entry_full(
        &self,
        user: Option<&UserIdentifier>,
        media: &MediaInfo,
        progress: u32,
        status: MediaListStatus,
        score_raw: Option<u32>,
        update_score: bool,
        started_at: Option<FuzzyDate>,
        completed_at: Option<FuzzyDate>,
    ) {
        let Some(user) = user else {
            return;
        };
        let cache_key = user.cache_key();
        let Some(current) = self.user_list_cache.get(&cache_key) else {
            return;
        };

        let now_sec = crate::infrastructure::cache::now_epoch_ms() / 1000;
        let mut next: Vec<IndexedUserEntry> = current.as_ref().clone();
        if let Some(pos) = next.iter().position(|e| e.entry.media_id == media.id) {
            let mut updated_entry = next[pos].entry.clone();
            updated_entry.progress = progress;
            updated_entry.status = status;
            updated_entry.updated_at = Some(now_sec);
            if update_score {
                updated_entry.score_raw = score_raw;
            }
            if let Some(started) = started_at {
                updated_entry.started_at = Some(started);
            }
            if let Some(completed) = completed_at {
                updated_entry.completed_at = Some(completed);
            }
            next[pos] = IndexedUserEntry::new(updated_entry);
        } else {
            next.insert(
                0,
                IndexedUserEntry::new(UserMediaListEntry {
                    media_id: media.id,
                    progress,
                    status,
                    score_raw: if update_score { score_raw } else { None },
                    updated_at: Some(now_sec),
                    started_at,
                    completed_at,
                    media: media.clone(),
                }),
            );
        }

        self.user_list_cache.set(cache_key, Arc::new(next));
        self.persist_disk_cache();
    }

    pub fn clear_caches(&self) {
        self.resolved_cache.clear();
        self.user_list_cache.clear();
        self.search_cache.clear();
        if let Some(ref store) = self.disk_cache {
            let _ = store.save(&PersistentCacheSnapshot::default());
        }
    }

    pub async fn search_media(&self, query: &str) -> AppResult<Vec<MediaInfo>> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Ok(Vec::new());
        }
        let cache_key = trimmed.to_lowercase();
        if let Some(cached) = self.search_cache.get(&cache_key) {
            return Ok(cached);
        }
        let client = Arc::clone(&self.ani_list_client);
        let q = trimmed.to_string();
        let results = self
            .search_singleflight
            .run(cache_key.clone(), || async move {
                client.search_anime(&q).await.map_err(|e| e.to_string())
            })
            .await
            .map_err(AppError::AniList)?;
        self.search_cache.set(cache_key, results.clone());
        Ok(results)
    }

    pub async fn resolve_by_id(
        &self,
        media_id: i64,
        user: Option<&UserIdentifier>,
    ) -> AppResult<Option<ResolvedMediaResult>> {
        if let Some(u) = user {
            if let Ok(list) = self.get_user_list(Some(u), false).await {
                if let Some(entry) = list.into_iter().find(|e| e.media_id == media_id) {
                    return Ok(Some(ResolvedMediaResult {
                        media: entry.media.clone(),
                        list_entry: Some(entry),
                    }));
                }
            }
        }

        let cache_key = format!("id:{media_id}");
        if let Some(ResolvedCacheEntry::Found(media)) = self.resolved_cache.get(&cache_key) {
            return Ok(Some(ResolvedMediaResult {
                media: *media,
                list_entry: None,
            }));
        }

        let Some(media) = self.ani_list_client.get_media_by_id(media_id).await? else {
            return Ok(None);
        };

        self.resolved_cache
            .set(cache_key, ResolvedCacheEntry::Found(Box::new(media.clone())));
        self.persist_disk_cache();
        Ok(Some(ResolvedMediaResult {
            media,
            list_entry: None,
        }))
    }

    pub async fn resolve(
        &self,
        raw_title: &str,
        user: Option<&UserIdentifier>,
        episode: Option<u32>,
        playback_length_seconds: Option<f64>,
        year: Option<u32>,
    ) -> AppResult<Option<ResolvedMediaResult>> {
        self.resolve_with_alternatives(
            raw_title,
            &[],
            user,
            episode,
            playback_length_seconds,
            year,
        )
        .await
    }

    pub async fn resolve_with_alternatives(
        &self,
        raw_title: &str,
        alt_titles: &[String],
        user: Option<&UserIdentifier>,
        episode: Option<u32>,
        playback_length_seconds: Option<f64>,
        year: Option<u32>,
    ) -> AppResult<Option<ResolvedMediaResult>> {
        let expanded_title = expand_season_shorthand(raw_title);
        let normalized = normalize_title(&expanded_title);
        if normalized.is_empty() {
            return Ok(None);
        }

        let mut query_titles = vec![expanded_title.clone()];
        let mut seen_norms = HashSet::from([normalized.clone()]);
        let mut alt_norms = Vec::new();
        for raw_alt in alt_titles {
            let cleaned = clean_alt_title(raw_alt);
            let norm = normalize_title(&cleaned);
            if !norm.is_empty() && seen_norms.insert(norm.clone()) {
                query_titles.push(cleaned);
                alt_norms.push(norm);
            }
        }

        let bucket = duration_bucket(episode, playback_length_seconds);
        let mut cache_key = format!(
            "{}::{}::{}::{}",
            normalized,
            episode.map_or_else(|| "any".to_string(), |e| e.to_string()),
            bucket,
            year.map_or_else(|| "any".to_string(), |y| y.to_string())
        );
        if !alt_norms.is_empty() {
            cache_key.push_str("::alt:");
            cache_key.push_str(&alt_norms.join("|"));
        }
        let negative_key = format!(
            "nf::{cache_key}::{}",
            user.map(UserIdentifier::cache_key).unwrap_or_default()
        );

        let user_list = match self.get_indexed_user_list(user, false).await {
            Ok(list) => list,
            Err(_) => Arc::new(Vec::new()),
        };

        let user_media_map: HashMap<i64, &IndexedUserEntry> = user_list
            .iter()
            .map(|entry| (entry.entry.media_id, entry))
            .collect();

        // 0. Check positive & negative caches (0 API calls)
        if let Some(ResolvedCacheEntry::Found(cached_media)) = self.resolved_cache.get(&cache_key) {
            if is_compatible(&cached_media, episode, year) {
                return Ok(Some(ResolvedMediaResult {
                    list_entry: user_media_map
                        .get(&cached_media.id)
                        .map(|e| e.entry.clone()),
                    media: *cached_media,
                }));
            }
        }
        if matches!(
            self.resolved_cache.get(&negative_key),
            Some(ResolvedCacheEntry::NotFound)
        ) {
            return Ok(None);
        }

        let flight_key = format!(
            "{cache_key}::{}",
            user.map(UserIdentifier::cache_key).unwrap_or_default()
        );
        let maybe_media = self
            .resolve_singleflight
            .run(flight_key, || async {
                self.resolve_uncached(
                    &query_titles,
                    &normalized,
                    &cache_key,
                    &negative_key,
                    &user_list,
                    &user_media_map,
                    episode,
                    playback_length_seconds,
                    year,
                )
                .await
                .map_err(|e| e.to_string())
            })
            .await
            .map_err(AppError::AniList)?;

        Ok(maybe_media.map(|media| ResolvedMediaResult {
            list_entry: user_media_map.get(&media.id).map(|e| e.entry.clone()),
            media,
        }))
    }

    #[allow(clippy::too_many_arguments)]
    async fn resolve_uncached(
        &self,
        query_titles: &[String],
        normalized: &str,
        cache_key: &str,
        negative_key: &str,
        user_list: &[IndexedUserEntry],
        user_media_map: &HashMap<i64, &IndexedUserEntry>,
        episode: Option<u32>,
        playback_length_seconds: Option<f64>,
        year: Option<u32>,
    ) -> AppResult<Option<MediaInfo>> {
        let mut query_contexts: Vec<QueryMatchContext> = query_titles
            .iter()
            .map(|t| QueryMatchContext::new(t))
            .collect();
        let consensus_season = query_contexts.iter().find_map(|c| c.season_part.season);
        let consensus_part = query_contexts.iter().find_map(|c| c.season_part.part);
        for ctx in &mut query_contexts {
            if ctx.season_part.season.is_none() {
                ctx.season_part.season = consensus_season;
            }
            if ctx.season_part.part.is_none() {
                ctx.season_part.part = consensus_part;
            }
        }
        let ctx_refs: Vec<&QueryMatchContext> = query_contexts.iter().collect();

        let tier1_list: Vec<&IndexedUserEntry> = user_list
            .iter()
            .filter(|e| e.entry.status.is_tier1())
            .collect();
        let tier2_list: Vec<&IndexedUserEntry> = user_list
            .iter()
            .filter(|e| e.entry.status.is_tier2())
            .collect();

        // Tier 1: Active list (CURRENT / REPEATING / PLANNING) — 0 search API calls
        if let Some(matched) = self.find_exact_list_match_multi(
            &ctx_refs,
            &tier1_list,
            episode,
            playback_length_seconds,
            year,
        ) {
            self.cache_found(cache_key, negative_key, matched.entry.media.clone());
            return Ok(Some(matched.entry.media.clone()));
        }

        // Tier 2: Inactive list (COMPLETED / PAUSED) — 0 search API calls
        if let Some(matched) = self.find_exact_list_match_multi(
            &ctx_refs,
            &tier2_list,
            episode,
            playback_length_seconds,
            year,
        ) {
            self.cache_found(cache_key, negative_key, matched.entry.media.clone());
            return Ok(Some(matched.entry.media.clone()));
        }

        // Tier 3: Global AniList search
        let mut candidates: Vec<NormalizedMediaView> = Vec::new();
        let mut seen_ids = HashSet::new();
        let add_candidates = |items: Vec<MediaInfo>,
                              candidates: &mut Vec<NormalizedMediaView>,
                              seen_ids: &mut HashSet<i64>| {
            for item in items {
                if seen_ids.insert(item.id) {
                    candidates.push(NormalizedMediaView::new(item));
                }
            }
        };

        let mut searched_norms = HashSet::new();
        let expanded_title = &query_titles[0];

        if query_titles.len() == 1 {
            let primary_query = match year {
                Some(y) => format!("{expanded_title} ({y})"),
                None => expanded_title.to_string(),
            };
            searched_norms.insert(normalize_title(expanded_title));
            searched_norms.insert(normalize_title(&primary_query));
            add_candidates(
                self.ani_list_client.search_anime(&primary_query).await?,
                &mut candidates,
                &mut seen_ids,
            );

            if year.is_some() && candidates.is_empty() {
                add_candidates(
                    self.ani_list_client.search_anime(expanded_title).await?,
                    &mut candidates,
                    &mut seen_ids,
                );
            }
        } else {
            let initial_titles: Vec<String> = query_titles.iter().take(3).cloned().collect();
            let mut initial_queries = Vec::with_capacity(initial_titles.len());
            for title in &initial_titles {
                let q = match year {
                    Some(y) => format!("{title} ({y})"),
                    None => title.clone(),
                };
                searched_norms.insert(normalize_title(title));
                searched_norms.insert(normalize_title(&q));
                initial_queries.push(q);
            }

            add_candidates(
                self.ani_list_client
                    .search_anime_batch(&initial_queries)
                    .await?,
                &mut candidates,
                &mut seen_ids,
            );

            if year.is_some() && candidates.is_empty() {
                add_candidates(
                    self.ani_list_client
                        .search_anime_batch(&initial_titles)
                        .await?,
                    &mut candidates,
                    &mut seen_ids,
                );
            }
        }

        let best_initial = self.pick_best_candidate_multi(
            &candidates,
            &query_contexts,
            episode,
            user_media_map,
            playback_length_seconds,
            year,
        );

        let needs_fallback = match best_initial {
            None => true,
            Some(ref best) => {
                !is_compatible(&best.view.media, episode, year)
                    || best.score < self.scoring.fallback_score_threshold
                    || (query_titles.len() > 1 && !best.has_strong_title_match)
            }
        };

        if needs_fallback {
            let max_fallbacks = if query_titles.len() > 1 { 3 } else { 2 };
            let mut fallback_queries = Vec::new();

            for extra in query_titles.iter().skip(3) {
                let norm = normalize_title(extra);
                if !norm.is_empty() && searched_norms.insert(norm) {
                    fallback_queries.push(extra.clone());
                }
            }

            for title in query_titles {
                for fb in build_fallback_queries(title) {
                    let norm = normalize_title(&fb);
                    if !norm.is_empty() && searched_norms.insert(norm) {
                        fallback_queries.push(fb);
                    }
                }
            }

            fallback_queries.truncate(max_fallbacks);
            if !fallback_queries.is_empty() {
                add_candidates(
                    self.ani_list_client
                        .search_anime_batch(&fallback_queries)
                        .await?,
                    &mut candidates,
                    &mut seen_ids,
                );
            }
        }

        // Translation fallback when search returns empty
        if candidates.is_empty() {
            let translated = self.translator.to_english(expanded_title).await;
            let mut translated_ctx = QueryMatchContext::new(&translated);
            if translated_ctx.season_part.season.is_none() {
                translated_ctx.season_part.season = consensus_season;
            }
            if translated_ctx.season_part.part.is_none() {
                translated_ctx.season_part.part = consensus_part;
            }

            if let Some(matched) = self
                .find_exact_list_match_multi(
                    &[&translated_ctx],
                    &tier1_list,
                    episode,
                    playback_length_seconds,
                    year,
                )
                .or_else(|| {
                    self.find_exact_list_match_multi(
                        &[&translated_ctx],
                        &tier2_list,
                        episode,
                        playback_length_seconds,
                        year,
                    )
                })
            {
                self.cache_found(cache_key, negative_key, matched.entry.media.clone());
                return Ok(Some(matched.entry.media.clone()));
            }

            let fuzzy_match = self
                .find_fuzzy_list_match(
                    &translated_ctx,
                    &tier1_list,
                    episode,
                    playback_length_seconds,
                    year,
                )
                .or_else(|| {
                    self.find_fuzzy_list_match(
                        &translated_ctx,
                        &tier2_list,
                        episode,
                        playback_length_seconds,
                        year,
                    )
                });

            if let Some(matched) = fuzzy_match {
                self.cache_found(cache_key, negative_key, matched.entry.media.clone());
                return Ok(Some(matched.entry.media.clone()));
            }

            let translated_norm = normalize_title(&translated);
            if !translated_norm.is_empty() && translated_norm != normalized {
                add_candidates(
                    self.ani_list_client.search_anime(&translated).await?,
                    &mut candidates,
                    &mut seen_ids,
                );
                query_contexts.push(translated_ctx);
            }
        }

        let Some(best) = self.pick_best_candidate_multi(
            &candidates,
            &query_contexts,
            episode,
            user_media_map,
            playback_length_seconds,
            year,
        ) else {
            self.resolved_cache.set_with_ttl(
                negative_key.to_string(),
                ResolvedCacheEntry::NotFound,
                CacheTtl::NEGATIVE_LOOKUP_MS,
            );
            return Ok(None);
        };

        let media = best.view.media.clone();
        self.cache_found(cache_key, negative_key, media.clone());
        Ok(Some(media))
    }

    fn cache_found(&self, cache_key: &str, negative_key: &str, media: MediaInfo) {
        self.resolved_cache.delete(&negative_key.to_string());
        self.resolved_cache.set(
            cache_key.to_string(),
            ResolvedCacheEntry::Found(Box::new(media)),
        );
        self.persist_disk_cache();
    }

    fn persist_disk_cache(&self) {
        let Some(ref store) = self.disk_cache else {
            return;
        };

        let user_lists = self
            .user_list_cache
            .export_valid(|_| true)
            .into_iter()
            .map(|(k, entry)| {
                (
                    k,
                    crate::infrastructure::cache::CacheEntry {
                        value: entry.value.iter().map(|i| i.entry.clone()).collect(),
                        expires_at_ms: entry.expires_at_ms,
                    },
                )
            })
            .collect();

        let resolved_media = self
            .resolved_cache
            .export_valid(|val| matches!(val, ResolvedCacheEntry::Found(_)))
            .into_iter()
            .filter_map(|(k, entry)| match entry.value {
                ResolvedCacheEntry::Found(media) => Some((
                    k,
                    crate::infrastructure::cache::CacheEntry {
                        value: *media,
                        expires_at_ms: entry.expires_at_ms,
                    },
                )),
                ResolvedCacheEntry::NotFound => None,
            })
            .collect();

        let _ = store.save(&PersistentCacheSnapshot {
            user_lists,
            resolved_media,
        });
    }

    fn pick_best_candidate_multi<'a>(
        &self,
        candidates: &'a [NormalizedMediaView],
        query_contexts: &[QueryMatchContext],
        episode: Option<u32>,
        user_media_map: &HashMap<i64, &IndexedUserEntry>,
        playback_length_seconds: Option<f64>,
        year: Option<u32>,
    ) -> Option<ScoredView<'a>> {
        let mut best: Option<ScoredView<'a>> = None;

        for view in candidates {
            let user_entry = user_media_map
                .get(&view.media.id)
                .map(|indexed| &indexed.entry);
            let mut view_best_score = i32::MIN;
            let mut view_best_strong = false;

            for query_ctx in query_contexts {
                let (score, strong) = self.score_candidate_detailed(
                    view,
                    query_ctx,
                    episode,
                    user_entry,
                    playback_length_seconds,
                    year,
                );
                if score > view_best_score
                    || (score == view_best_score && strong && !view_best_strong)
                {
                    view_best_score = score;
                    view_best_strong = strong;
                }
            }

            if view_best_score == i32::MIN {
                continue;
            }

            if best.as_ref().is_none_or(|b| {
                view_best_score > b.score
                    || (view_best_score == b.score
                        && view_best_strong
                        && !b.has_strong_title_match)
            }) {
                best = Some(ScoredView {
                    view,
                    score: view_best_score,
                    has_strong_title_match: view_best_strong,
                });
            }
        }

        best
    }

    fn score_candidate(
        &self,
        view: &NormalizedMediaView,
        query: &QueryMatchContext,
        episode: Option<u32>,
        user_entry: Option<&UserMediaListEntry>,
        playback_length_seconds: Option<f64>,
        year: Option<u32>,
    ) -> i32 {
        self.score_candidate_detailed(
            view,
            query,
            episode,
            user_entry,
            playback_length_seconds,
            year,
        )
        .0
    }

    fn score_candidate_detailed(
        &self,
        view: &NormalizedMediaView,
        query: &QueryMatchContext,
        episode: Option<u32>,
        user_entry: Option<&UserMediaListEntry>,
        playback_length_seconds: Option<f64>,
        year: Option<u32>,
    ) -> (i32, bool) {
        let media = &view.media;
        let w = &self.scoring;
        let mut score = 0;
        let ep_compatible = is_episode_compatible(media, episode);
        let year_compatible = is_year_compatible(media, year);
        let long_video = is_long_single_video(episode, playback_length_seconds);

        if !ep_compatible {
            score += w.incompatible_episode_penalty;
        }

        if let (Some(_), Some(_)) = (year, media.year) {
            score += if year_compatible {
                w.year_match_bonus
            } else {
                w.year_mismatch_penalty
            };
        }

        if let Some(format) = media.format {
            let explicit_match = (query.wants_ova && format == MediaFormat::Ova)
                || (query.wants_special && format == MediaFormat::Special)
                || (query.wants_movie && format == MediaFormat::Movie)
                || (query.wants_music && format == MediaFormat::Music);

            if explicit_match {
                score += w.explicit_format_bonus;
            } else if !query.wants_ova
                && !query.wants_special
                && !query.wants_movie
                && !query.wants_music
            {
                if format.is_tv_like() {
                    score += w.tv_format_bonus;
                } else if format.is_extra() {
                    score += w.extra_format_penalty;
                } else if format == MediaFormat::Movie {
                    if episode.is_some_and(|ep| ep > 1) {
                        score += w.movie_multi_episode_penalty;
                    } else if long_video && is_movie_duration_match(media, playback_length_seconds)
                    {
                        score += w.movie_duration_match_bonus;
                    } else if playback_length_seconds.is_some_and(|len| {
                        len > 0.0 && len < Defaults::SHORT_VIDEO_MAX_SECONDS as f64
                    }) && media
                        .duration
                        .is_some_and(|d| d >= Defaults::MIN_MOVIE_DURATION_MINUTES as u32)
                    {
                        score += w.movie_short_video_penalty;
                    } else if !long_video {
                        score += w.movie_default_penalty;
                    }
                }
            }
        }

        if media.format != Some(MediaFormat::Movie) {
            if let (Some(len), Some(media_duration)) = (playback_length_seconds, media.duration) {
                if len >= Defaults::MIN_SYNC_DURATION_SECONDS as f64 {
                    let playback_minutes = len / 60.0;
                    if (playback_minutes - f64::from(media_duration)).abs()
                        <= Defaults::EPISODE_DURATION_TOLERANCE_MINUTES as f64
                    {
                        score += w.episode_duration_match_bonus;
                    }
                }
            }
        }

        let has_strong_title_match = if view
            .candidate_norms
            .iter()
            .any(|ct| ct == &query.norm_query)
        {
            score += w.exact_title_bonus;
            true
        } else if year_compatible && view.stripped_norms.iter().any(|ct| ct == &query.norm_query) {
            score += w.year_stripped_title_bonus;
            true
        } else if query
            .sub_norms
            .iter()
            .any(|sub| !sub.is_empty() && view.candidate_norms.iter().any(|ct| ct == sub))
        {
            score += w.subtitle_exact_bonus;
            true
        } else if !query.words.is_empty() {
            let mut max_ratio: f64 = 0.0;
            for c_words in &view.word_sets {
                if c_words.is_empty() {
                    continue;
                }
                let overlap = query.words.iter().filter(|w| c_words.contains(*w)).count();
                let denom = query.words.len().max(c_words.len()) as f64;
                let ratio = overlap as f64 / denom;
                if ratio > max_ratio {
                    max_ratio = ratio;
                }
            }
            score += (max_ratio * f64::from(w.word_overlap_max_bonus)).round() as i32;
            max_ratio >= 0.5
        } else {
            false
        };

        if let Some(q_season) = query.season_part.season {
            if view.season_part.season == Some(q_season) {
                score += w.season_match_bonus;
            } else {
                score += w.season_mismatch_penalty;
            }
        }

        if let Some(q_part) = query.season_part.part {
            if view.season_part.part == Some(q_part) {
                score += w.part_match_bonus;
            } else {
                score += w.part_mismatch_penalty;
            }
        }

        if year.is_none() && media.status == Some(AnimeReleaseStatus::Releasing) {
            score += w.releasing_boost;
        }

        if let Some(entry) = user_entry {
            if ep_compatible && year_compatible {
                score += if entry.status.is_tier1() {
                    w.tier1_user_bonus
                } else {
                    w.tier2_user_bonus
                };
            }
        }

        (score, has_strong_title_match)
    }

    fn find_exact_list_match_multi<'a>(
        &self,
        queries: &[&QueryMatchContext],
        user_list: &[&'a IndexedUserEntry],
        episode: Option<u32>,
        playback_length_seconds: Option<f64>,
        year: Option<u32>,
    ) -> Option<&'a IndexedUserEntry> {
        let long_video = is_long_single_video(episode, playback_length_seconds);
        let mut matches: Vec<(&'a IndexedUserEntry, i32)> = Vec::new();

        for indexed in user_list {
            let entry = &indexed.entry;
            let view = &indexed.view;
            if !is_compatible(&entry.media, episode, year) {
                continue;
            }

            let mut best_entry_score: Option<i32> = None;
            for query in queries {
                let mut targets = Vec::new();
                if !query.norm_query.is_empty() {
                    targets.push(query.norm_query.as_str());
                }
                for sub in &query.sub_norms {
                    if !sub.is_empty() {
                        targets.push(sub.as_str());
                    }
                }

                let is_exact = targets.iter().any(|target| {
                    view.candidate_norms.iter().any(|c| c == target)
                        || view.stripped_norms.iter().any(|c| c == target)
                });

                let mut is_franchise_movie = false;
                if !is_exact
                    && long_video
                    && entry.media.format == Some(MediaFormat::Movie)
                    && entry.status.is_tier1()
                    && is_movie_duration_match(&entry.media, playback_length_seconds)
                    && !query.words.is_empty()
                {
                    let required_overlap = query.words.len().min(2);
                    is_franchise_movie = view.word_sets.iter().any(|c_words| {
                        let overlap = query.words.iter().filter(|w| c_words.contains(*w)).count();
                        overlap >= required_overlap
                    });
                }

                if is_exact || is_franchise_movie {
                    let score = self.score_candidate(
                        view,
                        query,
                        episode,
                        Some(entry),
                        playback_length_seconds,
                        year,
                    );
                    if best_entry_score.is_none_or(|b| score > b) {
                        best_entry_score = Some(score);
                    }
                }
            }

            if let Some(score) = best_entry_score {
                matches.push((*indexed, score));
            }
        }

        matches.sort_by_key(|a| std::cmp::Reverse(a.1));
        matches.first().map(|(entry, _)| *entry)
    }

    fn find_fuzzy_list_match<'a>(
        &self,
        query: &QueryMatchContext,
        user_list: &[&'a IndexedUserEntry],
        episode: Option<u32>,
        playback_length_seconds: Option<f64>,
        year: Option<u32>,
    ) -> Option<&'a IndexedUserEntry> {
        if query.words.is_empty() {
            return None;
        }

        let mut candidates: Vec<(&'a IndexedUserEntry, i32, usize)> = Vec::new();
        for indexed in user_list {
            let entry = &indexed.entry;
            let view = &indexed.view;
            if !is_compatible(&entry.media, episode, year) {
                continue;
            }

            let mut best_overlap = 0usize;
            let mut best_ratio = 0.0_f64;
            for c_words in &view.word_sets {
                if c_words.is_empty() {
                    continue;
                }
                let overlap = query.words.iter().filter(|w| c_words.contains(*w)).count();
                let denom = query.words.len().max(c_words.len()) as f64;
                let ratio = overlap as f64 / denom;
                if ratio > best_ratio || (ratio == best_ratio && overlap > best_overlap) {
                    best_ratio = ratio;
                    best_overlap = overlap;
                }
            }

            let passes = (query.words.len() == 1 && best_overlap == 1 && best_ratio >= 1.0)
                || (best_overlap >= 2 && best_ratio >= 0.5);

            if passes {
                let score = self.score_candidate(
                    view,
                    query,
                    episode,
                    Some(entry),
                    playback_length_seconds,
                    year,
                );
                candidates.push((*indexed, score, best_overlap));
            }
        }

        candidates.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| b.2.cmp(&a.2)));
        candidates.first().map(|(entry, _, _)| *entry)
    }
}

struct ScoredView<'a> {
    view: &'a NormalizedMediaView,
    score: i32,
    has_strong_title_match: bool,
}

struct QueryMatchContext {
    norm_query: String,
    sub_norms: Vec<String>,
    words: Vec<String>,
    season_part: SeasonPart,
    wants_ova: bool,
    wants_special: bool,
    wants_movie: bool,
    wants_music: bool,
}

impl QueryMatchContext {
    fn new(query_title: &str) -> Self {
        let lower = query_title.to_lowercase();
        let sub_norms = extract_sub_titles(query_title)
            .into_iter()
            .map(|s| normalize_title(&s))
            .collect();
        let norm_query = normalize_title(query_title);
        let words = extract_significant_words(query_title);
        let season_part = extract_season_part(query_title);

        Self {
            norm_query,
            sub_norms,
            words,
            season_part,
            wants_ova: wants_ova_re().is_match(&lower),
            wants_special: wants_special_re().is_match(&lower),
            wants_movie: wants_movie_re().is_match(&lower),
            wants_music: wants_music_re().is_match(&lower),
        }
    }
}

fn is_movie_duration_match(media: &MediaInfo, playback_length_seconds: Option<f64>) -> bool {
    let (Some(len), Some(duration)) = (playback_length_seconds, media.duration) else {
        return false;
    };
    if len <= 0.0 || duration < Defaults::MIN_MOVIE_DURATION_MINUTES as u32 {
        return false;
    }
    let playback_minutes = len / 60.0;
    (playback_minutes - f64::from(duration)).abs()
        <= Defaults::MOVIE_DURATION_TOLERANCE_MINUTES as f64
}

fn is_episode_compatible(media: &MediaInfo, episode: Option<u32>) -> bool {
    match (episode, media.episodes) {
        (Some(ep), Some(total)) if total > 0 => ep <= total,
        _ => true,
    }
}

fn is_year_compatible(media: &MediaInfo, year: Option<u32>) -> bool {
    match (year, media.year) {
        (Some(req_year), Some(media_year)) => req_year == media_year,
        _ => true,
    }
}

fn is_compatible(media: &MediaInfo, episode: Option<u32>, year: Option<u32>) -> bool {
    is_episode_compatible(media, episode) && is_year_compatible(media, year)
}

fn dub_sub_tag_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)\s*\((?:(?:indo|eng|english|thai|viet|vi|malay|ms|mandarin|tagalog|jp|japanese)\s+(?:dub|sub)|(?:dub|sub)\s+(?:indo|eng|english|thai|viet|vi|malay|ms|mandarin|tagalog))\)")
            .expect("valid dub/sub regex")
    })
}

fn clean_alt_title(raw: &str) -> String {
    let decoded = raw
        .trim()
        .replace("&#39;", "'")
        .replace("&#x27;", "'")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&lt;", "<")
        .replace("&gt;", ">");
    let stripped = dub_sub_tag_re().replace_all(&decoded, " ");
    let collapsed = whitespace_re().replace_all(&stripped, " ");
    expand_season_shorthand(collapsed.trim())
}

fn build_fallback_queries(expanded_title: &str) -> Vec<String> {
    let mut queries = Vec::new();
    let mut seen = HashSet::from([normalize_title(expanded_title)]);

    for sub in extract_sub_titles(expanded_title) {
        let key = normalize_title(&sub);
        if !key.is_empty() && seen.insert(key) {
            queries.push(sub);
        }
    }

    if part_strip_re().is_match(expanded_title) {
        let without_part = part_strip_re().replace_all(expanded_title, "");
        let cleaned = whitespace_re()
            .replace_all(&without_part, " ")
            .trim()
            .to_string();
        let key = normalize_title(&cleaned);
        if !key.is_empty() && seen.insert(key) {
            queries.push(cleaned);
        }
    }

    let without_season = strip_season_suffix(expanded_title);
    let season_key = normalize_title(&without_season);
    if !season_key.is_empty() && seen.insert(season_key) {
        queries.push(without_season);
    }

    queries
}
