// --- Elementos do DOM ---
const podcastTitleEl = document.getElementById('podcast-title');
const sectionTitleEl = document.getElementById('section-title');
const episodeTitleEl = document.getElementById('episode-title');
const playerStatusEl = document.getElementById('player-status');
const playPauseBtn = document.getElementById('play-pause-btn');
const progressBar = document.getElementById('progress-bar');
const progressFill = document.getElementById('progress-fill');
const currentTimeEl = document.getElementById('current-time');
const durationEl = document.getElementById('duration');
const episodeBackBtn = document.getElementById('episode-back');
const episodeNextBtn = document.getElementById('episode-next');
const skipBackBtn = document.getElementById('skip-back');
const skipForwardBtn = document.getElementById('skip-forward');
const speedBtn = document.getElementById('speed-btn');
const subtitleBtn = document.getElementById('subtitle-btn');
const downloadBtn = document.getElementById('download-btn');
const downloadMp3 = document.getElementById('download-mp3');
const subtitleWrapper = document.getElementById('subtitle-wrapper');
const subtitleTextEl = document.getElementById('subtitle-text');
const backLibraryBtn = document.getElementById('back-library-btn');
const episodeIconWrapper = document.getElementById('episode-icon-wrapper');
const episodeIconEl = document.getElementById('episode-icon');

// --- Constantes ---
import {
    clearPlaybackProgress,
    readPlaybackProgress,
    savePlaybackProgress,
} from '../../shared/playback-state.js';

const BASE_URL = 'https://raw.githubusercontent.com/matheuscdd/kanabase/main';
const PODCASTS_BASE_URL = `${BASE_URL}/podcasts`;
const VERSION_URL = `${BASE_URL}/version.json`;
const EPISODES_URL = `${PODCASTS_BASE_URL}/episodes.json`;
const SECTIONS_URL = `${PODCASTS_BASE_URL}/sections.json`;
const PODCASTS_URL = `${PODCASTS_BASE_URL}/podcasts.json`;
const speeds = [1, 1.2, 1.5, 2];
const PLAYBACK_PROGRESS_SAVE_INTERVAL_MS = 10_000;
const FFMPEG_WRAPPER_MODULE_PATH = './vendor/ffmpeg/ffmpeg/index.js';
const FFMPEG_CORE_URL = new URL('./vendor/ffmpeg/core/ffmpeg-core.js', import.meta.url).href;
const FFMPEG_WASM_URL = new URL('./vendor/ffmpeg/core/ffmpeg-core.wasm', import.meta.url).href;
const SERVICE_WORKER_URL = new URL('../service-worker.js', import.meta.url).href;
const CACHEABLE_MANIFEST_URLS = [];

// --- Variáveis Globais ---
const audio = new Audio();
audio.crossOrigin = 'anonymous';
audio.preload = 'metadata';

let isPlaying = false;
let fadeInterval = null;
let parsedSubtitles = [];
let subtitlesVisible = false;
let currentSubtitleText = '';
let currentWordIndex = -1;
let currentSpeedIndex = 0;
let episodesPromise = null;
let sectionsPromise = null;
let podcastsPromise = null;
let orderedEpisodesPromise = null;
let currentEpisodeId = '';
let playbackProgressIntervalId = null;
let ffmpegInstance = null;
let ffmpegLoadPromise = null;
let mp3ConversionInProgress = false;
let playerStatusResetTimeoutId = null;
let originalAudioSourceUrl = '';
let playbackFallbackSourceUrl = '';
let previousEpisodeId = '';
let nextEpisodeId = '';
let currentPodcastId = '';
let serviceWorkerRegistrationPromise = null;
let offlineCacheReadyEpisodeId = '';
let activeEpisodeIconUrl = '';

const loadState = {
    episodeLoaded: false,
    audioReady: false,
    transcriptState: 'pending',
    offlineState: 'unsupported',
    failed: false,
};

function setPlayerStatus(message, tone = 'default') {
    playerStatusEl.textContent = message;
    playerStatusEl.classList.remove('is-ready', 'is-warning', 'is-error');

    if (tone === 'ready') {
        playerStatusEl.classList.add('is-ready');
    } else if (tone === 'warning') {
        playerStatusEl.classList.add('is-warning');
    } else if (tone === 'error') {
        playerStatusEl.classList.add('is-error');
    }
}

function setPlaybackControlsEnabled(enabled) {
    playPauseBtn.disabled = !enabled;
    skipBackBtn.disabled = !enabled;
    skipForwardBtn.disabled = !enabled;
    speedBtn.disabled = !enabled;
    progressBar.disabled = !enabled;
    downloadBtn.disabled = !enabled;
    downloadMp3.disabled = !enabled;
}

function setEpisodeNavigationTargets(previousId = '', nextId = '') {
    previousEpisodeId = previousId;
    nextEpisodeId = nextId;

    episodeBackBtn.disabled = !previousEpisodeId;
    episodeNextBtn.disabled = !nextId;
}

function updateBackToLibraryTarget(podcastId = '') {
    currentPodcastId = String(podcastId).trim();

    if (backLibraryBtn) {
        backLibraryBtn.disabled = !currentPodcastId;
    }
}

function goBackToLibrary() {
    const podcastId = currentPodcastId;
    const targetPath = podcastId
        ? `/backlog/podcasts/library/library.html?podcastId=${encodeURIComponent(podcastId)}`
        : '/backlog/podcasts/library/library.html';

    globalThis.location.href = targetPath;
}

function resetSubtitleUI() {
    subtitlesVisible = false;
    currentSubtitleText = '';
    currentWordIndex = -1;
    subtitleBtn.classList.remove('active');
    subtitleWrapper.classList.remove('show');
    subtitleTextEl.classList.remove('show-text');
    subtitleTextEl.innerHTML = '';
}

function setSubtitleAvailability(hasSubtitles) {
    subtitleBtn.disabled = !hasSubtitles;

    if (!hasSubtitles) {
        resetSubtitleUI();
    }
}

