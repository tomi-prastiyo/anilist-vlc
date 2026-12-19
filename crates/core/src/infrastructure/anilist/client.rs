use crate::config::defaults::{AniListEndpoints, RateLimitDefaults};
use crate::domain::models::{
    AnimeReleaseStatus, AuthProfile, FuzzyDate, MediaFormat, MediaInfo, MediaListStatus,
    NextAiringEpisode, SaveProgressDates, SavedProgress, ScoreFormat, UserIdentifier,
    UserMediaListEntry,
};
use crate::domain::ports::AnimeClient;
use crate::error::{AppError, AppResult};
use crate::infrastructure::rate_limit::RateLimitManager;
use async_trait::async_trait;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, RwLock};
use std::time::Duration;
use tracing::warn;

const MEDIA_FIELDS: &str = "
  id
  title { romaji english native }
  synonyms
  coverImage { large }
  episodes
  duration
  format
  genres
  averageScore
  status
  season
  startDate { year }
  nextAiringEpisode { airingAt episode timeUntilAiring }
";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawTitle {
    romaji: Option<String>,
    english: Option<String>,
    native: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawCoverImage {
    large: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawStartDate {
    year: Option<u32>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawMedia {
    id: i64,
    title: RawTitle,
    synonyms: Option<Vec<String>>,
    cover_image: Option<RawCoverImage>,
    episodes: Option<u32>,
    duration: Option<u32>,
    format: Option<MediaFormat>,
    genres: Option<Vec<String>>,
    average_score: Option<u32>,
    status: Option<AnimeReleaseStatus>,
    season: Option<String>,
    start_date: Option<RawStartDate>,
    next_airing_episode: Option<NextAiringEpisode>,
}

#[derive(Debug, Deserialize)]
struct GraphQLErrorItem {
    message: String,
    status: Option<u16>,
}

#[derive(Debug, Deserialize)]
struct GraphQLResponse<T> {
    data: Option<T>,
    errors: Option<Vec<GraphQLErrorItem>>,
}

#[derive(Debug, Deserialize)]
struct ViewerResponse {
    #[serde(rename = "Viewer")]
    viewer: RawViewer,
}

#[derive(Debug, Deserialize)]
struct RawViewer {
    id: i64,
    name: String,
    avatar: Option<RawAvatar>,
}

#[derive(Debug, Deserialize)]
struct RawAvatar {
    large: Option<String>,
}

#[derive(Debug, Deserialize)]
struct MediaListCollectionResponse {
    #[serde(rename = "MediaListCollection")]
    collection: Option<RawCollection>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawMediaListOptions {
    score_format: Option<ScoreFormat>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawCollectionUser {
    media_list_options: Option<RawMediaListOptions>,
}

#[derive(Debug, Deserialize)]
struct RawCollection {
    user: Option<RawCollectionUser>,
    lists: Option<Vec<RawList>>,
}

#[derive(Debug, Deserialize)]
struct RawList {
    entries: Option<Vec<RawListEntry>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawListEntry {
    media_id: i64,
    progress: u32,
    status: MediaListStatus,
    score_raw: Option<f64>,
    updated_at: Option<u64>,
    started_at: Option<FuzzyDate>,
    completed_at: Option<FuzzyDate>,
    media: RawMedia,
}

#[derive(Debug, Deserialize)]
struct PageSearchResponse {
    #[serde(rename = "Page")]
    page: Option<RawPage>,
}

#[derive(Debug, Deserialize)]
struct MediaByIdResponse {
    #[serde(rename = "Media")]
    media: Option<RawMedia>,
}

#[derive(Debug, Deserialize)]
struct RawPage {
    media: Vec<RawMedia>,
}

#[derive(Debug, Deserialize)]
struct SaveMediaListEntryResponse {
    #[serde(rename = "SaveMediaListEntry")]
    entry: RawSavedEntry,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawSavedEntry {
    media_id: i64,
    progress: u32,
    status: MediaListStatus,
    score_raw: Option<f64>,
    started_at: Option<FuzzyDate>,
    completed_at: Option<FuzzyDate>,
}

fn normalize_score_raw(raw: Option<f64>) -> Option<u32> {
    let val = raw?;
    if !val.is_finite() || val <= 0.0 {
        return None;
    }
    Some(val.round().clamp(0.0, 100.0) as u32)
}

fn map_media(raw: RawMedia) -> MediaInfo {
    let id = raw.id;
    let title = raw
        .title
        .romaji
        .filter(|s| !s.trim().is_empty())
        .or_else(|| raw.title.english.clone().filter(|s| !s.trim().is_empty()))
        .or_else(|| raw.title.native.clone().filter(|s| !s.trim().is_empty()))
        .unwrap_or_else(|| format!("AniList #{id}"));
    MediaInfo {
        id,
        title,
        english_title: raw.title.english,
        native_title: raw.title.native,
        synonyms: raw.synonyms,
        cover_image: raw.cover_image.and_then(|c| c.large),
        episodes: raw.episodes,
        duration: raw.duration,
        format: raw.format,
        genres: raw.genres,
        average_score: raw.average_score,
        status: raw.status,
        season: raw.season,
        year: raw.start_date.and_then(|d| d.year),
        next_airing_episode: raw.next_airing_episode,
        site_url: format!("{}/{id}", AniListEndpoints::ANIME_BASE_URL),
    }
}

/// Consolidated AniList GraphQL client backed by shared `reqwest::Client`,
/// serialized rate limiting, unified user list query, and aliased batch search.
pub struct AniListClient {
    http: reqwest::Client,
    endpoint: String,
    access_token: RwLock<String>,
    score_format: RwLock<ScoreFormat>,
    limiter: Arc<RateLimitManager>,
}

impl AniListClient {
    pub fn new(
        http: reqwest::Client,
        access_token: String,
        limiter: Arc<RateLimitManager>,
    ) -> Self {
        Self::with_endpoint(
            http,
            AniListEndpoints::GRAPHQL.to_string(),
            access_token,
            limiter,
        )
    }

    pub fn with_endpoint(
        http: reqwest::Client,
        endpoint: String,
        access_token: String,
        limiter: Arc<RateLimitManager>,
    ) -> Self {
        Self {
            http,
            endpoint,
            access_token: RwLock::new(access_token),
            score_format: RwLock::new(ScoreFormat::Point10),
            limiter,
        }
    }

    async fn query<T: serde::de::DeserializeOwned>(
        &self,
        graphql_query: &str,
        variables: Value,
        authenticated: bool,
        token_override: Option<&str>,
    ) -> AppResult<T> {
        let _slot = self.limiter.acquire_slot().await;
        let mut attempt = 0;

        while attempt < RateLimitDefaults::MAX_RETRIES {
            let token = match token_override {
                Some(t) => t.to_string(),
                None => self
                    .access_token
                    .read()
                    .expect("access token lock poisoned")
                    .clone(),
            };

            let mut req = self
                .http
                .post(&self.endpoint)
                .header("Content-Type", "application/json")
                .header("Accept", "application/json")
                .json(&json!({
                    "query": graphql_query,
                    "variables": variables,
                }));

            if authenticated && !token.is_empty() {
                req = req.bearer_auth(&token);
            }

            let response = req.send().await?;
            let status = response.status();
            let headers = response.headers().clone();
            self.limiter.update_from_headers(&headers);

            if status.as_u16() == 429 {
                attempt += 1;
                self.limiter.handle_rate_limit_error(&headers).await;
                continue;
            }

            let payload: GraphQLResponse<T> = response.json().await?;
            if let Some(errors) = payload.errors {
                if let Some(first) = errors.first() {
                    if first.status == Some(429) {
                        attempt += 1;
                        self.limiter.handle_rate_limit_error(&headers).await;
                        continue;
                    }
                    if first.message.contains("Too Many Requests")
                        && attempt + 1 < RateLimitDefaults::MAX_RETRIES
                    {
                        attempt += 1;
                        warn!(
                            "[AniListClient] Retrying rate-limited request ({attempt}/{})",
                            RateLimitDefaults::MAX_RETRIES
                        );
                        let backoff = 2_u64.pow(attempt);
                        tokio::time::sleep(Duration::from_secs(backoff)).await;
                        continue;
                    }
                    return Err(AppError::AniList(first.message.clone()));
                }
            }

            if !status.is_success() {
                return Err(AppError::AniList(format!(
                    "AniList API request failed ({})",
                    status.as_u16()
                )));
            }

            return payload.data.ok_or_else(|| {
                AppError::AniList("AniList GraphQL response missing data".to_string())
            });
        }

        Err(AppError::AniList(
            "Max retries exceeded for AniList API request".to_string(),
        ))
    }
}

#[async_trait]
impl AnimeClient for AniListClient {
    fn set_access_token(&self, token: String) {
        *self
            .access_token
            .write()
            .expect("access token lock poisoned") = token;
    }

    async fn get_viewer(&self, token_override: Option<&str>) -> AppResult<AuthProfile> {
        const QUERY: &str = "
          query {
            Viewer {
              id
              name
              avatar { large }
            }
          }
        ";

        let data: ViewerResponse = self.query(QUERY, json!({}), true, token_override).await?;
        Ok(AuthProfile {
            user_id: data.viewer.id,
            username: data.viewer.name,
            avatar_url: data.viewer.avatar.and_then(|a| a.large),
        })
    }

    async fn get_user_anime_list(
        &self,
        user: &UserIdentifier,
    ) -> AppResult<Vec<UserMediaListEntry>> {
        let graphql = format!(
            "
            query ($userId: Int, $userName: String) {{
              MediaListCollection(userId: $userId, userName: $userName, type: ANIME) {{
                user {{
                  mediaListOptions {{ scoreFormat }}
                }}
                lists {{
                  entries {{
                    mediaId
                    progress
                    status
                    scoreRaw: score(format: POINT_100)
                    updatedAt
                    startedAt {{ year month day }}
                    completedAt {{ year month day }}
                    media {{ {MEDIA_FIELDS} }}
                  }}
                }}
              }}
            }}
            "
        );

        let variables = match user {
            UserIdentifier::Id(id) => json!({ "userId": id }),
            UserIdentifier::Username(name) => json!({ "userName": name }),
        };

        let data: MediaListCollectionResponse =
            self.query(&graphql, variables, false, None).await?;
        if let Some(fmt) = data
            .collection
            .as_ref()
            .and_then(|c| c.user.as_ref())
            .and_then(|u| u.media_list_options.as_ref())
            .and_then(|opts| opts.score_format)
        {
            *self
                .score_format
                .write()
                .expect("score format lock poisoned") = fmt;
        }

        let mut by_media_id: HashMap<i64, UserMediaListEntry> = HashMap::new();

        for list in data.collection.and_then(|c| c.lists).unwrap_or_default() {
            for item in list.entries.unwrap_or_default() {
                let replace = by_media_id.get(&item.media_id).is_none_or(|existing| {
                    item.status.list_priority() > existing.status.list_priority()
                });
                if replace {
                    by_media_id.insert(
                        item.media_id,
                        UserMediaListEntry {
                            media_id: item.media_id,
                            progress: item.progress,
                            status: item.status,
                            score_raw: normalize_score_raw(item.score_raw),
                            updated_at: item.updated_at,
                            started_at: item.started_at,
                            completed_at: item.completed_at,
                            media: map_media(item.media),
                        },
                    );
                }
            }
        }

        Ok(by_media_id.into_values().collect())
    }

    async fn search_anime(&self, query_text: &str) -> AppResult<Vec<MediaInfo>> {
        let graphql = format!(
            "
            query ($search: String, $page: Int, $perPage: Int) {{
              Page(page: $page, perPage: $perPage) {{
                media(search: $search, type: ANIME) {{
                  {MEDIA_FIELDS}
                }}
              }}
            }}
            "
        );

        let data: PageSearchResponse = self
            .query(
                &graphql,
                json!({
                    "search": query_text,
                    "page": 1,
                    "perPage": 15,
                }),
                false,
                None,
            )
            .await?;

        Ok(data
            .page
            .map(|p| p.media.into_iter().map(map_media).collect())
            .unwrap_or_default())
    }

    async fn get_media_by_id(&self, media_id: i64) -> AppResult<Option<MediaInfo>> {
        let graphql = format!(
            "
            query ($id: Int) {{
              Media(id: $id, type: ANIME) {{
                {MEDIA_FIELDS}
              }}
            }}
            "
        );

        let res: AppResult<MediaByIdResponse> = self
            .query(&graphql, json!({ "id": media_id }), false, None)
            .await;
        match res {
            Ok(data) => Ok(data.media.map(map_media)),
            Err(AppError::AniList(msg)) if msg.to_lowercase().contains("not found") => Ok(None),
            Err(err) => Err(err),
        }
    }

    /// Executes multiple search queries inside a single aliased GraphQL HTTP POST request.
    async fn search_anime_batch(&self, queries: &[String]) -> AppResult<Vec<MediaInfo>> {
        if queries.is_empty() {
            return Ok(Vec::new());
        }
        if queries.len() == 1 {
            return self.search_anime(&queries[0]).await;
        }

        let mut var_defs = Vec::with_capacity(queries.len());
        let mut fields = Vec::with_capacity(queries.len());
        let mut variables = Map::new();

        for (idx, q) in queries.iter().enumerate() {
            let var_name = format!("q{idx}");
            var_defs.push(format!("${var_name}: String"));
            fields.push(format!(
                "{var_name}: Page(page: 1, perPage: 15) {{ media(search: ${var_name}, type: ANIME) {{ {MEDIA_FIELDS} }} }}"
            ));
            variables.insert(var_name, Value::String(q.clone()));
        }

        let graphql = format!(
            "query ({}) {{ {} }}",
            var_defs.join(", "),
            fields.join("\n")
        );

        let data: Map<String, Value> = self
            .query(&graphql, Value::Object(variables), false, None)
            .await?;

        let mut seen = HashSet::new();
        let mut results = Vec::new();
        for idx in 0..queries.len() {
            let alias = format!("q{idx}");
            let Some(page_val) = data.get(&alias) else {
                continue;
            };
            let Ok(page) = serde_json::from_value::<RawPage>(page_val.clone()) else {
                continue;
            };
            for raw in page.media {
                if seen.insert(raw.id) {
                    results.push(map_media(raw));
                }
            }
        }

        Ok(results)
    }

    fn score_format(&self) -> ScoreFormat {
        *self.score_format.read().expect("score format lock poisoned")
    }

    async fn save_progress(
        &self,
        media_id: i64,
        progress: u32,
        status: Option<MediaListStatus>,
        dates: Option<SaveProgressDates>,
    ) -> AppResult<SavedProgress> {
        self.update_list_entry(media_id, Some(progress), status, None, dates)
            .await
    }

    async fn update_list_entry(
        &self,
        media_id: i64,
        progress: Option<u32>,
        status: Option<MediaListStatus>,
        score_raw: Option<u32>,
        dates: Option<SaveProgressDates>,
    ) -> AppResult<SavedProgress> {
        let mut var_defs = vec!["$mediaId: Int"];
        let mut field_args = vec!["mediaId: $mediaId"];
        let mut variables = Map::new();
        variables.insert("mediaId".to_string(), json!(media_id));

        if let Some(progress) = progress {
            var_defs.push("$progress: Int");
            field_args.push("progress: $progress");
            variables.insert("progress".to_string(), json!(progress));
        }

        if let Some(status) = status {
            var_defs.push("$status: MediaListStatus");
            field_args.push("status: $status");
            variables.insert("status".to_string(), serde_json::to_value(status)?);
        }

        if let Some(score) = score_raw {
            let clamped = score.min(100);
            var_defs.push("$scoreRaw: Int");
            field_args.push("scoreRaw: $scoreRaw");
            variables.insert("scoreRaw".to_string(), json!(clamped));
        }

        if let Some(ref dates) = dates {
            if let Some(ref started_at) = dates.started_at {
                var_defs.push("$startedAt: FuzzyDateInput");
                field_args.push("startedAt: $startedAt");
                variables.insert("startedAt".to_string(), serde_json::to_value(started_at)?);
            }
            if let Some(ref completed_at) = dates.completed_at {
                var_defs.push("$completedAt: FuzzyDateInput");
                field_args.push("completedAt: $completedAt");
                variables.insert(
                    "completedAt".to_string(),
                    serde_json::to_value(completed_at)?,
                );
            }
        }

        let graphql = format!(
            "
            mutation ({}) {{
              SaveMediaListEntry({}) {{
                mediaId
                progress
                status
                scoreRaw: score(format: POINT_100)
                startedAt {{ year month day }}
                completedAt {{ year month day }}
              }}
            }}
            ",
            var_defs.join(", "),
            field_args.join(", ")
        );

        let data: SaveMediaListEntryResponse = self
            .query(&graphql, Value::Object(variables), true, None)
            .await?;

        Ok(SavedProgress {
            media_id: data.entry.media_id,
            progress: data.entry.progress,
            status: data.entry.status,
            score_raw: normalize_score_raw(data.entry.score_raw),
            started_at: data.entry.started_at,
            completed_at: data.entry.completed_at,
        })
    }
}
