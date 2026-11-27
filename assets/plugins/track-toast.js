/**
 * @name Track Toast
 * @author soundcloud-rpc mods
 * @version 1.0.0
 * @description Системное уведомление Windows при смене трека
 * @license MIT
 */

let lastTitle = '';

module.exports = {
    onEnable() {
        console.log('Track Toast enabled');
    },

    onDisable() {
        console.log('Track Toast disabled');
    },

    onTrackChange(track) {
        if (!track || !track.isPlaying || !track.title) return;
        const title = String(track.title);
        if (title === lastTitle) return; // same track, skip
        lastTitle = title;
        const author = String(track.author || 'Unknown Artist');
        // real notification thanks to the plugin sandbox API
        notify('♪ ' + title, author);
    },
};