function updateStatusFromState() {
    if (loadState.failed) {
        return;
    }

    if (!loadState.episodeLoaded) {
        setPlayerStatus('A carregar episódio...');
        return;
    }

    if (!loadState.audioReady) {
        setPlayerStatus('A preparar episódio...');
        return;
    }

    if (loadState.offlineState === 'warming') {
        setPlayerStatus('Áudio pronto · a guardar offline...', 'ready');
        return;
    }

    if (loadState.offlineState === 'ready') {
        setPlayerStatus('Pronto a reproduzir · offline disponível', 'ready');
        return;
    }

    if (loadState.transcriptState === 'pending') {
        setPlayerStatus('Áudio pronto · a carregar transcrição...', 'ready');
        return;
    }

    if (loadState.transcriptState === 'available') {
        setPlayerStatus('Pronto a reproduzir', 'ready');
        return;
    }

    if (loadState.transcriptState === 'missing') {
        setPlayerStatus('Áudio pronto · sem transcrição', 'warning');
        return;
    }

    setPlayerStatus('Áudio pronto · falha ao carregar transcrição', 'warning');
}

function resetPlayerTimeline() {
    clearInterval(fadeInterval);
    clearPlaybackProgressTracking();
    isPlaying = false;
    audio.pause();
    audio.volume = 1;
    audio.playbackRate = speeds[0];
    currentSpeedIndex = 0;
    speedBtn.textContent = `${speeds[0]}X`;
    updatePlayButton();
    progressBar.value = 0;
    progressBar.max = 0;
    progressFill.style.width = '0%';
    currentTimeEl.textContent = '0:00';
    durationEl.textContent = '0:00';
}

function prepareEpisodeUiForLoading() {
    parsedSubtitles = [];
    resetSubtitleUI();
    resetPlayerTimeline();
    setSubtitleAvailability(false);
}

function updateEpisodeMetadata(episode) {
    podcastTitleEl.textContent = episode.podcastName || 'Podcast';
    sectionTitleEl.textContent = episode.sectionName || 'Secção';
    episodeTitleEl.textContent = episode.name || 'Episódio';
    updateBackToLibraryTarget(episode.podcastId || '');

    if (episode.name) {
        document.title = `${episode.name} | Player`;
    }
}

function resetAudioSourceTracking() {
    originalAudioSourceUrl = '';
    playbackFallbackSourceUrl = '';
}

function getServiceWorkerEndpoint(registration = null) {
    return registration?.active
        || registration?.waiting
        || registration?.installing
        || navigator.serviceWorker?.controller
        || null;
}

async function registerOfflineServiceWorker() {
    if (!('serviceWorker' in navigator)) {
        loadState.offlineState = 'unsupported';
        return null;
    }

    if (!serviceWorkerRegistrationPromise) {
        serviceWorkerRegistrationPromise = navigator.serviceWorker.register(SERVICE_WORKER_URL)
            .then(async (registration) => {
                await navigator.serviceWorker.ready;
                return registration;
            })
            .catch((error) => {
                console.error(error);
                loadState.offlineState = 'unsupported';
                return null;
            });
    }

    const registration = await serviceWorkerRegistrationPromise;

    if (registration && loadState.offlineState === 'unsupported') {
        loadState.offlineState = 'idle';
    }

    return registration;
}

function buildOfflineWarmupUrls(preferredAudioUrl, transcriptUrl = '') {
    return [...new Set([
        originalAudioSourceUrl,
        preferredAudioUrl,
        transcriptUrl,
        ...CACHEABLE_MANIFEST_URLS,
    ].filter(Boolean))];
}

async function warmEpisodeOfflineResources(episodeId, preferredAudioUrl, transcriptUrl = '') {
    const registration = await registerOfflineServiceWorker();

    if (!registration) {
        return;
    }

    const serviceWorker = getServiceWorkerEndpoint(registration);

    if (!serviceWorker) {
        loadState.offlineState = 'idle';
        updateStatusFromState();
        return;
    }

    loadState.offlineState = 'warming';
    updateStatusFromState();

    serviceWorker.postMessage({
        type: 'warm-episode-cache',
        episodeId,
        urls: buildOfflineWarmupUrls(preferredAudioUrl, transcriptUrl),
    });

    serviceWorker.postMessage({
        type: 'prune-episode-cache',
        episodeIdToKeep: episodeId,
    });
}

function handleOfflineCacheResult(event) {
    const data = event.data;

    if (data?.type !== 'offline-cache-result' || data?.episodeId !== currentEpisodeId) {
        return;
    }

    if (data.success) {
        offlineCacheReadyEpisodeId = data.episodeId;
        loadState.offlineState = 'ready';
        updateStatusFromState();
        return;
    }

    console.error('Offline cache warmup failed', data.failures);
    loadState.offlineState = 'idle';
    setPlayerStatus('Áudio pronto · offline parcial indisponível', 'warning');
    schedulePlayerStatusReset();
}

function handleFatalPlayerError(message) {
    loadState.failed = true;
    loadState.audioReady = false;
    setEpisodeNavigationTargets();
    setPlaybackControlsEnabled(false);
    setSubtitleAvailability(false);
    resetPlayerTimeline();
    setPlayerStatus(message, 'error');
}

function resolveAssetUrl(assetPath) {
    if (!assetPath) {
        return '';
    }

    if (/^https?:\/\//i.test(assetPath)) {
        return assetPath;
    }

    return `${PODCASTS_BASE_URL}/${assetPath}`;
}

function clearScheduledPlayerStatusReset() {
    if (playerStatusResetTimeoutId === null) {
        return;
    }

    clearTimeout(playerStatusResetTimeoutId);
    playerStatusResetTimeoutId = null;
}

function schedulePlayerStatusReset(delay = 2_500) {
    clearScheduledPlayerStatusReset();

    playerStatusResetTimeoutId = globalThis.setTimeout(() => {
        playerStatusResetTimeoutId = null;

        if (!mp3ConversionInProgress && !loadState.failed) {
            updateStatusFromState();
        }
    }, delay);
}

function sanitizeFileNameSegment(value) {
    let normalizedValue = value.replace(/[^a-z0-9._-]+/gi, '_');

    while (normalizedValue.startsWith('_')) {
        normalizedValue = normalizedValue.slice(1);
    }

    while (normalizedValue.endsWith('_')) {
        normalizedValue = normalizedValue.slice(0, -1);
    }

    return normalizedValue || 'episode';
}

