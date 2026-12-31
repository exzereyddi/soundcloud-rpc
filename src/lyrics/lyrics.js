/* eslint-disable */
let currentLyrics = null;
let currentTime = 0;
let activeLineIndex = -1;
let autoHideTimers = [];
let lineElements = [];
let scrollFrame = 0;
let scrollTarget = 0;
let lastScrollFrame = 0;
let language = 'en';
let appearance = { trackName: '', artistName: '', duration: 0, artwork: '' };
let activeBackground = 0;
let appearanceRevision = 0;

const container = document.getElementById('lyrics-container');
const closeBtn = document.getElementById('close-btn');

function formatTime(ms) {
    const seconds = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}
function updateClock(time) {
    document.getElementById('lyrics-elapsed').textContent = formatTime(time);
    document.getElementById('lyrics-duration').textContent =
        appearance.duration > 0 ? formatTime(appearance.duration) : '--:--';
    document.getElementById('lyrics-progress-fill').style.transform =
        'scaleX(' + Math.min(1, Math.max(0, appearance.duration > 0 ? time / appearance.duration : 0)) + ')';
}
function appearanceLabels() {
    document.getElementById('titlebar-title').textContent = language === 'ru' ? 'Текст' : 'Lyrics';
    closeBtn.title = language === 'ru' ? 'Закрыть' : 'Close';
    document.getElementById('lyrics-track-name').textContent =
        appearance.trackName || (language === 'ru' ? 'Текст трека' : 'Track lyrics');
    document.getElementById('lyrics-track-artist').textContent = appearance.artistName || '';
}
window.lyricsAPI.onAppearance?.((value) => {
    if (!value || typeof value !== 'object') return;
    const changed = value.trackName !== appearance.trackName || value.artistName !== appearance.artistName;
    appearance = {
        trackName: String(value.trackName || ''),
        artistName: String(value.artistName || ''),
        duration: Number(value.duration) || 0,
        artwork: String(value.artwork || ''),
    };
    appearanceLabels();
    if (changed) currentTime = 0;
    updateClock(currentTime);
    const ticket = ++appearanceRevision;
    const image = document.getElementById('lyrics-cover-image');
    image.hidden = true;
    if (/^data:image\/(png|jpeg|webp);base64,/i.test(appearance.artwork)) {
        image.onload = () => {
            if (ticket === appearanceRevision) image.hidden = false;
        };
        image.onerror = () => {
            if (ticket === appearanceRevision) image.hidden = true;
        };
        image.src = appearance.artwork;
    } else image.removeAttribute('src');
    const colors = (Array.isArray(value.colors) ? value.colors : []).filter((color) => /^#[0-9a-f]{6}$/i.test(color));
    if (colors.length >= 2) {
        const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(',');
        const layers = document.querySelectorAll('.mood-background');
        const next = 1 - activeBackground;
        layers[next].style.background =
            'radial-gradient(ellipse at 9% 12%,rgba(' +
            rgb(colors[0]) +
            ',.38),transparent 58%),radial-gradient(ellipse at 95% 58%,rgba(' +
            rgb(colors[1]) +
            ',.3),transparent 62%),#191b25';
        layers[next].classList.add('visible');
        layers[activeBackground].classList.remove('visible');
        activeBackground = next;
    }
});

function cancelScrollAnimation() {
    if (scrollFrame) cancelAnimationFrame(scrollFrame);
    scrollFrame = 0;
    lastScrollFrame = 0;
}

function centerLine(line, immediate) {
    if (!line.isConnected) return;
    const root = container.getBoundingClientRect();
    const rect = line.getBoundingClientRect();
    scrollTarget = Math.max(
        0,
        Math.min(
            container.scrollHeight - container.clientHeight,
            container.scrollTop + rect.top - root.top - (container.clientHeight - rect.height) / 2,
        ),
    );
    if (immediate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        cancelScrollAnimation();
        container.scrollTop = scrollTarget;
        return;
    }
    if (scrollFrame) return;
    function frame(time) {
        const dt = lastScrollFrame ? Math.min(50, time - lastScrollFrame) : 16;
        lastScrollFrame = time;
        const difference = scrollTarget - container.scrollTop;
        if (Math.abs(difference) < 0.5) {
            container.scrollTop = scrollTarget;
            scrollFrame = 0;
            lastScrollFrame = 0;
            return;
        }
        container.scrollTop += difference * (1 - Math.exp(-dt / 90));
        scrollFrame = requestAnimationFrame(frame);
    }
    scrollFrame = requestAnimationFrame(frame);
}

// Close button
closeBtn.addEventListener('click', () => {
    window.lyricsAPI.closeWindow();
});

// Auto-hide timers are renderer-side: the fade is a CSS transition on <body>,
// so no per-frame setOpacity calls from the main process (that used to stutter).
function cancelAutoHide() {
    autoHideTimers.forEach((timer) => clearTimeout(timer));
    autoHideTimers = [];
    document.body.classList.remove('fade-out');
}

function scheduleAutoHide(delayMs) {
    cancelAutoHide();
    autoHideTimers.push(
        setTimeout(
            () => {
                autoHideTimers = [];
                document.body.classList.add('fade-out');
                autoHideTimers.push(
                    setTimeout(() => {
                        window.lyricsAPI.closeWindow();
                    }, 400),
                );
            },
            Math.max(0, delayMs),
        ),
    );
}

// Render lyrics (synced LRC, or a plain Genius text when synced === false)
function renderLyrics(lyrics) {
    cancelScrollAnimation();
    lineElements = [];
    document.body.classList.toggle('has-synced', Boolean(lyrics?.lines?.length && lyrics.synced));
    if (!lyrics || !lyrics.lines || lyrics.lines.length === 0) {
        container.innerHTML = `
            <div class="no-lyrics">
                <div class="no-lyrics-icon">🎵</div>
                <div class="no-lyrics-text">No lyrics available</div>
            </div>
        `;
        currentLyrics = null;
        return;
    }

    currentLyrics = lyrics;
    activeLineIndex = -1;

    const plain = lyrics.synced === false;
    const badge = plain ? `<div class="lyrics-badge">${escapeHtml(lyrics.unsyncedMessage || 'Not synced')}</div>` : '';

    container.innerHTML =
        badge +
        lyrics.lines
            .map(
                (line, index) => `
            <div class="lyric-line${plain ? ' plain' : ''}" data-index="${index}" data-time="${line.time}">
                ${escapeHtml(line.text || '♪')}
            </div>
        `,
            )
            .join('');
    lineElements = [...container.querySelectorAll('.lyric-line')];

    if (!plain) {
        updateActiveLine(currentTime);
    }
}

// Update active line based on current time
function updateActiveLine(time) {
    currentTime = time;
    updateClock(time);

    if (!currentLyrics || !currentLyrics.lines) {
        return;
    }

    // Plain (unsynced) lyrics have no meaningful timestamps — never highlight
    if (!currentLyrics.synced) {
        return;
    }

    // Find the active line index
    let newActiveIndex = -1;
    for (let i = 0; i < currentLyrics.lines.length; i++) {
        if (currentLyrics.lines[i].time <= time) {
            newActiveIndex = i;
        } else {
            break;
        }
    }

    if (newActiveIndex === activeLineIndex) {
        return;
    }

    const previous = activeLineIndex;
    if (previous >= 0) lineElements[previous]?.classList.remove('active');
    activeLineIndex = newActiveIndex;
    for (const index of new Set([
        previous - 1,
        previous,
        previous + 1,
        newActiveIndex - 1,
        newActiveIndex,
        newActiveIndex + 1,
    ])) {
        lineElements[index]?.classList.toggle('near', Math.abs(index - newActiveIndex) === 1);
    }
    const line = lineElements[activeLineIndex];
    if (line) {
        line.classList.add('active');
        centerLine(line, previous < 0 || Math.abs(previous - activeLineIndex) > 5);
    }
}

// Show loading state
function showLoading(trackInfo) {
    cancelScrollAnimation();
    document.body.classList.remove('has-synced');
    currentLyrics = null;
    lineElements = [];
    activeLineIndex = -1;
    const message = language === 'ru' ? 'Ищем текст…' : 'Searching lyrics…';

    container.innerHTML = `
        <div class="loading">
            <div class="spinner"></div>
            <span>${escapeHtml(message)}</span>
        </div>
    `;
}

// Render "lyrics not found" (the window fades out on its own afterwards)
function renderNotFound(info) {
    cancelScrollAnimation();
    document.body.classList.remove('has-synced');
    currentLyrics = null;
    const detail = info.trackName ? `${info.trackName}${info.artistName ? ' — ' + info.artistName : ''}` : '';
    container.innerHTML = `
        <div class="no-lyrics">
            <div class="no-lyrics-icon">🔍</div>
            <div class="no-lyrics-text">${escapeHtml(info.message || 'Lyrics not found')}</div>
            ${detail ? `<div class="no-lyrics-text" style="opacity:.6;font-size:13px">${escapeHtml(detail)}</div>` : ''}
        </div>
    `;
}

// Escape HTML
function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

// Render "maybe it's one of these" LRCLib candidates
function renderCandidates(payload) {
    cancelScrollAnimation();
    document.body.classList.remove('has-synced');
    currentLyrics = null;
    activeLineIndex = -1;
    const title = (payload.messages && payload.messages.title) || 'Maybe:';
    const buttons = (payload.candidates || [])
        .map((candidate) => {
            const diff = typeof candidate.diff === 'number' ? Math.round(candidate.diff) : 0;
            const label = `${candidate.trackName || ''} — ${candidate.artistName || ''} (±${diff}s)`;
            return `<button class="candidate-btn" data-id="${Number(candidate.id)}">${escapeHtml(label)}</button>`;
        })
        .join('');

    container.innerHTML = `
        <div class="candidates">
            <div class="candidates-title">${escapeHtml(title)}</div>
            ${buttons}
        </div>
    `;
}

// Ask the main process for the chosen candidate's synced lyrics
container.addEventListener('click', (event) => {
    const target = event.target;
    if (!target || typeof target.closest !== 'function') return;
    const button = target.closest('.candidate-btn');
    if (!button) return;
    const id = Number(button.getAttribute('data-id'));
    if (!id) return;
    showLoading();
    window.lyricsAPI.pick({ id });
});

// Listen for lyrics updates
window.lyricsAPI.onLyricsUpdate((lyrics) => {
    // Any new payload cancels a pending auto-hide fade-out
    cancelAutoHide();

    if (lyrics && lyrics.loading) {
        // Show loading with track info
        showLoading({ track: lyrics.trackName, artist: lyrics.artistName });
    } else if (lyrics && lyrics.candidates) {
        renderCandidates(lyrics);
    } else if (lyrics && lyrics.notFound) {
        renderNotFound(lyrics);
        if (lyrics.hideAfter) {
            scheduleAutoHide(lyrics.hideAfter);
        }
    } else if (!lyrics || !lyrics.lines || lyrics.lines.length === 0) {
        renderLyrics(null);
    } else {
        renderLyrics(lyrics);
    }
});

// Listen for time updates
window.lyricsAPI.onTimeUpdate((time) => {
    updateActiveLine(time);
});

// Appearance settings (font size etc.)
window.lyricsAPI.onSettings((settings) => {
    if (settings?.language) {
        language = settings.language === 'ru' ? 'ru' : 'en';
        document.documentElement.lang = language;
        appearanceLabels();
    }
    if (settings && settings.fontSize) {
        const size = Number(settings.fontSize);
        if (Number.isFinite(size))
            document.documentElement.style.setProperty('--lyrics-font-size', Math.min(32, Math.max(12, size)) + 'px');
        if (activeLineIndex >= 0) centerLine(lineElements[activeLineIndex], true);
    }
});
window.addEventListener('resize', () => {
    if (currentLyrics?.synced && activeLineIndex >= 0) centerLine(lineElements[activeLineIndex], true);
});

// Initial state
showLoading();
