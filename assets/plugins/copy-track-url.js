/**
 * @name Copy Track URL
 * @author soundcloud-rpc mods
 * @version 1.0.0
 * @description Ctrl+Shift+C — копирует ссылку на текущий трек в буфер обмена
 * @license MIT
 */

module.exports = {
    onEnable() {
        console.log('Copy Track URL enabled');
    },

    onDisable() {
        console.log('Copy Track URL disabled');
    },

    contentScript() {
        return `
            (function() {
                if (window.__copyTrackUrlLoaded) return;
                window.__copyTrackUrlLoaded = true;

                document.addEventListener('keydown', function(e) {
                    if (e.ctrlKey && e.shiftKey && (e.key === 'C' || e.key === 'c' || e.code === 'KeyC')) {
                        e.preventDefault();
                        e.stopPropagation();
                        var link = document.querySelector('.playbackSoundBadge__titleLink');
                        if (link && link.href) {
                            var url = link.href.split('?')[0];
                            if (navigator.clipboard && navigator.clipboard.writeText) {
                                navigator.clipboard.writeText(url).then(function() {
                                    console.log('[copy-track-url] copied: ' + url);
                                });
                            } else {
                                var ta = document.createElement('textarea');
                                ta.value = url;
                                document.body.appendChild(ta);
                                ta.select();
                                document.execCommand('copy');
                                ta.remove();
                                console.log('[copy-track-url] copied: ' + url);
                            }
                        }
                    }
                }, true);

                window.__scrpc_cleanup_copy_track_url = function() {
                    delete window.__copyTrackUrlLoaded;
                };
            })();
        `;
    },
};