function getMp3DownloadFileName() {
    const episodeTitle = episodeTitleEl?.textContent?.trim();

    if (episodeTitle) {
        return `${sanitizeFileNameSegment(episodeTitle)}.mp3`;
    }

    try {
        const pathname = new URL(audio.src).pathname;
        const lastSegment = decodeURIComponent(pathname.split('/').pop() || '');
        const stem = lastSegment.replace(/\.[^.]+$/, '');

        if (stem) {
            return `${sanitizeFileNameSegment(stem)}.mp3`;
        }
    } catch {
        // Ignora falhas de parsing da URL para usar o fallback padrao.
    }

    return 'episode.mp3';
}

function triggerBlobDownload(blob, filename) {
    const blobUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(blobUrl);
}

function getSourceAudioExtension(audioUrl, contentType = '') {
    const normalizedType = contentType.toLowerCase();

    if (normalizedType.includes('webm')) {
        return 'webm';
    }

    if (normalizedType.includes('mpeg') || normalizedType.includes('mp3')) {
        return 'mp3';
    }

    if (normalizedType.includes('ogg')) {
        return 'ogg';
    }

    try {
        const pathname = new URL(audioUrl).pathname.toLowerCase();
        const extensionMatch = /\.([a-z0-9]+)$/i.exec(pathname);

        if (extensionMatch) {
            return extensionMatch[1];
        }
    } catch {
        // Ignora falhas de parsing da URL para usar o fallback padrao.
    }

    return 'webm';
}

function buildGithubMirrorUrl(audioUrl) {
    let parsedUrl;

    try {
        parsedUrl = new URL(audioUrl);
    } catch {
        return '';
    }

    if (parsedUrl.hostname !== 'raw.githubusercontent.com') {
        return '';
    }

    const pathSegments = parsedUrl.pathname.split('/').filter(Boolean);

    if (pathSegments.length < 4) {
        return '';
    }

    const owner = pathSegments[0];
    const repository = pathSegments[1];

    let branch = '';
    let assetPathSegments = [];

    if (pathSegments[2] === 'refs' && pathSegments[3] === 'heads' && pathSegments.length >= 6) {
        branch = pathSegments[4];
        assetPathSegments = pathSegments.slice(5);
    } else {
        branch = pathSegments[2];
        assetPathSegments = pathSegments.slice(3);
    }

    if (!branch || assetPathSegments.length === 0) {
        return '';
    }

    const encodedAssetPath = assetPathSegments.join('/');
    return `https://cdn.jsdelivr.net/gh/${owner}/${repository}@${branch}/${encodedAssetPath}`;
}

function getPreferredPlaybackAudioUrl(audioUrl) {
    return buildGithubMirrorUrl(audioUrl) || audioUrl;
}

function getMp3SourceFetchCandidates(audioUrl) {
    const candidates = [];
    const githubMirrorUrl = buildGithubMirrorUrl(audioUrl);

    if (githubMirrorUrl) {
        candidates.push(githubMirrorUrl);
    }

    candidates.push(audioUrl);
    return [...new Set(candidates.filter(Boolean))];
}

async function fetchSourceAudioForMp3(audioUrl) {
    const candidateUrls = getMp3SourceFetchCandidates(audioUrl);
    let lastError = null;

    for (let index = 0; index < candidateUrls.length; index += 1) {
        const candidateUrl = candidateUrls[index];

        if (index > 0) {
            setPlayerStatus('A tentar origem alternativa do áudio...', 'ready');
        }

        try {
            const response = await fetch(candidateUrl);

            if (!response.ok) {
                throw new Error(`Falha ao obter o áudio: ${response.status}`);
            }

            return {
                response,
                sourceUrl: candidateUrl,
            };
        } catch (error) {
            lastError = error;
        }
    }

    throw lastError || new Error('Falha ao obter o áudio para conversão.');
}

async function cleanupFfmpegFiles(ffmpeg, paths) {
    await Promise.all(
        paths
            .filter(Boolean)
            .map((path) => ffmpeg.deleteFile(path).catch(() => {})),
    );
}

async function getMp3Converter() {
    if (ffmpegInstance?.loaded) {
        return ffmpegInstance;
    }

    if (!ffmpegLoadPromise) {
        ffmpegLoadPromise = (async () => {
            const { FFmpeg } = await import(FFMPEG_WRAPPER_MODULE_PATH);
            const ffmpeg = ffmpegInstance ?? new FFmpeg();

            if (!ffmpegInstance) {
                ffmpeg.on('progress', ({ progress }) => {
                    if (!mp3ConversionInProgress || !Number.isFinite(progress)) {
                        return;
                    }

                    const progressPercentage = Math.round(progress * 100);

                    if (progressPercentage > 0 && progressPercentage < 100) {
                        setPlayerStatus(`A converter para MP3... ${progressPercentage}%`, 'ready');
                    }
                });
            }

            if (!ffmpeg.loaded) {
                await ffmpeg.load({
                    coreURL: FFMPEG_CORE_URL,
                    wasmURL: FFMPEG_WASM_URL,
                });
            }

            ffmpegInstance = ffmpeg;
            return ffmpeg;
        })().catch((error) => {
            ffmpegLoadPromise = null;
            ffmpegInstance = null;
            throw error;
        });
    }

    return ffmpegLoadPromise;
}

async function fetchJson(url) {
    const response = await fetch(url);

    if (!response.ok) {
        const error = new Error(`Request failed with status ${response.status}`);
        error.status = response.status;
        error.url = url;
        throw error;
    }

    return response.json();
}

async function getEpisodes() {
    if (!episodesPromise) {
        episodesPromise = fetchJson(EPISODES_URL);
    }

    const episodes = await episodesPromise;
    return Array.isArray(episodes) ? episodes : [];
}

async function getSections() {
    if (!sectionsPromise) {
        sectionsPromise = fetchJson(SECTIONS_URL);
    }

    const sections = await sectionsPromise;
    return Array.isArray(sections) ? sections : [];
}

async function getPodcasts() {
    if (!podcastsPromise) {
        podcastsPromise = fetchJson(PODCASTS_URL);
    }

    const podcasts = await podcastsPromise;
    return Array.isArray(podcasts) ? podcasts : [];
}

function getNumericOrder(value) {
    const order = Number(value);
    return Number.isFinite(order) ? order : Number.POSITIVE_INFINITY;
}

