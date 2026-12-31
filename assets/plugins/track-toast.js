/**
 * @name Track Toast
 * @author soundcloud-rpc mods
 * @version 1.1.0
 * @description Track notifications with artwork, artist and duration
 * @license MIT
 */
let lastKey = '';
module.exports = {
    onDisable() {
        lastKey = '';
    },
    onTrackChange(track) {
        if (!track || !track.isPlaying || !track.title) return;
        const key = String(track.url || track.title + '|' + track.author);
        if (key === lastKey) return;
        lastKey = key;
        const lines = [String(track.author || ''), String(track.duration || '')].filter(Boolean);
        notify(String(track.title), lines.join(' \u00b7 '), String(track.artwork || ''));
    },
};
