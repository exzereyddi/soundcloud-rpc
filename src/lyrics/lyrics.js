/* eslint-disable */
let currentLyrics = null;
let currentTime = 0;
let activeLineIndex = -1;
let autoHideTimers = [];

const container = document.getElementById('lyrics-container');
const closeBtn = document.getElementById('close-btn');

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

    if (!plain) {
        updateActiveLine(currentTime);
    }
}

// Update active line based on current time
function updateActiveLine(time) {
    currentTime = time;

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

    activeLineIndex = newActiveIndex;

    // Update classes
    const lines = container.querySelectorAll('.lyric-line');
    lines.forEach((line, index) => {
        if (index === activeLineIndex) {
            line.classList.add('active');
            // Scroll into view
            line.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } else {
            line.classList.remove('active');
        }
    });
}

// Show loading state
function showLoading(trackInfo) {
    const message = trackInfo
        ? `Searching lyrics for "${trackInfo.track}" by ${trackInfo.artist}...`
        : 'Loading lyrics...';

    container.innerHTML = `
        <div class="loading">
            <div class="spinner"></div>
            <span>${escapeHtml(message)}</span>
        </div>
    `;
}

// Render "lyrics not found" (the window fades out on its own afterwards)
function renderNotFound(info) {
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
    if (settings && settings.fontSize) {
        document.documentElement.style.setProperty('--lyrics-font-size', settings.fontSize + 'px');
    }
});

// Initial state
showLoading();