function buildOrderedEpisodes(episodes, sections) {
    if (!Array.isArray(episodes) || !Array.isArray(sections) || sections.length === 0) {
        return [];
    }

    const episodesBySectionId = new Map();

    episodes.forEach((episode, originalIndex) => {
        if (!episode?.sectionId) {
            return;
        }

        const sectionEpisodes = episodesBySectionId.get(episode.sectionId) || [];
        sectionEpisodes.push({
            episode,
            originalIndex,
        });
        episodesBySectionId.set(episode.sectionId, sectionEpisodes);
    });

    const orderedSections = [...sections].sort((left, right) => {
        const byOrder = getNumericOrder(left?.order) - getNumericOrder(right?.order);

        if (byOrder !== 0) {
            return byOrder;
        }

        return String(left?.id || '').localeCompare(String(right?.id || ''));
    });

    return orderedSections.flatMap((section) => {
        const sectionEpisodes = episodesBySectionId.get(section.id) || [];

        return sectionEpisodes
            .sort((left, right) => {
                const byOrder = getNumericOrder(left.episode?.order) - getNumericOrder(right.episode?.order);

                if (byOrder !== 0) {
                    return byOrder;
                }

                return left.originalIndex - right.originalIndex;
            })
            .map(({ episode }) => episode);
    });
}

async function getOrderedEpisodes() {
    if (!orderedEpisodesPromise) {
        orderedEpisodesPromise = Promise.all([
            getEpisodes(),
            getSections().catch((error) => {
                console.error(error);
                return [];
            }),
        ]).then(([episodes, sections]) => buildOrderedEpisodes(episodes, sections));
    }

    return orderedEpisodesPromise;
}

function updateEpisodeNavigationState(orderedEpisodes, currentEpisode) {
    const podcastEpisodes = orderedEpisodes.filter(
        (episode) => episode?.podcastId && episode.podcastId === currentEpisode?.podcastId,
    );
    const currentIndex = podcastEpisodes.findIndex((episode) => episode.id === currentEpisode?.id);

    if (currentIndex === -1) {
        setEpisodeNavigationTargets();
        return;
    }

    const previousEpisode = podcastEpisodes[currentIndex - 1];
    const followingEpisode = podcastEpisodes[currentIndex + 1];

    setEpisodeNavigationTargets(previousEpisode?.id || '', followingEpisode?.id || '');
}

function syncEpisodeIdToLocation(episodeId) {
    const url = new URL(globalThis.location.href);
    url.searchParams.set('id', episodeId);
    globalThis.history.replaceState({ episodeId }, '', url);
}

function normalizeSubtitles(data) {
    if (!Array.isArray(data)) {
        return [];
    }

    return data
        .map((block) => {
            if (!block || typeof block !== 'object') {
                return null;
            }

            const start = Number(block.start);
            const end = Number(block.end);
            const text = typeof block.text === 'string' ? block.text : '';

            if (!Number.isFinite(start) || !Number.isFinite(end) || !text) {
                return null;
            }

            const words = Array.isArray(block.words)
                ? block.words
                    .map((word) => {
                        const wordStart = Number(word?.start);
                        const wordEnd = Number(word?.end);
                        const wordText = typeof word?.word === 'string' ? word.word : '';

                        if (!Number.isFinite(wordStart) || !Number.isFinite(wordEnd) || !wordText) {
                            return null;
                        }

                        return {
                            word: wordText,
                            start: wordStart,
                            end: wordEnd,
                        };
                    })
                    .filter(Boolean)
                : [];

            return {
                start,
                end,
                text,
                words,
            };
        })
        .filter(Boolean);
}

async function loadTranscript(episode) {
    const transcriptUrl = resolveAssetUrl(episode.transcription);

    if (!transcriptUrl) {
        parsedSubtitles = [];
        loadState.transcriptState = 'missing';
        setSubtitleAvailability(false);
        updateStatusFromState();
        return;
    }

    try {
        const transcript = await fetchJson(transcriptUrl);
        parsedSubtitles = normalizeSubtitles(transcript);
        loadState.transcriptState = parsedSubtitles.length > 0 ? 'available' : 'missing';
        setSubtitleAvailability(parsedSubtitles.length > 0);
    } catch (error) {
        if (error.status === 404) {
            parsedSubtitles = [];
            loadState.transcriptState = 'missing';
            setSubtitleAvailability(false);
            updateStatusFromState();
            return;
        }

        console.error(error);
        parsedSubtitles = [];
        loadState.transcriptState = 'error';
        setSubtitleAvailability(false);
    }

    updateStatusFromState();
}

function getEpisodeTranscriptUrl(episode) {
    return resolveAssetUrl(episode.transcription);
}

function getEpisodeIdFromLocation() {
    const params = new URLSearchParams(globalThis.location.search);
    return params.get('id')?.trim() || '';
}

function clearPlaybackProgressTracking() {
    if (playbackProgressIntervalId === null) {
        return;
    }

    clearInterval(playbackProgressIntervalId);
    playbackProgressIntervalId = null;
}

function persistPlaybackProgress() {
    if (!currentEpisodeId || !loadState.audioReady) {
        return;
    }

    const currentTime = Number(audio.currentTime);

    if (!Number.isFinite(currentTime) || currentTime <= 0) {
        clearPlaybackProgress(currentEpisodeId);
        return;
    }

    savePlaybackProgress(currentEpisodeId, currentTime);
}

function startPlaybackProgressTracking() {
    clearPlaybackProgressTracking();

    playbackProgressIntervalId = globalThis.setInterval(() => {
        persistPlaybackProgress();
    }, PLAYBACK_PROGRESS_SAVE_INTERVAL_MS);
}

function updateTimelineUi(currentTime) {
    progressBar.value = currentTime;
    currentTimeEl.textContent = formatTime(currentTime);

    const percentage = audio.duration > 0
        ? (currentTime / audio.duration) * 100
        : 0;

    progressFill.style.width = `${percentage}%`;
}

