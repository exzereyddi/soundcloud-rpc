/**
 * @name Save From Cache
 * @author soundcloud-rpc mods
 * @version 1.0.0
 * @description Кнопка ⤓ в плеере — сохраняет играющий трек из локального кеша в папку «Загрузки»
 * @license MIT
 */

module.exports = {
    onEnable() {
        console.log('Save From Cache enabled');
    },

    onDisable() {
        console.log('Save From Cache disabled');
    },

    contentScript() {
        return `
            (function() {
                if (window.__saveFromCacheLoaded) return;
                window.__saveFromCacheLoaded = true;

                function ensureButton() {
                    if (document.getElementById('sc-save-cache-btn')) return;
                    const container = document.querySelector('.playControls__elements');
                    if (!container) return;
                    const btn = document.createElement('button');
                    btn.id = 'sc-save-cache-btn';
                    btn.className = 'sc-button sc-caching-save-btn';
                    btn.type = 'button';
                    btn.textContent = '\\u2913';
                    btn.title = 'Save current track from cache';
                    btn.style.cssText =
                        'margin-left:8px;background:transparent;border:1px solid #666;' +
                        'color:#fff;width:28px;height:28px;border-radius:4px;cursor:pointer;line-height:1';
                    btn.addEventListener('click', function(e) {
                        e.preventDefault();
                        e.stopPropagation();
                        if (!window.soundcloudAPI || !window.soundcloudAPI.saveCurrentTrack) return;
                        btn.disabled = true;
                        const original = btn.textContent;
                        btn.textContent = '...';
                        window.soundcloudAPI.saveCurrentTrack()
                            .then(function(dest) {
                                btn.textContent = dest ? '\\u2713' : '\\u00d7';
                            })
                            .catch(function() {
                                btn.textContent = '\\u00d7';
                            })
                            .finally(function() {
                                btn.disabled = false;
                                setTimeout(function() { btn.textContent = original; }, 2000);
                            });
                    });
                    container.parentElement.appendChild(btn);
                }

                const observer = new MutationObserver(ensureButton);
                observer.observe(document.body, { childList: true, subtree: true });
                ensureButton();

                window.__scrpc_cleanup_save_from_cache = function() {
                    observer.disconnect();
                    const btn = document.getElementById('sc-save-cache-btn');
                    if (btn) btn.remove();
                    delete window.__saveFromCacheLoaded;
                };
            })();
        `;
    },
};