function restorePlaybackProgress() {
    const savedProgress = readPlaybackProgress(currentEpisodeId);
    const savedTime = savedProgress ? savedProgress.time : 0;

    if (!Number.isFinite(audio.duration) || !savedTime || savedTime <= 0) {
        return;
    }

    const resumeTime = Math.min(savedTime, Math.max(audio.duration - 1, 0));

    if (resumeTime <= 0) {
        clearPlaybackProgress(currentEpisodeId);
        return;
    }

    audio.currentTime = resumeTime;
    updateTimelineUi(audio.currentTime);
    updateSubtitles(audio.currentTime);
}

async function loadEpisodeById(episodeId, options = {}) {
    const { updateLocation = false } = options;
    const [episodes, orderedEpisodes, sections, podcasts] = await Promise.all([
        getEpisodes(),
        getOrderedEpisodes(),
        getSections().catch((error) => {
            console.error(error);
            return [];
        }),
        getPodcasts().catch((error) => {
            console.error(error);
            return [];
        }),
    ]);
    const episode = episodes.find((entry) => entry.id === episodeId);

    if (!episode) {
        episodeTitleEl.textContent = 'Episódio indisponível';
        setEpisodeNavigationTargets();
        handleFatalPlayerError('Não foi possível encontrar este episódio.');
        return;
    }

    loadState.failed = false;
    loadState.episodeLoaded = true;
    loadState.audioReady = false;
    loadState.transcriptState = 'pending';
    loadState.offlineState = offlineCacheReadyEpisodeId === episodeId ? 'ready' : 'idle';
    resetAudioSourceTracking();
    setPlaybackControlsEnabled(false);

    if (updateLocation) {
        syncEpisodeIdToLocation(episodeId);
    }

    updateEpisodeMetadata(episode);
    applyEpisodeTheme(episode.color);

    const episodeIconUrl = buildEpisodeIconUrl(episode, sections, podcasts);

    if (episodeIconUrl) {
        episodeIconWrapper.hidden = true;
        episodeIconEl.removeAttribute('src');
        void loadEpisodeIcon(episodeIconUrl, episode.name, episode.color);
    } else {
        episodeIconEl.removeAttribute('src');
        episodeIconWrapper.hidden = true;
    }

    prepareEpisodeUiForLoading();
    currentEpisodeId = episodeId;
    updateEpisodeNavigationState(orderedEpisodes, episode);
    updateStatusFromState();

    const audioUrl = resolveAssetUrl(episode.audio);
    if (!audioUrl) {
        handleFatalPlayerError('Este episódio não tem áudio disponível.');
        return;
    }

    originalAudioSourceUrl = audioUrl;
    playbackFallbackSourceUrl = getPreferredPlaybackAudioUrl(audioUrl);
    const transcriptUrl = getEpisodeTranscriptUrl(episode);

    if (playbackFallbackSourceUrl === originalAudioSourceUrl) {
        playbackFallbackSourceUrl = '';
    }

    audio.src = audioUrl;
    audio.load();
    void warmEpisodeOfflineResources(episodeId, playbackFallbackSourceUrl || audioUrl, transcriptUrl);
    void loadTranscript(episode);
}

// Gera o HTML mantendo o texto original e isolando as palavras em spans
function generateSentenceHTML(block) {
    if (!Array.isArray(block.words) || block.words.length === 0) {
        return block.text;
    }

    let result = '';
    let currentPos = 0;
    const text = block.text;

    block.words.forEach((word, index) => {
        const cleanWord = word.word.trim();
        const wordIndex = text.indexOf(cleanWord, currentPos);

        if (wordIndex !== -1) {
            result += text.substring(currentPos, wordIndex);
            result += `<span class="sub-word" data-index="${index}">${cleanWord}</span>`;
            currentPos = wordIndex + cleanWord.length;
        }
    });

    result += text.substring(currentPos);
    return result;
}

function highlightWord(block, currentTime) {
    const words = Array.isArray(block.words) ? block.words : [];
    let activeWordIndex = -1;

    for (let index = 0; index < words.length; index += 1) {
        if (currentTime >= words[index].start && currentTime <= words[index].end) {
            activeWordIndex = index;
        }
    }

    if (activeWordIndex !== currentWordIndex) {
        currentWordIndex = activeWordIndex;
        const spans = subtitleTextEl.querySelectorAll('.sub-word');
        spans.forEach((span, index) => {
            span.classList.toggle('highlight', index === activeWordIndex);
        });
    }
}

subtitleBtn.addEventListener('click', () => {
    if (subtitleBtn.disabled) {
        return;
    }

    subtitlesVisible = !subtitlesVisible;

    if (subtitlesVisible) {
        subtitleBtn.classList.add('active');
        subtitleWrapper.classList.add('show');
        updateSubtitles(audio.currentTime);
        return;
    }

    subtitleBtn.classList.remove('active');
    subtitleWrapper.classList.remove('show');
    subtitleTextEl.classList.remove('show-text');
    currentSubtitleText = '';
    currentWordIndex = -1;
});

if (backLibraryBtn) {
    backLibraryBtn.addEventListener('click', goBackToLibrary);
}

globalThis.addEventListener('hashchange', () => {
    updateBackToLibraryTarget();
});

function updateSubtitles(currentTime) {
    if (!subtitlesVisible || parsedSubtitles.length === 0) {
        return;
    }

    const activeSubtitle = parsedSubtitles.find(
        (subtitle) => currentTime >= subtitle.start && currentTime <= subtitle.end,
    );

    if (activeSubtitle) {
        if (currentSubtitleText !== activeSubtitle.text) {
            currentSubtitleText = activeSubtitle.text;
            currentWordIndex = -1;
            subtitleTextEl.innerHTML = generateSentenceHTML(activeSubtitle);
            subtitleTextEl.classList.add('show-text');
        }

        highlightWord(activeSubtitle, currentTime);
        return;
    }

    if (currentSubtitleText !== '') {
        currentSubtitleText = '';
        currentWordIndex = -1;
        subtitleTextEl.classList.remove('show-text');
    }
}

audio.addEventListener('loadedmetadata', () => {
    loadState.audioReady = true;
    durationEl.textContent = formatTime(audio.duration);
    progressBar.max = audio.duration;
    restorePlaybackProgress();
    setPlaybackControlsEnabled(true);
    updateStatusFromState();
});

audio.addEventListener('timeupdate', () => {
    updateTimelineUi(audio.currentTime);
    updateSubtitles(audio.currentTime);
});

audio.addEventListener('play', () => {
    isPlaying = true;
    updatePlayButton();
    startPlaybackProgressTracking();
});

audio.addEventListener('pause', () => {
    isPlaying = false;
    updatePlayButton();
    clearPlaybackProgressTracking();

    if (!audio.ended) {
        persistPlaybackProgress();
    }
});

audio.addEventListener('ended', () => {
    isPlaying = false;
    clearPlaybackProgressTracking();
    savePlaybackProgress(currentEpisodeId, audio.currentTime, {
        incrementPlayCount: true,
        resetPosition: true,
    });
    updatePlayButton();
});

audio.addEventListener('error', () => {
    if (!audio.src || loadState.failed) {
        return;
    }

    if (
        originalAudioSourceUrl
        && playbackFallbackSourceUrl
        && audio.src === originalAudioSourceUrl
    ) {
        loadState.audioReady = false;
        setPlaybackControlsEnabled(false);
        setPlayerStatus('A tentar uma origem compatível para o áudio...', 'warning');
        audio.src = playbackFallbackSourceUrl;
        audio.load();
        return;
    }

    handleFatalPlayerError('Não foi possível carregar o áudio deste episódio.');
});

progressBar.addEventListener('input', () => {
    if (!loadState.audioReady) {
        return;
    }

    audio.currentTime = Number(progressBar.value);
    updateTimelineUi(audio.currentTime);
    updateSubtitles(audio.currentTime);
    persistPlaybackProgress();
});

playPauseBtn.addEventListener('click', async () => {
    if (!loadState.audioReady) {
        return;
    }

    if (isPlaying) {
        isPlaying = false;
        updatePlayButton();
        clearInterval(fadeInterval);
        audio.pause();
        audio.volume = 1;
        return;
    }

    isPlaying = true;
    updatePlayButton();
    clearInterval(fadeInterval);
    audio.volume = 1;

    try {
        await audio.play();
    } catch (error) {
        console.error(error);
        isPlaying = false;
        updatePlayButton();
        setPlayerStatus('Não foi possível iniciar a reprodução.', 'error');
    }
});

function updatePlayButton() {
    if (isPlaying) {
        playPauseBtn.innerHTML = '<i class="fa-solid fa-pause"></i>';
        playPauseBtn.classList.add('playing');
        return;
    }

    playPauseBtn.innerHTML = '<i class="fa-solid fa-play"></i>';
    playPauseBtn.classList.remove('playing');
}

skipBackBtn.addEventListener('click', () => {
    if (!loadState.audioReady) {
        return;
    }

    audio.currentTime = Math.max(0, audio.currentTime - 10);
});

skipForwardBtn.addEventListener('click', () => {
    if (!loadState.audioReady) {
        return;
    }

    audio.currentTime = Math.min(audio.duration, audio.currentTime + 10);
});

speedBtn.addEventListener('click', () => {
    if (!loadState.audioReady) {
        return;
    }

    currentSpeedIndex = (currentSpeedIndex + 1) % speeds.length;
    const speed = speeds[currentSpeedIndex];
    audio.playbackRate = speed;
    speedBtn.textContent = `${speed}X`;
});

episodeBackBtn.addEventListener('click', async () => {
    if (!previousEpisodeId) {
        return;
    }

    try {
        await loadEpisodeById(previousEpisodeId, { updateLocation: true });
    } catch (error) {
        console.error(error);
        handleFatalPlayerError('Falha ao abrir o episódio anterior.');
    }
});

episodeNextBtn.addEventListener('click', async () => {
    if (!nextEpisodeId) {
        return;
    }

    try {
        await loadEpisodeById(nextEpisodeId, { updateLocation: true });
    } catch (error) {
        console.error(error);
        handleFatalPlayerError('Falha ao abrir o próximo episódio.');
    }
});

function formatTime(seconds) {
    if (Number.isNaN(seconds)) {
        return '0:00';
    }

    const minutes = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${minutes}:${secs < 10 ? '0' : ''}${secs}`;
}

downloadBtn.addEventListener('click', async () => {
    const userAgent = navigator.userAgent.toLowerCase();
    const isPhoenix = userAgent.includes('phoenix') || userAgent.includes('phx/');

    if (isPhoenix) {
        const msg = "Abra o site em outro navegador";
        document.body.innerHTML = msg;
        alert(msg);
        return;
    }

    if (!audio.src) {
        return;
    }

    setPlayerStatus('A preparar download...', 'ready');

    try {
        downloadBtn.disabled = true;
        downloadMp3.disabled = true;
        const resp = await fetch(audio.src);

        if (!resp.ok) {
            throw new Error(`Falha no download: ${resp.status}`);
        }

        const blob = await resp.blob();

        let filename = 'episode.mp3';

        try {
            const pathname = new URL(audio.src).pathname;
            const last = decodeURIComponent(pathname.split('/').pop() || '');
            if (last) {
                filename = last.includes('.') ? last : `${last}.mp3`;
            } else if (episodeTitleEl?.textContent) {
                filename = `${episodeTitleEl.textContent.replace(/[^a-z0-9_.-]/gi, '_')}.mp3`;
            }
        } catch {
            if (episodeTitleEl?.textContent) {
                filename = `${episodeTitleEl.textContent.replace(/[^a-z0-9_.-]/gi, '_')}.mp3`;
            }
        }

        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        setPlayerStatus('Download iniciado', 'ready');
    } catch (error) {
        console.error(error);
        setPlayerStatus('Falha ao iniciar o download', 'warning');
    } finally {
        downloadBtn.disabled = false;
        downloadMp3.disabled = false;
    }
});

downloadMp3.addEventListener('click', async () => {
    if (!audio.src || !loadState.audioReady || mp3ConversionInProgress) {
        return;
    }

    let ffmpeg = null;
    let inputFileName = '';
    const outputFileName = 'output.mp3';

    mp3ConversionInProgress = true;
    clearScheduledPlayerStatusReset();
    downloadMp3.disabled = true;
    setPlayerStatus('A carregar conversor MP3...', 'ready');

    try {
        ffmpeg = await getMp3Converter();

        setPlayerStatus('A obter áudio para conversão...', 'ready');
        const { response, sourceUrl } = await fetchSourceAudioForMp3(audio.src);

        const sourceExtension = getSourceAudioExtension(sourceUrl, response.headers.get('content-type') || '');
        inputFileName = `input.${sourceExtension}`;
        const audioData = new Uint8Array(await response.arrayBuffer());

        await cleanupFfmpegFiles(ffmpeg, [inputFileName, outputFileName]);
        await ffmpeg.writeFile(inputFileName, audioData);

        setPlayerStatus('A converter para MP3...', 'ready');
        const exitCode = await ffmpeg.exec([
            '-i',
            inputFileName,
            '-vn',
            '-codec:a',
            'libmp3lame',
            '-q:a',
            '2',
            outputFileName,
        ]);

        if (exitCode !== 0) {
            throw new Error(`FFmpeg terminou com codigo ${exitCode}`);
        }

        const outputData = await ffmpeg.readFile(outputFileName);
        const mp3Data = outputData instanceof Uint8Array ? outputData : new Uint8Array(outputData);
        triggerBlobDownload(new Blob([mp3Data], { type: 'audio/mpeg' }), getMp3DownloadFileName());
        setPlayerStatus('Download MP3 iniciado', 'ready');
        schedulePlayerStatusReset();
    } catch (error) {
        console.error(error);

        const errorMessage = error instanceof Error && /libmp3lame|encoder/i.test(error.message)
            ? 'Falha ao converter para MP3. Verifique o encoder MP3 do FFmpeg local.'
            : 'Falha ao converter o áudio para MP3.';

        setPlayerStatus(errorMessage, 'warning');
        schedulePlayerStatusReset(4_000);
    } finally {
        if (ffmpeg) {
            await cleanupFfmpegFiles(ffmpeg, [inputFileName, outputFileName]);
        }

        mp3ConversionInProgress = false;
        downloadMp3.disabled = !loadState.audioReady || loadState.failed;
    }
});

globalThis.addEventListener('beforeunload', () => {
    persistPlaybackProgress();
});

if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', handleOfflineCacheResult);
}

async function bootstrapPlayer() {
    void registerOfflineServiceWorker();
    const episodeId = getEpisodeIdFromLocation();
    setPlaybackControlsEnabled(false);
    setEpisodeNavigationTargets();
    setSubtitleAvailability(false);
    updateBackToLibraryTarget();
    updatePlayButton();
    updateStatusFromState();

    if (!episodeId) {
        handleFatalPlayerError('Episódio não informado. Volte à biblioteca.');
        return;
    }

    try {
        await loadEpisodeById(episodeId);
    } catch (error) {
        console.error(error);
        handleFatalPlayerError('Falha ao carregar o episódio.');
    }
}

await bootstrapPlayer();

// --- Funções de Cores e Tema ---
function normalizeHexColor(value, fallback = '#58cc02') {
    const text = String(value || '').trim();

    if (/^#[0-9a-f]{3}$/i.test(text)) {
        return `#${text.slice(1).split('').map((character) => character + character).join('')}`.toLowerCase();
    }

    if (/^#[0-9a-f]{6}$/i.test(text)) {
        return text.toLowerCase();
    }

    return fallback;
}

function hexToRgb(hex) {
    const normalized = normalizeHexColor(hex);
    return {
        red: Number.parseInt(normalized.slice(1, 3), 16),
        green: Number.parseInt(normalized.slice(3, 5), 16),
        blue: Number.parseInt(normalized.slice(5, 7), 16),
    };
}

function rgbToHex(red, green, blue) {
    const toHex = (channel) => Math.max(0, Math.min(255, Math.round(channel))).toString(16).padStart(2, '0');
    return `#${toHex(red)}${toHex(green)}${toHex(blue)}`;
}

function darkenHexColor(hex, factor = 0.42) {
    const { red, green, blue } = hexToRgb(hex);
    return rgbToHex(red * factor, green * factor, blue * factor);
}

function mixHexColor(hex, target, weight) {
    const sourceRgb = hexToRgb(hex);
    const targetRgb = hexToRgb(target);
    const blend = (source, destination) => source + (destination - source) * weight;

    return rgbToHex(
        blend(sourceRgb.red, targetRgb.red),
        blend(sourceRgb.green, targetRgb.green),
        blend(sourceRgb.blue, targetRgb.blue),
    );
}

function getRelativeLuminance(hex) {
    const { red, green, blue } = hexToRgb(hex);
    const channels = [red, green, blue].map((channel) => {
        const normalized = channel / 255;
        return normalized <= 0.04045
            ? normalized / 12.92
            : ((normalized + 0.055) / 1.055) ** 2.4;
    });

    return (0.2126 * channels[0]) + (0.7152 * channels[1]) + (0.0722 * channels[2]);
}

function getThemeContrastColors(color) {
    const luminance = getRelativeLuminance(color);
    const isLight = luminance > 0.48;

    return {
        isLight,
        foreground: isLight ? '#202124' : '#ffffff',
        mutedForeground: isLight ? '#3f4247' : '#f1f3f4',
        shadow: darkenHexColor(color, isLight ? 0.72 : 0.58),
        hover: mixHexColor(color, isLight ? '#000000' : '#ffffff', isLight ? 0.10 : 0.12),
    };
}

function applyEpisodeTheme(color) {
    const normalizedColor = normalizeHexColor(color);
    const theme = getThemeContrastColors(normalizedColor);
    const darkBackground = darkenHexColor(normalizedColor, 0.7);

    document.documentElement.style.setProperty('--episode-color', normalizedColor);
    document.documentElement.style.setProperty('--episode-dark-background', darkBackground);
    document.documentElement.style.setProperty('--episode-shadow', theme.shadow);
    document.documentElement.style.setProperty('--episode-hover', theme.hover);
    document.documentElement.style.setProperty('--primary-color', normalizedColor);
    document.documentElement.style.setProperty('--primary-shadow', theme.shadow);
    document.documentElement.style.setProperty('--primary-hover', theme.hover);
    document.documentElement.style.setProperty('--episode-control-color', theme.foreground);
    document.documentElement.style.setProperty('--episode-muted-control-color', theme.mutedForeground);
    document.documentElement.style.setProperty('--episode-control-fill', theme.isLight ? darkenHexColor(normalizedColor, 0.36) : '#ffffff');
    document.documentElement.style.setProperty('--episode-control-icon', theme.isLight ? '#ffffff' : darkenHexColor(normalizedColor, 0.42));
    document.documentElement.style.setProperty('--episode-meta-surface', theme.isLight ? mixHexColor(normalizedColor, '#ffffff', 0.78) : mixHexColor(normalizedColor, '#202124', 0.12));
    document.documentElement.style.setProperty('--episode-meta-border', mixHexColor(normalizedColor, theme.foreground, 0.28));
    document.documentElement.style.setProperty('--episode-meta-text', theme.foreground);
    document.documentElement.style.setProperty('--episode-meta-muted', theme.mutedForeground);
    document.documentElement.style.setProperty('--episode-status-surface', mixHexColor(normalizedColor, theme.foreground, 0.82));
    document.documentElement.style.setProperty('--episode-progress-track', theme.isLight ? mixHexColor(normalizedColor, '#ffffff', 0.72) : 'rgba(255, 255, 255, 0.42)');
    document.documentElement.style.setProperty('--episode-is-light', theme.isLight ? '1' : '0');

    document.body.style.backgroundColor = darkBackground;
}

// --- Funções de Ícones de Episódios ---
function openIconDatabase() {
    return new Promise((resolve, reject) => {
        if (!('indexedDB' in globalThis)) {
            reject(new Error('IndexedDB indisponível.'));
            return;
        }

        const request = indexedDB.open('database', 1);

        request.onupgradeneeded = (event) => {
            const database = event.target.result;

            if (!database.objectStoreNames.contains('icons')) {
                const store = database.createObjectStore('icons', { keyPath: 'url' });
                store.createIndex('urlIndex', 'url', { unique: true });
            }
        };

        request.onsuccess = (event) => resolve(event.target.result);
        request.onerror = () => reject(request.error);
    });
}

async function getCachedIconByUrl(url) {
    const database = await openIconDatabase();

    return new Promise((resolve, reject) => {
        const transaction = database.transaction(['icons'], 'readonly');
        const store = transaction.objectStore('icons');
        const request = store.get(url);

        request.onsuccess = () => resolve(request.result?.b64 || '');
        request.onerror = () => reject(request.error);
        transaction.oncomplete = () => database.close();
    });
}

async function saveCachedIconByUrl(url, blob) {
    const base64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : '');
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
    });

    if (!base64) {
        return '';
    }

    const database = await openIconDatabase();

    await new Promise((resolve, reject) => {
        const transaction = database.transaction(['icons'], 'readwrite');
        const store = transaction.objectStore('icons');
        const request = store.put({ url, b64: base64 });

        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
        transaction.oncomplete = () => database.close();
    });

    return base64;
}

async function createEpisodeFavicon(iconSource, backgroundColor) {
    const image = new Image();

    await new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = reject;
        image.src = iconSource;
    });

    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;

    const context = canvas.getContext('2d');

    if (!context) {
        return '';
    }

    const cornerRadius = 100;
    const padding = 20;
    const availableSize = size - (padding * 2);
    const scale = Math.min(availableSize / image.naturalWidth, availableSize / image.naturalHeight);
    const width = image.naturalWidth * scale;
    const height = image.naturalHeight * scale;
    const left = (size - width) / 2;
    const top = (size - height) / 2;

    context.beginPath();
    context.moveTo(cornerRadius, 0);
    context.arcTo(size, 0, size, size, cornerRadius);
    context.arcTo(size, size, 0, size, cornerRadius);
    context.arcTo(0, size, 0, 0, cornerRadius);
    context.arcTo(0, 0, size, 0, cornerRadius);
    context.closePath();
    context.clip();

    context.fillStyle = normalizeHexColor(backgroundColor);
    context.fillRect(0, 0, size, size);

    context.drawImage(image, left, top, width, height);

    return canvas.toDataURL('image/png');
}

function setPageFavicon(iconSource) {
    if (!iconSource) {
        return;
    }

    let faviconLink = document.querySelector('link[rel="icon"]')
        || document.querySelector('link[rel="shortcut icon"]');

    if (!faviconLink) {
        faviconLink = document.createElement('link');
        faviconLink.rel = 'icon';
        document.head.appendChild(faviconLink);
    }

    document.querySelectorAll('link[rel="icon"], link[rel="shortcut icon"]')
        .forEach((link) => link.setAttribute('href', iconSource));
}

async function loadEpisodeIcon(url, episodeName, episodeColor) {
    if (!episodeIconEl || !episodeIconWrapper) {
        return;
    }

    activeEpisodeIconUrl = url;
    episodeIconEl.dataset.iconUrl = url;

    episodeIconEl.alt = episodeName ? `Ícone de ${episodeName}` : 'Ícone do episódio';

    try {
        let iconSource = await getCachedIconByUrl(url);

        if (!iconSource) {
            const response = await fetch(url);

            if (!response.ok) {
                throw new Error(`Falha ao obter o ícone: ${response.status}`);
            }

            iconSource = await saveCachedIconByUrl(url, await response.blob());
        }

        if (iconSource) {
            if (episodeIconEl.dataset.iconUrl !== url) {
                return;
            }

            episodeIconEl.src = iconSource;
            episodeIconWrapper.hidden = false;
            activeEpisodeIconUrl = iconSource;

            const faviconDataUrl = await createEpisodeFavicon(iconSource, episodeColor);
            setPageFavicon(faviconDataUrl);
            return;
        }

        episodeIconEl.removeAttribute('src');
        delete episodeIconEl.dataset.iconUrl;
        episodeIconWrapper.hidden = true;
    } catch (error) {
        console.error(error);
        episodeIconEl.removeAttribute('src');
        delete episodeIconEl.dataset.iconUrl;
        episodeIconWrapper.hidden = true;
    }
}

function buildEpisodeIconUrl(episode, sections, podcasts) {
    const podcast = podcasts.find((entry) => entry.id === episode.podcastId);
    const section = sections.find((entry) => entry.id === episode.sectionId);

    if (!podcast?.ref || !Number.isFinite(getNumericOrder(section?.order)) || !Number.isFinite(getNumericOrder(episode.order))) {
        return '';
    }

    return `${PODCASTS_BASE_URL}/covers/${podcast.ref}/${section.order}/${episode.order}.png`;
}
